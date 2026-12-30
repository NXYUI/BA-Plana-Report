// 공유 통계: 시즌마다 동의, 누구나 보는 공개 집계, 바뀐 시즌만 다시 계산하는 예약 작업.
// 집계는 D1 SQL 한 문장으로 한다 (Worker CPU 한도가 10ms라 JSON까지 SQL에서 만든다).
// 바뀐 시즌 표시는 migrations/0003_stats.sql·0006_stats_budget.sql의 트리거가 맡는다.
// 재집계는 시즌 전체를 다시 읽어 비싸므로(공유 전투 1건당 약 46행) 하루 읽기 예산·규모별 간격·종료 시즌 고정으로 제한한다.
// 무료 플랜은 D1 읽기가 하루 500만 행을 넘으면 그날 모든 질의(동기화·로그인)가 실패하기 때문이다.

import type { D1Like } from './d1Repo'
import { GLOBAL_BUDGET_MESSAGE, budgetHit, charge } from './budget'
import { utcDay } from '../src/core/sync/server'
import { isStatsFrozen, statsFreezeDate, type StatsBudgetReport } from '../src/core/sync/model'

/**
 * 집계 규칙. 화면에도 그대로 보여 준다.
 * 두 상한은 기본값이다: 사람마다 관리자 지정(share_limits) > 전술분석가(권한 목록 staff.analyst, 무제한) > 이 값 순으로 정한다
 */
export const STATS_RULES = {
  /** (사람, 역할, 편성)마다 반영하는 최대 판수. 넘으면 승수도 같은 비율로 줄인다 */
  perTeamCap: 40,
  /** 사람마다 시즌 전체에서 반영하는 최대 관측 수(한 전투 = 양쪽 편성 2건, 640 = 320판). 넘으면 그 사람 전체를 같은 비율로 줄인다 */
  perPersonCap: 640,
  /** 서로 다른 사람이 이만큼 이상 기록한 편성만 공개 */
  minPeople: 3,
  /** 공개하는 편성 수 (판수 많은 순) */
  maxCompositions: 500,
  /** 공개하는 학생 수 (역할마다가 아니라 전체, 판수 많은 순). 학생도 (사람, 역할, 학생)마다 perTeamCap까지 반영 */
  maxStudents: 800,
} as const

/** 재집계 비용 제한 */
export const STATS_BUDGET = {
  /** 하루(UTC) 재집계에 쓰는 D1 읽기 행 수 기본값. 무료 한도(500만)의 일부만 쓴다 (wrangler vars STATS_DAILY_READ_BUDGET로 바꾼다) */
  dailyRows: 2_000_000,
  /** 비용 추정: 공유 전투 1건당 읽는 행 수의 최솟값 (로컬 측정 약 46). 직전 실측 비율이 더 크면 그 1.1배 */
  rowsPerBattle: 50,
  /** 시즌들에 나눠 주는 몫 (나머지는 철회 반영·첫 계산 몫으로 남긴다) */
  share: 0.8,
  minIntervalMs: 10 * 60_000,
  /** 예약 작업 한 번에 다시 계산하는 시즌 수와, 그러려고 살펴보는 최대 시즌 수 */
  perRun: 3,
  maxTries: 6,
} as const

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DAY_MS = 86_400_000

/** 한쪽 편성의 키. src/shared/stats.ts compositionKey와 같다: 스트라이커 4명은 순서대로, 스페셜 2명은 정렬, 빈 칸은 '-' */
export function teamKeySql(side: 'left' | 'right'): string {
  const slot = (i: number) => `coalesce(json_extract(d, '$.${side}.slots[${i}].studentKey'), '-')`
  return `${slot(0)} || '>' || ${slot(1)} || '>' || ${slot(2)} || '>' || ${slot(3)} || '|' || min(${slot(4)}, ${slot(5)}) || '+' || max(${slot(4)}, ${slot(5)})`
}
/** 한쪽 편성에 같은 학생이 둘 이상인가 (있을 수 없는 편성) */
const duplicateSql = (side: 'left' | 'right') =>
  `(SELECT count(k) - count(DISTINCT k) FROM (SELECT json_extract(value, '$.studentKey') AS k FROM json_each(d, '$.${side}.slots')))`
/** 학생이 있는 칸의 딜량을 모두 읽었는가 (앱의 같은 전투 판정과 같은 조건) */
const fullDamageSql = (side: 'left' | 'right') =>
  `NOT EXISTS (SELECT 1 FROM json_each(d, '$.${side}.slots') WHERE json_extract(value, '$.studentKey') IS NOT NULL AND json_extract(value, '$.damage') IS NULL)`

