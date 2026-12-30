// Discord 로그인·서버 동기화 관리 (웹과 데스크톱 앱이 같이 쓴다). 동기화 규칙 자체는 src/core/sync/engine.ts에 있고, 여기서는
// 로그인 상태, 언제 동기화할지(로그인 직후, 저장하고 몇 초 뒤, 화면으로 돌아올 때), 계정 전환·로그아웃을 맡는다.
// 판마다 다른 것(서버 요청 방법, 로그인 방법, 상태 DB 이름)은 CloudEnv로 받는다: 웹은 webApi.ts, 앱은 electron.ts.
// 로그인하지 않은 사용자에게는 아무것도 보내지 않는다.

import { SyncAborted, freshMeta, runSync, type SyncMeta, type SyncMetaStore, type SyncTransport } from '../../../core/sync/engine'
import { SYNC_CLIENT_VERSION, normalizeContributors, normalizeShareLimitPerson, normalizeShareLimits, normalizeShareRecords, normalizeStaff, normalizeStatsBudget, type OfficialSeason, type PullResponse, type PushChange, type PushResult } from '../../../core/sync/model'
import type { CloudApi, CloudService, CloudState, CloudUser, LoginOutcome } from '../../../preload/api'
import { createVault } from './vault'

const META_STORE = 'meta'
const META_KEY = 'state'
/** 동기화 상태가 어느 데이터 묶음의 것인지 (CloudEnv.datasetTag) */
const DATASET_KEY = 'dataset'
const DEBOUNCE_MS = 3000
const RETRY_MIN_MS = 30_000
const RETRY_MAX_MS = 10 * 60_000
const STALE_MS = 60_000
/** 창을 다시 누를 때(다른 창·브라우저에서 돌아옴): 이보다 오래됐으면 받는다 (앱은 창이 가려지지 않아 visibilitychange가 오지 않는다) */
const FOCUS_STALE_MS = 30_000

class SignedOut extends Error {
  constructor() {
    super('로그인이 필요해요.')
  }
}
class ServerMissing extends Error {}
/** 인터넷이 끊겼거나 서버가 응답하지 않는다 */
class Unreachable extends Error {
  constructor() {
    super('서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.')
  }
}

/** 판마다 다른 것 */
export interface CloudEnv {
  /** 서버 요청 (웹: 같은 출처 fetch, 앱: 메인 프로세스가 대신 보낸다). 연결하지 못하면 예외 */
  fetch(path: string, init: RequestInit): Promise<Response>
  /** Discord 로그인. 웹은 로그인 화면으로 옮겨 가고(돌아오면 takeLoginResult), 앱은 기본 브라우저에서 끝나면 결과를 돌려준다 */
  login(): Promise<LoginOutcome | null>
  /** 앱: 진행 중인 로그인을 그만둔다 */
  cancelLogin?(): void
  /** 시작할 때 이미 받은 로그인 결과 (웹: 주소의 ?login=) */
  takeLoginResult(): LoginOutcome | null
  /** 로그아웃·계정 삭제로 서버 세션이 끝난 뒤 (앱: 로그인 창 세션의 쿠키를 지운다) */
  afterSignOut(): Promise<void>
  /** 동기화 상태를 둘 IndexedDB·localStorage 이름 (앱은 데이터 폴더마다 따로: 다른 폴더의 기록을 지울 기록으로 보지 않게) */
  metaDb: string
  vaultDb: string
  lastSyncKey: string
  /** 금고에 이 기기를 등록할 때의 기본 이름 */
  deviceName: string
  /** 서버가 옛 판이라고 거절할 때 보여 줄 말 (없으면 서버 안내 그대로) */
  outdatedMessage?: string
  /**
   * 지금 데이터 묶음의 표 (앱: data.json의 dataId). 지난 동기화 때와 다르면(다른 데이터로 복원·폴더 바꿔치기) 남은 동기화 상태로
   * "지운 기록"을 계산하지 않도록 기본·금고 동기화를 병합으로 되돌린다. 웹은 없음
   */
  datasetTag?(): Promise<string | null>
}

