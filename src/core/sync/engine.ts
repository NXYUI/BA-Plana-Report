// 브라우저 쪽 동기화 엔진. 네트워크(Transport)와 메타 저장(MetaStore), 로컬 데이터(AppService)를 주입받는 순수 로직이다.
//
// 한 번 동기화 = 받기(pull) → 적용 → 비교(diff) → 보내기(push). 충돌이 나면 받기부터 다시(최대 몇 번).
// - shadow: 서버가 마지막으로 확인해 준 레코드별 { 버전, 해시 }. 로컬과 shadow의 해시가 다르면 "로컬에서 바뀜"
// - 적용 규칙(평소): 서버 삭제는 항상 따른다(삭제 우선). 로컬이 안 바뀐 레코드는 서버 값으로. 로컬이 바뀐 레코드는 로컬 유지
//   (shadow만 서버 버전으로 올려 다음 보내기가 그 위에 덮는다 = 나중에 올린 쪽이 남는다)
// - 병합 모드(첫 로그인, 백업 복원 뒤): 서버를 기준으로 합친다. 서버에만 있는 건 받고, 같은 ID는 서버 값, 로컬에만 있는 건 올린다.
//   서버 기록을 지우지 않는다
// - 교체 모드(다른 계정으로 바꿀 때): 이 기기 기록을 비우고 서버 것으로 채운다
// - inflight: 보내기 직전에 무엇을 보냈는지 남긴다. 응답이 끊긴 뒤 그 레코드를 로컬에서 지웠어도, 다음 받기 때
//   "내가 보낸 것"임을 알아보고 되살리지 않는다
// - 적용 뒤 메타 저장 전에 꺼져도: 커서가 그대로라 다음 번에 같은 변경을 다시 받고, 로컬이 이미 같으면 shadow만 맞춘다
// - 레코드 모양 판(dto)이 바뀐 뒤 처음 동기화할 때는 처음부터 다시 받는다: 옛 판은 모르는 필드를 버린 채 받아 뒀을 수 있다.
//   이 기기에서 고치지 않은 레코드만 서버 값으로 바뀌고(평소 규칙), 고친 레코드는 그대로 올린다

import type { SyncPatchItem, SyncPatchResult, SyncSnapshot } from '../service'
import {
  type PullResponse,
  type PushChange,
  type PushResult,
  type RemoteRecord,
  type SyncDto,
  type SyncKind,
  SYNC_CLIENT_VERSION,
  SYNC_LIMITS,
  hashDto,
  normalizeRecord,
  recordKey,
  stableStringify,
} from './model'

export interface ShadowEntry {
  v: number
  /** 서버 내용 해시. 서버에서 삭제됐으면 null */
  h: string | null
  /** 전투가 속한 시즌 (시즌을 지워서 함께 사라진 전투인지 가릴 때) */
  s?: string
}

export interface SyncMeta {
  /** 이 기기 기록의 주인 계정. null이면 아직 어느 계정에도 올린 적 없는 기록 */
  owner: string | null
  cursor: number
  mode: 'normal' | 'merge' | 'replace'
  shadow: Record<string, ShadowEntry>
  inflight: Record<string, { op: 'upsert' | 'delete'; h: string | null }> | null
  /** 명부에 아직 없는 학생의 별칭 (명부 동기화 뒤 적용) */
  parkedAliases: Record<string, string[]>
  /** 마지막으로 받은 레코드 모양 판 (SYNC_CLIENT_VERSION). 이 필드가 생기기 전의 메타에는 없다 */
  dto?: number
}

export const freshMeta = (owner: string | null, mode: SyncMeta['mode'] = 'merge'): SyncMeta => ({
  owner,
  cursor: 0,
  mode,
  shadow: {},
  inflight: null,
  parkedAliases: {},
  dto: SYNC_CLIENT_VERSION,
})

export interface SyncLocal {
  snapshot(): Promise<SyncSnapshot>
  apply(items: SyncPatchItem[], opts: { reset?: boolean }): Promise<SyncPatchResult>
}

export interface SyncTransport {
  pull(since: number, upto: number | null): Promise<PullResponse>
  push(changes: PushChange[]): Promise<PushResult[]>
}

export interface SyncMetaStore {
  load(): Promise<SyncMeta>
  save(meta: SyncMeta): Promise<void>
}

export interface SyncReport {
  rounds: number
  pulled: number
  applied: number
  pushed: number
  /** 저장 한도에 걸려 올리지 못한 레코드 키 */
  limited: string[]
  /** 서버가 모양이 틀렸다고 거절한 레코드 키 */
  rejected: string[]
  /** 충돌이 끝까지 남음 (다음 동기화 때 다시) */
  unresolved: boolean
}

