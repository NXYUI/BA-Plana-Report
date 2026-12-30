// 권한 목록 (관리 화면 "권한"). Discord ID의 키 해시마다 관리자·전술분석가 여부 (원래 ID는 저장하지 않는다, worker/ids.ts).
// 주인은 설정에 고정되어 여기 없어도 언제나 관리자다. 목록에는 이름·ID 대신 키에서 만든 코드와 운영진이 적은 메모만 보인다
// - 관리자 여부를 바꾸는 것(넣기·빼기)은 주인만. 관리자는 전술분석가와 메모만 바꾼다
// - 주인의 관리자 여부는 바꿀 수 없다 (설정에서만)
// - 둘 다 아니면 행을 지운다. 바뀌면 트리거가 그 사람이 공유 중인 시즌을 다시 계산 대상으로 (migrations/0010_staff.sql)
// - 받아들인 위험(2026-10-19 사용자 결정): 관리자가 어떤 Discord ID를 전술분석가로 넣어 보면 공유 화면에서 전술분석가가 된 코드를 보고
//   그 ID와 코드를 맞춰 볼 수 있다. 관리자는 주인이 고른 사람이고, 상대 Discord ID를 알아야 하며, 넣은 기록이 이 목록에 남아 그대로 둔다

import type { D1Like } from './d1Repo'
import type { StaffEntry, StaffReport } from '../src/core/sync/model'
import { staffCode } from './ids'

export class StaffError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Powers {
  owner: boolean
  admin: boolean
  analyst: boolean
}

const MEMO_MAX = 60
/** 저장 값(키 해시) 길이 (DB CHECK와 같다) */
const okKey = (key: string) => key.length >= 5 && key.length <= 64

/** 이 사람(Discord ID 키 해시)의 권한. owners도 키 해시. devRules(개발 서버)면 개발용 계정 이름 owner·admin으로 주인·관리자를 준다 */
export async function powersOf(db: D1Like, discordId: string, opts: { owners: string[]; devRules: boolean }): Promise<Powers> {
  const dev = opts.devRules && discordId.startsWith('dev:')
  const owner = opts.owners.includes(discordId) || (dev && discordId.startsWith('dev:owner'))
  const row = await db.prepare('SELECT admin, analyst FROM staff WHERE discord_id = ?').bind(discordId).first<{ admin: number; analyst: number }>()
  return { owner, admin: owner || row?.admin === 1 || (dev && discordId.startsWith('dev:admin')), analyst: row?.analyst === 1 }
}

interface Row {
  discord_id: string
  admin: number
  analyst: number
  memo: string | null
  updated_at: number | null
}

/** 관리 화면: 주인(설정)과 목록의 사람들. 이름·ID 없이 코드와 메모만 (ref는 고치고 뺄 때 쓰는 키, 되돌릴 수 없다) */
export async function staffReport(db: D1Like, owners: string[], me: Powers): Promise<StaffReport> {
  const { results } = await db
    .prepare(
      `SELECT s.discord_id, s.admin, s.analyst, s.memo, s.updated_at FROM staff s
       UNION ALL
       SELECT o.value, 1, 0, NULL, NULL FROM json_each(?1) o WHERE o.value NOT IN (SELECT discord_id FROM staff)
       ORDER BY 1`,
    )
    .bind(JSON.stringify(owners))
    .all<Row>()
  const people: StaffEntry[] = results.map((r) => ({
    ref: r.discord_id,
    code: staffCode(r.discord_id),
    memo: r.memo,
    owner: owners.includes(r.discord_id),
    admin: r.admin === 1 || owners.includes(r.discord_id),
    analyst: r.analyst === 1,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  }))
  return { canManageAdmins: me.owner, people }
}

/** 목록에 둘 수 있는 가장 많은 사람 (관리자가 끝없이 늘려 화면을 막지 못하게, 주인 설정은 따로) */
export const STAFF_MAX = 300