/** 동기화 상태(기기 기록의 주인, shadow 등)는 앱 데이터와 다른 IndexedDB에 둔다 (백업 ZIP에 들어가지 않게) */
function openMetaStore(name: string): SyncMetaStore & { loadTag(): Promise<string | null>; saveTag(tag: string | null): Promise<void> } {
  let dbp: Promise<IDBDatabase> | null = null
  const db = () =>
    (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(META_STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }))
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const d = await db()
    return new Promise<T>((resolve, reject) => {
      const t = d.transaction(META_STORE, mode)
      const req = fn(t.objectStore(META_STORE))
      t.oncomplete = () => resolve(req.result)
      t.onerror = () => reject(t.error)
      t.onabort = () => reject(t.error)
    })
  }
  return {
    async load() {
      return ((await tx('readonly', (s) => s.get(META_KEY))) as SyncMeta | undefined) ?? freshMeta(null)
    },
    async save(meta) {
      await tx('readwrite', (s) => s.put(meta, META_KEY))
    },
    async loadTag() {
      return ((await tx('readonly', (s) => s.get(DATASET_KEY))) as string | null | undefined) ?? null
    },
    async saveTag(tag) {
      await tx('readwrite', (s) => s.put(tag, DATASET_KEY))
    },
  }
}

/** 서버가 준 공유 시즌 목록 (형식이 틀리면 빈 목록) */
const statsList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 500) : [])

async function request(env: CloudEnv, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response
  try {
    res = await env.fetch(path, init)
  } catch {
    throw new Unreachable()
  }
  // API 서버가 없는 정적 호스팅·미리보기에서는 /api/…가 화면(HTML)으로 돌아온다
  const isJson = (res.headers.get('Content-Type') ?? '').includes('application/json')
  if (!isJson && (res.ok || res.status === 404)) throw new ServerMissing()
  if (res.status === 401) throw new SignedOut()
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string; error?: string } | null
    if (res.status === 404 && !body?.message) throw new ServerMissing()
    // 금고는 오류 종류(code)로 다음 할 일을 정한다 (열쇠가 바뀜, 꺼짐, 따라잡기 등)
    // 옛 판 거절: 서버 안내는 웹(새로고침) 기준이라 앱은 자기 안내로 바꾼다
    const message = body?.error === 'client_outdated' && env.outdatedMessage ? env.outdatedMessage : body?.message
    throw Object.assign(new Error(message ?? `서버 오류 (${res.status})`), { status: res.status, code: body?.error })
  }
  return res
}

/** 앱 데이터를 바꾸는 쪽(webApi)이 부르는 연결점 */
export interface CloudHooks {
  /** 저장할 때마다: 로그인 중이면 몇 초 뒤 동기화 */
  noteLocalChange(): void
  /** 백업 복원 직전: 동기화를 멈추고(복원이 끝날 때까지), 다음 동기화를 병합 모드로 표시해 둔다 (복원한 내용에 없다고 서버 기록을 지우지 않게) */
  prepareRestore(): Promise<void>
  /** 백업 복원이 성공했을 때 (상대 기록 금고를 다음에 병합으로) */
  restored(): Promise<void>
  /** 백업 복원이 끝나면(실패해도) 동기화를 다시 연다 */
  finishRestore(): void
}