interface LocalEntry {
  kind: SyncKind
  id: string
  data: SyncDto
  h: string
}

function localIndex(snap: SyncSnapshot, parked: Record<string, string[]>): Map<string, LocalEntry> {
  const out = new Map<string, LocalEntry>()
  for (const r of snap.records) out.set(recordKey(r.kind, r.id), { ...r, h: hashDto(r.data) })
  // 명부에 없는 학생의 별칭도 "로컬에 있는 것"으로 본다 (지운 것으로 오해해 서버에서 지우지 않게)
  for (const [key, aliases] of Object.entries(parked)) {
    const k = recordKey('alias', key)
    if (!out.has(k)) out.set(k, { kind: 'alias', id: key, data: { aliases }, h: hashDto({ aliases }) })
  }
  return out
}

/** 받은 변경 정리: 형식이 틀린 것은 빼고, 키마다 가장 최근 것만 */
function latestRemote(changes: RemoteRecord[]): Map<string, RemoteRecord & { h: string | null }> {
  const out = new Map<string, RemoteRecord & { h: string | null }>()
  for (const c of changes) {
    let data: SyncDto | null = null
    if (!c.deleted) {
      try {
        data = normalizeRecord(c.kind, c.id, c.data)
      } catch {
        continue
      }
    }
    const k = recordKey(c.kind, c.id)
    const prev = out.get(k)
    if (!prev || prev.seq < c.seq) out.set(k, { ...c, data, h: data ? hashDto(data) : null })
  }
  return out
}

interface Plan {
  items: SyncPatchItem[]
  shadow: Record<string, ShadowEntry>
  parked: Record<string, string[]>
}

/**
 * 받은 변경을 로컬에 어떻게 적용할지, shadow를 어떻게 바꿀지 정한다 (순수 함수).
 * local은 맡아 둔 별칭까지 포함한 로컬, realAliases는 명부에 실제로 있는 별칭(학생 키 → 해시)
 */