interface Entry {
  admin: boolean
  analyst: boolean
  memo: string | null
}
function entryOf(body: unknown): Entry {
  if (typeof body !== 'object' || body === null) throw new StaffError(400, '형식이 틀렸어요.')
  const b = body as { admin?: unknown; analyst?: unknown; memo?: unknown }
  if (typeof b.admin !== 'boolean' || typeof b.analyst !== 'boolean') throw new StaffError(400, '형식이 틀렸어요.')
  if (b.memo !== undefined && b.memo !== null && typeof b.memo !== 'string') throw new StaffError(400, '형식이 틀렸어요.')
  return { admin: b.admin, analyst: b.analyst, memo: typeof b.memo === 'string' && b.memo.trim() ? b.memo.trim().slice(0, MEMO_MAX) : null }
}
const returned = (r: { results?: unknown[] } | undefined) => (r?.results?.length ?? 0) > 0
const FULL = `권한 목록은 ${STAFF_MAX}명까지예요. 쓰지 않는 사람을 먼저 빼 주세요.`

/** 이미 목록에 있는가 */
export async function staffExists(db: D1Like, discordKey: string): Promise<boolean> {
  return !!(await db.prepare('SELECT 1 AS ok FROM staff WHERE discord_id = ?').bind(discordKey).first())
}

/**
 * 새 사람을 넣는다 (관리 화면 "사람 추가", body: { admin, analyst, memo }). 넣기만 하는 한 문장이라, 같은 사람을 두 요청이 함께 넣어도
 * 하나만 들어가고 다른 하나는 409 (먼저 넣은 권한을 덮어쓰지 않는다). 목록이 가득 찼어도 409. 관리자로 넣는 것은 주인만
 */
export async function addStaff(db: D1Like, actor: { userId: string; owner: boolean }, owners: string[], key: string, body: unknown): Promise<StaffReport> {
  if (!okKey(key)) throw new StaffError(400, '대상이 이상해요.')
  const e = entryOf(body)
  if (owners.includes(key)) throw new StaffError(409, '이미 목록에 있어요. 목록에서 고쳐 주세요.')
  if (e.admin && !actor.owner) throw new StaffError(403, '관리자를 넣고 빼는 것은 주인만 할 수 있어요.')
  if (!e.admin && !e.analyst) throw new StaffError(400, '관리자나 전술분석가 중 하나는 골라 주세요.')
  const [r] = await db.batch([
    db
      .prepare(
        `INSERT INTO staff (discord_id, admin, analyst, memo, updated_at, updated_by)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT count(*) FROM staff) < ?7
         ON CONFLICT (discord_id) DO NOTHING RETURNING discord_id`,
      )
      .bind(key, e.admin ? 1 : 0, e.analyst ? 1 : 0, e.memo, Date.now(), actor.userId, STAFF_MAX),
  ])
  if (!returned(r)) throw new StaffError(409, (await staffExists(db, key)) ? '이미 목록에 있어요. 목록에서 고쳐 주세요.' : FULL)
  return staffReport(db, owners, { owner: actor.owner, admin: true, analyst: false })
}

/**
 * 목록에 있는 사람(ref = 키 해시)의 권한·메모를 고친다 (body: { admin, analyst, memo }). 고치기만 하는 문장이라 그사이 빠진 사람을
 * 되살리지 않는다(404). 주인이 아니면 관리자 여부를 바꿀 수 없고, 관리자 칸을 쓰지도 않는다 — 읽고 쓰는 사이에 주인이 관리자를 빼도
 * 되살리지 않게. 둘 다 아니면 목록에서 뺀다. 주인(설정)은 행이 없어도 고칠 수 있다(전술분석가·메모만)
 */