export function createCloud(service: CloudService, env: CloudEnv): { cloud: CloudApi; hooks: CloudHooks } {
  const metaStore = openMetaStore(env.metaDb)
  const api = (path: string, init?: RequestInit) => request(env, path, init)
  let csrf = ''
  /** 공유 켜기·끄기 요청을 차례로 보내는 줄 */
  let shareQueue: Promise<void> = Promise.resolve()
  let generation = 0
  let running: Promise<void> | null = null
  let again = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let noticeId = 1
  /** 0보다 크면 동기화를 시작하지 않는다 (복원·로그아웃·계정 전환 도중) */
  let paused = 0
  /** 시작할 때 서버에 닿지 못했다: 연결이 돌아오면(또는 점점 길게 기다렸다가) 다시 확인한다 (앱은 인터넷 없이 켜는 일이 흔하다) */
  let startPending = false
  let retryDelay = RETRY_MIN_MS
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let state: CloudState = { status: 'signed-out', user: null, lastSyncedAt: readLastSync(), notice: null, limited: 0, isAdmin: false, alwaysShares: false, statsSeasons: [], signingIn: false }
  const listeners = new Set<(s: CloudState) => void>()
  const dataListeners = new Set<() => void>()
  // 상대 기록 금고 (platform/vault.ts): 기본 동기화가 끝난 뒤에 돈다
  const { vault, hooks: vaultHooks } = createVault(
    service,
    (path, init) =>
      api(path, init).catch((e) => {
        // 금고 요청에서 세션이 끝난 것을 알았다: 열쇠를 지우고 로그아웃 상태로 (지우기는 지금 금고 작업이 끝난 뒤에 돌므로 기다리지 않는다)
        if (e instanceof SignedOut && state.user) {
          void vaultHooks.signedOut(false).catch(() => undefined)
          set({ status: 'signed-out', user: null, isAdmin: false, alwaysShares: false, statsSeasons: [] })
          notice('info', '로그인이 끝났어요. 다시 로그인하면 이어서 동기화해요.')
        }
        throw e
      }),
    () => csrf,
    (kind, text) => notice(kind, text),
    { dbName: env.vaultDb, deviceName: env.deviceName },
  )

  function readLastSync(): string | null {
    try {
      return localStorage.getItem(env.lastSyncKey)
    } catch {
      return null
    }
  }
  const set = (patch: Partial<CloudState>) => {
    state = { ...state, ...patch }
    for (const cb of listeners) cb(state)
  }
  const notice = (kind: 'info' | 'success' | 'error', text: string) => set({ notice: { kind, text, id: noticeId++ } })

  const transport: SyncTransport = {
    async pull(since, upto): Promise<PullResponse> {
      const q = new URLSearchParams({ since: String(since) })
      if (upto !== null) q.set('upto', String(upto))
      // 받기도 앱 판을 알린다 (옛 판이 새 필드를 버린 채 받아 두지 않게 서버가 막는다)
      return (await (await api(`/api/sync/pull?${q}`, { headers: { 'X-BA-Client': String(SYNC_CLIENT_VERSION) } })).json()) as PullResponse
    },
    async push(changes: PushChange[]): Promise<PushResult[]> {
      const res = await api('/api/sync/push', {
        method: 'POST',
        // 서버가 레코드 뜻을 아는 앱인지 확인한다 (옛 탭의 쓰기 거절)
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) },
        body: JSON.stringify({ changes }),
      })
      return ((await res.json()) as { results: PushResult[] }).results
    },
  }
  /** 도는 동기화를 무효로 만들고 끝날 때까지 기다린다 (그 동기화는 더 이상 메타를 저장하지 않는다) */
  async function settle(): Promise<void> {
    generation++
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    await running?.catch(() => undefined)
    // 멈춘 동기화가 '동기화 중'으로 남지 않게
    if (state.status === 'syncing') set({ status: state.user ? 'idle' : 'signed-out' })
  }

  /** 동기화를 멈춘 채로(새로 시작하지도 않게) 작업한다 */
  async function whilePaused<T>(job: () => Promise<T>): Promise<T> {
    paused++
    try {
      await settle()
      return await job()
    } finally {
      paused--
    }
  }

  /** 서버 세션을 끝낸다. 이미 끝났으면(401) 성공으로 본다. 실패하면 예외 (로그아웃했다고 표시하면 안 되므로) */
  async function endSession(): Promise<void> {
    try {
      await api('/api/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf } })
    } catch (e) {
      if (!(e instanceof SignedOut)) throw new Error(`로그아웃하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요. (${(e as Error).message})`)
    }
    csrf = ''
  }

  const local = { snapshot: () => service.syncSnapshot(), apply: (items: Parameters<CloudService['applySyncPatch']>[0], o: { reset?: boolean }) => service.applySyncPatch(items, o) }

  /** 데이터 묶음이 바뀌었으면 기본·금고 동기화를 병합으로 되돌리고 새 묶음을 적어 둔다 (도중에 꺼져도 다음에 다시 되돌린다) */
  async function adoptDataset(): Promise<void> {
    if (!env.datasetTag) return
    const tag = await env.datasetTag()
    if ((await metaStore.loadTag()) === tag) return
    const meta = await metaStore.load()
    await metaStore.save({ ...freshMeta(meta.owner, 'merge'), parkedAliases: meta.parkedAliases })
    await vaultHooks.datasetChanged()
    await metaStore.saveTag(tag)
  }

  async function syncOnce(): Promise<void> {
    if (paused || !state.user || state.status === 'account-mismatch' || state.status === 'off') return
    const gen = generation
    set({ status: 'syncing' })
    try {
      await adoptDataset()
      const report = await runSync(local, transport, metaStore, { isCurrent: () => gen === generation })
      if (gen !== generation) return
      const now = new Date().toISOString()
      try {
        localStorage.setItem(env.lastSyncKey, now)
      } catch {
        /* 표시만 못 함 */
      }
      set({ status: report.unresolved ? 'error' : 'idle', lastSyncedAt: now, limited: report.limited.length })
      if (report.limited.length) notice('error', `서버 저장 한도에 걸려 기록 ${report.limited.length}건을 올리지 못했어요. 이 기기에는 그대로 있어요.`)
      if (report.applied) for (const cb of dataListeners) cb()
      // 상대 기록 금고: 전투를 받은 뒤에 (연결이 가리키는 전투가 먼저 있어야 한다). 금고 오류는 금고 상태에만 남긴다
      if (gen === generation) {
        const before = JSON.stringify(await service.getOpponents().catch(() => null))
        await vaultHooks.sync(() => gen === generation)
        if (gen === generation && JSON.stringify(await service.getOpponents().catch(() => null)) !== before) for (const cb of dataListeners) cb()
      }
    } catch (e) {
      if (gen !== generation || e instanceof SyncAborted) return
      if (e instanceof SignedOut) {
        // 세션이 끝났다(만료·다른 기기에서 이 기기를 뺌): 금고 열쇠는 지운다. 다시 로그인하면 비밀번호를 다시 묻는다
        await vaultHooks.signedOut(false).catch(() => undefined)
        set({ status: 'signed-out', user: null, isAdmin: false, alwaysShares: false, statsSeasons: [] })
        notice('info', '로그인이 끝났어요. 다시 로그인하면 이어서 동기화해요.')
        return
      }
      set({ status: 'error' })
      notice('error', `동기화하지 못했어요: ${(e as Error).message}`)
    }
  }

  /** 동기화는 한 번에 하나만. 도는 중에 다시 요청되면 끝난 뒤 한 번 더 */
  function syncNow(): Promise<void> {
    if (paused) return Promise.resolve()
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        await syncOnce()
      } while (again)
    })().finally(() => {
      running = null
    })
    return running
  }

  function schedule(delay = DEBOUNCE_MS) {
    if (paused || !state.user || state.status === 'account-mismatch') return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void syncNow(), delay)
  }

  /** 로그인 결과 (서버가 /api/auth/callback에서 ?login=… 으로 돌려보낸 값). 실패·취소만 알리고 성공은 계정을 확인한 뒤 알린다 */
  function loginNotice(login: LoginOutcome | null) {
    if (login === 'error') notice('error', 'Discord 로그인에 실패했어요. 다시 시도해 주세요.')
    if (login === 'cancelled') notice('info', 'Discord 로그인을 취소했어요.')
    if (login === 'unavailable') notice('error', '아직 서버 로그인이 준비되지 않았어요.')
  }

  /** 서버에 로그인 상태를 묻고, 로그인돼 있으면 이 기기 기록의 주인을 확인한 뒤 동기화한다 (켤 때, 로그인 직후, 연결이 돌아왔을 때) */
  async function start(login: LoginOutcome | null): Promise<void> {
    loginNotice(login)
    startPending = false
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    let me: { user: CloudUser; csrf: string; isAdmin?: boolean; alwaysShares?: boolean; statsSeasons?: string[]; deviceId?: string | null }
    try {
      me = (await (await api('/api/me')).json()) as { user: CloudUser; csrf: string; isAdmin?: boolean; alwaysShares?: boolean; statsSeasons?: string[]; deviceId?: string | null }
    } catch (e) {
      if (e instanceof ServerMissing) set({ status: 'off' })
      // 세션이 끝나 있다(만료·다른 기기에서 뺌): 남아 있는 금고 열쇠를 지운다 (다시 로그인하면 비밀번호를 다시 묻는다)
      else if (e instanceof SignedOut) await vaultHooks.forgetKeys().catch(() => undefined)
      else if (e instanceof Unreachable) {
        // 연결이 없다: 로그인 여부를 아직 모른다. 연결이 돌아오거나 조금 기다린 뒤 다시 묻는다 (켤 때마다 알림을 띄우지는 않고, 방금 로그인했을 때만)
        startPending = true
        armRetry(retryDelay)
        retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS)
        set({ status: 'signed-out', ...(login ? { notice: { kind: 'error' as const, text: e.message, id: noticeId++ } } : {}) })
      } else set({ status: 'signed-out', notice: { kind: 'error', text: (e as Error).message, id: noticeId++ } })
      return
    }
    retryDelay = RETRY_MIN_MS
    csrf = me.csrf
    const meta = await metaStore.load()
    if (meta.owner === null) {
      // 로그인 전에 쌓은 이 기기 기록 → 이 계정에 합친다 (병합 모드: 서버 기록을 지우지 않는다)
      await metaStore.save({ ...freshMeta(me.user.id, 'merge'), parkedAliases: meta.parkedAliases })
    } else if (meta.owner !== me.user.id) {
      set({ status: 'account-mismatch', user: me.user, isAdmin: me.isAdmin === true, alwaysShares: me.alwaysShares === true, statsSeasons: statsList(me.statsSeasons) })
      return
    }
    set({ status: 'idle', user: me.user, isAdmin: me.isAdmin === true, alwaysShares: me.alwaysShares === true, statsSeasons: statsList(me.statsSeasons) })
    if (login === 'ok') notice('success', `${me.user.name} 계정으로 로그인했어요. 기록을 동기화할게요.`)
    // 이 세션을 기기에 묶고 금고 상태를 본다 (실패해도 기본 동기화는 한다)
    await vaultHooks.signedIn(me.user.id, me.deviceId ?? null).catch((e) => notice('error', `상대 기록 동기화를 준비하지 못했어요: ${(e as Error).message}`))
    await syncNow()
  }

  /** 켤 때 서버에 닿지 못했으면 다시 묻는다. 복원 등으로 멈춰 있으면 조금 뒤로 미룬다 */
  function retryStart(): boolean {
    if (!startPending || state.user) return false
    if (paused) armRetry(RETRY_MIN_MS)
    else void start(null)
    return true
  }
  function armRetry(delay: number) {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null
      retryStart()
    }, delay)
  }
  /** 마지막 동기화에서 stale ms가 지났으면 지금 동기화 */
  const syncIfStale = (stale: number) => {
    const last = state.lastSyncedAt ? Date.parse(state.lastSyncedAt) : 0
    if (Date.now() - last > stale) void syncNow()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || retryStart() || !state.user) return
    syncIfStale(STALE_MS)
  })
  window.addEventListener('focus', () => {
    if (retryStart() || !state.user) return
    syncIfStale(FOCUS_STALE_MS)
  })
  window.addEventListener('online', () => {
    if (!retryStart()) schedule(500)
  })

  void start(env.takeLoginResult())

  const cloud: CloudApi = {
    vault,
    getState: () => state,
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    onDataChanged(cb) {
      dataListeners.add(cb)
      return () => dataListeners.delete(cb)
    },
    login() {
      if (state.signingIn) return
      set({ signingIn: true })
      void env.login().then(
        // 웹은 로그인 화면으로 옮겨 가므로 여기로 돌아오지 않는다 (null)
        (r) => {
          if (r === null) return
          set({ signingIn: false })
          return start(r)
        },
        (e: unknown) => {
          set({ signingIn: false })
          notice('error', `Discord 로그인을 시작하지 못했어요: ${(e as Error).message}`)
        },
      )
    },
    cancelLogin() {
      env.cancelLogin?.()
    },
    async logout(clearLocal) {
      let purgeError: string | null = null
      await whilePaused(async () => {
        // 서버 세션을 먼저 끝낸다. 실패하면 여기서 멈추고 이 기기 기록도 지우지 않는다
        await endSession()
        await vaultHooks.signedOut(clearLocal)
        await env.afterSignOut().catch(() => undefined)
        if (clearLocal) {
          // 공용 PC 등: 이 기기의 기록·별칭을 지우고(앱은 직전 판·복원 전 보관본까지), 동기화 상태도 처음으로
          await service.applySyncPatch([], { reset: true })
          // 사본을 다 지우지 못해도 로그아웃은 마친다 (서버 세션은 이미 끝났다). 무엇이 남았는지는 알린다
          await service.purgeLocalHistory().catch((e: unknown) => {
            purgeError = (e as Error).message
          })
          await metaStore.save(freshMeta(null))
        }
        set({ status: 'signed-out', user: null, limited: 0, isAdmin: false, alwaysShares: false, statsSeasons: [] })
      })
      if (clearLocal) for (const cb of dataListeners) cb()
      notice('info', clearLocal ? '로그아웃하고 이 기기의 기록을 지웠어요.' : '로그아웃했어요. 이 기기의 기록은 그대로 있어요.')
      if (purgeError) notice('error', purgeError)
    },
    syncNow,
    async pullFromServer(mode) {
      const user = state.user
      if (!user || state.status === 'account-mismatch') return
      // 표시를 먼저 저장하고 동기화한다 (도중에 꺼져도 다음 동기화가 같은 방식으로 마저 한다)
      await whilePaused(async () => {
        const meta = await metaStore.load()
        await metaStore.save({ ...freshMeta(user.id, mode), parkedAliases: mode === 'merge' ? meta.parkedAliases : {} })
        // 상대 기록 금고도 서버 것과 합친다 (덮어쓰기는 기본 동기화가 이 기기 상대 기록을 비우므로 서버 것으로 채워진다)
        await vaultHooks.resetToMerge()
      })
      await syncNow()
      // 덮어쓰기는 받은 것이 없어도 이 기기 기록을 비우므로 화면은 항상 새로 읽는다
      for (const cb of dataListeners) cb()
      if (state.status === 'error') throw new Error('서버 기록을 가져오지 못했어요. 다음 동기화 때 이어서 해요.')
      notice('success', mode === 'replace' ? '이 기기의 기록을 서버 기록으로 바꿨어요.' : '서버 기록과 합쳤어요.')
    },
    async exportServerData() {
      return new Uint8Array(await (await api('/api/account/export')).arrayBuffer())
    },
    async deleteAccount() {
      await whilePaused(async () => {
        await api('/api/account/delete', { method: 'POST', headers: { 'X-CSRF-Token': csrf } })
        csrf = ''
        await vaultHooks.accountDeleted()
        await env.afterSignOut().catch(() => undefined)
        // 이 기기 기록은 남겨 두고, 어느 계정에도 속하지 않은 기록으로 되돌린다
        await metaStore.save(freshMeta(null))
        set({ status: 'signed-out', user: null, limited: 0, isAdmin: false, alwaysShares: false, statsSeasons: [] })
      })
      notice('success', '계정과 서버의 기록을 모두 지웠어요. 이 기기의 기록은 그대로 있어요.')
    },
    setStatsShare(seasonId, share) {
      // 앞의 요청이 끝난 뒤 보낸다 (응답 순서가 뒤바뀌어 옛 목록이 새 목록을 덮지 않게)
      const userId = state.user?.id
      const run = shareQueue.then(async () => {
        const res = await api('/api/stats/consent', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ seasonId, share }),
        })
        const list = statsList(((await res.json()) as { statsSeasons?: unknown }).statsSeasons)
        // 그사이 로그아웃하거나 다른 계정으로 바꿨으면 버린다
        if (state.user?.id === userId) set({ statsSeasons: list })
      })
      shareQueue = run.catch(() => undefined)
      return run
    },
    async adminSaveAliasPreset(studentKey, aliases) {
      await api(`/api/admin/aliases/${encodeURIComponent(studentKey)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ aliases }),
      })
    },
    async adminSaveSeason(input, id) {
      const res = await api(id ? `/api/admin/seasons/${id}` : '/api/admin/seasons', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(input),
      })
      return (await res.json()) as OfficialSeason
    },
    async adminStatsBudget() {
      return normalizeStatsBudget(await (await api('/api/admin/stats-budget')).json())
    },
    async adminShareLimits() {
      return normalizeShareLimits(await (await api('/api/admin/share-limits')).json())
    },
    async adminSaveShareLimit(userId, caps) {
      const res = await api(`/api/admin/share-limits/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(caps),
      })
      return normalizeShareLimitPerson(await res.json())
    },
    async adminContributors(q) {
      const params = new URLSearchParams({ season: q.seasonId, role: q.role })
      if (q.team) params.set('team', q.team)
      if (q.student) params.set('student', q.student)
      return normalizeContributors(await (await api(`/api/admin/contributors?${params}`)).json())
    },
    async adminStaff() {
      return normalizeStaff(await (await api('/api/admin/staff')).json())
    },
    async adminAddStaff(discordId, entry) {
      const res = await api('/api/admin/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ discordId, ...entry }),
      })
      return normalizeStaff(await res.json())
    },
    async adminSaveStaff(ref, entry) {
      const res = await api(`/api/admin/staff/${encodeURIComponent(ref)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(entry),
      })
      return normalizeStaff(await res.json())
    },
    async adminRemoveStaff(ref) {
      const res = await api(`/api/admin/staff/${encodeURIComponent(ref)}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } })
      return normalizeStaff(await res.json())
    },
    async adminShareRecords(userId, before) {
      const q = before === null || before === undefined ? '' : `?before=${before}`
      return normalizeShareRecords(await (await api(`/api/admin/share-limits/${encodeURIComponent(userId)}/records${q}`)).json())
    },
    async adminSaveModeration(userId, rule) {
      const res = await api(`/api/admin/share-limits/${encodeURIComponent(userId)}/moderation`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(rule),
      })
      return normalizeShareLimitPerson(await res.json())
    },
    async adminPickRecords(userId, pick) {
      const res = await api(`/api/admin/share-limits/${encodeURIComponent(userId)}/records`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(pick),
      })
      return normalizeShareLimitPerson(await res.json())
    },
    async adminArchiveSeason(id, archived) {
      const res = await api(`/api/admin/seasons/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ archived }),
      })
      return (await res.json()) as OfficialSeason
    },
    async useThisAccount() {
      const user = state.user
      if (!user) return
      await whilePaused(async () => {
        // 앞 계정의 금고 상태(열쇠·보낼 것)는 지운다 (서버 금고는 그대로)
        const prev = (await metaStore.load()).owner
        if (prev && prev !== user.id) await vaultHooks.dropUser(prev)
        await metaStore.save(freshMeta(user.id, 'replace'))
        await vaultHooks.resetToMerge()
        set({ status: 'idle' })
      })
      // 계정을 바꾸기 전에는 금고를 준비하지 않았다 (앞 계정의 상대 기록이 새 계정 금고로 올라가지 않게)
      await vaultHooks.signedIn(user.id, null).catch((e) => notice('error', `상대 기록 동기화를 준비하지 못했어요: ${(e as Error).message}`))
      await syncNow()
      for (const cb of dataListeners) cb()
    },
  }

  const hooks: CloudHooks = {
    noteLocalChange: () => schedule(),
    async prepareRestore() {
      // 복원이 끝날 때(finishRestore)까지 동기화를 멈춘다: 그 사이 시작한 동기화가 옛 메타로 서버 기록을 지우지 않게
      paused++
      await settle()
      const meta = await metaStore.load()
      // 다른 계정으로 바꾸는 중이면(이 기기에는 아직 이전 계정의 기록) 복원을 막는다.
      // 병합으로 바꾸면 이전 계정 기록이 새 계정에 올라가고, 교체로 두면 복원한 내용이 지워지기 때문이다
      if (meta.mode === 'replace') throw new Error('다른 계정의 기록으로 바꾸는 중이에요. 동기화가 끝난 뒤 복원해 주세요.')
      if (meta.owner === null) return
      await metaStore.save({ ...freshMeta(meta.owner, 'merge'), parkedAliases: meta.parkedAliases })
    },
    restored: () => vaultHooks.resetToMerge(),
    finishRestore() {
      paused = Math.max(0, paused - 1)
      if (!retryStart()) schedule(500)
    },
  }
  return { cloud, hooks }
}