export function planApply(
  remote: Map<string, RemoteRecord & { h: string | null }>,
  local: Map<string, LocalEntry>,
  meta: SyncMeta,
  studentKeys: Set<string>,
  realAliases: Map<string, string>,
  /** 이 기기가 아는 시즌 (예전 시즌 + 공식 시즌). 공식 시즌은 사용자별 레코드가 아니라 로컬 레코드에 없다 */
  knownSeasons: Set<string> = new Set(),
  /** 레코드 모양 판이 바뀐 뒤 처음 받는 중 (옛 판이 버린 필드를 로컬 편집에 채운다) */
  upgrading = false,
): Plan {
  const shadow = meta.mode === 'normal' ? { ...meta.shadow } : {}
  const parked = { ...meta.parkedAliases }
  const items: SyncPatchItem[] = []
  const localSeasons = new Set([...knownSeasons, ...[...local.values()].filter((l) => l.kind === 'season').map((l) => l.id)])
  const merging = meta.mode !== 'normal'

  // 맡아 둔 별칭은 로컬처럼 비교하지만 실제 명부에는 없으므로, 적용할 때의 기대값은 실제 명부 기준(없음 = null)
  const expectOf = (r: { kind: SyncKind; id: string }, L: LocalEntry | null) => (L && r.kind === 'alias' && !realAliases.has(r.id) ? null : (L?.h ?? null))

  for (const [k, r] of remote) {
    const L = local.get(k) ?? null
    const S = meta.mode === 'normal' ? meta.shadow[k] : undefined
    shadow[k] = { v: r.version, h: r.h, ...(r.kind === 'battle' && r.data ? { s: (r.data as { seasonId: string }).seasonId } : {}) }
    // 이미 확인한 상태가 다시 온 것(내가 보낸 변경이 받기로 돌아온 경우 등): 그 뒤의 로컬 변경을 건드리지 않는다
    if (S && S.v === r.version && S.h === r.h) continue

    // 명부에 없는 학생의 별칭은 맡아 둔다
    if (r.kind === 'alias' && !studentKeys.has(r.id)) {
      if (r.deleted) delete parked[r.id]
      else if (!L || L.h !== r.h) parked[r.id] = [...(r.data as { aliases: string[] }).aliases]
      continue
    }
    // 명부에 있는 학생의 별칭이 서버에서 왔으면 맡아 둔 옛 값은 버리고 서버 값을 따른다 (아래 맡아 둔 값 적용이 덮지 않게)
    if (r.kind === 'alias') delete parked[r.id]

    if (r.deleted) {
      // 이 기기에서 다른 시즌으로 옮긴 전투가, 다른 기기가 원래 시즌을 지우며 함께 지워진 경우: 옮긴 쪽을 남기고 다시 올린다.
      // 서버는 원래 시즌까지 지워진 전투만 되살려 준다. 그렇지 않으면(전투만 따로 지움) 'gone'으로 돌아와 그때 지운다
      const movedHere = r.kind === 'battle' && L && S?.s && L.h !== S.h && (L.data as { seasonId: string }).seasonId !== S.s
      if (movedHere) continue
      if (L) items.push({ kind: r.kind, id: r.id, op: 'delete', expect: expectOf(r, L) })
      if (r.kind === 'alias') delete parked[r.id]
      continue
    }
    if (L && L.h === r.h) continue // 이미 같음 (적용 뒤 메타 저장 전에 꺼졌던 경우 포함)
    // 인연 날짜 기록은 언제나 받는다: 적용할 때 이 기기 기록과 합집합으로 합치고(service.ts applySyncPatch),
    // 합친 결과가 서버와 다르면 다음 보내기가 올린다 (어느 기기가 고쳤든 그날 받은 인연이 사라지지 않게)
    if (r.kind === 'bondDay') {
      items.push({ kind: r.kind, id: r.id, op: 'upsert', data: r.data!, expect: L?.h ?? null })
      continue
    }

    if (merging) {
      // 병합·교체: 서버 값을 받는다
      items.push({ kind: r.kind, id: r.id, op: 'upsert', data: r.data!, expect: expectOf(r, L) })
      continue
    }

    const localChanged = (L?.h ?? null) !== (S?.h ?? null)
    if (!localChanged) {
      // 로컬은 그대로인데 서버가 바뀌었거나 새로 생김. 단, 내가 보냈다가 응답을 못 받은 뒤 로컬에서 지운 것이면 되살리지 않는다.
      // (그 사이 다른 기기가 고쳤을 수 있으므로 내용이 아니라 ID로 알아본다. ID는 무작위라 다른 기기가 같은 ID를 만들 수 없다)
      const sent = meta.inflight?.[k]
      if (!L && sent?.op === 'upsert') continue
      items.push({ kind: r.kind, id: r.id, op: 'upsert', data: r.data!, expect: expectOf(r, L) })
      continue
    }
    if (!L) {
      // 로컬에서 지운 레코드. 시즌을 지워서 함께 사라진 전투인데 다른 기기에서 다른 시즌으로 옮겼다면 살린다.
      // 옮겨 간 시즌을 이 기기가 몰라도(아직 받지 못한 공식 시즌) 살린다. 이 기기가 그 시즌까지 지운 경우만 따른다
      const to = r.kind === 'battle' ? (r.data as { seasonId: string }).seasonId : null
      const movedOut = to !== null && S?.s && !localSeasons.has(S.s) && to !== S.s
      const targetDeletedHere = to !== null && !localSeasons.has(to) && !!meta.shadow[recordKey('season', to)]
      if (movedOut && !targetDeletedHere) items.push({ kind: r.kind, id: r.id, op: 'upsert', data: r.data!, expect: null })
      continue
    }
    // 양쪽에서 바뀜: 로컬 유지 (shadow는 서버 버전으로 올렸으므로 다음 보내기가 그 위에 덮는다).
    // 단 판이 바뀐 뒤 처음 받을 때는, 옛 판이 모르고 버린 필드(서버에만 있는 최상위 필드)를 로컬 편집에 채워 함께 올린다.
    // 옛 판은 그 필드를 몰라 고칠 수도 없었으므로, 서버 값이 맞다
    if (upgrading && r.data) {
      const filled = fillDropped(L.data, r.data)
      if (filled) items.push({ kind: r.kind, id: r.id, op: 'upsert', data: filled, expect: L.h })
    }
  }

  // 병합: 전투 기록이 하나도 없는 새 기기라면, 처음 열 때 만들어진 빈 기본 시즌("시즌 N")은 올리지 않고 정리한다
  // (기기마다 빈 "시즌 1"이 계정에 쌓이지 않게). 기록이 있는 기기에서는 시즌을 하나도 지우지 않는다 — 합치기를 고른 사람의 의도대로
  if (merging) {
    const remoteLiveSeasons = [...remote.values()].filter((r) => r.kind === 'season' && !r.deleted).length
    const freshDevice = ![...local.values()].some((l) => l.kind === 'battle')
    if (remoteLiveSeasons > 0 && freshDevice) {
      for (const [k, L] of local) {
        if (L.kind !== 'season' || remote.has(k) || !/^시즌 \d+$/.test((L.data as { name: string }).name)) continue
        items.push({ kind: 'season', id: L.id, op: 'delete', expect: L.h })
      }
    }
  }

  // 명부에 새로 생긴 학생의 맡아 둔 별칭 적용. 그 사이 사용자가 직접 붙인 별칭이 있으면 그쪽을 남긴다
  for (const [key, aliases] of Object.entries(parked)) {
    if (!studentKeys.has(key)) continue
    if (!realAliases.has(key)) items.push({ kind: 'alias', id: key, op: 'upsert', data: { aliases }, expect: null })
    delete parked[key]
  }
  return { items, shadow, parked }
}

