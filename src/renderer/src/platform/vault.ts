// 웹의 상대 기록 금고 (docs/opponent-vault.md): 기기 등록, 열쇠 보관, 잠금 풀기, 메인 전용 작업, 열쇠 새로 만들기, 금고 동기화.
// 동기화 규칙은 src/core/vault/engine.ts, 암호 도구는 src/core/vault/crypto.ts에 있다. 여기서는 언제 무엇을 할지와 수명주기를 맡는다.
// - 열쇠(마스터)·기기 비밀·금고 동기화 상태는 앱 데이터·기본 동기화와 다른 IndexedDB에 사용자마다 둔다 (백업 ZIP에 들어가지 않게)
// - 로그아웃하면 마스터만 지우고(다시 로그인하면 비밀번호를 다시 묻는다), 기기 기록까지 지우면 금고 상태도 모두 지운다
// - 금고 동기화는 기본 동기화가 끝난 뒤에 돈다 (cloud.ts). 잠겨 있으면 금고만 쉰다

import {
  buildKeys,
  deriveKeyset,
  itemAad,
  itemIdOf,
  newMaster,
  newRecoveryCode,
  open,
  seal,
  unlockWithPassword,
  unlockWithRecovery,
  type VaultKeyset,
} from '../../../core/vault/crypto'
import {
  VaultAborted,
  VaultDecryptError,
  freshVaultMeta,
  runVaultSync,
  uploadVaultEpoch,
  type VaultCipher,
  type VaultMetaStore,
  type VaultShadowEntry,
  type VaultSyncMeta,
  type VaultTransport,
} from '../../../core/vault/engine'
import { normalizeDevices, normalizeVaultState, type VaultInfo, type VaultKeys, type VaultPullResponse, type VaultPushResult, type VaultState } from '../../../core/vault/model'
import type { CloudService, VaultApi, VaultSecret, VaultView } from '../../../preload/api'

const STORE = 'kv'

/** 서버 요청 (cloud.ts의 api: 실패하면 status·code가 붙은 오류) */
export type VaultRequest = (path: string, init?: RequestInit) => Promise<Response>

interface DeviceRecord {
  deviceId: string
  secret: string | null
}
interface KeyRecord {
  vaultId: string
  epoch: number
  master: Uint8Array
}
/** 이 기기에서 시작한 열쇠 새로 만들기 (끊겨도 이어서 하도록 서버에 알리기 전에 저장한다) */
interface RekeyRecord {
  vaultId: string
  epoch: number
  master: Uint8Array
  keys: VaultKeys
  verifier: string
  code: string
  progress: Record<string, VaultShadowEntry>
}

function openDb(name: string): () => Promise<IDBDatabase> {
  let p: Promise<IDBDatabase> | null = null
  return () =>
    (p ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }))
}

function kv(name: string) {
  const db = openDb(name)
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await db()
    return new Promise<T>((resolve, reject) => {
      const t = d.transaction(STORE, mode)
      const req = fn(t.objectStore(STORE))
      t.oncomplete = () => resolve(req.result)
      t.onerror = () => reject(t.error)
      t.onabort = () => reject(t.error)
    })
  }
  return {
    get: async <T>(key: string): Promise<T | null> => ((await tx('readonly', (s) => s.get(key))) as T | undefined) ?? null,
    put: (key: string, value: unknown) => tx('readwrite', (s) => s.put(value, key)).then(() => undefined),
    del: (key: string) => tx('readwrite', (s) => s.delete(key)).then(() => undefined),
    /** 이 접두사로 시작하는 키 (모든 사용자의 열쇠를 지울 때) */
    keys: async (prefix: string): Promise<string[]> =>
      ((await tx('readonly', (s) => s.getAllKeys())) as IDBValidKey[]).filter((k): k is string => typeof k === 'string' && k.startsWith(prefix)),
  }
}

/** 기기 기본 이름: "Chrome · Windows" 같은 일반 이름 (브라우저와 OS만) */
export function defaultDeviceName(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '브라우저'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '기기'
  return `${browser} · ${os}`
}