/**
 * 시즌 하나를 다시 계산해 저장한다. 읽기와 built_gen 기록이 한 문장이라 같은 스냅샷이고,
 * 그 뒤에 바뀐 것은 트리거가 다시 표시한다. ?1 시즌, ?2 기본 편성 상한, ?3 기본 사람 상한, ?4 최소 인원, ?5 공개 편성 수, ?6 지금, ?7 공개 학생 수,
 * ?8 운영자(사이트 주인) Discord 키 JSON, ?9 개발 서버 규칙(dev:owner*도 운영자), ?10 집계 지문(statsFingerprint)
 *
 * 운영자 기록은 조건 없이 보인다 (사용자 결정 2026-10-19, "섞어서 보기"): 운영자가 아닌 사람이 최소 인원 이상 기록한 줄은 모두의 기록으로,
 * 그보다 적으면 운영자 몫만으로(ownerOnly) 보여 준다. 운영자 몫은 공개되므로 인원은 운영자를 빼고 센다 — 운영자를 넣어 세면
 * 합계에서 운영자 몫을 빼 나머지 사람의 기록을 알아낼 수 있다. 같은 까닭으로 한 번이라도 운영자였던 사람(stats_owner_history)도
 * 계속 뺀다. 운영자는 상한도 없다.
 * 같은 전투가 겹치면 운영자 기록을 남긴다 (다른 사람의 공유·철회로 운영자 몫이 바뀌지 않게). 순위·개수 제한은 공개 값으로 바꾼 뒤에 한다
 */
