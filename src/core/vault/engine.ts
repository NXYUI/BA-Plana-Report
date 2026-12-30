// 상대 기록 금고의 기기 쪽 동기화 (docs/opponent-vault.md). 기본 동기화(src/core/sync/engine.ts)와 같은 규칙을 금고 항목에 쓴다.
// 네트워크(VaultTransport), 잠그기·풀기(VaultCipher), 메타 저장(VaultMetaStore), 이 기기의 상대 기록(VaultLocal)을 주입받는다.
// - shadow: 논리 키 → 서버가 마지막으로 확인해 준 {버전, 평문 해시, 서버 항목 ID}. 해시는 평문이라 세대가 바뀌어도 비교할 수 있다
// - 평소: 서버 삭제는 따른다. 이 기기에서 안 바뀐 항목은 서버 값, 바뀐 항목은 이 기기 값(나중에 올린 쪽이 남는다)
// - merge(첫 잠금 해제, 복원, 같은 계정 덮어쓰기): 같은 키는 서버 값, 이 기기에만 있는 것은 올린다. 서버 기록을 지우지 않는다
// - rebase(열쇠를 새로 만든 뒤): 버전 없이 해시로만 비교한다. 새 세대에 없는 키는 서버에서 지운 것으로 본다
// - outbox: 보낼 암호문을 보내기 전에 저장한다. 응답이 끊겨 다시 보낼 때 같은 암호문이라 서버가 "이미 같음"으로 받는다
// - parked: 아직 이 기기에 없는 전투·상대를 가리키는 연결. 저장한 뒤 커서를 넘기고, 다음 동기화 때 다시 적용한다
// - 풀 수 없는 항목이 있으면 건너뛰지 않고 멈춘다 (커서를 넘기면 그 변경을 다시 받을 수 없다)

import { VAULT_LIMITS, type VaultPullResponse, type VaultPushChange, type VaultPushResult } from './model'
import { hashItem, isLinkKey, itemKey, localItems, normalizeItem, type VaultItem, type VaultPatchItem } from './items'
import type { OpponentsFile } from '../../shared/opponents'

export interface VaultShadowEntry {
  v: number
  /** 서버 평문 해시. 서버에서 지웠으면 null */
  h: string | null
  /** 서버 항목 ID (지금 세대의 HMAC) */
  id: string
}

export interface VaultOutboxEntry {
  op: 'upsert' | 'delete'
  h: string | null
  base: number
  id: string
  data?: string
}

export interface VaultSyncMeta {
  userId: string
  vaultId: string
  epoch: number
  cursor: number
  mode: 'normal' | 'merge' | 'rebase'
  shadow: Record<string, VaultShadowEntry>
  outbox: Record<string, VaultOutboxEntry> | null
  parked: Record<string, VaultItem>
}

export const freshVaultMeta = (userId: string, vaultId: string, epoch: number, mode: VaultSyncMeta['mode'] = 'merge'): VaultSyncMeta => ({
  userId,
  vaultId,
  epoch,
  cursor: 0,
  mode,
  shadow: {},
  outbox: null,
  parked: {},
})

export interface VaultCipher {
  itemId(key: string): Promise<string>
  seal(id: string, plaintext: string): Promise<string>
  open(id: string, data: string): Promise<string | null>
}

export interface VaultLocal {
  snapshot(): Promise<{ file: OpponentsFile; battleIds: string[] }>
  apply(items: VaultPatchItem[], opts: { reset?: boolean }): Promise<{ skipped: string[]; parked: string[] }>
}

export interface VaultTransport {
  pull(epoch: number, since: number, upto: number | null): Promise<VaultPullResponse>
  push(epoch: number, changes: VaultPushChange[]): Promise<VaultPushResult[]>
}

export interface VaultMetaStore {
  load(): Promise<VaultSyncMeta>
  save(meta: VaultSyncMeta): Promise<void>
}

/** 풀 수 없는 항목: 열쇠가 바뀌었거나 서버 기록이 상했다 */
export class VaultDecryptError extends Error {
  constructor() {
    super('상대 기록 일부를 풀지 못했어요. 비밀번호로 다시 잠금을 풀어 주세요.')
  }
}
export class VaultAborted extends Error {
  constructor() {
    super('상대 기록 동기화가 취소됐어요.')
  }
}

export interface VaultReport {
  rounds: number
  pulled: number
  applied: number
  pushed: number
  limited: number
  rejected: number
  parked: number
  unresolved: boolean
}

interface LocalEntry {
  item: VaultItem
  h: string
}
export interface RemoteEntry {
  id: string
  version: number
  seq: number
  item: VaultItem | null
  h: string | null
}

