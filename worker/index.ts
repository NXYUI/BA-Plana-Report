// BA Plana Report 웹 서버 (Cloudflare Workers).
// /api/* 만 이 코드가 처리하고, 나머지(웹 화면 파일)는 정적 자산으로 바로 나간다 (wrangler.jsonc의 run_worker_first).
// 정적 자산의 보안 헤더는 _headers가, API 응답의 헤더는 여기서 직접 붙인다 (_headers는 Worker 응답에 적용되지 않는다).

import { SYNC_LIMITS, clientVersionStatus } from '../src/core/sync/model'
import { exportUserData, handlePull, handlePush } from '../src/core/sync/server'
import {
  APP_OAUTH_COOKIE,
  OAUTH_COOKIE,
  SESSION_COOKIE,
  appReturnUrl,
  checkCsrf,
  clearCookie,
  consumeAppCode,
  consumeOAuthState,
  cookie,
  createAppCode,
  createOAuthState,
  createSession,
  deleteSession,
  discordAuthorizeUrl,
  discordIdentify,
  normalizeAppLogin,
  readCookie,
  readSession,
  type AppLogin,
} from './auth'
import { D1Repo } from './d1Repo'
import { isStatsOwner, ownerKeys, powers, statsOwnersOf, type AdminEnv } from './admin'
import { StaffError, addStaff, removeStaff, saveStaff, staffReport } from './staff'
import { createdDay, deleteAccount, discordKey, isDiscordKey, isRawDiscordId, migrateDiscordIds, upsertUser } from './ids'
import { ContributorsError, contributorsReport } from './contributors'
import { SeasonError, createSeason, listSeasons, updateSeason } from './seasons'
import { ConsentError, STATS_BUDGET, listConsents, prepareOwnerStats, rebuildDirtyStats, setConsent, statsBudgetReport, statsResponse } from './stats'
import { PresetError, aliasPresetsResponse, saveAliasPreset } from './aliases'
import { ShareLimitError, saveModeration, saveShareLimit, setRecordExclusions, shareLimitsReport, shareRecordsPage } from './shareLimits'
import {
  VaultError,
  cancelRekey,
  claimMain,
  deleteVault,
  exportVault,
  finishRekey,
  listDevices,
  pullVault,
  pushVault,
  registerDevice,
  removeDevice,
  renameDevice,
  saveVaultKeys,
  setupVault,
  startRekey,
  touchDevice,
  vaultState,
} from './vault'
import { VAULT_LIMITS } from '../src/core/vault/model'
import { pruneBudgets } from './budget'

export interface Env extends AdminEnv {
  ASSETS: Fetcher
  DB: D1Database
  DISCORD_CLIENT_ID?: string
  DISCORD_CLIENT_SECRET?: string
  /** 개발용 가짜 로그인. .dev.vars에서만 켜고, localhost 요청에만 동작한다 */
  DEV_LOGIN?: string
  AUTH_LIMITER?: RateLimit
  API_LIMITER?: RateLimit
  /** IP마다: 세션을 DB에서 찾기 전에 건다 (가짜 쿠키로 DB 조회를 늘리지 못하게) */
  IP_LIMITER?: RateLimit
  /** 공유 통계 재집계에 하루(UTC) 쓰는 D1 읽기 행 수. 없으면 worker/stats.ts 기본값 (유료 플랜이면 늘린다) */
  STATS_DAILY_READ_BUDGET?: string
}

const API_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
}

