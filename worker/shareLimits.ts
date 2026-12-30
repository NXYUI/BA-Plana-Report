// 공유 통계 반영 상한을 사람마다 (관리 화면 "공유 상한").
// - 대상은 지금 공유 중인 사람(시즌 하나 이상 동의)만: 목록·지정·다시 확인 모두. 공유를 모두 끈 사람은 보이지 않는다
// - 목록에는 이름·Discord ID 없이 가명 코드(서버 사용자 번호에서 만든 값), 공유 시즌 수, 전술분석가 여부, 지정값만 둔다
// - 지정 우선순위와 값의 뜻은 migrations/0008_share_limits.sql, 집계 적용은 worker/stats.ts REBUILD_SQL

import type { D1Like } from './d1Repo'
import { personCode } from './ids'
import type { ShareLimitPerson, ShareLimitsReport, ShareRecordRow, ShareRecordsPage } from '../src/core/sync/model'
import { STATS_RULES } from './stats'

export class ShareLimitError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

/** 지정할 수 있는 가장 큰 값 (DB CHECK와 같다) */
export const SHARE_LIMIT_MAX = 100_000
interface Row {
  id: string
  analyst: number
  team_cap: number | null
  battle_cap: number | null
  updated_at: number | null
  seasons: number
  exclude_all: number | null
  exclude_after: number | null
  excluded: number
}

const PEOPLE_SQL = `SELECT u.id, coalesce(st.analyst, 0) AS analyst, l.team_cap, l.battle_cap, l.updated_at, count(c.season_id) AS seasons,
  m.exclude_all, m.exclude_after, (SELECT count(*) FROM excluded_records x WHERE x.user_id = u.id) AS excluded
FROM season_consents c
JOIN users u ON u.id = c.user_id
LEFT JOIN share_limits l ON l.user_id = u.id
LEFT JOIN share_moderation m ON m.discord_id = u.discord_id
LEFT JOIN staff st ON st.discord_id = u.discord_id`

const toPerson = (r: Row): ShareLimitPerson => ({
  id: r.id,
  code: personCode(r.id),
  analyst: r.analyst === 1,
  teamCap: r.team_cap,
  battleCap: r.battle_cap,
  updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  seasons: r.seasons,
  excludeAll: r.exclude_all === 1,
  excludeAfter: r.exclude_after === null ? null : new Date(r.exclude_after).toISOString(),
  excludedRecords: r.excluded,
})

/** 지금 공유 중인 한 사람 (아니면 null) */
export async function sharer(db: D1Like, userId: string): Promise<ShareLimitPerson | null> {
  const row = await db.prepare(`${PEOPLE_SQL} WHERE c.user_id = ? GROUP BY u.id`).bind(userId).first<Row>()
  return row ? toPerson(row) : null
}

/** 관리 화면: 기본 상한, 지금 공유 중인 사람들 */
export async function shareLimitsReport(db: D1Like): Promise<ShareLimitsReport> {
  const { results } = await db.prepare(`${PEOPLE_SQL} GROUP BY u.id ORDER BY u.id LIMIT 5000`).all<Row>()
  return {
    defaults: { teamCap: STATS_RULES.perTeamCap, battleCap: STATS_RULES.perPersonCap / 2 },
    max: SHARE_LIMIT_MAX,
    people: results.map(toPerson),
  }
}

const capOf = (v: unknown, what: string): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > SHARE_LIMIT_MAX) throw new ShareLimitError(400, `${what}은 0~${SHARE_LIMIT_MAX} 사이의 정수거나 비워 둬야 해요.`)
  return v
}