const codeOf = (e: unknown): string | undefined => (e as { code?: string })?.code

export interface VaultHooks {
  /** 로그인 확인 뒤: 이 세션을 기기에 묶고 서버 금고 상태를 본다 */
  signedIn(userId: string, sessionDevice: string | null): Promise<void>
  /** 기본 동기화가 끝난 뒤 (cloud.ts syncOnce): 금고 동기화 */
  sync(isCurrent: () => boolean): Promise<void>
  /** 로그아웃·세션 만료: 마스터(와 열쇠 새로 만들기 중의 새 마스터·복구 코드)를 지운다. clearLocal이면 이 사용자의 금고 상태를 모두 */
  signedOut(clearLocal: boolean): Promise<void>
  /** 앱을 열 때 이미 세션이 끝나 있으면(누구였는지 모른다): 모든 사용자의 열쇠를 지운다. 다시 로그인하면 비밀번호를 다시 묻는다 */
  forgetKeys(): Promise<void>
  /** 다른 계정으로 바꿀 때: 이전 계정의 금고 상태를 모두 지운다 */
  dropUser(userId: string): Promise<void>
  /** 같은 계정 서버 기록으로 합치기·덮어쓰기, 백업 복원 성공 뒤: 다음 금고 동기화를 병합으로 (보낼 암호문은 버린다) */
  resetToMerge(): Promise<void>
  /** 계정 삭제 뒤 (서버 금고는 함께 지워졌다) */
  accountDeleted(): Promise<void>
  /** 이 기기의 데이터 묶음이 바뀌었다 (앱: 다른 데이터로 복원): 모든 사용자의 금고 동기화를 병합으로 (기기·열쇠는 그대로) */
  datasetChanged(): Promise<void>
}

