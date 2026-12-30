// D1 동기화 저장소. 무료 플랜 제한(요청당 질의 50번, 질의당 값 100개)에 맞춰
// 여러 레코드를 JSON 하나로 묶어 json_each로 한 번에 읽고 쓴다. 보내기 한 번이 질의 대여섯 번으로 끝난다.

import { recordKey, type SyncKind } from '../src/core/sync/model'
import { DailyBudgetError, GlobalBudgetError, type RowWrite, type StoredRow, type SyncRepo, type UserCounters, emptyCounters } from '../src/core/sync/server'
import { budgetHit, charge } from './budget'

/** 이 저장소가 쓰는 D1 기능만 (Worker의 env.DB와, 테스트의 로컬 D1 둘 다 맞는다) */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement
  first<T>(): Promise<T | null>
  all<T>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}
export interface D1Like {
  prepare(sql: string): D1Statement
  batch(statements: D1Statement[]): Promise<Array<{ results?: unknown[]; meta?: { changes?: number } }>>
}

interface RowSql {
  kind: SyncKind
  id: string
  version: number
  seq: number
  deleted: number
  data: string | null
  parent: string | null
}

const toRow = (r: RowSql): StoredRow => ({ kind: r.kind, id: r.id, version: r.version, seq: r.seq, deleted: r.deleted === 1, data: r.data, parent: r.parent })
const COLS = 'kind, id, version, seq, deleted, data, parent'

export class D1Repo implements SyncRepo {
  constructor(private db: D1Like) {}

  async getRows(userId: string, keys: Array<{ kind: SyncKind; id: string }>): Promise<Map<string, StoredRow>> {
    const out = new Map<string, StoredRow>()
    if (!keys.length) return out
    const { results } = await this.db
      .prepare(
        `SELECT ${COLS} FROM records WHERE user_id = ?1 AND (kind, id) IN (SELECT json_extract(value, '$.kind'), json_extract(value, '$.id') FROM json_each(?2))`,
      )
      .bind(userId, JSON.stringify(keys))
      .all<RowSql>()
    for (const r of results) out.set(recordKey(r.kind, r.id), toRow(r))
    return out
  }

  async liveBattlesIn(userId: string, seasonIds: string[]): Promise<StoredRow[]> {
    if (!seasonIds.length) return []
    const { results } = await this.db
      .prepare(`SELECT ${COLS} FROM records WHERE user_id = ?1 AND kind = 'battle' AND deleted = 0 AND parent IN (SELECT value FROM json_each(?2))`)
      .bind(userId, JSON.stringify(seasonIds))
      .all<RowSql>()
    return results.map(toRow)
  }

  async officialSeasonIds(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const { results } = await this.db
      .prepare('SELECT id FROM official_seasons WHERE id IN (SELECT value FROM json_each(?1))')
      .bind(JSON.stringify(ids))
      .all<{ id: string }>()
    return new Set(results.map((r) => r.id))
  }

  async counters(userId: string): Promise<UserCounters> {
    const row = await this.db.prepare('SELECT battles, seasons, aliases, bytes, rows FROM users WHERE id = ?').bind(userId).first<UserCounters>()
    return row ?? emptyCounters()
  }

  /**
   * 순번 예약, 조건부 쓰기, 결과 읽기를 한 트랜잭션(batch)으로 한다.
   * 나눠서 하면 순번만 오른 상태를 다른 기기의 받기가 보고 커서를 넘겨 버려, 뒤늦게 쓴 변경을 영영 못 받는다.
   * 사용량은 트리거가 같은 트랜잭션에서 맞추고, 한도를 넘으면 트리거가 트랜잭션 전체를 취소한다(그때는 아무것도 반영되지 않음).
   * written_at은 이 조건부 쓰기가 받아들여질 때만 서버 시각으로 바뀐다 (관리자의 "이 시각 이후 빼기" 기준, 앱에는 보내지 않는다)
   */
  async commit(userId: string, writes: RowWrite[]): Promise<Map<string, StoredRow>> {
    if (!writes.length) return new Map()
    const n = writes.length
    const rows = writes.map((w, i) => ({
      i: i + 1,
      kind: w.next.kind,
      id: w.next.id,
      version: w.next.version,
      deleted: w.next.deleted ? 1 : 0,
      data: w.next.data,
      parent: w.next.parent,
    }))
    const payload = JSON.stringify(rows)
    const keys = JSON.stringify(writes.map((w) => ({ kind: w.next.kind, id: w.next.id })))
    try {
      const res = await this.db.batch([
        // 하루 쓰기 예산 (사용자: Discord 키 해시로, 사이트 전체) + 순번 예약
        ...charge(this.db, 'sync_budget', userId, n),
        this.db.prepare('UPDATE users SET seq = seq + ?2 WHERE id = ?1').bind(userId, n),
        // 새 행은 없을 때만, 기존 행은 버전이 (새 버전 - 1)일 때만 바뀐다 (새 버전은 항상 이전 + 1, 새 행은 1이라 겹치지 않음)
        this.db
          .prepare(
            `INSERT INTO records (user_id, ${COLS}, written_at)
             SELECT ?1, json_extract(value, '$.kind'), json_extract(value, '$.id'), json_extract(value, '$.version'),
                    (SELECT seq FROM users WHERE id = ?1) - ?3 + json_extract(value, '$.i'),
                    json_extract(value, '$.deleted'), json_extract(value, '$.data'), json_extract(value, '$.parent'), ?4
             FROM json_each(?2) WHERE true
             ON CONFLICT (user_id, kind, id) DO UPDATE SET
               version = excluded.version, seq = excluded.seq, deleted = excluded.deleted, data = excluded.data, parent = excluded.parent,
               written_at = excluded.written_at
             WHERE records.version = excluded.version - 1`,
          )
          .bind(userId, payload, n, Date.now()),
        this.db
          .prepare(
            `SELECT ${COLS} FROM records WHERE user_id = ?1 AND (kind, id) IN (SELECT json_extract(value, '$.kind'), json_extract(value, '$.id') FROM json_each(?2))`,
          )
          .bind(userId, keys),
      ])
      const out = new Map<string, StoredRow>()
      for (const r of (res[res.length - 1].results ?? []) as RowSql[]) out.set(recordKey(r.kind, r.id), toRow(r))
      return out
    } catch (e) {
      const message = String((e as Error).message)
      const hit = budgetHit(e)
      if (hit === 'global') throw new GlobalBudgetError()
      if (hit === 'user') throw new DailyBudgetError()
      // 동시 요청 때문에 한도를 넘으려 한 경우: 아무것도 반영되지 않았으므로 지금 상태를 돌려준다 (클라이언트는 다시 시도하고, 그때 한도로 안내된다)
      if (!message.includes('usage_limit')) throw e
      return this.getRows(userId, writes.map((w) => ({ kind: w.next.kind, id: w.next.id })))
    }
  }

  async pull(userId: string, since: number, upto: number | null, limit: number): Promise<{ rows: StoredRow[]; upto: number }> {
    let end = upto
    if (end === null) {
      const u = await this.db.prepare('SELECT seq FROM users WHERE id = ?').bind(userId).first<{ seq: number }>()
      end = u?.seq ?? 0
    }
    const { results } = await this.db
      .prepare(`SELECT ${COLS} FROM records WHERE user_id = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq LIMIT ?4`)
      .bind(userId, since, end, limit)
      .all<RowSql>()
    return { rows: results.map(toRow), upto: end }
  }
}
