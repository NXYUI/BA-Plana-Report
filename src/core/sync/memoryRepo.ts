// 메모리 동기화 저장소: 테스트와 로컬 확인용. D1 저장소와 같은 규칙(조건부 쓰기, 사용자별 순번, 사용량)을 지킨다.

import { recordKey, type SyncKind } from './model'
import { SYNC_LIMITS } from './model'
import { DailyBudgetError, type RowWrite, type StoredRow, type SyncRepo, type UserCounters, emptyCounters, usageDelta, utcDay } from './server'

interface UserState {
  seq: number
  usage: UserCounters
  rows: Map<string, StoredRow>
  writeDay: number
  writesToday: number
}

export class MemoryRepo implements SyncRepo {
  private users = new Map<string, UserState>()
  /** 테스트용: commit 직전에 끼어드는 다른 기기의 쓰기 등 */
  beforeCommit: ((userId: string) => Promise<void> | void) | null = null
  /** 테스트용 시계 */
  now: () => number = () => Date.now()
  /** 공식 시즌 ID (서버 공통) */
  official = new Set<string>()

  async officialSeasonIds(ids: string[]): Promise<Set<string>> {
    return new Set(ids.filter((id) => this.official.has(id)))
  }

  private user(userId: string): UserState {
    let u = this.users.get(userId)
    if (!u) {
      u = { seq: 0, usage: emptyCounters(), rows: new Map(), writeDay: 0, writesToday: 0 }
      this.users.set(userId, u)
    }
    return u
  }

  async getRows(userId: string, keys: Array<{ kind: SyncKind; id: string }>): Promise<Map<string, StoredRow>> {
    const u = this.user(userId)
    const out = new Map<string, StoredRow>()
    for (const k of keys) {
      const row = u.rows.get(recordKey(k.kind, k.id))
      if (row) out.set(recordKey(k.kind, k.id), { ...row })
    }
    return out
  }

  async liveBattlesIn(userId: string, seasonIds: string[]): Promise<StoredRow[]> {
    const set = new Set(seasonIds)
    return [...this.user(userId).rows.values()].filter((r) => r.kind === 'battle' && !r.deleted && r.parent !== null && set.has(r.parent)).map((r) => ({ ...r }))
  }

  async counters(userId: string): Promise<UserCounters> {
    return { ...this.user(userId).usage }
  }

  async commit(userId: string, writes: RowWrite[]): Promise<Map<string, StoredRow>> {
    if (this.beforeCommit) await this.beforeCommit(userId)
    const u = this.user(userId)
    // 하루 쓰기 예산 (D1에서는 트리거가 같은 검사를 한다)
    const today = utcDay(this.now())
    const used = (u.writeDay === today ? u.writesToday : 0) + writes.length
    if (used > SYNC_LIMITS.dailyWrites) throw new DailyBudgetError()
    u.writeDay = today
    u.writesToday = used
    // 한 트랜잭션처럼: 조건이 맞는 것만 순서대로 반영
    for (const w of writes) {
      const k = recordKey(w.next.kind, w.next.id)
      const cur = u.rows.get(k) ?? null
      const ok = w.prev ? cur !== null && cur.version === w.prev.version : cur === null
      if (!ok) continue
      const d = usageDelta(cur, w.next)
      u.usage.battles += d.battles
      u.usage.seasons += d.seasons
      u.usage.aliases += d.aliases
      u.usage.bytes += d.bytes
      u.usage.rows += d.rows
      u.rows.set(k, { ...w.next, seq: ++u.seq })
    }
    const out = new Map<string, StoredRow>()
    for (const w of writes) {
      const k = recordKey(w.next.kind, w.next.id)
      const row = u.rows.get(k)
      if (row) out.set(k, { ...row })
    }
    return out
  }

  async pull(userId: string, since: number, upto: number | null, limit: number): Promise<{ rows: StoredRow[]; upto: number }> {
    const u = this.user(userId)
    const end = upto ?? u.seq
    const rows = [...u.rows.values()]
      .filter((r) => r.seq > since && r.seq <= end)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, limit)
      .map((r) => ({ ...r }))
    return { rows, upto: end }
  }

  /** 테스트용: 사용자의 살아 있는 레코드 */
  live(userId: string, kind?: SyncKind): StoredRow[] {
    return [...this.user(userId).rows.values()].filter((r) => !r.deleted && (!kind || r.kind === kind))
  }

  deleteUser(userId: string): void {
    this.users.delete(userId)
  }
}
