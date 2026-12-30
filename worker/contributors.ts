// 관리자 "기여자 보기": 공유 통계에서 수상한 조합·학생을 고르면, 그 시즌에 그것을 보탠 사람과 튀는 값.
// - 지금 공유 중인 사람의 그 시즌 전투를 한 번 훑는다(사람별 records_parent 색인). 읽은 양은 공유 통계 재계산 예산에 더한다
// - 판수는 올린 기록 그대로(상한·중복 제거·관리자 빼기 전): 누가 얼마나 올렸는지를 보려는 것이라서
// - 관리자에게는 이름·Discord ID 없이 가명 코드(서버 사용자 번호에서 만든 값)만 보인다. "새 계정"은 저장해 둔 Discord 계정 생성일(날짜)로

import type { D1Like } from './d1Repo'
import type { ContributorFlag, ContributorRow, ContributorsReport } from '../src/core/sync/model'
import { spendStatsReads, statsReadsLeft, teamKeySql } from './stats'
import { personCode } from './ids'

export class ContributorsError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TEAM_KEY = /^(?:\d{1,7}|-)(?:>(?:\d{1,7}|-)){3}\|(?:\d{1,7}|-)\+(?:\d{1,7}|-)$/
const STUDENT_KEY = /^\d{1,7}$/
/** 보여 주는 사람 수 (많이 올린 순) */
const ROWS_MAX = 200
const DAY_MS = 86_400_000

interface Row {
  u: string
  games: number
  wins: number
  /** 마지막으로 올린 시각 전 한 시간 안에 올린 판수 */
  recent: number
  firstAt: number | null
  lastAt: number | null
  createdDay: number | null
  analyst: number
  excludeAll: number
  excludeAfter: number | null
  excluded: number
  custom: number
}

/** 고른 조합(team) 또는 학생(student)을 그 역할로 보탠 사람들 */
export async function contributorsReport(
  db: D1Like,
  q: { seasonId: string; role: string; team: string | null; student: string | null },
  dailyRows: number,
  now = Date.now(),
): Promise<ContributorsReport> {
  if (!UUID.test(q.seasonId) || (q.role !== 'attack' && q.role !== 'defense')) throw new ContributorsError(400, '형식이 틀렸어요.')
  if ((q.team === null) === (q.student === null)) throw new ContributorsError(400, '조합이나 학생 중 하나를 골라 주세요.')
  if (q.team !== null && !TEAM_KEY.test(q.team)) throw new ContributorsError(400, '조합 형식이 틀렸어요.')
  if (q.student !== null && !STUDENT_KEY.test(q.student)) throw new ContributorsError(400, '학생 형식이 틀렸어요.')
  if ((await statsReadsLeft(db, dailyRows, now)) <= 0) throw new ContributorsError(429, '오늘 공유 통계 읽기 예산을 다 써서, 내일(UTC 0시 뒤) 다시 볼 수 있어요.')

  const side = (s: 'left' | 'right') =>
    q.team !== null
      ? `SELECT u, w, json_extract(d, '$.${s}.role') AS role, json_extract(d, '$.${s}.outcome') = 'win' AS win FROM b WHERE ${teamKeySql(s)} = ?3`
      : `SELECT u, w, json_extract(d, '$.${s}.role') AS role, json_extract(d, '$.${s}.outcome') = 'win' AS win FROM b
         WHERE EXISTS (SELECT 1 FROM json_each(d, '$.${s}.slots') WHERE json_extract(value, '$.studentKey') = ?3)`
  const res = await db
    .prepare(
      `WITH
       b AS (
         SELECT r.user_id AS u, r.data AS d, r.written_at AS w
         FROM season_consents c JOIN records r ON r.user_id = c.user_id AND r.parent = c.season_id
         WHERE c.season_id = ?1 AND r.kind = 'battle' AND r.deleted = 0
       ),
       sides AS MATERIALIZED (SELECT * FROM (${side('left')} UNION ALL ${side('right')}) WHERE role = ?2),
       hit AS (SELECT u, count(*) AS games, sum(win) AS wins, min(w) AS firstAt, max(w) AS lastAt FROM sides GROUP BY u),
       -- 몰아서 올렸는가: 그 사람이 마지막으로 올린 시각 전 한 시간 동안의 판수 (예전에 천천히 올린 기록이 있어도 갑자기 쏟아낸 것을 잡는다)
       recent AS (SELECT s.u, count(*) AS n FROM sides s JOIN hit h ON h.u = s.u WHERE s.w >= h.lastAt - 3600000 GROUP BY s.u)
       SELECT h.u, h.games, h.wins, h.firstAt, h.lastAt, coalesce(rc.n, 0) AS recent, us.discord_created_day AS createdDay, coalesce(st.analyst, 0) AS analyst,
         coalesce(m.exclude_all, 0) AS excludeAll, m.exclude_after AS excludeAfter,
         (SELECT count(*) FROM excluded_records x WHERE x.user_id = h.u) AS excluded, l.user_id IS NOT NULL AS custom
       FROM hit h JOIN users us ON us.id = h.u
       LEFT JOIN recent rc ON rc.u = h.u
       LEFT JOIN staff st ON st.discord_id = us.discord_id
       LEFT JOIN share_moderation m ON m.discord_id = us.discord_id
       LEFT JOIN share_limits l ON l.user_id = h.u
       ORDER BY h.games DESC, h.u LIMIT ?4`,
    )
    .bind(q.seasonId, q.role, q.team ?? q.student, ROWS_MAX)
    .all<Row>()
  await spendStatsReads(db, (res as { meta?: { rows_read?: number } }).meta?.rows_read, now)

  const rows = res.results
  const total = rows.reduce((n, r) => n + r.games, 0)
  // 승률 비교 기준: 5판 이상 올린 사람들 승률의 가운데 값 (한 사람이 많이 올려도 기준이 끌려가지 않게). 셋 이상일 때만
  const rates = rows
    .filter((r) => r.games >= 5)
    .map((r) => r.wins / r.games)
    .sort((a, b) => a - b)
  const median = rates.length >= 3 ? (rates.length % 2 ? rates[(rates.length - 1) / 2] : (rates[rates.length / 2 - 1] + rates[rates.length / 2]) / 2) : null
  const iso = (v: number | null) => (v === null ? null : new Date(v).toISOString())
  const out: ContributorRow[] = rows.map((r) => {
    const flags: ContributorFlag[] = []
    if (total >= 6 && r.games / total >= 0.5) flags.push('dominant')
    if (r.games >= 5 && median !== null && Math.abs(r.wins / r.games - median) >= 0.3) flags.push('rate')
    if (r.recent >= 10) flags.push('burst')
    if (r.createdDay !== null && now - r.createdDay < 30 * DAY_MS) flags.push('new')
    return {
      userId: r.u,
      code: personCode(r.u),
      games: r.games,
      wins: r.wins,
      share: total ? r.games / total : 0,
      firstAt: iso(r.firstAt),
      lastAt: iso(r.lastAt),
      analyst: r.analyst === 1,
      excludeAll: r.excludeAll === 1,
      excludeAfter: iso(r.excludeAfter),
      excludedRecords: r.excluded,
      custom: r.custom === 1,
      flags,
    }
  })
  return { seasonId: q.seasonId, role: q.role, team: q.team, student: q.student, total, rows: out }
}
