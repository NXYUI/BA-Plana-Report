// 로그인·세션. Discord OAuth2(identify 범위만)로 사용자 ID를 확인하고, 우리 세션 쿠키를 발급한다.
// - Discord 토큰은 사용자 확인에만 쓰고 저장하지 않는다
// - 세션 쿠키: __Host- 접두사, HttpOnly, Secure, SameSite=Lax, Path=/. DB에는 토큰의 해시만
// - 바꾸는 요청은 Origin 확인 + 세션에 묶인 CSRF 토큰(헤더)을 함께 요구한다

import { isDetached } from './ids'
import { randomToken, safeEqual, sha256, sha256Base64url } from './crypto'
import type { D1Like } from './d1Repo'

export { randomToken, safeEqual, sha256 }

export const SESSION_COOKIE = '__Host-ba_session'
export const OAUTH_COOKIE = '__Host-ba_oauth'
/** 데스크톱 앱 로그인의 nonce (웹 로그인과 같은 브라우저에서 동시에 해도 서로 덮지 않게 이름을 나눈다) */
export const APP_OAUTH_COOKIE = '__Host-ba_oauth_app'
const SESSION_DAYS = 30
const RENEW_DAYS = 7
const STATE_MINUTES = 10
const APP_CODE_MINUTES = 2

/**
 * 데스크톱 앱 로그인 (RFC 8252 루프백 + PKCE S256): 앱이 띄운 기본 브라우저에서 Discord 확인을 마치면, 브라우저 세션 대신
 * 일회용 코드를 앱이 127.0.0.1에 연 수신 주소로 돌려보내고, 앱은 그 코드와 verifier로 자기 세션을 받는다 (/api/auth/app-exchange)
 */
export interface AppLogin {
  /** 앱이 연 루프백 포트 (돌아갈 곳은 http://127.0.0.1:<port>/callback 로 고정) */
  port: number
  /** base64url(sha256(verifier)) */
  challenge: string
  /** 앱이 만든 값. 돌아갈 때 그대로 실어 앱이 자기 시도인지 확인한다 */
  state: string
}
const B64URL = /^[A-Za-z0-9_-]+$/

/** 주소·DB에서 읽은 앱 로그인 값 검사 (틀리면 null) */
export function normalizeAppLogin(v: { port?: unknown; challenge?: unknown; state?: unknown } | null | undefined): AppLogin | null {
  if (!v) return null
  const port = typeof v.port === 'number' ? v.port : Number(v.port)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null
  if (typeof v.challenge !== 'string' || v.challenge.length !== 43 || !B64URL.test(v.challenge)) return null
  if (typeof v.state !== 'string' || v.state.length < 16 || v.state.length > 100 || !B64URL.test(v.state)) return null
  return { port, challenge: v.challenge, state: v.state }
}

/** 앱으로 돌아가는 주소: 호스트·경로는 고정이고 포트만 앱 값 */
export function appReturnUrl(app: AppLogin, result: { code: string } | { error: 'cancelled' | 'error' | 'unavailable' }): string {
  const u = new URL(`http://127.0.0.1:${app.port}/callback`)
  u.searchParams.set('state', app.state)
  if ('code' in result) u.searchParams.set('code', result.code)
  else u.searchParams.set('error', result.error)
  return u.toString()
}

export interface Session {
  tokenHash: string
  userId: string
  /** Discord ID의 키 해시 (worker/ids.ts). 원래 ID는 DB에 없다. 권한 목록(staff)·빼기 조치와 맞춰 본다 */
  discordId: string
  name: string
  csrf: string
  expiresAt: number
  /** 이 세션을 묶은 기기 (worker/vault.ts registerDevice, 묶기 전이면 null) */
  deviceId: string | null
}


export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('Cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return null
}