const isNullLink = (it: VaultItem | undefined) => !!it && it.t === 'l' && it.to === null

/** 이 기기 항목 + 해시 (서버에 연결 상태가 있는 전투는 null 상태로도, 맡아 둔 연결은 그 값으로) */
export function localIndex(file: OpponentsFile, shadow: Record<string, VaultShadowEntry>, parked: Record<string, VaultItem>): Map<string, LocalEntry> {
  const known = Object.entries(shadow)
    .filter(([k, s]) => isLinkKey(k) && s.h !== null)
    .map(([k]) => k)
  const out = new Map<string, LocalEntry>()
  for (const [k, item] of localItems(file, known, parked)) out.set(k, { item, h: hashItem(item) })
  return out
}

/** 받은 변경을 어떻게 적용할지, shadow를 어떻게 바꿀지 (순수 함수) */
export function planVaultApply(remote: Map<string, RemoteEntry>, local: Map<string, LocalEntry>, meta: VaultSyncMeta): { items: VaultPatchItem[]; shadow: Record<string, VaultShadowEntry> } {
  const merging = meta.mode === 'merge'
  const rebase = meta.mode === 'rebase'
  const shadow: Record<string, VaultShadowEntry> = merging ? {} : { ...meta.shadow }
  const items: VaultPatchItem[] = []
  for (const [k, r] of remote) {
    const L = local.get(k) ?? null
    const S = merging ? undefined : meta.shadow[k]
    shadow[k] = { v: r.version, h: r.h, id: r.id }
    // 이미 확인한 상태가 다시 온 것 (내가 보낸 변경이 받기로 돌아온 경우 등)
    if (S && (rebase || S.v === r.version) && S.h === r.h) continue
    if (r.item === null) {
      if (L && !isNullLink(L.item)) items.push({ key: k, op: 'delete', expect: L.h })
      continue
    }
    if (L && L.h === r.h) continue
    if (merging) {
      items.push({ key: k, op: 'upsert', data: r.item, expect: L?.h ?? null })
      continue
    }
    const localChanged = (L?.h ?? null) !== (S?.h ?? null)
    if (!localChanged) {
      // 내가 보냈다가 응답을 못 받은 뒤 이 기기에서 지운 것이면 되살리지 않는다
      if (!L && meta.outbox?.[k]?.op === 'upsert') continue
      items.push({ key: k, op: 'upsert', data: r.item, expect: L?.h ?? null })
    }
    // 양쪽에서 바뀜: 이 기기 값을 남긴다 (shadow는 서버 버전으로 올렸으므로 다음 보내기가 그 위에 덮는다)
  }
  // 새 세대에는 살아 있는 항목만 있다: 옛 shadow에만 있는 키는 그사이 지운 것 (메인은 지금 세대를 따라잡은 뒤에만 세대를 바꾼다).
  // 새 세대가 통째로 비었으면 지우지 않는다 (덜 올린 세대를 보고 이 기기 기록을 모두 지우지 않게)
  if (rebase && remote.size > 0) {
    for (const [k, S] of Object.entries(meta.shadow)) {
      if (remote.has(k)) continue
      delete shadow[k]
      const L = local.get(k)
      if (S.h !== null && L && !isNullLink(L.item)) items.push({ key: k, op: 'delete', expect: L.h })
    }
  }
  return { items, shadow }
}

export interface VaultChange {
  key: string
  op: 'upsert' | 'delete'
  item?: VaultItem
  h: string | null
  base: number
}

/** 이 기기와 shadow를 비교해 보낼 변경 (순수 함수). 연결 없음은 서버에 상태가 있을 때만 보낸다. 상대가 먼저 */
export function planVaultPush(local: Map<string, LocalEntry>, shadow: Record<string, VaultShadowEntry>): VaultChange[] {
  const ups: VaultChange[] = []
  const dels: VaultChange[] = []
  for (const [k, L] of local) {
    const S = shadow[k]
    if (S && S.h === L.h) continue
    if (isNullLink(L.item) && (!S || S.h === null)) continue
    ups.push({ key: k, op: 'upsert', item: L.item, h: L.h, base: S?.v ?? 0 })
  }
  for (const [k, S] of Object.entries(shadow)) {
    if (S.h === null || local.has(k)) continue
    dels.push({ key: k, op: 'delete', h: null, base: S.v })
  }
  ups.sort((a, b) => Number(isLinkKey(a.key)) - Number(isLinkKey(b.key)))
  return [...ups, ...dels]
}