const REBUILD_SQL = `
UPDATE season_stats SET body = (
  WITH
  -- 이 시즌을 공유한 사람, 지금 운영자인지(o), 한 번이라도 운영자였는지(p: 인원에서 뺀다).
  -- own·lim은 여러 번 쓰므로 한 번만 계산한다 (풀어 쓰면 읽는 행이 몇 배가 된다)
  own AS MATERIALIZED (
    SELECT u, did, o, o OR EXISTS (SELECT 1 FROM stats_owner_history h WHERE h.discord_id = did) AS p
    FROM (
      SELECT c.user_id AS u, us.discord_id AS did,
        (us.discord_id IN (SELECT value FROM json_each(?8)) OR (?9 = 1 AND us.discord_id GLOB 'dev:owner*')) AS o
      FROM season_consents c JOIN users us ON us.id = c.user_id
      WHERE c.season_id = ?1
    )
  ),
  -- 관리자가 뺀 기록은 처음부터 빼고 센다 (사람 단위: 모두 / 어느 시각 이후에 올라오거나 고친 것, 기록 단위: 골라서).
  -- 조치가 없거나(NULL) 이 기능 전에 올라온 기록(written_at NULL)은 남긴다. share_moderation은 키가 하나라 행이 늘지 않는다
  b AS (
    SELECT r.user_id AS u, r.id AS id, r.data AS d, w.o AS o, w.p AS p
    FROM own w
    JOIN records r ON r.user_id = w.u AND r.parent = ?1
    LEFT JOIN share_moderation m ON m.discord_id = w.did
    WHERE r.kind = 'battle' AND r.deleted = 0
      AND coalesce(m.exclude_all, 0) = 0
      AND NOT (m.exclude_after IS NOT NULL AND r.written_at IS NOT NULL AND r.written_at >= m.exclude_after)
      AND NOT EXISTS (SELECT 1 FROM excluded_records x WHERE x.user_id = r.user_id AND x.record_id = r.id)
  ),
  -- 사람마다의 상한: 운영자(무제한) > 관리자 지정 > 전술분석가(무제한) > 기본. 0은 무제한.
  -- 사람 상한은 관측 수라 지정한 전투 수의 두 배. staff는 Discord ID가 키라 행이 늘지 않는다
  lim AS MATERIALIZED (
    SELECT w.u, w.o, w.p,
      CASE WHEN w.o THEN 0 ELSE coalesce(l.team_cap, CASE WHEN st.analyst = 1 THEN 0 ELSE ?2 END) END AS tc,
      CASE WHEN w.o THEN 0 ELSE coalesce(l.battle_cap * 2, CASE WHEN st.analyst = 1 THEN 0 ELSE ?3 END) END AS pc
    FROM own w
    LEFT JOIN share_limits l ON l.user_id = w.u
    LEFT JOIN staff st ON st.discord_id = w.did
  ),
  -- 한 편성에 같은 학생이 둘 이상인 기록은 뺀다
  valid AS (
    SELECT * FROM b WHERE ${duplicateSql('left')} = 0 AND ${duplicateSql('right')} = 0
  ),
  -- 같은 스크린샷은 한 번 (대표는 운영자 먼저, 그다음 사용자가 바꿀 수 없는 서버 ID 순)
  byFile AS (
    SELECT *, row_number() OVER (PARTITION BY json_extract(d, '$.fileHash') ORDER BY o DESC, u, id) AS n FROM valid
  ),
  -- 같은 경기를 두 사람이 각자 올린 경우(왼쪽·오른쪽이 뒤바뀜): 딜량을 모두 읽었을 때만 내용으로 한 번
  matchKey AS (
    SELECT u, id, d, o, p,
      CASE WHEN ${fullDamageSql('left')} AND ${fullDamageSql('right')}
        THEN min(json_extract(d, '$.left'), json_extract(d, '$.right')) || '#' || max(json_extract(d, '$.left'), json_extract(d, '$.right'))
        ELSE u || '/' || id END AS mk
    FROM byFile WHERE n = 1
  ),
  byMatch AS (
    SELECT u, id, d, o, p, row_number() OVER (PARTITION BY mk ORDER BY o DESC, u, id) AS n FROM matchKey
  ),
  kept AS MATERIALIZED (SELECT u, id, d, o, p FROM byMatch WHERE n = 1),
  obs AS (
    SELECT u, json_extract(d, '$.left.role') AS role, json_extract(d, '$.left.outcome') = 'win' AS win, ${teamKeySql('left')} AS team FROM kept
    UNION ALL
    SELECT u, json_extract(d, '$.right.role'), json_extract(d, '$.right.outcome') = 'win', ${teamKeySql('right')} FROM kept
  ),
  perTeamRaw AS (SELECT u, role, team, count(*) AS n, sum(win) AS w FROM obs GROUP BY u, role, team),
  perTeam AS (
    SELECT t.u, m.o, m.p, t.role, t.team, t.n, t.w, CASE WHEN m.tc = 0 THEN 1.0 ELSE min(t.n, m.tc) * 1.0 / t.n END AS k
    FROM perTeamRaw t JOIN lim m ON m.u = t.u
  ),
  perPerson AS (
    SELECT t.u, CASE WHEN m.pc = 0 THEN 1.0 ELSE min(1.0, m.pc * 1.0 / sum(t.n * t.k)) END AS f
    FROM perTeam t JOIN lim m ON m.u = t.u GROUP BY t.u, m.pc
  ),
  -- others: 운영자였던 적이 없는 사람 수(공개 기준), op·og·ow: 지금 운영자의 몫
  agg AS (
    SELECT t.role, t.team, sum(t.n * t.k * p.f) AS games, sum(t.w * t.k * p.f) AS wins, count(DISTINCT t.u) AS people,
      count(DISTINCT CASE WHEN NOT t.p THEN t.u END) AS others, count(DISTINCT CASE WHEN t.o THEN t.u END) AS op,
      sum(CASE WHEN t.o THEN t.n * t.k * p.f END) AS og, sum(CASE WHEN t.o THEN t.w * t.k * p.f END) AS ow
    FROM perTeam t JOIN perPerson p ON p.u = t.u
    GROUP BY t.role, t.team
  ),
  -- 공개 값으로 바꾼 뒤에 고른다 (숨긴 값이 순위·개수 제한에 영향을 주지 않게)
  shown AS (
    SELECT role, team,
      CASE WHEN others >= ?4 THEN games ELSE og END AS games,
      CASE WHEN others >= ?4 THEN wins ELSE ow END AS wins,
      CASE WHEN others >= ?4 THEN people ELSE op END AS people,
      others < ?4 AS owner_only
    FROM agg WHERE others >= ?4 OR op > 0
  ),
  top AS (SELECT * FROM shown ORDER BY games DESC, people DESC, role, team LIMIT ?5),
  -- 학생별: 양쪽 편성의 칸마다 한 건 (역할·승패·자리). 상한과 사람별 비율은 편성과 같게
  sobs AS (
    SELECT u, json_extract(d, '$.left.role') AS role, json_extract(d, '$.left.outcome') = 'win' AS win, CAST(s.key AS INTEGER) AS slot,
      json_extract(s.value, '$.studentKey') AS student
    FROM kept, json_each(kept.d, '$.left.slots') AS s WHERE json_extract(s.value, '$.studentKey') IS NOT NULL
    UNION ALL
    SELECT u, json_extract(d, '$.right.role'), json_extract(d, '$.right.outcome') = 'win', CAST(s.key AS INTEGER),
      json_extract(s.value, '$.studentKey')
    FROM kept, json_each(kept.d, '$.right.slots') AS s WHERE json_extract(s.value, '$.studentKey') IS NOT NULL
  ),
  perStudentRaw AS (
    SELECT u, role, student, count(*) AS n, sum(win) AS w,
      sum(slot = 0) AS s0, sum(slot = 1) AS s1, sum(slot = 2) AS s2, sum(slot = 3) AS s3, sum(slot = 4) AS s4, sum(slot = 5) AS s5
    FROM sobs GROUP BY u, role, student
  ),
  perStudent AS (
    SELECT t.*, m.o, m.p, CASE WHEN m.tc = 0 THEN 1.0 ELSE min(t.n, m.tc) * 1.0 / t.n END AS k
    FROM perStudentRaw t JOIN lim m ON m.u = t.u
  ),
  -- 편성과 같게, 운영자 몫(o…)을 함께 구한다. x는 운영자만 남기는 가중치
  sagg AS (
    SELECT t.role, t.student, count(DISTINCT t.u) AS people,
      count(DISTINCT CASE WHEN NOT t.p THEN t.u END) AS others, count(DISTINCT CASE WHEN t.o THEN t.u END) AS op,
      sum(t.n * t.k * p.f) AS games, sum(t.w * t.k * p.f) AS wins,
      sum(t.s0 * t.k * p.f) AS s0, sum(t.s1 * t.k * p.f) AS s1, sum(t.s2 * t.k * p.f) AS s2,
      sum(t.s3 * t.k * p.f) AS s3, sum(t.s4 * t.k * p.f) AS s4, sum(t.s5 * t.k * p.f) AS s5,
      sum(t.n * t.k * p.f * t.o) AS og, sum(t.w * t.k * p.f * t.o) AS ow,
      sum(t.s0 * t.k * p.f * t.o) AS os0, sum(t.s1 * t.k * p.f * t.o) AS os1, sum(t.s2 * t.k * p.f * t.o) AS os2,
      sum(t.s3 * t.k * p.f * t.o) AS os3, sum(t.s4 * t.k * p.f * t.o) AS os4, sum(t.s5 * t.k * p.f * t.o) AS os5
    FROM perStudent t JOIN perPerson p ON p.u = t.u
    GROUP BY t.role, t.student
  ),
  sshown AS (
    SELECT role, student,
      CASE WHEN others >= ?4 THEN games ELSE og END AS games,
      CASE WHEN others >= ?4 THEN wins ELSE ow END AS wins,
      CASE WHEN others >= ?4 THEN people ELSE op END AS people,
      CASE WHEN others >= ?4 THEN s0 ELSE os0 END AS s0, CASE WHEN others >= ?4 THEN s1 ELSE os1 END AS s1,
      CASE WHEN others >= ?4 THEN s2 ELSE os2 END AS s2, CASE WHEN others >= ?4 THEN s3 ELSE os3 END AS s3,
      CASE WHEN others >= ?4 THEN s4 ELSE os4 END AS s4, CASE WHEN others >= ?4 THEN s5 ELSE os5 END AS s5,
      others < ?4 AS owner_only
    FROM sagg WHERE others >= ?4 OR op > 0
  ),
  stop AS (SELECT * FROM sshown ORDER BY games DESC, people DESC, role, student LIMIT ?7),
  -- 역할별 전체 편성 수(가중치 적용): 등장률의 분모. 운영자 몫(ownerTeams)은 운영자 기록만으로 보여 주는 학생 줄의 분모
  roleTeams AS (
    SELECT t.role, sum(t.n * t.k * p.f) AS teams, sum(t.n * t.k * p.f * t.o) AS oteams
    FROM perTeam t JOIN perPerson p ON p.u = t.u GROUP BY t.role
  ),
  -- 운영자였던 적이 없는 공유자가 최소 인원보다 적으면 합계도 숨기고, 지금 운영자 기록이 있으면 운영자 몫만 보여 준다
  -- (참여자를 알면 그 사람의 활동량을 짐작할 수 있다)
  totals AS (
    SELECT count(*) AS battles, count(DISTINCT u) AS people, count(DISTINCT CASE WHEN NOT p THEN u END) AS others,
      sum(o) AS obattles, count(DISTINCT CASE WHEN o THEN u END) AS opeople
    FROM kept
  )
  SELECT json_object(
    'battles', (SELECT CASE WHEN others >= ?4 THEN battles WHEN opeople > 0 THEN obattles END FROM totals),
    'people', (SELECT CASE WHEN others >= ?4 THEN people WHEN opeople > 0 THEN opeople END FROM totals),
    'ownerOnly', json((SELECT CASE WHEN others < ?4 AND opeople > 0 THEN 'true' ELSE 'false' END FROM totals)),
    'compositions', (SELECT json_group_array(json_object(
      'role', role, 'team', team, 'games', round(games, 1), 'wins', round(wins, 1),
      -- 승률은 반올림 전 값으로 (작은 가중치에서 승수·판수를 따로 반올림하면 틀어진다)
      'rate', round(wins / games, 4), 'people', people, 'ownerOnly', json(CASE WHEN owner_only THEN 'true' ELSE 'false' END))) FROM top),
    -- 등장률 분모도 합계처럼 운영자가 아닌 공유자가 최소 인원보다 적으면 숨긴다
    'teams', json_object(
      'attack', (SELECT CASE WHEN (SELECT others FROM totals) >= ?4 THEN round(teams, 1) END FROM roleTeams WHERE role = 'attack'),
      'defense', (SELECT CASE WHEN (SELECT others FROM totals) >= ?4 THEN round(teams, 1) END FROM roleTeams WHERE role = 'defense')
    ),
    'ownerTeams', json_object(
      'attack', (SELECT CASE WHEN (SELECT opeople FROM totals) > 0 THEN round(oteams, 1) END FROM roleTeams WHERE role = 'attack'),
      'defense', (SELECT CASE WHEN (SELECT opeople FROM totals) > 0 THEN round(oteams, 1) END FROM roleTeams WHERE role = 'defense')
    ),
    'students', (SELECT json_group_array(json_object(
      'role', role, 'key', student, 'games', round(games, 1), 'wins', round(wins, 1), 'rate', round(wins / games, 4), 'people', people,
      'slots', json_array(round(s0, 1), round(s1, 1), round(s2, 1), round(s3, 1), round(s4, 1), round(s5, 1)),
      'ownerOnly', json(CASE WHEN owner_only THEN 'true' ELSE 'false' END))) FROM stop)
  )
), built_gen = dirty_gen, built_at = ?6, attempted_at = ?6, urgent = 0, stats_fp = ?10
WHERE season_id = ?1 AND (dirty_gen > built_gen OR urgent = 1)`