export function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`
}
export const clearCookie = (name: string) => cookie(name, '', 0)

// ── OAuth 중간 상태 ─────────────────────────────────────
/**
 * 로그인 시작: state(주소에 실림)와 nonce(쿠키)를 만들고 해시만 저장한다. 둘이 짝이 맞아야 콜백을 받는다.
 * 앱 로그인이면 돌아갈 곳·challenge를 함께 둔다 (콜백은 검증을 통과한 이 행에서만 돌아갈 곳을 얻는다)
 */
export async function createOAuthState(db: D1Like, app: AppLogin | null = null): Promise<{ state: string; nonce: string }> {
  const state = randomToken()
  const nonce = randomToken()
  const now = Date.now()
  await db.batch([
    db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(now),
    db
      .prepare('INSERT INTO oauth_states (state_hash, nonce_hash, expires_at, app) VALUES (?, ?, ?, ?)')
      .bind(await sha256(state), await sha256(nonce), now + STATE_MINUTES * 60_000, app ? JSON.stringify(app) : null),
  ])
  return { state, nonce }
}

/**
 * 콜백: state를 한 번만 쓰고 지운다. 만료됐거나 nonce 쿠키와 짝이 안 맞으면 null.
 * 앱 로그인 행은 앱 nonce 쿠키와, 웹 행은 웹 nonce 쿠키와 맞춘다
 */
export async function consumeOAuthState(db: D1Like, state: string, webNonce: string | null, appNonce: string | null): Promise<{ app: AppLogin | null } | null> {
  if (!state || state.length > 100) return null
  const hashOf = async (n: string | null) => (n && n.length <= 100 ? sha256(n) : null)
  // nonce·만료까지 한 문장에서 확인하고 맞을 때만 지운다: 쿠키 없는 요청이 정상 시도의 state를 써 버리지 못하게.
  // 앱 행은 앱 nonce와, 웹 행은 웹 nonce와 (NULL은 어느 것과도 같지 않다)
  const row = await db
    .prepare(
      'DELETE FROM oauth_states WHERE state_hash = ? AND expires_at >= ? AND ((app IS NULL AND nonce_hash = ?) OR (app IS NOT NULL AND nonce_hash = ?)) RETURNING app',
    )
    .bind(await sha256(state), Date.now(), await hashOf(webNonce), await hashOf(appNonce))
    .first<{ app: string | null }>()
  if (!row) return null
  if (row.app === null) return { app: null }
  try {
    const app = normalizeAppLogin(JSON.parse(row.app) as AppLogin)
    return app ? { app } : null
  } catch {
    return null
  }
}

/** 앱 로그인: 브라우저에서 확인을 마친 사용자에게 일회용 코드를 만든다 (해시와 challenge만 저장, 2분) */
export async function createAppCode(db: D1Like, userId: string, challenge: string): Promise<string> {
  const code = randomToken()
  const now = Date.now()
  await db.batch([
    db.prepare('DELETE FROM app_login_codes WHERE expires_at < ?').bind(now),
    db.prepare('INSERT INTO app_login_codes (code_hash, user_id, challenge, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(code), userId, challenge, now + APP_CODE_MINUTES * 60_000),
  ])
  return code
}

/**
 * 앱 로그인: 코드와 verifier가 맞으면 그 코드를 지우고 사용자 ID를 돌려준다. 조건(해시·challenge·만료)을 한 문장에서 확인하므로
 * 틀린 verifier로 정상 코드를 써 버리지 못하고, 같은 코드는 한 번만 쓰인다
 */
export async function consumeAppCode(db: D1Like, code: string, verifier: string): Promise<string | null> {
  if (!B64URL.test(code) || code.length > 100) return null
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return null
  const row = await db
    .prepare('DELETE FROM app_login_codes WHERE code_hash = ? AND challenge = ? AND expires_at >= ? RETURNING user_id')
    .bind(await sha256(code), await sha256Base64url(verifier), Date.now())
    .first<{ user_id: string }>()
  return row?.user_id ?? null
}

// ── 사용자·세션 ─────────────────────────────────────────
export async function createSession(db: D1Like, userId: string): Promise<{ token: string; maxAge: number }> {
  const token = randomToken()
  const now = Date.now()
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, randomToken(24), now, now + SESSION_DAYS * 86_400_000)
    .run()
  return { token, maxAge: SESSION_DAYS * 86_400 }
}

/** 쿠키의 세션. 만료됐으면 지우고 null. 만료가 가까우면 연장하고 새 쿠키 값을 알려 준다 */
export async function readSession(db: D1Like, req: Request): Promise<{ session: Session; renewCookie: string | null } | null> {
  const token = readCookie(req, SESSION_COOKIE)
  if (!token || token.length > 100) return null
  const tokenHash = await sha256(token)
  const row = await db
    .prepare(
      `SELECT s.user_id AS userId, s.csrf AS csrf, s.expires_at AS expiresAt, s.device_id AS deviceId, u.name AS name, u.discord_id AS discordId
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<{ userId: string; csrf: string; expiresAt: number; deviceId: string | null; name: string; discordId: string }>()
  // 키 해시로 옮기며 떼어 낸 옛 계정의 세션은 쓰지 않는다 (worker/ids.ts, 떼어 낼 때 지우지만 한 번 더)
  if (!row || isDetached(row.discordId)) return null
  const now = Date.now()
  if (row.expiresAt < now) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
    return null
  }
  let renewCookie: string | null = null
  if (row.expiresAt - now < RENEW_DAYS * 86_400_000) {
    // 요청마다 쓰지 않고, 만료 일주일 전부터 한 번만 연장한다
    const expiresAt = now + SESSION_DAYS * 86_400_000
    await db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(expiresAt, tokenHash).run()
    row.expiresAt = expiresAt
    renewCookie = cookie(SESSION_COOKIE, token, SESSION_DAYS * 86_400)
  }
  return { session: { tokenHash, ...row }, renewCookie }
}