export function createVault(
  service: CloudService,
  request: VaultRequest,
  csrf: () => string,
  notice: (kind: 'info' | 'success' | 'error', text: string) => void,
  opts: { dbName: string; deviceName: string },
): { vault: VaultApi; hooks: VaultHooks } {
  const store = kv(opts.dbName)
  let userId: string | null = null
  let deviceId: string | null = null
  let server: VaultState | null = null
  let keyset: VaultKeyset | null = null
  let keyRecord: KeyRecord | null = null
  let view: VaultView = { status: 'unavailable', lockReason: null, isMain: false, noMain: false, rekeyPending: false, parked: 0, error: null, limited: 0 }
  const listeners = new Set<(v: VaultView) => void>()
  /** 금고 작업은 한 번에 하나 (동기화·잠금 풀기·메인 작업이 서로 덮지 않게) */
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job)
    queue = run.catch(() => undefined)
    return run
  }

  /** 이 사용자의 금고 상태를 모두 지운다 (기기 기록 포함) */
  const clearUser = async (uid: string) => {
    for (const name of ['device', 'key', 'meta', 'rekey'] as const) await store.del(`${name}:${uid}`)
  }
  const set = (patch: Partial<VaultView>) => {
    view = { ...view, ...patch }
    for (const cb of listeners) cb(view)
  }
  const k = (name: 'device' | 'meta' | 'key' | 'rekey', uid = userId) => `${name}:${uid}`
  const json = (body: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }, body: JSON.stringify(body) })
  const post = async (path: string, body: unknown, method = 'POST') => (await request(path, { method, ...json(body) })).json()
  const info = (): VaultInfo => {
    if (!server?.on) throw new Error('상대 기록 동기화가 꺼져 있어요.')
    return server
  }
  const needUser = (): string => {
    if (!userId) throw new Error('로그인이 필요해요.')
    return userId
  }
  const needMain = (): VaultKeyset => {
    if (!keyset || !server?.on) throw new Error('먼저 잠금을 풀어 주세요.')
    if (server.mainDevice !== deviceId) throw new Error('메인 기기에서만 할 수 있어요.')
    return keyset
  }

  const metaStore = (): VaultMetaStore => {
    const uid = needUser()
    return {
      load: async () => {
        const m = await store.get<VaultSyncMeta>(k('meta', uid))
        if (!m) throw new Error('금고 동기화 상태가 없어요.')
        return m
      },
      save: (m) => store.put(k('meta', uid), m),
    }
  }

  const transport: VaultTransport = {
    async pull(epoch, since, upto): Promise<VaultPullResponse> {
      const q = new URLSearchParams({ epoch: String(epoch), since: String(since) })
      if (upto !== null) q.set('upto', String(upto))
      return (await (await request(`/api/vault/pull?${q}`)).json()) as VaultPullResponse
    },
    async push(epoch, changes): Promise<VaultPushResult[]> {
      return ((await post('/api/vault/push', { epoch, changes })) as { results: VaultPushResult[] }).results
    },
  }
  const cipherOf = (ks: VaultKeyset, vaultId: string, epoch: number): VaultCipher => {
    const uid = needUser()
    return {
      itemId: (key) => itemIdOf(ks, key),
      seal: (id, text) => seal(ks.enc, itemAad(uid, vaultId, epoch, id), text),
      open: (id, data) => open(ks.enc, itemAad(uid, vaultId, epoch, id), data),
    }
  }
  const local = {
    snapshot: () => service.vaultSnapshot(),
    apply: (items: Parameters<CloudService['applyVaultPatch']>[0], o: { reset?: boolean }) => service.applyVaultPatch(items, o),
  }

  /** 서버 상태와 이 기기 열쇠로 화면 상태를 맞춘다 */
  async function refresh(): Promise<void> {
    const uid = needUser()
    server = normalizeVaultState(await (await request('/api/vault')).json())
    const rekey = await store.get<RekeyRecord>(k('rekey', uid))
    if (!server.on) {
      // 다른 기기에서 껐다: 이 기기의 금고 상태를 정리한다 (상대 기록은 그대로)
      keyset = null
      keyRecord = null
      await Promise.all([store.del(k('key', uid)), store.del(k('meta', uid)), store.del(k('rekey', uid))])
      set({ status: 'off', lockReason: null, isMain: false, noMain: false, rekeyPending: false, parked: 0, error: null })
      return
    }
    keyRecord = await store.get<KeyRecord>(k('key', uid))
    const fits = keyRecord && keyRecord.vaultId === server.vaultId && keyRecord.epoch === server.epoch
    keyset = fits ? await deriveKeyset(keyRecord!.master, server.vaultId) : null
    // 열쇠 새로 만들기를 이 기기가 시작했는데 서버의 준비 세대가 없어졌으면(취소됨) 버린다
    const pending = !!rekey && rekey.vaultId === server.vaultId && server.staging?.epoch === rekey.epoch
    if (rekey && !pending) await store.del(k('rekey', uid))
    const lockReason = fits ? null : keyRecord && keyRecord.vaultId === server.vaultId ? 'rekeyed' : 'new'
    set({
      status: fits ? (view.status === 'syncing' ? 'syncing' : view.status === 'error' ? 'error' : 'ready') : 'locked',
      lockReason,
      isMain: server.mainDevice === deviceId,
      noMain: server.mainDevice === null,
      rekeyPending: pending && server.mainDevice === deviceId,
    })
  }

  /** 이 기기 열쇠를 저장하고 금고 동기화 상태를 고른다 (세대가 바뀌었으면 해시로 다시 맞추기, 처음이면 병합) */
  async function adopt(master: Uint8Array, s: VaultInfo): Promise<void> {
    const uid = needUser()
    await store.put(k('key', uid), { vaultId: s.vaultId, epoch: s.epoch, master } satisfies KeyRecord)
    const meta = await store.get<VaultSyncMeta>(k('meta', uid))
    if (meta && meta.vaultId === s.vaultId && meta.userId === uid) {
      if (meta.epoch !== s.epoch) await store.put(k('meta', uid), { ...meta, epoch: s.epoch, mode: 'rebase', cursor: 0, outbox: null } satisfies VaultSyncMeta)
    } else await store.put(k('meta', uid), freshVaultMeta(uid, s.vaultId, s.epoch, 'merge'))
    await refresh()
  }

  async function unlockMaster(s: VaultInfo, secret: VaultSecret, keys = s.keys, epoch = s.epoch): Promise<Uint8Array> {
    const master = 'password' in secret ? await unlockWithPassword(keys, s.vaultId, epoch, secret.password) : await unlockWithRecovery(keys, s.vaultId, epoch, secret.recovery)
    if (!master) throw new Error('password' in secret ? '비밀번호가 맞지 않아요.' : '복구 코드가 맞지 않아요.')
    return master
  }

  async function syncVault(isCurrent: () => boolean = () => true): Promise<void> {
    if (!userId) return
    try {
      // 받기 전에 서버 금고 상태를 본다 (다른 기기에서 열쇠를 새로 만들었거나 껐으면 여기서 알아챈다)
      await refresh()
    } catch (e) {
      return set({ status: 'error', error: (e as Error).message })
    }
    if (!keyset || !server?.on || view.status === 'locked') return
    const s = server
    set({ status: 'syncing' })
    try {
      const report = await runVaultSync(local, transport, cipherOf(keyset, s.vaultId, s.epoch), metaStore(), { isCurrent })
      set({ status: report.unresolved ? 'error' : 'ready', error: report.unresolved ? '그사이 다른 기기에서 바뀌어 다음에 이어서 맞춰요.' : null, parked: report.parked, limited: report.limited })
      if (report.limited) notice('error', `서버 한도에 걸려 상대 기록 ${report.limited}건을 올리지 못했어요. 이 기기에는 그대로 있어요.`)
    } catch (e) {
      if (e instanceof VaultAborted) return set({ status: 'ready' })
      const code = codeOf(e)
      if (code === 'vault_epoch' || code === 'vault_off') {
        // 열쇠가 바뀌었거나 다른 기기에서 껐다
        await refresh()
        return
      }
      if (e instanceof VaultDecryptError) return set({ status: 'locked', lockReason: 'decrypt' })
      set({ status: 'error', error: (e as Error).message })
    }
  }

  /** 열쇠 새로 만들기 이어서: 새 세대에 올리고, 지금 세대를 따라잡은 순번으로 마친다 (그사이 바뀌면 다시) */
  async function continueRekey(r: RekeyRecord): Promise<string> {
    const uid = needUser()
    const ks = needMain()
    const next = await deriveKeyset(r.master, r.vaultId)
    const cipher = cipherOf(next, r.vaultId, r.epoch)
    for (let attempt = 0; attempt < 5; attempt++) {
      // 지금 세대를 먼저 따라잡는다 (다른 기기의 변경을 받고 이 기기 변경을 올린다)
      await syncVault()
      if (view.status !== 'ready') throw new Error('상대 기록을 먼저 맞추지 못했어요. 잠시 뒤 이어서 해 주세요.')
      const meta = await metaStore().load()
      const up = await uploadVaultEpoch(local, transport, cipher, r.epoch, meta, r.progress, async (p) => {
        r.progress = p
        await store.put(k('rekey', uid), r)
      })
      if (up.limited) throw new Error('오늘 올릴 수 있는 양을 넘었어요. 내일 "열쇠 새로 만들기 이어서 하기"로 마저 해 주세요.')
      if (up.conflict) continue
      await refresh()
      const now = info()
      if (meta.cursor < now.baseSeq) continue
      try {
        const done = normalizeVaultState(await post('/api/vault/rekey/finish', { proof: ks.proof, epoch: r.epoch, baseSeq: now.baseSeq }))
        if (!done.on || done.epoch !== r.epoch) throw new Error('열쇠를 바꾸지 못했어요.')
        // 새 세대로 옮긴다: 올리며 서버가 확인해 준 상태를 그대로 shadow로
        await store.put(k('key', uid), { vaultId: r.vaultId, epoch: r.epoch, master: r.master } satisfies KeyRecord)
        await store.put(k('meta', uid), { ...meta, epoch: r.epoch, shadow: r.progress, cursor: done.baseSeq, mode: 'normal', outbox: null } satisfies VaultSyncMeta)
        await store.del(k('rekey', uid))
        await refresh()
        return r.code
      } catch (e) {
        if (codeOf(e) === 'vault_behind') continue
        throw e
      }
    }
    throw new Error('그사이 다른 기기에서 계속 바뀌어 마치지 못했어요. 잠시 뒤 "이어서 하기"를 눌러 주세요.')
  }

  const vault: VaultApi = {
    getView: () => view,
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    setup: (password) =>
      serial(async () => {
        const uid = needUser()
        if (!deviceId) throw new Error('이 기기를 먼저 등록해야 해요. 새로고침해 주세요.')
        await refresh()
        if (server?.on) throw new Error('다른 기기에서 이미 켰어요. 그 비밀번호로 잠금을 풀어 주세요.')
        const master = newMaster()
        const vaultId = crypto.randomUUID()
        const code = newRecoveryCode()
        const keys = await buildKeys({ master, vaultId, epoch: 1, password, recovery: code })
        const ks = await deriveKeyset(master, vaultId)
        const s = normalizeVaultState(await post('/api/vault/setup', { vaultId, keys, verifier: ks.verifier }))
        if (!s.on) throw new Error('켜지 못했어요.')
        await store.del(k('meta', uid))
        await adopt(master, s)
        await syncVault()
        return code
      }),
    unlock: (secret) =>
      serial(async () => {
        await refresh()
        const s = info()
        await adopt(await unlockMaster(s, secret), s)
        await syncVault()
      }),
    changePassword: (password) =>
      serial(async () => {
        const ks = needMain()
        const s = info()
        const keys = await buildKeys({ master: keyRecord!.master, vaultId: s.vaultId, epoch: s.epoch, password, current: s.keys })
        await post('/api/vault/keys', { proof: ks.proof, epoch: s.epoch, keys }, 'PUT')
        await store.del(k('rekey'))
        await refresh()
      }),
    newRecoveryCode: () =>
      serial(async () => {
        const ks = needMain()
        const s = info()
        const code = newRecoveryCode()
        const keys = await buildKeys({ master: keyRecord!.master, vaultId: s.vaultId, epoch: s.epoch, recovery: code, current: s.keys })
        await post('/api/vault/keys', { proof: ks.proof, epoch: s.epoch, keys }, 'PUT')
        await store.del(k('rekey'))
        await refresh()
        return code
      }),
    rekey: (password) =>
      serial(async () => {
        const uid = needUser()
        const ks = needMain()
        const s = info()
        const master = newMaster()
        const code = newRecoveryCode()
        const epoch = s.epoch + 1
        const keys = await buildKeys({ master, vaultId: s.vaultId, epoch, password, recovery: code })
        const next = await deriveKeyset(master, s.vaultId)
        // 서버에 알리기 전에 저장한다 (끊겨도 같은 열쇠로 이어서)
        const r: RekeyRecord = { vaultId: s.vaultId, epoch, master, keys, verifier: next.verifier, code, progress: {} }
        await store.put(k('rekey', uid), r)
        await post('/api/vault/rekey/start', { proof: ks.proof, epoch, keys, verifier: next.verifier })
        await refresh()
        return continueRekey(r)
      }),
    resumeRekey: () =>
      serial(async () => {
        const uid = needUser()
        const ks = needMain()
        const r = await store.get<RekeyRecord>(k('rekey', uid))
        if (!r) throw new Error('이어서 할 열쇠 새로 만들기가 없어요.')
        await post('/api/vault/rekey/start', { proof: ks.proof, epoch: r.epoch, keys: r.keys, verifier: r.verifier })
        return continueRekey(r)
      }),
    claimMain: (secret) =>
      serial(async () => {
        await refresh()
        const s = info()
        const master = await unlockMaster(s, secret)
        const ks = await deriveKeyset(master, s.vaultId)
        await post('/api/vault/main', { proof: ks.proof })
        await adopt(master, s)
      }),
    turnOff: () =>
      serial(async () => {
        const uid = needUser()
        const ks = needMain()
        await request('/api/vault', { method: 'DELETE', ...json({ proof: ks.proof }) })
        keyset = null
        keyRecord = null
        await Promise.all([store.del(k('key', uid)), store.del(k('meta', uid)), store.del(k('rekey', uid))])
        await refresh()
      }),
    devices: async () => normalizeDevices(await (await request('/api/devices')).json()),
    renameDevice: async (id, name) => normalizeDevices(await post(`/api/devices/${id}`, { name }, 'PATCH')),
    removeDevice: async (id) => {
      const list = normalizeDevices(await (await request(`/api/devices/${id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf() } })).json())
      await serial(refresh).catch(() => undefined)
      return list
    },
  }

  const hooks: VaultHooks = {
    signedIn: (uid, sessionDevice) =>
      serial(async () => {
        userId = uid
        const saved = await store.get<DeviceRecord>(k('device', uid))
        if (sessionDevice) deviceId = sessionDevice
        else {
          // 같은 브라우저로 다시 로그인했으면 저장해 둔 기기 비밀로 같은 기기에 묶는다. 새 기기면 비밀을 이때 한 번만 받는다
          const r = (await post('/api/devices/register', { name: opts.deviceName, deviceId: saved?.deviceId, secret: saved?.secret })) as DeviceRecord
          deviceId = r.deviceId
          if (r.secret) await store.put(k('device', uid), { deviceId: r.deviceId, secret: r.secret } satisfies DeviceRecord)
        }
        if (!saved && deviceId) await store.put(k('device', uid), { deviceId, secret: null } satisfies DeviceRecord)
        await refresh().catch((e) => set({ status: 'error', error: (e as Error).message }))
      }),
    sync: (isCurrent) => serial(() => syncVault(isCurrent)),
    signedOut: (clearLocal) =>
      serial(async () => {
        const uid = userId
        keyset = null
        keyRecord = null
        server = null
        if (uid) {
          await store.del(k('key', uid))
          await store.del(k('rekey', uid))
          // 기기 기록까지 지울 때(공용 PC 등)는 이 사용자의 금고 상태를 모두
          if (clearLocal) await clearUser(uid)
        }
        userId = null
        deviceId = null
        set({ status: 'unavailable', lockReason: null, isMain: false, noMain: false, rekeyPending: false, parked: 0, error: null, limited: 0 })
      }),
    dropUser: (uid) => serial(() => clearUser(uid)),
    forgetKeys: () =>
      serial(async () => {
        keyset = null
        keyRecord = null
        for (const key of [...(await store.keys('key:')), ...(await store.keys('rekey:'))]) await store.del(key)
      }),
    resetToMerge: () =>
      serial(async () => {
        if (!userId) return
        const meta = await store.get<VaultSyncMeta>(k('meta', userId))
        if (meta) await store.put(k('meta', userId), freshVaultMeta(meta.userId, meta.vaultId, meta.epoch, 'merge'))
      }),
    datasetChanged: () =>
      serial(async () => {
        for (const key of await store.keys('meta:')) {
          const meta = await store.get<VaultSyncMeta>(key)
          if (meta) await store.put(key, freshVaultMeta(meta.userId, meta.vaultId, meta.epoch, 'merge'))
        }
      }),
    accountDeleted: () =>
      serial(async () => {
        const uid = userId
        if (uid) await clearUser(uid).catch(() => undefined)
        keyset = null
        keyRecord = null
        server = null
        userId = null
        deviceId = null
        set({ status: 'unavailable', lockReason: null, isMain: false, noMain: false, rekeyPending: false, parked: 0, error: null, limited: 0 })
      }),
  }
  return { vault, hooks }
}
