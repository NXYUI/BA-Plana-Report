// 서버 쪽 동기화 규칙. 저장소(D1, 테스트용 메모리)와 HTTP는 모른다 — Worker가 인증한 사용자 ID로 이 함수들을 부른다.
// - 보내기(push): 레코드마다 기준 버전이 맞을 때만 반영(낙관적 동시성). 같은 내용 재전송은 성공으로 본다(응답 유실 대비)
// - 삭제는 되돌리지 않는다: 삭제된 ID로 다시 올리면 gone. 시즌 삭제는 그 시즌의 전투까지 함께 삭제한다
// - 받기(pull): 사용자별 변경 순번(seq) 순서로, 정해 둔 끝 순번(upto)까지 페이지로 나눠 준다
// - 쓰기 횟수(D1 무료 한도)를 아끼려고 변경 로그 표 없이 레코드 행 자체에 순번·버전을 둔다

import {
  type PullResponse,
  type PushResult,
  type RemoteRecord,
  type SyncDto,
  type SyncKind,
  SYNC_LIMITS,
  byteLength,
  isSyncKind,
  normalizeRecord,
  recordKey,
  stableStringify,
} from './model'
import { SQUAD_LIMITS } from '../../shared/squads'
import { BOND_LIMITS } from '../../shared/bondLog'

export interface StoredRow {
  kind: SyncKind
  id: string
  version: number
  seq: number
  deleted: boolean
  /** 정규화한 DTO의 stableStringify. 삭제되면 null */
  data: string | null
  /** 전투가 속한 시즌 ID (시즌 삭제 때 함께 지우려고) */
  parent: string | null
}

export interface UserCounters {
  battles: number
  seasons: number
  aliases: number
  /** 텍스트 UTF-8 바이트 */
  bytes: number
  /** 삭제 표시까지 포함한 행 수 */
  rows: number
}

export const emptyCounters = (): UserCounters => ({ battles: 0, seasons: 0, aliases: 0, bytes: 0, rows: 0 })

/** 저장소가 하루 쓰기 예산을 넘었다고 알릴 때 (아무것도 반영되지 않음) */
export class DailyBudgetError extends Error {
  constructor() {
    super('오늘 동기화할 수 있는 양을 넘었어요. 내일(UTC 자정 뒤) 다시 동기화돼요.')
  }
}

/** 사이트 전체 하루 쓰기 상한을 넘었을 때 (모두가 나눠 쓰는 D1 쓰기 한도를 지키려고 멈춘다) */
export class GlobalBudgetError extends DailyBudgetError {
  constructor() {
    super()
    this.message = '오늘 서버가 받을 수 있는 양을 다 썼어요. 내일(UTC 자정 뒤) 다시 동기화돼요.'
  }
}

/** 하루 쓰기 예산의 날짜 번호 (UTC 기준 1970-01-01부터 며칠째) */
export const utcDay = (now = Date.now()) => Math.floor(now / 86_400_000)

export interface RowWrite {
  /** 쓰기 전 행 (없으면 null). 저장소는 이 버전일 때만 쓴다 */
  prev: StoredRow | null
  next: Omit<StoredRow, 'seq'>
}

export interface SyncRepo {
  getRows(userId: string, keys: Array<{ kind: SyncKind; id: string }>): Promise<Map<string, StoredRow>>
  /** 시즌들에 속한 삭제되지 않은 전투 */
  liveBattlesIn(userId: string, seasonIds: string[]): Promise<StoredRow[]>
  /** 이 ID들 중 공식 시즌인 것 (보관한 시즌 포함: 기록은 계속 가리킬 수 있다) */
  officialSeasonIds(ids: string[]): Promise<Set<string>>
  counters(userId: string): Promise<UserCounters>
  /**
   * 조건부로 한꺼번에 쓴다: prev의 버전(새 행이면 행이 없음)이 그대로일 때만 바뀐다. 순번은 저장소가 차례로 붙이고,
   * 실제로 반영된 쓰기만큼 사용량을 고친다. 쓴 뒤 각 키의 현재 행을 돌려준다
   */
  commit(userId: string, writes: RowWrite[]): Promise<Map<string, StoredRow>>
  /** since < seq ≤ upto 인 행을 seq 순으로 limit개까지. upto가 null이면 지금의 마지막 순번을 쓴다 */
  pull(userId: string, since: number, upto: number | null, limit: number): Promise<{ rows: StoredRow[]; upto: number }>
}