function respond(body: BodyInit | null, init: ResponseInit & { cookies?: string[]; cacheControl?: string } = {}): Response {
  const headers = new Headers(init.headers)
  for (const [k, v] of Object.entries(API_HEADERS)) headers.set(k, v)
  // 공개 응답만 짧게 캐시할 수 있다 (쿠키를 섞지 않는다)
  if (init.cacheControl && !init.cookies?.length) headers.set('Cache-Control', init.cacheControl)
  for (const c of init.cookies ?? []) headers.append('Set-Cookie', c)
  return new Response(body, { status: init.status ?? 200, headers })
}
const json = (v: unknown, status = 200, cookies: string[] = []) => respond(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' }, cookies })
const error = (status: number, code: string, message: string, cookies: string[] = []) => json({ error: code, message }, status, cookies)
const redirect = (location: string, cookies: string[] = []) => respond(null, { status: 302, headers: { Location: location }, cookies })

async function limited(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return false
  const { success } = await limiter.limit({ key })
  return !success
}
/** wrangler vars의 재계산 예산 (없거나 이상하면 worker/stats.ts 기본값) */
function statsBudgetOf(env: Env): { dailyRows?: number } {
  const budget = Number(env.STATS_DAILY_READ_BUDGET)
  return Number.isSafeInteger(budget) && budget > 0 ? { dailyRows: budget } : {}
}
const clientIp = (req: Request) => req.headers.get('CF-Connecting-IP') ?? 'local'
const isLocalhost = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1'

/** Discord 확인을 마친 사람의 사용자 ID (웹·앱 로그인이 같이 쓴다). 비밀키가 없으면 null: 원래 ID를 저장하지 않도록 로그인을 받지 않는다 */
async function resolveUser(env: Env, discordId: string, name: string): Promise<string | null> {
  // DB에는 Discord ID의 키 해시만 둔다 (worker/ids.ts)
  const key = await discordKey(env.DISCORD_ID_KEY, discordId)
  if (!key) return null
  const userId = await upsertUser(env.DB, { key, raw: discordId, createdDay: createdDay(discordId) }, name)
  // 운영자는 기록이 늘 공유된다: 처음 로그인했을 때도 예약 작업을 기다리지 않고 진행 중 시즌의 동의를 넣는다
  const owners = await statsOwnersOf(env)
  if (isStatsOwner(owners, key)) await prepareOwnerStats(env.DB, owners).catch((e) => console.error(`운영자 공유 준비 실패: ${(e as Error).message}`))
  return userId
}

/** 웹 로그인: 브라우저에 세션 쿠키를 주고 화면으로 */
async function signIn(env: Env, discordId: string, name: string, cookies: string[] = []): Promise<Response> {
  const userId = await resolveUser(env, discordId, name)
  if (!userId) return redirect('/?login=unavailable', cookies)
  const { token, maxAge } = await createSession(env.DB, userId)
  return redirect('/?login=ok', [...cookies, cookie(SESSION_COOKIE, token, maxAge)])
}

/** 앱 로그인: 브라우저 세션은 만들지 않고 일회용 코드를 앱의 루프백 주소로 */
async function signInApp(env: Env, app: AppLogin, discordId: string, name: string, cookies: string[]): Promise<Response> {
  const userId = await resolveUser(env, discordId, name)
  if (!userId) return redirect(appReturnUrl(app, { error: 'unavailable' }), cookies)
  return redirect(appReturnUrl(app, { code: await createAppCode(env.DB, userId, app.challenge) }), cookies)
}

async function route(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname
  const method = req.method

  // ── 로그인 ───────────────────────────────────────────
  if (path === '/api/auth/login' && method === 'GET') {
    if (await limited(env.AUTH_LIMITER, clientIp(req))) return error(429, 'rate_limited', '잠시 뒤에 다시 시도해 주세요.')
    if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) return redirect('/?login=unavailable')
    const { state, nonce } = await createOAuthState(env.DB)
    const redirectUri = new URL('/api/auth/callback', url.origin).toString()
    return redirect(discordAuthorizeUrl(env.DISCORD_CLIENT_ID, redirectUri, state), [cookie(OAUTH_COOKIE, nonce, 600)])
  }
  // 데스크톱 앱: 기본 브라우저에서 시작한다. 돌아갈 곳·challenge는 OAuth 상태에 묶어 두고, 웹 로그인과 다른 nonce 쿠키를 쓴다
  if (path === '/api/auth/app-login' && method === 'GET') {
    if (await limited(env.AUTH_LIMITER, clientIp(req))) return error(429, 'rate_limited', '잠시 뒤에 다시 시도해 주세요.')
    const app = normalizeAppLogin({ port: url.searchParams.get('port'), challenge: url.searchParams.get('challenge'), state: url.searchParams.get('state') })
    // 검증하지 않은 주소 값으로는 앱 쪽으로 돌려보내지 않는다 (사이트 화면에서 안내)
    if (!app) return redirect('/?login=error')
    if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) return redirect('/?login=unavailable')
    const { state, nonce } = await createOAuthState(env.DB, app)
    const redirectUri = new URL('/api/auth/callback', url.origin).toString()
    return redirect(discordAuthorizeUrl(env.DISCORD_CLIENT_ID, redirectUri, state, 'consent'), [cookie(APP_OAUTH_COOKIE, nonce, 600)])
  }
  if (path === '/api/auth/callback' && method === 'GET') {
    if (await limited(env.AUTH_LIMITER, clientIp(req))) return redirect('/?login=error')
    // 상태를 먼저 확인한다: 앱 로그인인지, 어디로 돌아갈지는 검증을 통과한 이 행에서만 얻는다
    const st = await consumeOAuthState(env.DB, url.searchParams.get('state') ?? '', readCookie(req, OAUTH_COOKIE), readCookie(req, APP_OAUTH_COOKIE))
    // 검증하지 못한 요청은 쿠키를 건드리지 않는다 (같은 브라우저에서 진행 중인 다른 로그인을 깨지 않게)
    if (!st) return redirect('/?login=error')
    const app = st.app
    const clear = [clearCookie(app ? APP_OAUTH_COOKIE : OAUTH_COOKIE)]
    const fail = (outcome: 'cancelled' | 'error') => redirect(app ? appReturnUrl(app, { error: outcome }) : `/?login=${outcome}`, clear)
    const code = url.searchParams.get('code')
    if (url.searchParams.get('error') || !code || code.length > 200) return fail('cancelled')
    try {
      const redirectUri = new URL('/api/auth/callback', url.origin).toString()
      const me = await discordIdentify(code, env.DISCORD_CLIENT_ID!, env.DISCORD_CLIENT_SECRET!, redirectUri)
      return app ? await signInApp(env, app, me.id, me.name, clear) : await signIn(env, me.id, me.name, clear)
    } catch {
      return fail('error')
    }
  }
  // 앱 로그인 마무리: 앱이 루프백으로 받은 일회용 코드와 verifier를 보내면 앱 쪽 세션 쿠키를 준다 (세션 확인 전, 자체 출처 확인·한도)
  if (path === '/api/auth/app-exchange' && method === 'POST') {
    if (await limited(env.AUTH_LIMITER, clientIp(req))) return error(429, 'rate_limited', '잠시 뒤에 다시 시도해 주세요.')
    if (req.headers.get('Origin') !== url.origin) return error(403, 'csrf', '요청을 확인하지 못했어요.')
    const text = await readLimited(req, 1024)
    if (text === null) return error(413, 'too_large', '내용이 너무 커요.')
    let body: { code?: unknown; verifier?: unknown }
    try {
      body = JSON.parse(text || '{}') as { code?: unknown; verifier?: unknown }
    } catch {
      return error(400, 'bad_request', '요청 형식이 틀렸어요.')
    }
    const userId = typeof body.code === 'string' && typeof body.verifier === 'string' ? await consumeAppCode(env.DB, body.code, body.verifier) : null
    if (!userId) return error(400, 'invalid_code', '로그인을 마치지 못했어요. 앱에서 다시 로그인해 주세요.')
    const { token, maxAge } = await createSession(env.DB, userId)
    return json({ ok: true }, 200, [cookie(SESSION_COOKIE, token, maxAge)])
  }
  if (path === '/api/auth/dev-login' && method === 'GET') {
    // 개발용: .dev.vars의 DEV_LOGIN=1 이고 localhost일 때만. 배포 설정에는 이 값을 두지 않는다
    if (env.DEV_LOGIN !== '1' || !isLocalhost(url)) return error(404, 'not_found', '없는 주소예요.')
    const name = (url.searchParams.get('name') ?? 'dev').replace(/[^\w가-힣-]/g, '').slice(0, 20) || 'dev'
    // 앱 로그인 점검: 같은 값(port·challenge·state)을 주면 Discord 대신 바로 일회용 코드를 앱으로
    const app = normalizeAppLogin({ port: url.searchParams.get('port'), challenge: url.searchParams.get('challenge'), state: url.searchParams.get('state') })
    if (app) return signInApp(env, app, `dev:${name}`, `개발 ${name}`, [])
    return signIn(env, `dev:${name}`, `개발 ${name}`)
  }

  if (await limited(env.IP_LIMITER, clientIp(req))) return error(429, 'rate_limited', '요청이 너무 잦아요. 잠시 뒤에 다시 시도해 주세요.')

  // ── 공개 (로그인 없이, 세션을 읽지 않는다) ─────────────
  if (path === '/api/seasons' && method === 'GET') {
    return respond(JSON.stringify(await listSeasons(env.DB)), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      cacheControl: 'public, max-age=60',
    })
  }
  if (path === '/api/aliases' && method === 'GET') {
    return respond(await aliasPresetsResponse(env.DB), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      cacheControl: 'public, max-age=60',
    })
  }
  const statsPath = /^\/api\/stats\/([0-9a-f-]{36})$/.exec(path)
  if (statsPath && method === 'GET') {
    const body = await statsResponse(env.DB, statsPath[1])
    if (!body) return error(404, 'not_found', '시즌을 찾지 못했어요.')
    // 짧게 둔다: 공유를 끄면 응답이 바로 결과를 가리므로, 브라우저가 옛 결과를 오래 들고 있지 않게
    return respond(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' }, cacheControl: 'public, max-age=120' })
  }

  // ── 여기부터는 로그인한 사용자만 ─────────────────────
  const found = await readSession(env.DB, req)
  if (!found) {
    const stale = readCookie(req, SESSION_COOKIE) ? [clearCookie(SESSION_COOKIE)] : []
    return error(401, 'signed_out', '로그인이 필요해요.', stale)
  }
  const { session, renewCookie } = found
  const cookies = renewCookie ? [renewCookie] : []
  const mutating = method !== 'GET' && method !== 'HEAD'
  if (mutating && !checkCsrf(req, session)) return error(403, 'csrf', '요청을 확인하지 못했어요. 새로고침해 주세요.')
  if (await limited(env.API_LIMITER, session.userId)) return error(429, 'rate_limited', '요청이 너무 잦아요. 잠시 뒤에 다시 시도해 주세요.')
  const repo = new D1Repo(env.DB)
  // 관리자 작업: 할 때마다 권한 목록을 다시 읽는다. 관리자가 아니면 거절 응답, 맞으면 null
  const adminDenied = async (): Promise<Response | null> =>
    (await powers(env, session.discordId, url)).admin ? null : error(403, 'not_admin', '관리자만 할 수 있어요.', cookies)

  if (path === '/api/me' && method === 'GET') {
    const [me, statsSeasons] = await Promise.all([powers(env, session.discordId, url), listConsents(env.DB, session.userId)])
    const isAdmin = me.admin
    if (session.deviceId) await touchDevice(env.DB, session.deviceId)
    // 운영자(주인)는 기록이 늘 공유된다 (화면은 공유 스위치를 잠근다)
    return json(
      { user: { id: session.userId, name: session.name }, csrf: session.csrf, isAdmin, alwaysShares: me.owner, statsSeasons, deviceId: session.deviceId },
      200,
      cookies,
    )
  }

  // ── 기기와 상대 기록 금고 (worker/vault.ts, docs/opponent-vault.md). 서버는 암호문과 감싼 열쇠만 받는다 ──
  // 비밀번호·복구 코드·증명이 실린 본문이 있으므로 오류를 기록할 때 본문을 남기지 않는다
  const device = /^\/api\/devices(?:\/(register|[0-9a-f-]{36}))?$/.exec(path)
  const vaultPath = /^\/api\/vault(?:\/(pull|push|keys|main|rekey\/start|rekey\/finish|rekey\/cancel|setup))?$/.exec(path)
  if (device || vaultPath) {
    try {
      const body = async (max: number): Promise<unknown> => {
        const text = await readLimited(req, max)
        if (text === null) throw new VaultError(413, 'too_large', '내용이 너무 커요.')
        try {
          return JSON.parse(text || '{}')
        } catch {
          throw new VaultError(400, 'bad_request', '형식이 틀렸어요.')
        }
      }
      if (device) {
        const id = device[1]
        if (id === 'register' && method === 'POST') return json(await registerDevice(env.DB, session, await body(1024)), 200, cookies)
        if (!id && method === 'GET') return json(await listDevices(env.DB, session.userId, session.deviceId), 200, cookies)
        if (id && id !== 'register' && method === 'PATCH') {
          await renameDevice(env.DB, session.userId, id, await body(1024))
          return json(await listDevices(env.DB, session.userId, session.deviceId), 200, cookies)
        }
        if (id && id !== 'register' && method === 'DELETE') {
          await removeDevice(env.DB, session.userId, id, session.deviceId)
          return json(await listDevices(env.DB, session.userId, session.deviceId), 200, cookies)
        }
      }
      if (vaultPath) {
        const action = vaultPath[1] ?? ''
        if (action === '' && method === 'GET') return json(await vaultState(env.DB, session.userId), 200, cookies)
        if (action === '' && method === 'DELETE') {
          await deleteVault(env.DB, session.userId, session.deviceId, await body(1024))
          return json({ on: false }, 200, cookies)
        }
        if (action === 'pull' && method === 'GET') {
          const q = url.searchParams
          return json(await pullVault(env.DB, session.userId, { epoch: q.get('epoch'), since: q.get('since') ?? '0', upto: q.get('upto') }), 200, cookies)
        }
        if (action === 'push' && method === 'POST') return json({ results: await pushVault(env.DB, session.userId, session.deviceId, await body(VAULT_LIMITS.batchBytes + 4096)) }, 200, cookies)
        if (method === 'POST' || method === 'PUT') {
          const b = await body(4096)
          if (action === 'setup' && method === 'POST') return json(await setupVault(env.DB, session.userId, session.deviceId, b), 200, cookies)
          if (action === 'keys' && method === 'PUT') return json(await saveVaultKeys(env.DB, session.userId, session.deviceId, b), 200, cookies)
          if (action === 'main' && method === 'POST') return json(await claimMain(env.DB, session.userId, session.deviceId, b), 200, cookies)
          if (action === 'rekey/start' && method === 'POST') return json(await startRekey(env.DB, session.userId, session.deviceId, b), 200, cookies)
          if (action === 'rekey/finish' && method === 'POST') return json(await finishRekey(env.DB, session.userId, session.deviceId, b), 200, cookies)
          if (action === 'rekey/cancel' && method === 'POST') return json(await cancelRekey(env.DB, session.userId, session.deviceId, b), 200, cookies)
        }
      }
    } catch (e) {
      if (e instanceof VaultError) return error(e.status, e.code, e.message, cookies)
      throw e
    }
  }

  // ── 공유 통계: 시즌마다 켜고 끈다 ──
  if (path === '/api/stats/consent' && method === 'PUT') {
    const text = await readLimited(req, 1024)
    if (text === null) return error(413, 'too_large', '내용이 너무 커요.', cookies)
    try {
      const alwaysShares = (await powers(env, session.discordId, url)).owner
      return json({ statsSeasons: await setConsent(env.DB, session.userId, JSON.parse(text || '{}'), Date.now(), alwaysShares) }, 200, cookies)
    } catch (e) {
      if (e instanceof ConsentError) return error(e.status, 'consent', e.message, cookies)
      if (e instanceof SyntaxError) return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
      throw e
    }
  }

  // ── 관리자: 공유 통계 재계산 예산 보기 (읽기만 하므로 화면용 역할 확인을 쓴다) ──
  if (path === '/api/admin/stats-budget' && method === 'GET') {
    const denied = await adminDenied()
    if (denied) return denied
    return json(await statsBudgetReport(env.DB, statsBudgetOf(env)), 200, cookies)
  }

  // ── 관리자: 시즌 만들기·고치기 (할 때마다 Discord 역할을 다시 확인) ──
  const adminSeason = /^\/api\/admin\/seasons(?:\/([0-9a-f-]{36}))?$/.exec(path)
  if (adminSeason && (method === 'POST' || method === 'PATCH')) {
    const denied = await adminDenied()
    if (denied) return denied
    const text = await readLimited(req, 4096)
    if (text === null) return error(413, 'too_large', '내용이 너무 커요.', cookies)
    let body: unknown
    try {
      body = JSON.parse(text || '{}')
    } catch {
      return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
    }
    try {
      if (method === 'POST' && !adminSeason[1]) return json(await createSeason(env.DB, session.userId, body), 200, cookies)
      if (method === 'PATCH' && adminSeason[1]) return json(await updateSeason(env.DB, session.userId, adminSeason[1], body), 200, cookies)
    } catch (e) {
      if (e instanceof SeasonError) return error(e.status, 'season', e.message, cookies)
      throw e
    }
  }
  // ── 관리자: 별칭 프리셋 (할 때마다 Discord 역할을 다시 확인) ──
  const adminAlias = /^\/api\/admin\/aliases\/(\d{1,7})$/.exec(path)
  if (adminAlias && method === 'PUT') {
    const denied = await adminDenied()
    if (denied) return denied
    const text = await readLimited(req, 4096)
    if (text === null) return error(413, 'too_large', '내용이 너무 커요.', cookies)
    try {
      return json(await saveAliasPreset(env.DB, session.userId, adminAlias[1], JSON.parse(text || '{}')), 200, cookies)
    } catch (e) {
      if (e instanceof PresetError) return error(e.status, 'alias_preset', e.message, cookies)
      if (e instanceof SyntaxError) return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
      throw e
    }
  }
  // ── 관리자: 공유 통계 반영 상한을 사람마다 (공유한 사람의 이름을 보이므로 읽기도 역할을 다시 확인) ──
  if (path === '/api/admin/share-limits' && method === 'GET') {
    const denied = await adminDenied()
    if (denied) return denied
    return json(await shareLimitsReport(env.DB), 200, cookies)
  }
  // 한 사람: 상한 지정(PUT), 공유 통계에서 빼기(PUT moderation: 모두·이 시각 이후, PUT records: 골라서),
  // 공유 기록 목록(GET records: 편성·승패·시각만, 한 쪽씩)
  const adminShare = /^\/api\/admin\/share-limits\/([0-9a-f-]{36})(?:\/(moderation|records))?$/.exec(path)
  const SHARE_ACTIONS: Record<string, 'caps' | 'moderation' | 'list' | 'pick'> = {
    'PUT ': 'caps',
    'PUT moderation': 'moderation',
    'GET records': 'list',
    'PUT records': 'pick',
  }
  const shareAction = adminShare ? SHARE_ACTIONS[`${method} ${adminShare[2] ?? ''}`] : undefined
  if (adminShare && shareAction) {
    const denied = await adminDenied()
    if (denied) return denied
    const userId = adminShare[1]
    try {
      if (shareAction === 'list') {
        const before = url.searchParams.get('before')
        if (before !== null && !/^\d{1,15}$/.test(before)) return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
        return json(await shareRecordsPage(env.DB, userId, before === null ? null : Number(before)), 200, cookies)
      }
      const text = await readLimited(req, shareAction === 'pick' ? 48 * 1024 : 1024)
      if (text === null) return error(413, 'too_large', '내용이 너무 커요.', cookies)
      const body = JSON.parse(text || '{}')
      if (shareAction === 'moderation') return json(await saveModeration(env.DB, session.userId, userId, body), 200, cookies)
      if (shareAction === 'pick') return json(await setRecordExclusions(env.DB, session.userId, userId, body), 200, cookies)
      return json(await saveShareLimit(env.DB, session.userId, userId, body), 200, cookies)
    } catch (e) {
      if (e instanceof ShareLimitError) return error(e.status, 'share_limit', e.message, cookies)
      if (e instanceof SyntaxError) return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
      throw e
    }
  }
  // ── 관리자: 기여자 보기 (공유 통계의 한 조합·학생을 누가 보탰나, worker/contributors.ts) ──
  if (path === '/api/admin/contributors' && method === 'GET') {
    const denied = await adminDenied()
    if (denied) return denied
    const p = url.searchParams
    try {
      const q = { seasonId: p.get('season') ?? '', role: p.get('role') ?? '', team: p.get('team'), student: p.get('student') }
      return json(await contributorsReport(env.DB, q, statsBudgetOf(env).dailyRows ?? STATS_BUDGET.dailyRows), 200, cookies)
    } catch (e) {
      if (e instanceof ContributorsError) return error(e.status, 'contributors', e.message, cookies)
      throw e
    }
  }
  // ── 관리자: 권한 목록 (관리자·전술분석가). 관리자를 넣고 빼는 것은 주인만 (worker/staff.ts) ──
  // 새 사람은 POST 본문의 Discord ID로만 넣는다(주소에 남기지 않는다). 서버가 바로 키 해시로 바꾸고, 목록·수정·삭제는 그 키(ref)로 한다
  const adminStaff = /^\/api\/admin\/staff(?:\/([^/]{5,200}))?$/.exec(path)
  const staffRef = adminStaff?.[1] ? decodeURIComponent(adminStaff[1]) : null
  if (adminStaff && ((method === 'GET' && !staffRef) || (method === 'POST' && !staffRef) || ((method === 'PUT' || method === 'DELETE') && staffRef))) {
    const me = await powers(env, session.discordId, url)
    if (!me.admin) return error(403, 'not_admin', '관리자만 할 수 있어요.', cookies)
    const owners = await ownerKeys(env)
    const actor = { userId: session.userId, owner: me.owner }
    try {
      if (method === 'GET') return json(await staffReport(env.DB, owners, me), 200, cookies)
      if (staffRef !== null && !isDiscordKey(staffRef)) return error(400, 'bad_request', '대상이 이상해요.', cookies)
      if (method === 'DELETE') return json(await removeStaff(env.DB, actor, owners, staffRef!), 200, cookies)
      const text = await readLimited(req, 1024)
      if (text === null) return error(413, 'too_large', '내용이 너무 커요.', cookies)
      const body = JSON.parse(text || '{}') as { discordId?: unknown }
      // 고치기는 목록에 있는 사람(과 주인)만, 넣기는 새 사람만 (worker/staff.ts가 쓰는 문장으로 정한다)
      if (method === 'PUT') return json(await saveStaff(env.DB, actor, owners, staffRef!, body), 200, cookies)
      const raw = typeof body.discordId === 'string' ? body.discordId.trim() : ''
      if (!isRawDiscordId(raw)) return error(400, 'staff', 'Discord ID는 숫자 5~25자리예요.', cookies)
      const key = await discordKey(env.DISCORD_ID_KEY, raw)
      if (!key) return error(503, 'staff', '서버 설정(DISCORD_ID_KEY)이 없어 추가할 수 없어요.', cookies)
      return json(await addStaff(env.DB, actor, owners, key, body), 200, cookies)
    } catch (e) {
      if (e instanceof StaffError) return error(e.status, 'staff', e.message, cookies)
      if (e instanceof SyntaxError) return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
      throw e
    }
  }
  if (path === '/api/auth/logout' && method === 'POST') {
    await deleteSession(env.DB, session.tokenHash)
    return json({ ok: true }, 200, [clearCookie(SESSION_COOKIE)])
  }
  // 레코드 뜻이 바뀐 뒤의 옛 앱(배포 전에 열어 둔 탭)은 받지도 쓰지도 못하게 한다. 받기도 막는 까닭: 옛 앱은 모르는 필드를
  // 버린 채 받아 두고 받은 위치를 넘겨, 새로고침한 뒤 그 기록을 고치면 서버의 새 필드까지 지운다
  if ((path === '/api/sync/pull' && method === 'GET') || (path === '/api/sync/push' && method === 'POST')) {
    const client = clientVersionStatus(req.headers.get('X-BA-Client'))
    if (client === 'old') return error(426, 'client_outdated', '앱이 새 버전으로 바뀌었어요. 페이지를 새로고침해 주세요.', cookies)
    if (client === 'new') return error(503, 'server_outdated', '서버를 바꾸는 중이에요. 잠시 뒤 다시 동기화해 주세요.', cookies)
  }
  if (path === '/api/sync/pull' && method === 'GET') {
    try {
      return json(await handlePull(repo, session.userId, url.searchParams.get('since') ?? '0', url.searchParams.get('upto')), 200, cookies)
    } catch (e) {
      return error(400, 'bad_request', (e as Error).message, cookies)
    }
  }
  if (path === '/api/sync/push' && method === 'POST') {
    const text = await readLimited(req, SYNC_LIMITS.batchBytes + 4096)
    if (text === null) return error(413, 'too_large', '한 번에 보내는 양이 너무 커요.', cookies)
    let body: { changes?: unknown }
    try {
      body = JSON.parse(text) as { changes?: unknown }
    } catch {
      return error(400, 'bad_request', '형식이 틀렸어요.', cookies)
    }
    try {
      return json({ results: await handlePush(repo, session.userId, body.changes) }, 200, cookies)
    } catch (e) {
      return error(400, 'bad_request', (e as Error).message, cookies)
    }
  }
  if (path === '/api/account/export' && method === 'GET') {
    const [records, statsSeasons, vault] = await Promise.all([exportUserData(repo, session.userId), listConsents(env.DB, session.userId), exportVault(env.DB, session.userId)])
    // 상대 기록 금고는 암호문 그대로 (서버는 풀 수 없다. 비밀번호나 복구 코드가 있어야 기기에서 푼다)
    const body = JSON.stringify(
      { format: 'ba-plana-report-server-export', version: 1, exportedAt: new Date().toISOString(), user: { name: session.name }, statsSeasons, records, vault },
      null,
      2,
    )
    return respond(body, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="ba-plana-report-server-data.json"' },
      cookies,
    })
  }
  if (path === '/api/account/delete' && method === 'POST') {
    // 같은 Discord 계정의 옛 계정(키 해시로 옮기는 중 겹친 것)까지 함께 지운다 (worker/ids.ts)
    await deleteAccount(env.DB, env.DISCORD_ID_KEY, session)
    return json({ ok: true }, 200, [clearCookie(SESSION_COOKIE)])
  }
  return error(404, 'not_found', '없는 주소예요.', cookies)
}