/** 서버 레코드에만 있는 최상위 필드를 로컬 레코드에 채운다 (채울 게 없으면 null) */
export function fillDropped(local: SyncDto, remote: SyncDto): SyncDto | null {
  const l = local as unknown as Record<string, unknown>
  const missing = Object.entries(remote as unknown as Record<string, unknown>).filter(([k]) => !(k in l))
  return missing.length ? ({ ...Object.fromEntries(missing), ...l } as unknown as SyncDto) : null
}

/** 로컬과 shadow를 비교해 보낼 변경을 만든다 (순수 함수). 시즌을 지운 경우 그 시즌 전투의 삭제는 서버가 함께 처리하므로 보내지 않는다 */
export function planPush(local: Map<string, LocalEntry>, shadow: Record<string, ShadowEntry>): PushChange[] {
  const ups: PushChange[] = []
  const dels: PushChange[] = []
  for (const [k, L] of local) {
    const S = shadow[k]
    if (S && S.h === L.h) continue
    ups.push({ kind: L.kind, id: L.id, baseVersion: S?.v ?? 0, op: 'upsert', data: L.data })
  }
  const deletedSeasons = new Set<string>()
  for (const [k, S] of Object.entries(shadow)) {
    if (S.h === null || local.has(k)) continue
    const [kind, id] = [k.slice(0, k.indexOf(':')) as SyncKind, k.slice(k.indexOf(':') + 1)]
    if (kind === 'season') deletedSeasons.add(id)
    dels.push({ kind, id, baseVersion: S.v, op: 'delete' })
  }
  const order: Record<SyncKind, number> = { season: 0, battle: 1, alias: 2, settings: 3, squad: 4, bondDay: 5, gift: 6 }
  ups.sort((a, b) => order[a.kind] - order[b.kind])
  const battleDels = dels.filter((d) => d.kind === 'battle' && !deletedSeasons.has(shadow[recordKey('battle', d.id)]?.s ?? ''))
  const otherDels = dels.filter((d) => d.kind !== 'battle' && d.kind !== 'season')
  const seasonDels = dels.filter((d) => d.kind === 'season')
  return [...ups, ...otherDels, ...battleDels, ...seasonDels]
}