const KIND_LIMIT: Record<SyncKind, number> = {
  battle: SYNC_LIMITS.battles,
  season: SYNC_LIMITS.seasons,
  alias: SYNC_LIMITS.aliases,
  settings: 1,
  // 내 부대는 따로 세지 않는다(DB 카운터 열이 없다): 텍스트 바이트·행 수·하루 쓰기 한도로만 막고, 개수는 앱이 만들 때 막는다
  squad: SQUAD_LIMITS.file,
  // 인연 기록도 따로 세지 않는다 (행 수·바이트·하루 쓰기 한도로 막는다)
  bondDay: BOND_LIMITS.days,
  gift: BOND_LIMITS.gifts,
}
const counterOf = (kind: SyncKind): 'battles' | 'seasons' | 'aliases' | null =>
  kind === 'battle' ? 'battles' : kind === 'season' ? 'seasons' : kind === 'alias' ? 'aliases' : null

/** 사용량 변화: 살아 있는 레코드 수, 텍스트 바이트, 전체 행 수 (D1에서는 같은 계산을 트리거가 한다) */
export function usageDelta(prev: Pick<StoredRow, 'kind' | 'deleted' | 'data'> | null, next: Pick<StoredRow, 'kind' | 'deleted' | 'data'>): UserCounters {
  const d = emptyCounters()
  const c = counterOf(next.kind)
  const wasLive = !!prev && !prev.deleted
  const isLive = !next.deleted
  if (c && wasLive !== isLive) d[c] += isLive ? 1 : -1
  d.bytes += byteLength(next.data) - byteLength(prev?.data)
  if (!prev) d.rows += 1
  return d
}

/** 이 변화로 한도를 넘는지 (늘어나는 쪽만 본다) */
export function overLimit(usage: UserCounters, d: UserCounters, kind: SyncKind): boolean {
  const c = counterOf(kind)
  if (c && d[c] > 0 && usage[c] + d[c] > KIND_LIMIT[kind]) return true
  if (d.bytes > 0 && usage.bytes + d.bytes > SYNC_LIMITS.userBytes) return true
  return d.rows > 0 && usage.rows + d.rows > SYNC_LIMITS.rows
}

interface ParsedChange {
  kind: SyncKind
  id: string
  baseVersion: number
  op: 'upsert' | 'delete'
  data: string | null
  dto: SyncDto | null
}

function parseChange(raw: unknown): ParsedChange | { kind: SyncKind; id: string; error: string } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (!isSyncKind(c.kind) || typeof c.id !== 'string' || c.id.length > 64) return null
  const base = { kind: c.kind, id: c.id }
  if (!Number.isInteger(c.baseVersion) || (c.baseVersion as number) < 0) return { ...base, error: 'baseVersion' }
  if (c.op !== 'upsert' && c.op !== 'delete') return { ...base, error: 'op' }
  if (c.op === 'delete') return { ...base, baseVersion: c.baseVersion as number, op: 'delete', data: null, dto: null }
  try {
    const dto = normalizeRecord(c.kind, c.id, c.data)
    const data = stableStringify(dto)
    if (byteLength(data) > SYNC_LIMITS.recordBytes) return { ...base, error: '레코드가 너무 커요' }
    return { ...base, baseVersion: c.baseVersion as number, op: 'upsert', data, dto }
  } catch (e) {
    return { ...base, error: (e as Error).message }
  }
}

