// 공식 시즌: 공개 목록(누구나, 로그인 없이)과 관리자 편집.
// 같은 서버(지역)에서 보관하지 않은 시즌끼리 기간이 겹치지 않게 한다 (가져오기 기본 시즌을 날짜로 고르기 때문).
// 기간은 비워 둘 수 있고(일정이 정해지기 전), 시작일·종료일이 모두 정해진 시즌끼리만 겹침을 본다 (NULL 비교는 참이 되지 않는다).
// 삭제는 없고 보관만 한다: 사용자 기록이 시즌 ID를 계속 가리킨다.

import { normalizeSeasonInput, type OfficialSeason, type OfficialSeasonList } from '../src/core/sync/model'
import type { D1Like } from './d1Repo'

interface SeasonRow {
  id: string
  region: 'global' | 'jp'
  name: string
  starts_on: string | null
  ends_on: string | null
  archived: number
}

/** 같은 지역의 보관하지 않은 다른 시즌과 기간이 겹치는 행이 없을 때만 (INSERT·UPDATE 조건에 넣어 검사와 쓰기를 한 문장으로: 관리자 둘이 동시에 써도 겹치지 않게).
 * ?1 지역, ?2 제외할 ID, ?3 시작일, ?4 종료일 */
const NO_OVERLAP = `NOT EXISTS (SELECT 1 FROM official_seasons o
  WHERE o.region = ?1 AND o.archived = 0 AND o.id != ?2 AND NOT (o.ends_on < ?3 OR o.starts_on > ?4))`

const toSeason = (r: SeasonRow): OfficialSeason => ({
  id: r.id,
  region: r.region,
  name: r.name,
  startsOn: r.starts_on,
  endsOn: r.ends_on,
  archived: r.archived === 1,
})

export class SeasonError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export async function listSeasons(db: D1Like): Promise<OfficialSeasonList> {
  const [rows, meta] = await db.batch([
    db.prepare('SELECT id, region, name, starts_on, ends_on, archived FROM official_seasons ORDER BY region, starts_on DESC'),
    db.prepare("SELECT value FROM app_meta WHERE key = 'seasons_version'"),
  ])
  const version = ((meta.results as Array<{ value: number }>)[0]?.value ?? 0) as number
  return { version, seasons: (rows.results as SeasonRow[]).map(toSeason) }
}

/** 같은 지역의 보관하지 않은 다른 시즌과 기간이 겹치는지 */
async function overlapping(db: D1Like, s: Omit<OfficialSeason, 'id' | 'archived'>, exceptId: string | null): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT name FROM official_seasons
       WHERE region = ?1 AND archived = 0 AND id != ?2 AND NOT (ends_on < ?3 OR starts_on > ?4) LIMIT 1`,
    )
    .bind(s.region, exceptId ?? '', s.startsOn, s.endsOn)
    .first<{ name: string }>()
  return row?.name ?? null
}

const bumpVersion = (db: D1Like) => db.prepare("UPDATE app_meta SET value = value + 1 WHERE key = 'seasons_version'")

export async function createSeason(db: D1Like, adminUserId: string, body: unknown): Promise<OfficialSeason> {
  let input: Omit<OfficialSeason, 'id' | 'archived'>
  try {
    input = normalizeSeasonInput(body)
  } catch (e) {
    throw new SeasonError((e as Error).message.replace(/^잘못된 동기화 데이터: /, '잘못된 시즌 정보: '))
  }
  const id = crypto.randomUUID()
  const now = Date.now()
  const [inserted] = await db.batch([
    db
      .prepare(
        `INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at, updated_by)
         SELECT ?5, ?1, ?6, ?3, ?4, 0, ?7, ?7, ?8 WHERE ${NO_OVERLAP}`,
      )
      .bind(input.region, '', input.startsOn, input.endsOn, id, input.name, now, adminUserId),
    bumpVersion(db),
  ])
  if (!inserted.meta?.changes) throw new SeasonError(`기간이 "${(await overlapping(db, input, null)) ?? '다른'}" 시즌과 겹쳐요.`, 409)
  return { id, archived: false, ...input }
}

/** 이름·기간·보관 여부를 고친다. 지역(서버)은 바꾸지 않는다 (그 지역 사용자의 기록이 이미 가리키고 있을 수 있다) */
export async function updateSeason(db: D1Like, adminUserId: string, id: string, body: unknown): Promise<OfficialSeason> {
  const row = await db
    .prepare('SELECT id, region, name, starts_on, ends_on, archived, updated_at FROM official_seasons WHERE id = ?')
    .bind(id)
    .first<SeasonRow & { updated_at: number }>()
  if (!row) throw new SeasonError('시즌을 찾지 못했어요.', 404)
  const cur = toSeason(row)
  const patch = (typeof body === 'object' && body !== null ? body : {}) as Partial<OfficialSeason>
  let input: Omit<OfficialSeason, 'id' | 'archived'>
  try {
    // 보낸 필드만 바꾼다. 기간은 null을 보내면 미정으로 비운다
    input = normalizeSeasonInput({
      region: cur.region,
      name: 'name' in patch ? patch.name : cur.name,
      startsOn: 'startsOn' in patch ? patch.startsOn : cur.startsOn,
      endsOn: 'endsOn' in patch ? patch.endsOn : cur.endsOn,
    })
  } catch (e) {
    throw new SeasonError((e as Error).message.replace(/^잘못된 동기화 데이터: /, '잘못된 시즌 정보: '))
  }
  const archived = typeof patch.archived === 'boolean' ? patch.archived : cur.archived
  // 읽은 뒤 다른 관리자가 고쳤으면(updated_at이 바뀜) 덮어쓰지 않는다. 보관하는 경우가 아니면 겹침 검사도 같은 문장에서
  const now = Math.max(Date.now(), row.updated_at + 1)
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE official_seasons SET name = ?5, starts_on = ?3, ends_on = ?4, archived = ?6, updated_at = ?7, updated_by = ?8,
           archived_at = CASE WHEN ?6 = 1 THEN coalesce(archived_at, ?7) ELSE NULL END
         WHERE id = ?2 AND updated_at = ?9 AND (?6 = 1 OR ${NO_OVERLAP})`,
      )
      .bind(input.region, id, input.startsOn, input.endsOn, input.name, archived ? 1 : 0, now, adminUserId, row.updated_at),
    bumpVersion(db),
  ])
  if (!updated.meta?.changes) {
    const clash = archived ? null : await overlapping(db, input, id)
    throw new SeasonError(clash ? `기간이 "${clash}" 시즌과 겹쳐요.` : '다른 관리자가 방금 이 시즌을 고쳤어요. 목록을 새로 받은 뒤 다시 해 주세요.', 409)
  }
  return { id, archived, ...input }
}