export async function saveStaff(db: D1Like, actor: { userId: string; owner: boolean }, owners: string[], ref: string, body: unknown): Promise<StaffReport> {
  if (!okKey(ref)) throw new StaffError(400, '대상이 이상해요.')
  const e = entryOf(body)
  const now = Date.now()
  const report = () => staffReport(db, owners, { owner: actor.owner, admin: true, analyst: false })
  if (owners.includes(ref)) {
    // 주인의 관리자 여부는 설정이 정한다 (행에는 관리자로 두지 않는다)
    if (!e.admin) throw new StaffError(403, '주인은 설정에서만 바꿀 수 있어요.')
    if (!e.analyst) await db.prepare('DELETE FROM staff WHERE discord_id = ?').bind(ref).run()
    else {
      await db
        .prepare(
          `INSERT INTO staff (discord_id, admin, analyst, memo, updated_at, updated_by) VALUES (?1, 0, 1, ?2, ?3, ?4)
           ON CONFLICT (discord_id) DO UPDATE SET analyst = 1, memo = excluded.memo, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .bind(ref, e.memo, now, actor.userId)
        .run()
    }
    return report()
  }
  const missing = () => new StaffError(404, '목록에 없는 사람이에요. 새로고침해 주세요.')
  if (actor.owner) {
    const [r] = await db.batch([
      !e.admin && !e.analyst
        ? db.prepare('DELETE FROM staff WHERE discord_id = ? RETURNING discord_id').bind(ref)
        : db
            .prepare('UPDATE staff SET admin = ?2, analyst = ?3, memo = ?4, updated_at = ?5, updated_by = ?6 WHERE discord_id = ?1 RETURNING discord_id')
            .bind(ref, e.admin ? 1 : 0, e.analyst ? 1 : 0, e.memo, now, actor.userId),
    ])
    if (!returned(r)) throw missing()
    return report()
  }
  // 관리자 여부를 바꾸려 하면 알려 준다 (쓰기는 아래 문장들이 관리자 칸을 건드리지 않는 것으로 막는다)
  const cur = await db.prepare('SELECT admin FROM staff WHERE discord_id = ?').bind(ref).first<{ admin: number }>()
  if (!cur) throw missing()
  if (e.admin !== (cur.admin === 1)) throw new StaffError(403, '관리자를 넣고 빼는 것은 주인만 할 수 있어요.')
  const [r] = await db.batch([
    db.prepare('UPDATE staff SET analyst = ?2, memo = ?3, updated_at = ?4, updated_by = ?5 WHERE discord_id = ?1 RETURNING discord_id').bind(ref, e.analyst ? 1 : 0, e.memo, now, actor.userId),
    db.prepare('DELETE FROM staff WHERE discord_id = ? AND admin = 0 AND analyst = 0').bind(ref),
  ])
  if (!returned(r)) throw missing()
  return report()
}

/** 목록에서 뺀다. 관리자를 빼는 것은 주인만, 주인은 뺄 수 없다 (주인 행에는 전술분석가·메모만 있다) */
export async function removeStaff(db: D1Like, actor: { userId: string; owner: boolean }, owners: string[], discordId: string): Promise<StaffReport> {
  if (!okKey(discordId)) throw new StaffError(400, '대상이 이상해요.')
  if (owners.includes(discordId) && !actor.owner) throw new StaffError(403, '주인은 설정에서만 바꿀 수 있어요.')
  if (actor.owner) {
    await db.prepare('DELETE FROM staff WHERE discord_id = ?').bind(discordId).run()
  } else {
    // 관리자가 아닌 행만 지운다 (조건을 지우는 문장에 넣어, 그사이 관리자가 된 행은 지우지 않는다)
    await db.prepare('DELETE FROM staff WHERE discord_id = ? AND admin = 0').bind(discordId).run()
    const left = await db.prepare('SELECT admin FROM staff WHERE discord_id = ?').bind(discordId).first<{ admin: number }>()
    if (left?.admin === 1) throw new StaffError(403, '관리자를 넣고 빼는 것은 주인만 할 수 있어요.')
  }
  return staffReport(db, owners, { owner: actor.owner, admin: true, analyst: false })
}