/** 보내기 처리. body.changes는 검사 전의 값 그대로 받는다 */
export async function handlePush(repo: SyncRepo, userId: string, changes: unknown): Promise<PushResult[]> {
  if (!Array.isArray(changes) || changes.length > SYNC_LIMITS.batch) throw new Error(`한 번에 ${SYNC_LIMITS.batch}건까지 보낼 수 있어요.`)
  const results: PushResult[] = []
  const parsed: Array<{ index: number; c: ParsedChange }> = []
  const seen = new Set<string>()
  changes.forEach((raw, index) => {
    const p = parseChange(raw)
    if (!p) {
      results[index] = { kind: 'battle', id: '', status: 'invalid', error: '형식' }
      return
    }
    const key = recordKey(p.kind, p.id)
    if ('error' in p) results[index] = { kind: p.kind, id: p.id, status: 'invalid', error: p.error }
    else if (seen.has(key)) results[index] = { kind: p.kind, id: p.id, status: 'invalid', error: '같은 레코드가 두 번 있어요' }
    else parsed.push({ index, c: p })
    seen.add(key)
  })

  // 필요한 행을 한 번에 읽는다: 바꿀 레코드 + 전투가 가리키는 시즌
  const keys = new Map<string, { kind: SyncKind; id: string }>()
  for (const { c } of parsed) {
    keys.set(recordKey(c.kind, c.id), { kind: c.kind, id: c.id })
    if (c.kind === 'battle' && c.dto) {
      const sid = (c.dto as { seasonId: string }).seasonId
      keys.set(recordKey('season', sid), { kind: 'season', id: sid })
    }
  }
  const rows = await repo.getRows(userId, [...keys.values()])
  const usage = await repo.counters(userId)
  // 전투가 가리키는 시즌: 공식 시즌(서버 공통)이거나 그 사용자의 예전 시즌(사용자별 레코드)
  const battleSeasons = [...new Set(parsed.filter(({ c }) => c.kind === 'battle' && c.dto).map(({ c }) => (c.dto as { seasonId: string }).seasonId))]
  const official = await repo.officialSeasonIds(battleSeasons)
  // 지워진 전투를 다른 시즌으로 다시 올리는 경우: 원래 시즌까지 지워졌는지(시즌을 지우며 함께 지워짐) 보려고 그 시즌 행도 읽는다 (드묾)
  const oldParents = new Set<string>()
  for (const { c } of parsed) {
    if (c.kind !== 'battle' || !c.dto) continue
    const row = rows.get(recordKey('battle', c.id))
    if (row?.deleted && row.parent && row.parent !== (c.dto as { seasonId: string }).seasonId && !rows.has(recordKey('season', row.parent))) oldParents.add(row.parent)
  }
  if (oldParents.size) for (const [rk, r] of await repo.getRows(userId, [...oldParents].map((id) => ({ kind: 'season' as const, id })))) rows.set(rk, r)
  const writes = new Map<string, RowWrite>()
  /** 이번 요청에서 쓴 것까지 반영한 현재 상태 */
  const current = (kind: SyncKind, id: string): StoredRow | Omit<StoredRow, 'seq'> | null => {
    const k = recordKey(kind, id)
    return writes.get(k)?.next ?? rows.get(k) ?? null
  }
  /** 쓸 행을 모은다. 한 요청에서 같은 키를 두 번 바꿔도 DB 기준으로는 한 번(버전 +1)만 쓴다. 새 버전을 돌려준다 */
  const stage = (next: Omit<StoredRow, 'seq' | 'version'>): number => {
    const k = recordKey(next.kind, next.id)
    const staged = writes.get(k)
    const dbPrev = staged ? staged.prev : (rows.get(k) ?? null)
    const before = staged ? staged.next : dbPrev
    const full = { ...next, version: (dbPrev?.version ?? 0) + 1 }
    writes.set(k, { prev: dbPrev, next: full })
    const d = usageDelta(before, full)
    usage.battles += d.battles
    usage.seasons += d.seasons
    usage.aliases += d.aliases
    usage.bytes += d.bytes
    usage.rows += d.rows
    return full.version
  }
  const pending = new Map<string, { index: number; c: ParsedChange; version: number }>()

  for (const { index, c } of parsed) {
    const k = recordKey(c.kind, c.id)
    const cur = current(c.kind, c.id) as StoredRow | null
    const curVersion = cur?.version ?? 0
    const res = (status: PushResult['status'], extra: Partial<PushResult> = {}) => {
      results[index] = { kind: c.kind, id: c.id, status, ...extra }
    }
    if (c.op === 'delete') {
      if (!cur || cur.deleted) {
        res('ok', { version: curVersion })
        continue
      }
      if (curVersion !== c.baseVersion) {
        res('conflict', { version: curVersion })
        continue
      }
      pending.set(k, { index, c, version: stage({ kind: c.kind, id: c.id, deleted: true, data: null, parent: cur.parent }) })
      if (c.kind === 'season') {
        // 그 시즌의 전투도 함께 삭제 (이번 요청에서 그 시즌으로 올린 전투 포함)
        for (const b of await repo.liveBattlesIn(userId, [c.id])) if (!rows.has(recordKey('battle', b.id))) rows.set(recordKey('battle', b.id), b)
        const candidates = new Set<string>()
        for (const [rk, r] of rows) if (r.kind === 'battle') candidates.add(rk)
        for (const [wk, w] of writes) if (w.next.kind === 'battle') candidates.add(wk)
        // 저장소마다 읽는 순서가 달라도 순번이 같게 ID 순으로
        for (const bk of [...candidates].sort()) {
          // 지금 상태(이번 요청에서 바꾼 것 포함) 기준으로 그 시즌에 남아 있는 전투만
          const live = writes.get(bk)?.next ?? rows.get(bk)
          if (!live || live.deleted || live.parent !== c.id) continue
          stage({ kind: 'battle', id: live.id, deleted: true, data: null, parent: live.parent })
        }
      }
      continue
    }
    // upsert. 삭제된 전투·시즌(무작위 ID)은 되살리지 않는다. 별칭·설정(학생 키 등 고정 ID)은 삭제를 본 뒤 다시 만들 수 있다.
    // 예외: 다른 기기가 시즌을 지우며 함께 지운 전투를, 이 기기는 그 전에 다른 시즌으로 옮겼다 (삭제를 본 뒤, 원래 시즌도 지워졌고, 옮긴 곳은 다른 시즌)
    const reusable = c.kind === 'alias' || c.kind === 'settings'
    const movedAway =
      c.kind === 'battle' &&
      !!cur?.deleted &&
      curVersion === c.baseVersion &&
      !!cur.parent &&
      cur.parent !== (c.dto as { seasonId: string }).seasonId &&
      !!current('season', cur.parent)?.deleted
    if (cur?.deleted && !(reusable && curVersion === c.baseVersion) && !movedAway) {
      res(reusable ? 'conflict' : 'gone', { version: curVersion })
      continue
    }
    if (cur && cur.data === c.data) {
      // 이미 같은 내용 (응답을 못 받고 다시 보낸 경우 등)
      res('ok', { version: curVersion })
      continue
    }
    if (curVersion !== c.baseVersion) {
      res('conflict', { version: curVersion })
      continue
    }
    let parent: string | null = null
    if (c.kind === 'battle') {
      parent = (c.dto as { seasonId: string }).seasonId
      const season = current('season', parent)
      if (!official.has(parent) && (!season || season.deleted)) {
        res('invalid', { error: '시즌이 없어요' })
        continue
      }
    }
    const next = { kind: c.kind, id: c.id, version: curVersion + 1, deleted: false, data: c.data, parent }
    if (overLimit(usage, usageDelta(cur, next), c.kind)) {
      res('limit', { error: '서버 저장 한도를 넘었어요' })
      continue
    }
    pending.set(k, { index, c, version: stage({ kind: c.kind, id: c.id, deleted: false, data: c.data, parent }) })
  }

  let committed = new Map<string, StoredRow>()
  if (writes.size) {
    try {
      committed = await repo.commit(userId, [...writes.values()])
    } catch (e) {
      if (!(e instanceof DailyBudgetError)) throw e
      for (const [, { index, c }] of pending) results[index] = { kind: c.kind, id: c.id, status: 'limit', error: e.message }
      return results
    }
  }
  for (const [k, { index, c, version }] of pending) {
    const row = committed.get(k)
    const applied = row && row.version === version && (c.op === 'delete' ? row.deleted : row.data === c.data)
    results[index] = applied
      ? { kind: c.kind, id: c.id, status: 'ok', version }
      : { kind: c.kind, id: c.id, status: row?.deleted ? 'gone' : 'conflict', version: row?.version ?? 0 }
  }
  return results
}