/** 보낼 변경을 서버 한도(건수·크기)에 맞춰 나눈다 */
export function vaultBatches<T extends { data?: string }>(changes: T[]): T[][] {
  const out: T[][] = []
  let cur: T[] = []
  let size = 2
  for (const c of changes) {
    const n = (c.data?.length ?? 0) + 200
    if (cur.length && (cur.length >= VAULT_LIMITS.batch || size + n > VAULT_LIMITS.batchBytes - 4096)) {
      out.push(cur)
      cur = []
      size = 2
    }
    cur.push(c)
    size += n
  }
  if (cur.length) out.push(cur)
  return out
}

/** 한 세대의 since 뒤 변경을 모두 받아 푼다 (키마다 가장 최근 것). 지운 항목은 shadow로 키를 찾는다 */
export async function pullVaultItems(
  t: VaultTransport,
  cipher: VaultCipher,
  epoch: number,
  since: number,
  shadow: Record<string, VaultShadowEntry>,
): Promise<{ remote: Map<string, RemoteEntry>; upto: number; count: number }> {
  const idToKey = new Map(Object.entries(shadow).map(([k, s]) => [s.id, k]))
  const latest = new Map<string, VaultPullResponse['items'][number]>()
  let upto: number | null = null
  let from = since
  let count = 0
  for (;;) {
    const page = await t.pull(epoch, from, upto)
    upto = page.upto
    for (const it of page.items) {
      const prev = latest.get(it.id)
      if (!prev || prev.seq < it.seq) latest.set(it.id, it)
    }
    count += page.items.length
    if (!page.more || !page.items.length) break
    from = page.items[page.items.length - 1].seq
  }
  const remote = new Map<string, RemoteEntry>()
  for (const it of latest.values()) {
    if (it.deleted || it.data === null) {
      const key = idToKey.get(it.id)
      if (key) remote.set(key, { id: it.id, version: it.version, seq: it.seq, item: null, h: null })
      continue
    }
    const text = await cipher.open(it.id, it.data)
    if (text === null) throw new VaultDecryptError()
    let item: VaultItem
    try {
      item = normalizeItem(JSON.parse(text))
    } catch {
      throw new VaultDecryptError()
    }
    const key = itemKey(item)
    const prev = remote.get(key)
    if (!prev || prev.seq < it.seq) remote.set(key, { id: it.id, version: it.version, seq: it.seq, item, h: hashItem(item) })
  }
  return { remote, upto: upto ?? since, count }
}

/**
 * 열쇠 새로 만들기(메인): 이 기기의 상대 기록을 새 세대에 올린다. progress는 새 세대에서 서버가 확인해 준 상태(키 → 버전·해시·ID)로,
 * 끊겼다가 이어서 부르면 바뀐 것만 다시 올린다. 옛 shadow는 서버에 연결 상태가 있는 전투(없음 상태로도 올림)를 알려 준다
 */
export async function uploadVaultEpoch(
  local: VaultLocal,
  t: VaultTransport,
  cipher: VaultCipher,
  epoch: number,
  base: Pick<VaultSyncMeta, 'shadow' | 'parked'>,
  progress: Record<string, VaultShadowEntry>,
  onProgress: (p: Record<string, VaultShadowEntry>) => Promise<void>,
): Promise<{ limited: number; conflict: boolean }> {
  const snap = await local.snapshot()
  const items = localIndex(snap.file, base.shadow, base.parked)
  const changes = planVaultPush(items, progress)
  const next = { ...progress }
  let limited = 0
  let conflict = false
  const staged = await Promise.all(
    changes.map(async (c) => {
      const id = next[c.key]?.id ?? (await cipher.itemId(c.key))
      return { ...c, id, data: c.op === 'upsert' ? await cipher.seal(id, JSON.stringify(c.item)) : undefined }
    }),
  )
  for (const batch of vaultBatches(staged)) {
    const results = await t.push(
      epoch,
      batch.map((c) => ({ id: c.id, baseVersion: c.base, op: c.op, ...(c.data ? { data: c.data } : {}) })),
    )
    results.forEach((r, i) => {
      const c = batch[i]
      if (r.status === 'ok') next[c.key] = { v: r.version ?? 0, h: c.op === 'delete' ? null : c.h, id: c.id }
      else if (r.status === 'limit') limited++
      else conflict = true
    })
    await onProgress(next)
  }
  return { limited, conflict }
}

export interface VaultRunOptions {
  maxRounds?: number
  isCurrent?: () => boolean
}