/** 한 사람의 상한 지정. 두 칸 모두 따르기(null)면 지정을 지운다 */
export async function saveShareLimit(db: D1Like, adminId: string, userId: string, body: unknown): Promise<ShareLimitPerson> {
  if (typeof body !== 'object' || body === null || !('teamCap' in body) || !('battleCap' in body)) throw new ShareLimitError(400, '형식이 틀렸어요.')
  const b = body as { teamCap: unknown; battleCap: unknown }
  const teamCap = capOf(b.teamCap, '같은 조합 판수')
  const battleCap = capOf(b.battleCap, '시즌 전체 전투 수')
  if (teamCap === null && battleCap === null) {
    await db.prepare('DELETE FROM share_limits WHERE user_id = ?').bind(userId).run()
  } else {
    // 공유 중일 때만 쓴다 (확인과 쓰기 사이에 공유를 끄면 쓰지 않는다)
    await db
      .prepare(
        `INSERT INTO share_limits (user_id, team_cap, battle_cap, updated_at, updated_by)
         SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM season_consents WHERE user_id = ?1)
         ON CONFLICT (user_id) DO UPDATE SET team_cap = excluded.team_cap, battle_cap = excluded.battle_cap,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(userId, teamCap, battleCap, Date.now(), adminId)
      .run()
  }
  const after = await sharer(db, userId)
  if (!after) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  return after
}

// ── 공유 통계에서 빼기 (테러 대응). 기록은 그대로 두고 집계에서만 뺀다 ──

/** "이 시각 이후" 기준으로 받는 값의 범위 (2020년 ~ 2100년, ms) */
const AFTER_MIN = Date.UTC(2020, 0, 1)
const AFTER_MAX = Date.UTC(2100, 0, 1)
/** 기록을 골라서 빼거나 되돌릴 때 한 번에 받는 수 */
export const RECORD_PICK_MAX = 500
/** 기록 목록 한 쪽의 수 */
const RECORDS_PAGE = 100

/** 사람 단위 조치: 모두 빼기, 이 시각 이후에 올라오거나 고친 기록 빼기. 둘 다 끄면 조치를 지운다 */
export async function saveModeration(db: D1Like, adminId: string, userId: string, body: unknown): Promise<ShareLimitPerson> {
  if (typeof body !== 'object' || body === null || !('excludeAll' in body) || !('excludeAfter' in body)) throw new ShareLimitError(400, '형식이 틀렸어요.')
  const b = body as { excludeAll: unknown; excludeAfter: unknown }
  if (typeof b.excludeAll !== 'boolean') throw new ShareLimitError(400, '형식이 틀렸어요.')
  const after = b.excludeAfter
  if (after !== null && (typeof after !== 'number' || !Number.isInteger(after) || after < AFTER_MIN || after > AFTER_MAX)) {
    throw new ShareLimitError(400, '기준 시각이 이상해요.')
  }
  if (!(await sharer(db, userId))) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  if (!b.excludeAll && after === null) {
    await db.prepare('DELETE FROM share_moderation WHERE discord_id = (SELECT discord_id FROM users WHERE id = ?)').bind(userId).run()
  } else {
    // 공유 중일 때만 쓴다
    await db
      .prepare(
        `INSERT INTO share_moderation (discord_id, exclude_all, exclude_after, updated_at, updated_by)
         SELECT u.discord_id, ?2, ?3, ?4, ?5 FROM users u WHERE u.id = ?1 AND EXISTS (SELECT 1 FROM season_consents c WHERE c.user_id = u.id)
         ON CONFLICT (discord_id) DO UPDATE SET exclude_all = excluded.exclude_all, exclude_after = excluded.exclude_after,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(userId, b.excludeAll ? 1 : 0, after, Date.now(), adminId)
      .run()
  }
  const out = await sharer(db, userId)
  if (!out) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  return out
}

const idList = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || v.length > RECORD_PICK_MAX || v.some((x) => typeof x !== 'string' || !x || x.length > 64)) {
    throw new ShareLimitError(400, `${what}은 기록 ID ${RECORD_PICK_MAX}개까지예요.`)
  }
  return [...new Set(v as string[])]
}

/** 기록을 골라서 빼거나 되돌린다. 그 사람의, 지금 공유 중인 시즌의 전투만 받는다 (다른 사람의 기록 ID는 무시) */
export async function setRecordExclusions(db: D1Like, adminId: string, userId: string, body: unknown): Promise<ShareLimitPerson> {
  if (typeof body !== 'object' || body === null) throw new ShareLimitError(400, '형식이 틀렸어요.')
  const b = body as { exclude?: unknown; include?: unknown }
  const exclude = idList(b.exclude ?? [], '뺄 기록')
  const include = idList(b.include ?? [], '되돌릴 기록')
  if (!(await sharer(db, userId))) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  await db.batch([
    db
      .prepare(
        `INSERT INTO excluded_records (user_id, record_id, updated_at, updated_by)
         SELECT ?1, r.id, ?3, ?4 FROM records r
         JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
         WHERE r.user_id = ?1 AND r.kind = 'battle' AND r.id IN (SELECT value FROM json_each(?2))
         ON CONFLICT (user_id, record_id) DO NOTHING`,
      )
      .bind(userId, JSON.stringify(exclude), Date.now(), adminId),
    db.prepare('DELETE FROM excluded_records WHERE user_id = ?1 AND record_id IN (SELECT value FROM json_each(?2))').bind(userId, JSON.stringify(include)),
  ])
  const out = await sharer(db, userId)
  if (!out) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  return out
}