/** 집계 방식의 판. 바뀌면 진행 중 시즌을 다시 계산한다 (2: 운영자 기록 섞기, 2026-10-19) */
const STATS_FORMAT = 2

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('')
}
/** 집계 지문: 집계 방식과 운영자 설정. 결과마다 남겨(season_stats.stats_fp) 지금과 다르면 다시 계산한다 */
export const statsFingerprint = (owners: StatsOwners) => sha256Hex(JSON.stringify({ v: STATS_FORMAT, keys: [...owners.keys].sort(), dev: owners.dev }))

/**
 * 예약 작업 앞(과 운영자 로그인 때): 운영자 기록이 늘 공유 통계에 들어가게 한다.
 * - 보관하지 않았고 고정 전인 공식 시즌마다 운영자의 동의를 넣는다(이미 있으면 그대로). 넣으면 동의 트리거가 그 시즌을 다시 계산 대상으로 표시한다.
 *   고정된 시즌은 건드리지 않는다. 운영자에서 빠져도 넣어 둔 동의는 남는다(그 사람이 끌 수 있다)
 * - 운영자를 운영자 이력(stats_owner_history)에 남긴다: 운영자에서 빠져도 인원을 셀 때 계속 뺀다
 * - 진행 중 시즌의 결과가 지금과 다른 지문(집계 방식·운영자 설정)으로 계산됐으면 결과를 가리고 다시 계산한다(urgent).
 *   시즌마다 비교하므로 배포 직후, 주인 설정을 바꿨을 때, 보관을 푼 시즌, 배포가 바뀌는 사이 옛 버전이 계산한 결과도 잡는다
 */