export function toRemote(row: StoredRow): RemoteRecord {
  return { kind: row.kind, id: row.id, version: row.version, seq: row.seq, deleted: row.deleted, data: row.data === null ? null : (JSON.parse(row.data) as SyncDto) }
}

export async function handlePull(repo: SyncRepo, userId: string, since: unknown, upto: unknown, limit: number = SYNC_LIMITS.pullPage): Promise<PullResponse> {
  const s = Number(since)
  const u = upto === null || upto === undefined || upto === '' ? null : Number(upto)
  if (!Number.isSafeInteger(s) || s < 0 || (u !== null && (!Number.isSafeInteger(u) || u < s))) throw new Error('잘못된 받기 범위예요.')
  const n = Math.min(Math.max(1, limit), SYNC_LIMITS.pullPage)
  const { rows, upto: end } = await repo.pull(userId, s, u, n + 1)
  return { changes: rows.slice(0, n).map(toRemote), upto: end, more: rows.length > n }
}

/** 내 데이터 내려받기: 삭제되지 않은 레코드 전부 */
export async function exportUserData(repo: SyncRepo, userId: string): Promise<RemoteRecord[]> {
  const out: RemoteRecord[] = []
  let since = 0
  let upto: number | null = null
  for (;;) {
    const page: PullResponse = await handlePull(repo, userId, since, upto)
    out.push(...page.changes.filter((c) => !c.deleted))
    upto = page.upto
    if (!page.more || !page.changes.length) break
    since = page.changes[page.changes.length - 1].seq
  }
  return out
}
