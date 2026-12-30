// 하루(UTC) 쓰기 예산 (migrations/0012_vault.sql, 0013_write_budgets.sql). 쓰는 배치에 함께 넣어, 넘으면 트리거가 그 트랜잭션 전체를 취소한다.
// - 사용자마다: Discord ID의 키 해시(users.discord_id)로 센다 — 계정을 지웠다 다시 만들어도 그날 쓴 양이 남는다.
//   기본 동기화·공유 동의는 sync_budget(3000), 금고·기기는 vault_budget(6000)
// - 사이트 전체: global_budget이 위 쓰기를 모두 합쳐 write_caps의 상한까지 (D1 무료 한도에 닿기 전에 멈춘다)
// 지우기는 세지 않는다: 지울 수 있는 행은 이미 예산을 쓰고 넣은 행이다

import type { D1Like, D1Statement } from './d1Repo'
import { utcDay } from '../src/core/sync/server'

export type BudgetTable = 'sync_budget' | 'vault_budget'

/** 사용자 예산과 사이트 전체 예산에서 n만큼 뺀다 (배치에 펼쳐 넣는다) */
export function charge(db: D1Like, table: BudgetTable, userId: string, n: number, now = Date.now()): D1Statement[] {
  const day = utcDay(now)
  return [
    db
      .prepare(
        `INSERT INTO ${table} (key, day, writes) VALUES ((SELECT discord_id FROM users WHERE id = ?1), ?2, ?3)
         ON CONFLICT (key) DO UPDATE SET writes = CASE WHEN ${table}.day = excluded.day THEN ${table}.writes + excluded.writes ELSE excluded.writes END, day = excluded.day`,
      )
      .bind(userId, day, n),
    db.prepare('INSERT INTO global_budget (day, writes) VALUES (?1, ?2) ON CONFLICT (day) DO UPDATE SET writes = global_budget.writes + excluded.writes').bind(day, n),
  ]
}

/** 트리거가 취소한 까닭: 사용자 예산(user) / 사이트 전체(global) / 아님(null) */
export function budgetHit(e: unknown): 'user' | 'global' | null {
  const m = String((e as Error)?.message ?? e)
  if (m.includes('global_budget')) return 'global'
  if (m.includes('write_budget') || m.includes('vault_budget')) return 'user'
  return null
}

export const GLOBAL_BUDGET_MESSAGE = '오늘 서버가 받을 수 있는 양을 다 썼어요. 내일(UTC 자정 뒤) 다시 동기화돼요. 이 기기의 기록은 그대로 있어요.'

/** 예약 작업: 지난 날짜의 예산 줄을 지운다 (사이트 전체는 일주일 남겨 둔다) */
export async function pruneBudgets(db: D1Like, now = Date.now()): Promise<void> {
  const today = utcDay(now)
  await db.batch([
    db.prepare('DELETE FROM sync_budget WHERE day < ?1').bind(today),
    db.prepare('DELETE FROM vault_budget WHERE day < ?1').bind(today),
    db.prepare('DELETE FROM global_budget WHERE day < ?1').bind(today - 7),
  ])
}