export async function prepareOwnerStats(db: D1Like, owners: StatsOwners, now = Date.now()): Promise<void> {
  const { results } = await db.prepare('SELECT id, ends_on FROM official_seasons WHERE archived = 0').all<{ id: string; ends_on: string | null }>()
  const open = JSON.stringify(results.filter((s) => !isStatsFrozen({ archived: false, endsOn: s.ends_on }, now)).map((s) => s.id))
  const fp = await statsFingerprint(owners)
  // 운영자 사용자 찾기: 운영 서버는 키로(색인), 개발 서버는 dev:owner* 이름도
  const ownerUsers = owners.dev
    ? `SELECT id, discord_id FROM users WHERE discord_id IN (SELECT value FROM json_each(?2)) OR discord_id GLOB 'dev:owner*'`
    : `SELECT id, discord_id FROM users WHERE discord_id IN (SELECT value FROM json_each(?2))`
  await db.batch([
    db
      .prepare(
        `INSERT INTO stats_owner_history (discord_id, first_at)
         SELECT value, ?2 FROM json_each(?1) WHERE true
         ON CONFLICT (discord_id) DO NOTHING`,
      )
      .bind(JSON.stringify(owners.keys), now),
    db
      .prepare(
        `INSERT INTO stats_owner_history (discord_id, first_at)
         SELECT o.discord_id, ?3 FROM (${ownerUsers}) AS o WHERE true
         ON CONFLICT (discord_id) DO NOTHING`,
      )
      .bind(null, JSON.stringify(owners.keys), now),
    db
      .prepare(
        `INSERT INTO season_consents (user_id, season_id, created_at)
         SELECT o.id, s.value, ?3 FROM (${ownerUsers}) AS o, json_each(?1) AS s WHERE true
         ON CONFLICT (user_id, season_id) DO NOTHING`,
      )
      .bind(open, JSON.stringify(owners.keys), now),
    db
      .prepare(
        `UPDATE season_stats SET dirty_gen = CASE WHEN dirty_gen = built_gen THEN built_gen + 1 ELSE dirty_gen END, urgent = 1
         WHERE season_id IN (SELECT value FROM json_each(?2)) AND body IS NOT NULL AND stats_fp IS NOT ?1`,
      )
      .bind(fp, open),
  ])
}

/** 비용 추정용: 공유한 사람들의 그 시즌 전투 행 수. 재집계가 훑는 삭제 표시 행도 센다 (records_parent 색인으로 그만큼만 읽는다) */
const COUNT_SQL = `SELECT count(*) AS n FROM season_consents c
JOIN records r ON r.user_id = c.user_id AND r.parent = c.season_id
WHERE c.season_id = ?1 AND r.kind = 'battle'`

/** 예산 예약: 오늘 쓴 양 + 이번 추정이 예산 안일 때만 더한다 (한 문장이라 동시에 돌아도 넘지 않는다) */
const RESERVE_SQL = `INSERT INTO stats_budget (day, rows_read) SELECT ?1, ?2 WHERE ?2 <= ?3
ON CONFLICT (day) DO UPDATE SET rows_read = rows_read + excluded.rows_read WHERE stats_budget.rows_read + excluded.rows_read <= ?3`

type D1Meta = { rows_read?: number; changes?: number }
const SPEND_SQL = `INSERT INTO stats_budget (day, rows_read) VALUES (?1, ?2)
ON CONFLICT (day) DO UPDATE SET rows_read = rows_read + excluded.rows_read`
const metaOf = (r: unknown): D1Meta => ((r as { meta?: D1Meta } | null)?.meta ?? {})

/** 운영자(사이트 주인): Discord ID 키 해시(worker/admin.ts ownerKeys)와, 개발 서버면 dev:owner* 계정 */
export interface StatsOwners {
  keys: string[]
  dev: boolean
}
const NO_OWNERS: StatsOwners = { keys: [], dev: false }

/** 시즌 하나 다시 계산. 바뀐 게 없으면(이미 최신) 아무것도 쓰지 않는다. 읽은 행 수와 바꿨는지(D1 meta)를 돌려준다 */
export async function rebuildSeasonStats(
  db: D1Like,
  seasonId: string,
  now = Date.now(),
  owners: StatsOwners = NO_OWNERS,
): Promise<{ read: number | null; changed: boolean }> {
  const fp = await statsFingerprint(owners)
  const r = await db
    .prepare(REBUILD_SQL)
    .bind(
      seasonId,
      STATS_RULES.perTeamCap,
      STATS_RULES.perPersonCap,
      STATS_RULES.minPeople,
      STATS_RULES.maxCompositions,
      now,
      STATS_RULES.maxStudents,
      JSON.stringify(owners.keys),
      owners.dev ? 1 : 0,
      fp,
    )
    .run()
  const meta = metaOf(r)
  return { read: meta.rows_read ?? null, changed: meta.changes !== 0 }
}