/** 금고 동기화 한 번. 충돌이 나면 받기부터 다시 한다 */
export async function runVaultSync(local: VaultLocal, t: VaultTransport, cipher: VaultCipher, store: VaultMetaStore, opts: VaultRunOptions = {}): Promise<VaultReport> {
  const check = () => {
    if (opts.isCurrent && !opts.isCurrent()) throw new VaultAborted()
  }
  const save = async (m: VaultSyncMeta) => {
    check()
    await store.save(m)
  }
  const report: VaultReport = { rounds: 0, pulled: 0, applied: 0, pushed: 0, limited: 0, rejected: 0, parked: 0, unresolved: false }
  for (let round = 0; round < (opts.maxRounds ?? 3); round++) {
    report.rounds = round + 1
    let meta = await store.load()

    // 0) 맡아 둔 연결: 그사이 전투·상대가 생겼으면 적용한다 (이 기기에서 새로 정했으면 이 기기 값)
    const parkedKeys = Object.keys(meta.parked)
    if (parkedKeys.length && meta.mode === 'normal') {
      const res = await local.apply(
        parkedKeys.map((key) => ({ key, op: 'upsert', data: meta.parked[key], expect: null })),
        {},
      )
      const still = new Set(res.parked)
      meta = { ...meta, parked: Object.fromEntries(Object.entries(meta.parked).filter(([k]) => still.has(k))) }
      await save(meta)
    }

    // 1) 받기
    const { remote, upto, count } = await pullVaultItems(t, cipher, meta.epoch, meta.mode === 'normal' ? meta.cursor : 0, meta.shadow)
    check()
    report.pulled += count

    // 2) 적용
    const snap = await local.snapshot()
    const plan = planVaultApply(remote, localIndex(snap.file, meta.mode === 'merge' ? {} : meta.shadow, meta.mode === 'merge' ? {} : meta.parked), meta)
    check()
    const parked = meta.mode === 'merge' ? {} : { ...meta.parked }
    if (plan.items.length) {
      const res = await local.apply(plan.items, {})
      report.applied += plan.items.length - res.skipped.length - res.parked.length
      for (const key of res.parked) {
        const it = plan.items.find((x) => x.key === key)
        if (it?.data) parked[key] = it.data
      }
    }
    report.parked = Object.keys(parked).length
    meta = { ...meta, shadow: plan.shadow, cursor: Math.max(upto, meta.mode === 'normal' ? meta.cursor : 0), mode: 'normal', parked }
    await save(meta)

    // 3) 비교
    const after = await local.snapshot()
    const localNow = localIndex(after.file, meta.shadow, meta.parked)
    const changes = planVaultPush(localNow, meta.shadow)
    if (!changes.length) {
      if (meta.outbox) await save({ ...meta, outbox: null })
      return report
    }

    // 4) 잠가서 보내기 (보내기 전에 암호문을 저장한다. 같은 변경을 다시 보낼 때 같은 암호문을 쓴다)
    const outbox: Record<string, VaultOutboxEntry> = {}
    for (const c of changes) {
      const id = meta.shadow[c.key]?.id ?? (await cipher.itemId(c.key))
      const prev = meta.outbox?.[c.key]
      const data =
        c.op === 'upsert' ? (prev && prev.op === 'upsert' && prev.h === c.h && prev.base === c.base && prev.id === id && prev.data ? prev.data : await cipher.seal(id, JSON.stringify(c.item))) : undefined
      outbox[c.key] = { op: c.op, h: c.h, base: c.base, id, ...(data ? { data } : {}) }
    }
    meta = { ...meta, outbox }
    await save(meta)

    let conflict = false
    const gone: VaultPatchItem[] = []
    const entries = Object.entries(outbox).map(([key, o]) => ({ key, ...o }))
    for (const batch of vaultBatches(entries)) {
      check()
      const results = await t.push(
        meta.epoch,
        batch.map((o) => ({ id: o.id, baseVersion: o.base, op: o.op, ...(o.data ? { data: o.data } : {}) })),
      )
      report.pushed += batch.length
      results.forEach((r, i) => {
        const o = batch[i]
        if (r.status === 'ok') meta.shadow[o.key] = { v: r.version ?? 0, h: o.op === 'delete' ? null : o.h, id: o.id }
        else if (r.status === 'gone') {
          // 서버에서 이미 지웠다: 이 기기도 지운다 (삭제가 우선)
          meta.shadow[o.key] = { v: r.version ?? 0, h: null, id: o.id }
          const L = localNow.get(o.key)
          if (L && !isNullLink(L.item)) gone.push({ key: o.key, op: 'delete', expect: L.h })
        } else if (r.status === 'conflict') conflict = true
        else if (r.status === 'limit') report.limited++
        else report.rejected++
      })
      await save(meta)
    }
    meta = { ...meta, outbox: conflict ? meta.outbox : null }
    await save(meta)
    if (gone.length) {
      check()
      await local.apply(gone, {})
    }
    if (!conflict) return report
  }
  report.unresolved = true
  return report
}