interface RecordRowSql {
  id: string
  seasonId: string
  seasonName: string | null
  seq: number
  writtenAt: number | null
  lrole: string
  lout: string
  lteam: string
  rrole: string
  rout: string
  rteam: string
  picked: number
}

/**
 * 관리 화면: 한 사람이 지금 공유 중인 시즌의 전투 목록 (서버가 받은 순서의 최근부터, before보다 앞의 한 쪽).
 * 편성·승패·시각만 보낸다 (딜량·파일 해시·원본은 보내지 않는다). 서버 순번 색인(records_seq)으로 그 사람의 기록만 읽는다
 */
export async function shareRecordsPage(db: D1Like, userId: string, before: number | null): Promise<ShareRecordsPage> {
  const person = await sharer(db, userId)
  if (!person) throw new ShareLimitError(404, '지금 공유 중인 사람이 아니에요.')
  const team = (side: 'left' | 'right') => `(SELECT json_group_array(json_extract(value, '$.studentKey')) FROM json_each(r.data, '$.${side}.slots'))`
  const { results } = await db
    .prepare(
      `SELECT r.id, r.parent AS seasonId, o.name AS seasonName, r.seq, r.written_at AS writtenAt,
         json_extract(r.data, '$.left.role') AS lrole, json_extract(r.data, '$.left.outcome') AS lout, ${team('left')} AS lteam,
         json_extract(r.data, '$.right.role') AS rrole, json_extract(r.data, '$.right.outcome') AS rout, ${team('right')} AS rteam,
         EXISTS (SELECT 1 FROM excluded_records x WHERE x.user_id = r.user_id AND x.record_id = r.id) AS picked
       FROM records r
       JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
       LEFT JOIN official_seasons o ON o.id = r.parent
       WHERE r.user_id = ?1 AND r.kind = 'battle' AND r.deleted = 0 AND r.seq < ?2
       ORDER BY r.seq DESC LIMIT ?3`,
    )
    .bind(userId, before ?? Number.MAX_SAFE_INTEGER, RECORDS_PAGE)
    .all<RecordRowSql>()
  // 첫 쪽에서만 전체 수를 센다
  const total =
    before === null
      ? ((
          await db
            .prepare(
              `SELECT count(*) AS n FROM records r JOIN season_consents c ON c.user_id = r.user_id AND c.season_id = r.parent
               WHERE r.user_id = ? AND r.kind = 'battle' AND r.deleted = 0`,
            )
            .bind(userId)
            .first<{ n: number }>()
        )?.n ?? 0)
      : null
  const after = person.excludeAfter ? Date.parse(person.excludeAfter) : null
  const side = (role: string, outcome: string, keys: string) => ({
    role: role === 'defense' ? ('defense' as const) : ('attack' as const),
    outcome: outcome === 'win' ? ('win' as const) : ('lose' as const),
    team: (JSON.parse(keys) as Array<string | null>).slice(0, 6),
  })
  const rows: ShareRecordRow[] = results.map((r) => ({
    id: r.id,
    seasonId: r.seasonId,
    seasonName: r.seasonName,
    writtenAt: r.writtenAt === null ? null : new Date(r.writtenAt).toISOString(),
    left: side(r.lrole, r.lout, r.lteam),
    right: side(r.rrole, r.rout, r.rteam),
    picked: r.picked === 1,
    excluded: person.excludeAll ? 'all' : after !== null && r.writtenAt !== null && r.writtenAt >= after ? 'after' : r.picked === 1 ? 'record' : null,
  }))
  return { rows, next: results.length === RECORDS_PAGE ? results[results.length - 1].seq : null, total }
}