interface Candidate {
  id: string
  dirty: number
  urgent: number
  empty: number
  built_at: number | null
  attempted_at: number
  last_rows: number | null
  last_battles: number | null
  hold_day: string | null
  archived: number | null
  ends_on: string | null
  archived_at: number | null
}

/** 고정된 시각: 보관한 때와 종료일 + 여유 기간 중 이른 쪽. 공식 시즌이 없어졌으면 이미 고정 */
function frozenSince(c: Candidate): number {
  if (c.archived === null) return 0
  const day = statsFreezeDate(c.ends_on)
  const byDate = day ? Date.parse(`${day}T00:00:00+09:00`) : Infinity
  return Math.min(c.archived === 1 ? (c.archived_at ?? 0) : Infinity, byDate)
}

/**
 * 예약 작업: 다시 계산할 시즌을 고르고 예산 안에서 계산한다.
 * - 고정된 시즌(보관, 종료일 + 3일 지남)은 urgent이거나, 고정 전 변화가 아직 반영되지 않았을 때(마지막 한 번)만
 * - 진행 중 시즌은 직전 비용에 비례한 간격(최소 10분)이 지나야. urgent는 간격을 기다리지 않는다
 * - 계산 전에 공유 전투 수로 비용을 추정해 오늘 예산에서 먼저 떼어 두고, 끝나면 실제 읽은 양으로 맞춘다.
 *   세는 데 읽은 양도 언제나 예산에 넣는다. 예산에 못 들면 그 시즌은 다음 UTC 날까지 미룬다(hold_day: 다시 세지도 않는다)
 * - 실패하면 떼어 둔 예산은 그대로 두고(보수적으로) 이번 실행을 멈춘다
 * 추정은 상한이 아니다(세고 나서 계산하기 전에 공유가 늘 수 있다). 예산을 무료 한도보다 넉넉히 낮게 두는 이유다
 */
const utcDayOf = (now: number) => new Date(now).toISOString().slice(0, 10)
const spentOn = async (db: D1Like, day: string) =>
  (await db.prepare('SELECT rows_read FROM stats_budget WHERE day = ?').bind(day).first<{ rows_read: number }>())?.rows_read ?? 0

/** 오늘(UTC) 공유 통계 읽기 예산이 얼마나 남았나 (관리자의 기여자 보기도 이 예산을 쓴다) */
export async function statsReadsLeft(db: D1Like, dailyRows: number = STATS_BUDGET.dailyRows, now = Date.now()): Promise<number> {
  return dailyRows - (await spentOn(db, utcDayOf(now)))
}
/** 재계산 밖에서 읽은 행 수를 오늘 예산에 더한다 (모르면 더하지 않는다) */
export async function spendStatsReads(db: D1Like, rows: number | undefined, now = Date.now()): Promise<void> {
  if (rows) await db.prepare(SPEND_SQL).bind(utcDayOf(now), rows).run()
}

/** 통계가 있는 시즌들과 각자의 일정: 고정 여부, 간격, 다음에 계산할 수 있는 시각 */
async function loadSchedule(db: D1Like, now: number, cap: number) {
  const day = utcDayOf(now)
  const { results } = await db
    .prepare(
      `SELECT s.season_id AS id, s.dirty_gen > s.built_gen AS dirty, s.urgent, s.body IS NULL AS empty, s.built_at, s.attempted_at,
         s.last_rows, s.last_battles, s.hold_day, o.archived, o.ends_on, o.archived_at
       FROM season_stats s LEFT JOIN official_seasons o ON o.id = s.season_id`,
    )
    .all<Candidate>()
  const frozen = (c: Candidate) => c.archived === null || isStatsFrozen({ archived: c.archived === 1, endsOn: c.ends_on }, now)
  // 진행 중인 시즌마다 하루에 쓸 수 있는 몫: 비용이 그 몫을 넘지 않게 간격을 늘린다
  const perSeason = (cap * STATS_BUDGET.share) / Math.max(1, results.filter((c) => !frozen(c)).length)
  const interval = (c: Candidate) => Math.max(STATS_BUDGET.minIntervalMs, (DAY_MS * (c.last_rows ?? 0)) / perSeason)
  const due = (c: Candidate) => {
    if (c.hold_day === day) return false
    if (c.urgent) return true
    if (!c.dirty) return false
    if (c.empty) return true
    if (frozen(c)) return (c.built_at ?? 0) < frozenSince(c)
    return now - (c.built_at ?? 0) >= interval(c)
  }
  return { day, results, frozen, interval, due }
}