/** 본문을 정해 둔 크기까지만 읽는다. 넘으면 null */
async function readLimited(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get('Content-Length') ?? 0)
  if (declared > max) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return new TextDecoder().decode(out)
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req)
    try {
      return await route(req, env, url)
    } catch {
      return error(500, 'server_error', '서버에서 문제가 생겼어요. 잠시 뒤에 다시 시도해 주세요.')
    }
  },
  /** 예약 작업(wrangler.jsonc triggers): 아직 원래 Discord ID로 남은 사용자를 키 해시로 옮기고(worker/ids.ts), 운영자 공유를 맞춘 뒤, 공유 통계 중 바뀐 시즌만 다시 계산 */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await migrateDiscordIds(env.DB, env.DISCORD_ID_KEY).catch((e) => console.error(`Discord ID 키 해시 옮기기 실패: ${(e as Error).message}`))
        // 운영자 기록은 늘 공유 (진행 중 시즌의 동의, 운영자 설정이 바뀌면 다시 계산 표시)
        const owners = await statsOwnersOf(env)
        await prepareOwnerStats(env.DB, owners).catch((e) => console.error(`운영자 공유 준비 실패: ${(e as Error).message}`))
        await rebuildDirtyStats(env.DB, { ...statsBudgetOf(env), owners })
        // 지난 날짜의 하루 쓰기 예산 줄 (사용자 예산은 그날 것만 쓴다)
        await pruneBudgets(env.DB).catch((e) => console.error(`쓰기 예산 정리 실패: ${(e as Error).message}`))
      })(),
    )
  },
} satisfies ExportedHandler<Env>
