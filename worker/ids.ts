// Discord ID는 서버 DB에도 원래 값으로 남기지 않는다 (개인정보 최우선, 2026-10-19 사용자 결정).
// - 로그인 때 Discord가 알려 준 ID를 서버 비밀키(DISCORD_ID_KEY) HMAC으로 바꿔 users.discord_id에 둔다: 'k1:' + base64url
//   키가 없으면 계산할 수 없어 관리자도 원래 ID와 맞춰 볼 수 없다(룩업 테이블을 만들 수 없다). 같은 ID면 늘 같은 값이라 사람을 알아본다
// - 'k1'은 키 판. 키는 바꾸지 않는 것이 원칙이다: 원래 ID가 없으므로 새 키로 다시 계산할 수 없고, 바꾸면 사람들이 다시 로그인할 때까지
//   계정을 찾지 못한다. 유출 등으로 꼭 바꿔야 하면 옛 키를 함께 두고 로그인 때 옮기는 길을 먼저 만든다 (docs/deploy-web.md 7)
// - 개발 서버의 개발용 계정('dev:이름')은 Discord ID가 아니므로 그대로 둔다
// - 관리자 화면의 가명 코드는 Discord와 상관없는 서버 사용자 번호(users.id)에서 만든다 (권한 목록의 키와 맞춰 볼 수 없게)

import type { D1Like } from './d1Repo'

export const KEY_VERSION = 'k1:'
const SNOWFLAKE = /^\d{5,25}$/
const DISCORD_EPOCH = 1_420_070_400_000
const DAY_MS = 86_400_000

export const isRawDiscordId = (v: string) => SNOWFLAKE.test(v)
export const isDevId = (v: string) => v.startsWith('dev:')
/** 저장된 키 모양 (조치·권한 수정에 쓰는 참조값) */
export const isDiscordKey = (v: string) => /^k1:[A-Za-z0-9_-]{43}$/.test(v) || (isDevId(v) && v.length <= 64)

const keyCache = new Map<string, CryptoKey>()
async function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keyCache.get(secret)
  if (!k) {
    k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    keyCache.set(secret, k)
  }
  return k
}
const b64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/** 원래 Discord ID → 저장하는 키. 개발용 계정은 그대로. 비밀키가 없으면 null (그때는 로그인을 받지 않는다) */
export async function discordKey(secret: string | undefined, raw: string): Promise<string | null> {
  if (isDevId(raw)) return raw
  if (!secret || secret.length < 32 || !isRawDiscordId(raw)) return null
  return KEY_VERSION + b64url(await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(raw)))
}

/** Discord 계정을 만든 날 (UTC 0시, ms). ID(snowflake)에 들어 있는 시각을 날짜까지만 남긴다 */
export function createdDay(raw: string): number | null {
  if (!isRawDiscordId(raw)) return null
  const ms = Number(BigInt(raw) >> 22n) + DISCORD_EPOCH
  return Math.floor(ms / DAY_MS) * DAY_MS
}

/** 관리자 화면의 가명 코드: 서버 사용자 번호(무작위 UUID)의 앞 10자(40비트, 5천 명이어도 겹칠 확률 0.001%쯤).
 *  Discord와 상관이 없어 권한 목록과 맞춰 볼 수 없다 */
export const personCode = (userId: string) => userId.replace(/-/g, '').slice(0, 10)
/** 권한 목록의 코드: 저장된 키에서 만든다 (공유 화면의 코드와 다른 값) */
export const staffCode = (key: string) => (key.startsWith(KEY_VERSION) ? key.slice(KEY_VERSION.length, KEY_VERSION.length + 8) : key.slice(0, 12))

/** 떼어 낸 옛 계정의 표시 ('dup:키:사용자 번호'). 로그인 세션으로 쓰지 못한다 (worker/auth.ts) */
export const isDetached = (discordId: string) => discordId.startsWith('dup:')