export async function rebuildDirtyStats(
  db: D1Like,
  opts: { now?: number; dailyRows?: number; perRun?: number; owners?: StatsOwners } = {},
): Promise<{ rebuilt: string[]; skipped: string[]; failed: string[] }> {
  const now = opts.now ?? Date.now()
  const cap = opts.dailyRows ?? STATS_BUDGET.dailyRows
  const perRun = opts.perRun ?? STATS_BUDGET.perRun
  const day = utcDayOf(now)
  let spent = await spentOn(db, day)
  if (spent >= cap) return { rebuilt: [], skipped: [], failed: [] }
  const { results, due } = await loadSchedule(db, now, cap)
  const queue = results.filter(due).sort((a, b) => b.urgent - a.urgent || a.attempted_at - b.attempted_at)

  const rebuilt: string[] = []
  const skipped: string[] = []
  const failed: string[] = []
  const attempted = (id: string) => db.prepare('UPDATE season_stats SET attempted_at = ? WHERE season_id = ?').bind(now, id).run()
  // 오늘 예산에 못 든다: 다음 UTC 날까지 미룬다 (urgent면 그동안 응답이 결과를 가린다)
  const hold = (id: string) => db.prepare('UPDATE season_stats SET hold_day = ?, attempted_at = ? WHERE season_id = ?').bind(day, now, id).run()
  for (const c of queue.slice(0, STATS_BUDGET.maxTries)) {
    if (rebuilt.length >= perRun) break
    // 직전 비용만으로도 못 들면 세지도 않는다
    if (c.last_rows !== null && spent + c.last_rows > cap) {
      skipped.push(c.id)
      await hold(c.id)
      continue
    }
    const counted = await db.prepare(COUNT_SQL).bind(c.id).all<{ n: number }>()
    const battles = counted.results[0]?.n ?? 0
    const ratio = c.last_rows && c.last_battles ? c.last_rows / c.last_battles : 0
    const estimate = Math.ceil(battles * Math.max(STATS_BUDGET.rowsPerBattle, ratio * 1.1)) + 1000
    const countRows = metaOf(counted).rows_read ?? battles
    const reserved = metaOf(await db.prepare(RESERVE_SQL).bind(day, countRows + estimate, cap).run()).changes === 1
    if (!reserved) {
      // 세는 데 읽은 양은 예산에 넣는다
      await db.prepare(SPEND_SQL).bind(day, countRows).run()
      spent += countRows
      skipped.push(c.id)
      await hold(c.id)
      continue
    }
    spent += countRows + estimate
    let result: { read: number | null; changed: boolean }
    try {
      result = await rebuildSeasonStats(db, c.id, now, opts.owners)
    } catch (e) {
      console.error(`통계 계산 실패: ${c.id}: ${(e as Error).message}`)
      failed.push(c.id)
      await attempted(c.id)
      break
    }
    const after: ReturnType<D1Like['prepare']>[] = []
    // 실제로 읽은 양으로 맞춘다 (모르면 추정치를 그대로 둔다)
    if (result.read !== null) {
      after.push(db.prepare('UPDATE stats_budget SET rows_read = rows_read + ? WHERE day = ?').bind(result.read - estimate, day))
      spent += result.read - estimate
    }
    // 다른 실행이 먼저 계산해 이번에 바꾼 게 없으면 비용 기록(간격의 근거)을 덮지 않는다
    if (result.changed) {
      rebuilt.push(c.id)
      after.push(db.prepare('UPDATE season_stats SET last_rows = ?, last_battles = ? WHERE season_id = ?').bind(result.read ?? estimate, battles, c.id))
    }
    if (after.length) await db.batch(after)
  }
  if (rebuilt.length || skipped.length) {
    await db.prepare('DELETE FROM stats_budget WHERE day < ?').bind(new Date(now - 7 * DAY_MS).toISOString().slice(0, 10)).run()
  }
  return { rebuilt, skipped, failed }
}

export async function statsBudgetReport(db: D1Like, opts: { now?: number; dailyRows?: number } = {}): Promise<StatsBudgetReport> {
  const now = opts.now ?? Date.now()
  const cap = opts.dailyRows ?? STATS_BUDGET.dailyRows
  const { day, results, frozen, interval, due } = await loadSchedule(db, now, cap)
  const names = new Map(
    (await db.prepare('SELECT id, name, region FROM official_seasons').all<{ id: string; name: string; region: string }>()).results.map((s) => [s.id, s]),
  )
  const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null)
  // 사이트 전체 하루 쓰기 (worker/budget.ts): 상한에 얼마나 가까운지
  const writes = await db
    .prepare("SELECT coalesce((SELECT writes FROM global_budget WHERE day = ?1), 0) AS spent, (SELECT cap FROM write_caps WHERE name = 'global') AS cap")
    .bind(utcDay(now))
    .first<{ spent: number; cap: number | null }>()
  return {
    day,
    cap,
    spent: await spentOn(db, day),
    resetsAt: new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString(),
    writes: writes && writes.cap !== null ? { spent: writes.spent, cap: writes.cap } : null,
    seasons: results.map((c) => {
      const held = c.hold_day === day
      const state = held ? 'held' : c.urgent ? 'recomputing' : frozen(c) && !due(c) ? 'frozen' : c.dirty ? 'waiting' : 'idle'
      const nextAt = held ? null : state === 'recomputing' || due(c) ? now : state === 'waiting' ? (c.built_at ?? 0) + interval(c) : null
      return {
        id: c.id,
        name: names.get(c.id)?.name ?? null,
        region: names.get(c.id)?.region ?? null,
        state,
        battles: c.last_battles,
        lastRows: c.last_rows,
        builtAt: iso(c.built_at),
        nextAt: iso(nextAt),
        intervalMinutes: Math.round(interval(c) / 60_000),
      }
    }),
  }
}

const EMPTY_BODY = '{"battles":null,"people":null,"compositions":[],"teams":{"attack":null,"defense":null},"students":[]}'