export async function deleteSession(db: D1Like, tokenHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
}

/** 바꾸는 요청: 같은 출처에서 왔고, 세션의 CSRF 토큰을 헤더에 실었는지 */
export function checkCsrf(req: Request, session: Session): boolean {
  const origin = req.headers.get('Origin')
  if (!origin || origin !== new URL(req.url).origin) return false
  const token = req.headers.get('X-CSRF-Token')
  return !!token && safeEqual(token, session.csrf)
}

// ── Discord ─────────────────────────────────────────────
/** prompt: 웹은 none(이미 허락했으면 동의 화면을 건너뜀), 앱은 consent(브라우저에 로그인된 Discord 계정이 맞는지 보이게) */
export function discordAuthorizeUrl(clientId: string, redirectUri: string, state: string, prompt: 'none' | 'consent' = 'none'): string {
  const u = new URL('https://discord.com/oauth2/authorize')
  u.searchParams.set('client_id', clientId)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('redirect_uri', redirectUri)
  u.searchParams.set('scope', 'identify')
  u.searchParams.set('state', state)
  u.searchParams.set('prompt', prompt)
  return u.toString()
}

/** code를 토큰으로 바꿔 사용자 ID·이름만 받는다. 토큰은 여기서 버린다 */
export async function discordIdentify(code: string, clientId: string, clientSecret: string, redirectUri: string): Promise<{ id: string; name: string }> {
  const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(8000),
  })
  if (!tokenRes.ok) throw new Error(`Discord 토큰 교환 실패 (${tokenRes.status})`)
  const { access_token: accessToken } = (await tokenRes.json()) as { access_token?: string }
  if (!accessToken) throw new Error('Discord 토큰이 없어요.')
  const meRes = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(8000) })
  if (!meRes.ok) throw new Error(`Discord 사용자 확인 실패 (${meRes.status})`)
  const me = (await meRes.json()) as { id?: string; username?: string; global_name?: string | null }
  if (!me.id || !/^\d{5,25}$/.test(me.id)) throw new Error('Discord 사용자 ID가 이상해요.')
  return { id: me.id, name: (me.global_name || me.username || 'Discord 사용자').slice(0, 64) }
}