/**
 * 계정 삭제 (설정 → 계정 삭제). 기록·세션은 외래 키로 함께 지워지고, 공유 동의는 먼저 지워 그 시즌 통계를 다시 계산하게 한다(트리거).
 * 키 해시로 옮기는 중에는 같은 사람의 원래 ID 계정이 아직 남아 있을 수 있다: 지우기 전에 남은 원래 ID를 옮겨 이 사람의 옛 계정을
 * 'dup:키:…'로 떼어 낸 뒤 함께 지운다 — 지운 뒤 옛 계정이 키로 옮겨져 되살아나지 않게.
 * 옮기기는 100개씩 3번까지(요청당 질의 수 한도). 배포 직후 예약 작업이 몇 번 돌면 원래 ID는 남지 않는다
 */
export async function deleteAccount(db: D1Like, secret: string | undefined, session: { userId: string; discordId: string }): Promise<void> {
  for (let i = 0; i < 3 && (await migrateDiscordIds(db, secret)) === 100; i++);
  const dups = `(SELECT id FROM users WHERE substr(discord_id, 1, length(?1)) = ?1)`
  const prefix = `dup:${session.discordId}:`
  await db.batch([
    db.prepare('DELETE FROM season_consents WHERE user_id = ?').bind(session.userId),
    db.prepare(`DELETE FROM season_consents WHERE user_id IN ${dups}`).bind(prefix),
    db.prepare('DELETE FROM users WHERE id = ?').bind(session.userId),
    db.prepare(`DELETE FROM users WHERE id IN ${dups}`).bind(prefix),
  ])
}

/**
 * 로그인한 Discord 계정의 사용자. 키 해시로 바꾸기 전에 원래 ID로 저장된 사용자면 같은 트랜잭션에서 그 행을 키로 옮긴다
 * (사용자 번호·기록은 그대로. 그 사람의 공유 통계 빼기 조치도 같이). 원래 ID 행과 키 행이 둘 다 있으면(있어서는 안 된다)
 * 합치지 않고 키 행을 쓴다 — 원래 ID 행은 그대로 남는다
 */
export async function upsertUser(db: D1Like, ids: { key: string; raw: string; createdDay: number | null }, name: string): Promise<string> {
  const id = crypto.randomUUID()
  const [, , upsert] = await db.batch([
    db
      .prepare(
        `UPDATE users SET discord_id = ?1, discord_created_day = coalesce(discord_created_day, ?3)
         WHERE discord_id = ?2 AND ?2 <> ?1 AND NOT EXISTS (SELECT 1 FROM users WHERE discord_id = ?1)`,
      )
      .bind(ids.key, ids.raw, ids.createdDay),
    // 조치의 Discord ID만 바뀌므로 다시 계산 표시 트리거(0009)는 걸리지 않는다
    db
      .prepare('UPDATE share_moderation SET discord_id = ?1 WHERE discord_id = ?2 AND ?2 <> ?1 AND NOT EXISTS (SELECT 1 FROM share_moderation WHERE discord_id = ?1)')
      .bind(ids.key, ids.raw),
    db
      .prepare(
        `INSERT INTO users (id, discord_id, name, created_at, discord_created_day) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (discord_id) DO UPDATE SET name = excluded.name, discord_created_day = coalesce(users.discord_created_day, excluded.discord_created_day)
         RETURNING id`,
      )
      .bind(id, ids.key, name.slice(0, 64), Date.now(), ids.createdDay),
  ])
  const row = (upsert.results as Array<{ id: string }> | undefined)?.[0]
  if (!row) throw new Error('사용자를 만들지 못했어요.')
  return row.id
}