/**
 * 공개 통계 응답 본문. 공식 시즌이 아니면 null.
 * status: none(아무도 공유하지 않음) · pending(아직 처음 계산 전, 또는 다시 계산 중) · ready. stale이면 더 새 기록이 있어 다음 집계 때 반영된다.
 * urgent(공유 끄기·공유한 전투 삭제)면 다시 계산될 때까지 결과를 가린다: 빠져야 할 기록이 남은 결과를 내보내지 않는다
 */
export async function statsResponse(db: D1Like, seasonId: string, now = Date.now()): Promise<string | null> {
  if (!UUID.test(seasonId)) return null
  const row = await db
    .prepare(
      `SELECT o.id, o.archived, o.ends_on, s.dirty_gen, s.built_gen, s.built_at, s.body, s.urgent
       FROM official_seasons o LEFT JOIN season_stats s ON s.season_id = o.id WHERE o.id = ?`,
    )
    .bind(seasonId)
    .first<{
      id: string
      archived: number
      ends_on: string | null
      dirty_gen: number | null
      built_gen: number | null
      built_at: number | null
      body: string | null
      urgent: number | null
    }>()
  if (!row) return null
  const hidden = row.urgent === 1
  const status = row.dirty_gen === null ? 'none' : row.body === null || hidden ? 'pending' : 'ready'
  const head = {
    seasonId,
    status,
    ...(hidden ? { reason: 'recomputing' } : {}),
    stale: row.dirty_gen !== null && row.built_gen !== null && row.dirty_gen > row.built_gen,
    frozen: isStatsFrozen({ archived: row.archived === 1, endsOn: row.ends_on }, now),
    builtAt: row.built_at ? new Date(row.built_at).toISOString() : null,
    rules: STATS_RULES,
  }
  // 집계 본문은 SQL이 만든 JSON 그대로 붙인다 (Worker에서 다시 읽고 쓰지 않는다)
  const body = hidden ? EMPTY_BODY : (row.body ?? EMPTY_BODY)
  return `${JSON.stringify(head).slice(0, -1)},"stats":${body}}`
}

/** 이 사용자가 공유에 동의한 시즌 */
export async function listConsents(db: D1Like, userId: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT season_id FROM season_consents WHERE user_id = ? ORDER BY created_at').bind(userId).all<{ season_id: string }>()
  return results.map((r) => r.season_id)
}

export class ConsentError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/**
 * 공유 켜기·끄기. 같은 요청을 반복해도 쓰지 않는다. 켜기는 공식 시즌이고 통계가 고정되지 않았을 때만.
 * 끄기는 언제나 된다 (하루 쓰기 예산에 세지 않는다: 끌 수 있는 것은 켜 둔 것뿐이고 켜기는 예산에 센다)
 */
export async function setConsent(db: D1Like, userId: string, body: unknown, now = Date.now(), alwaysShares = false): Promise<string[]> {
  const b = (typeof body === 'object' && body !== null ? body : {}) as { seasonId?: unknown; share?: unknown }
  if (typeof b.seasonId !== 'string' || !UUID.test(b.seasonId) || typeof b.share !== 'boolean') throw new ConsentError('형식이 틀렸어요.')
  // 운영자(사이트 주인)는 늘 공유한다 (prepareOwnerStats가 진행 중 시즌마다 동의를 넣는다)
  if (!b.share && alwaysShares) throw new ConsentError('운영자 기록은 늘 공유돼요. 끌 수 없어요.', 409)
  if (!b.share) {
    await db.prepare('DELETE FROM season_consents WHERE user_id = ? AND season_id = ?').bind(userId, b.seasonId).run()
    return listConsents(db, userId)
  }
  const season = await db
    .prepare('SELECT archived, ends_on FROM official_seasons WHERE id = ?')
    .bind(b.seasonId)
    .first<{ archived: number; ends_on: string | null }>()
  if (!season) throw new ConsentError('시즌을 찾지 못했어요.', 404)
  if (isStatsFrozen({ archived: season.archived === 1, endsOn: season.ends_on }, now)) {
    // 이미 공유 중이면 그대로 둔다 (같은 요청 반복)
    const list = await listConsents(db, userId)
    if (list.includes(b.seasonId)) return list
    throw new ConsentError('끝난 시즌이라 공유 통계가 고정됐어요. 새로 공유할 수 없어요.', 409)
  }
  // 동기화와 같은 하루 쓰기 예산에 센다 (켜고 끄기를 반복해 D1 쓰기 한도를 다 쓰지 못하게). 넘으면 트리거가 함께 취소한다
  const budget = charge(db, 'sync_budget', userId, 1, now)
  const change = db
    .prepare(
      `INSERT INTO season_consents (user_id, season_id, created_at)
       SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM official_seasons WHERE id = ?2)
       ON CONFLICT (user_id, season_id) DO NOTHING`,
    )
    .bind(userId, b.seasonId, now)
  try {
    await db.batch([...budget, change])
  } catch (e) {
    const hit = budgetHit(e)
    if (hit === 'global') throw new ConsentError(GLOBAL_BUDGET_MESSAGE, 503)
    if (hit === 'user') throw new ConsentError('오늘 바꿀 수 있는 횟수를 넘었어요. 내일 다시 해 주세요.', 429)
    throw e
  }
  const list = await listConsents(db, userId)
  if (!list.includes(b.seasonId)) throw new ConsentError('시즌을 찾지 못했어요.', 404)
  return list
}