/** 보낼 변경을 서버 한도(건수·크기)에 맞춰 나눈다 */
export function batches(changes: PushChange[]): PushChange[][] {
  const out: PushChange[][] = []
  let cur: PushChange[] = []
  let size = 2
  for (const c of changes) {
    const n = stableStringify(c).length + 1
    if (cur.length && (cur.length >= SYNC_LIMITS.batch || size + n > SYNC_LIMITS.batchBytes - 1024)) {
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

async function pullAll(t: SyncTransport, since: number): Promise<{ changes: RemoteRecord[]; upto: number }> {
  const changes: RemoteRecord[] = []
  let upto: number | null = null
  let from = since
  for (;;) {
    const page: PullResponse = await t.pull(from, upto)
    changes.push(...page.changes)
    upto = page.upto
    if (!page.more || !page.changes.length) break
    from = page.changes[page.changes.length - 1].seq
  }
  return { changes, upto: upto ?? since }
}

export interface RunOptions {
  maxRounds?: number
  /** 계정을 바꾸는 등 이 동기화가 더 이상 유효하지 않으면 false (결과를 저장하지 않고 멈춘다) */
  isCurrent?: () => boolean
}

export class SyncAborted extends Error {
  constructor() {
    super('동기화가 취소됐어요.')
  }
}

/** 동기화 한 번. 충돌이 나면 받기부터 다시 한다 */
export async function runSync(local: SyncLocal, t: SyncTransport, store: SyncMetaStore, opts: RunOptions = {}): Promise<SyncReport> {
  const maxRounds = opts.maxRounds ?? 3
  const check = () => {
    if (opts.isCurrent && !opts.isCurrent()) throw new SyncAborted()
  }
  /** 메타는 저장 직전마다 아직 유효한 동기화인지 확인한다 (그 사이 복원·계정 전환이 표시를 바꿨으면 덮지 않게) */
  const save = async (m: SyncMeta) => {
    check()
    await store.save(m)
  }
  const report: SyncReport = { rounds: 0, pulled: 0, applied: 0, pushed: 0, limited: [], rejected: [], unresolved: false }

  for (let round = 0; round < maxRounds; round++) {
    report.rounds = round + 1
    let meta = await store.load()
    // 1) 받기 (병합·교체이거나 레코드 모양 판이 바뀌었으면 처음부터)
    const outdated = (meta.dto ?? 0) < SYNC_CLIENT_VERSION
    const { changes, upto } = await pullAll(t, meta.mode === 'normal' && !outdated ? meta.cursor : 0)
    check()
    report.pulled += changes.length
    const remote = latestRemote(changes)

    // 2) 적용
    const snap = await local.snapshot()
    const studentKeys = new Set(snap.studentKeys)
    const realAliases = new Map(snap.records.filter((r) => r.kind === 'alias').map((r) => [r.id, hashDto(r.data)]))
    // 교체 모드는 이 기기 기록을 비우고 받으므로, 로컬이 없는 것으로 보고 계획한다
    const localForPlan = meta.mode === 'replace' ? new Map<string, LocalEntry>() : localIndex(snap, meta.parkedAliases)
    const plan = planApply(
      remote,
      localForPlan,
      meta,
      studentKeys,
      meta.mode === 'replace' ? new Map() : realAliases,
      new Set(snap.seasonIds ?? []),
      outdated && meta.mode === 'normal',
    )
    check()
    if (plan.items.length || meta.mode === 'replace') {
      const res = await local.apply(plan.items, { reset: meta.mode === 'replace' })
      report.applied += plan.items.length - res.skipped.length
      for (const key of res.unknownAliases) {
        const it = plan.items.find((x) => x.kind === 'alias' && x.id === key)
        if (it?.data) plan.parked[key] = [...(it.data as { aliases: string[] }).aliases]
      }
    }
    meta = {
      ...meta,
      shadow: plan.shadow,
      cursor: Math.max(upto, meta.mode === 'normal' ? meta.cursor : 0),
      mode: 'normal',
      inflight: null,
      parkedAliases: plan.parked,
      dto: SYNC_CLIENT_VERSION,
    }
    await save(meta)

    // 3) 비교
    const after = await local.snapshot()
    const changesToPush = planPush(localIndex(after, meta.parkedAliases), meta.shadow)
    if (!changesToPush.length) return report

    // 4) 보내기 (보내기 전에 무엇을 보내는지 남긴다)
    meta = {
      ...meta,
      inflight: Object.fromEntries(changesToPush.map((c) => [recordKey(c.kind, c.id), { op: c.op, h: c.data ? hashDto(c.data) : null }])),
    }
    await save(meta)
    let conflict = false
    const gone: SyncPatchItem[] = []
    const localNow = localIndex(after, meta.parkedAliases)
    for (const batch of batches(changesToPush)) {
      check()
      const results = await t.push(batch)
      report.pushed += batch.length
      results.forEach((r, i) => {
        const c = batch[i]
        const k = recordKey(c.kind, c.id)
        if (r.status === 'ok') {
          meta.shadow[k] = {
            v: r.version ?? 0,
            h: c.op === 'delete' ? null : hashDto(c.data),
            ...(c.kind === 'battle' && c.data ? { s: (c.data as { seasonId: string }).seasonId } : {}),
          }
        } else if (r.status === 'gone') {
          // 서버에서 이미 삭제됨: 로컬도 지운다 (삭제가 우선)
          meta.shadow[k] = { v: r.version ?? 0, h: null }
          const L = localNow.get(k)
          if (L) gone.push({ kind: c.kind, id: c.id, op: 'delete', expect: L.h })
        } else if (r.status === 'conflict') conflict = true
        else if (r.status === 'limit') report.limited.push(k)
        else report.rejected.push(k)
      })
      // 배치마다 저장: 중간에 끊겨도 받은 결과는 남는다
      await save(meta)
    }
    meta.inflight = null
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