/**
 * 예약 작업: 아직 원래 Discord ID로 남은 사용자와 공유 통계 빼기 조치를 키 해시로 옮긴다
 * (키 해시로 바꾸기 전에 가입했고 그 뒤 로그인하지 않은 사람. 조치는 계정을 지운 사람 것도 남는다).
 * 한 번에 limit개 ID를 한 번의 트랜잭션으로. 고른 원래 ID는 모두 없어지므로 다음 실행은 다음 ID로 넘어간다:
 * - 키 행이 없으면 옮긴다 (사용자 번호·기록 그대로)
 * - 키 행이 이미 있으면(배포가 바뀌는 사이 옛 코드가 원래 ID로 새 계정을 만든 경우 등) 합치지 않는다. 원래 ID 계정은
 *   'dup:키:사용자 번호'로 바꿔 로그인으로는 다시 쓰이지 않게 하고 공유를 끈다(그 사람이 계정을 지우면 함께 지운다). 조치는 더 엄한 쪽으로 키 행에 합친 뒤 지운다
 */
export async function migrateDiscordIds(db: D1Like, secret: string | undefined, limit = 100): Promise<number> {
  if (!secret || secret.length < 32) return 0
  const { results } = await db
    .prepare(
      `SELECT discord_id AS raw FROM users WHERE discord_id GLOB '[0-9]*'
       UNION SELECT discord_id FROM share_moderation WHERE discord_id GLOB '[0-9]*' LIMIT ?`,
    )
    .bind(limit)
    .all<{ raw: string }>()
  if (!results.length) return 0
  const map = []
  for (const r of results) {
    const k = await discordKey(secret, r.raw)
    if (k) map.push({ r: r.raw, k, d: createdDay(r.raw) })
  }
  const json = JSON.stringify(map)
  const m = `(SELECT json_extract(value, '$.r') AS r, json_extract(value, '$.k') AS k, json_extract(value, '$.d') AS d FROM json_each(?1)) AS m`
  const raws = `(SELECT json_extract(value, '$.r') FROM json_each(?1))`
  const done = await db.batch([
    db
      .prepare(
        `UPDATE users SET discord_id = m.k, discord_created_day = coalesce(users.discord_created_day, m.d)
         FROM ${m} WHERE users.discord_id = m.r AND NOT EXISTS (SELECT 1 FROM users u2 WHERE u2.discord_id = m.k)`,
      )
      .bind(json),
    // 남은 원래 ID 계정 = 키 행과 겹친 계정. 공유를 끄고 로그인 세션도 지운다(그 세션으로 공유를 다시 켜 키 계정의 조치를 피하지 못하게)
    db.prepare(`DELETE FROM season_consents WHERE user_id IN (SELECT id FROM users WHERE discord_id IN ${raws})`).bind(json),
    db.prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE discord_id IN ${raws})`).bind(json),
    // 원래 ID는 없애되 키는 남겨, 그 사람이 계정을 지울 때 이 계정도 함께 지운다 (worker/index.ts 계정 삭제)
    db.prepare(`UPDATE users SET discord_id = 'dup:' || m.k || ':' || users.id FROM ${m} WHERE users.discord_id = m.r RETURNING users.id`).bind(json),
    db
      .prepare(
        `UPDATE share_moderation SET discord_id = m.k
         FROM ${m} WHERE share_moderation.discord_id = m.r AND NOT EXISTS (SELECT 1 FROM share_moderation s2 WHERE s2.discord_id = m.k)`,
      )
      .bind(json),
    db
      .prepare(
        `UPDATE share_moderation SET exclude_all = max(share_moderation.exclude_all, o.exclude_all),
           exclude_after = CASE WHEN share_moderation.exclude_after IS NULL THEN o.exclude_after
                                WHEN o.exclude_after IS NULL THEN share_moderation.exclude_after
                                ELSE min(share_moderation.exclude_after, o.exclude_after) END
         FROM (SELECT m.k, x.exclude_all, x.exclude_after FROM ${m} JOIN share_moderation x ON x.discord_id = m.r) AS o
         WHERE share_moderation.discord_id = o.k`,
      )
      .bind(json),
    db.prepare(`DELETE FROM share_moderation WHERE discord_id IN ${raws}`).bind(json),
  ])
  const dups = done[3]?.results?.length ?? 0
  if (dups) console.warn(`Discord ID 키 해시 옮기기: 키 계정과 겹친 원래 ID 계정 ${dups}개를 'dup:'으로 떼어 냄`)
  return map.length
}
