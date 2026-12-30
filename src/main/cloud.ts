// 데스크톱 앱의 계정 연결: Discord 로그인(기본 브라우저)과 서버 요청 대리. 동기화 규칙·상태는 렌더러(platform/cloud.ts)가 웹과 같은 코드로 맡고,
// 여기서는 네트워크만 맡는다 (화면 CSP는 외부 접속을 막아 둔 그대로).
// - 요청은 앱 화면과 다른 전용 세션(persist:plana-account, 개발 빌드는 -dev)을 쓴다. 세션 쿠키는 그 세션에만 있고 화면 JS는 읽을 수 없다
// - 요청은 사이트의 /api/ 로만, Origin을 사이트로 실어 보낸다 (서버의 같은 출처 확인 + CSRF 토큰)
// - 로그인은 RFC 8252 루프백 + PKCE (worker/auth.ts AppLogin): 127.0.0.1에 수신 주소를 먼저 열고 기본 브라우저로 사이트의 앱 로그인을 연다.
//   브라우저에서 Discord 확인을 마치면 서버가 일회용 코드를 수신 주소로 돌려보내고, 그 코드와 verifier를 바꿔 이 세션에 쿠키를 받는다

import { net, session, shell, type Session } from 'electron'
import { createServer, type ServerResponse } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import type { CloudFetchInit, CloudFetchResult, LoginOutcome } from '../preload/api'

const TIMEOUT_MS = 30_000
const MAX_BODY = 32 * 1024 * 1024
const HEADERS = new Set(['content-type', 'x-csrf-token', 'x-ba-client'])
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
/** 브라우저에서 이만큼 지나도 끝나지 않으면 취소로 본다 */
const LOGIN_TIMEOUT_MS = 10 * 60_000

/** 수신 주소가 브라우저 탭에 보여 줄 한 줄 (다른 것은 싣지 않는다) */
const PAGE_TEXT: Record<LoginOutcome, string> = {
  ok: '로그인했어요. 이 탭을 닫고 BA Plana Report 앱으로 돌아가 주세요.',
  cancelled: '로그인을 취소했어요. 이 탭을 닫아 주세요.',
  error: '로그인을 마치지 못했어요. 이 탭을 닫고 앱에서 다시 시도해 주세요.',
  unavailable: '아직 서버 로그인이 준비되지 않았어요. 이 탭을 닫아 주세요.',
}
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}
function page(res: ServerResponse, outcome: LoginOutcome): void {
  res.writeHead(200, PAGE_HEADERS)
  res.end(
    `<!doctype html><html lang="ko"><meta charset="utf-8"><title>BA Plana Report</title>` +
      `<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1e293b;background:#f8fafc">` +
      `<p style="font-size:16px;max-width:28em;text-align:center;line-height:1.6">${PAGE_TEXT[outcome]}</p></body></html>`,
  )
}

/**
 * partition: 로그인 세션을 둘 곳 (개발 빌드는 배포된 앱과 다른 이름).
 * loginPath: 테스트 서버의 개발용 로그인 경로, open: 브라우저 대신 주소를 여는 방법 (자동 테스트용. 둘 다 개발 빌드에서만)
 */
export function createCloudMain(siteUrl: string, opts: { partition: string; loginPath?: string; open?: (url: string) => Promise<void> }) {
  const site = new URL(siteUrl)
  /** 지금 진행 중인 로그인 (한 번에 하나) */
  let attempt: { run: Promise<LoginOutcome>; cancel: () => boolean } | null = null

  const ses = (): Session => session.fromPartition(opts.partition)

  function request(path: string, init: CloudFetchInit): Promise<CloudFetchResult> {
    if (typeof path !== 'string' || !path.startsWith('/api/') || path.length > 2048) throw new Error('허용되지 않은 요청이에요.')
    // %2e%2e 같은 것은 URL로 바꾸면서 풀리므로 바꾼 뒤의 경로로 다시 본다
    const url = new URL(path, site)
    if (url.origin !== site.origin || !url.pathname.startsWith('/api/')) throw new Error('허용되지 않은 요청이에요.')
    const method = String(init?.method ?? 'GET').toUpperCase()
    if (!METHODS.has(method)) throw new Error('허용되지 않은 요청이에요.')
    const body = init?.body ?? null
    if (body !== null && (typeof body !== 'string' || body.length > MAX_BODY)) throw new Error('요청이 너무 커요.')
    return new Promise<CloudFetchResult>((resolve, reject) => {
      const req = net.request({ method, url: url.href, session: ses(), credentials: 'include', origin: site.origin, redirect: 'error', cache: 'no-store' })
      for (const [k, v] of Object.entries(init?.headers ?? {})) {
        if (HEADERS.has(k.toLowerCase()) && typeof v === 'string' && v.length <= 512) req.setHeader(k, v)
      }
      const timer = setTimeout(() => {
        req.abort()
        reject(new Error('서버 응답이 없어요.'))
      }, TIMEOUT_MS)
      req.on('response', (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (c: Buffer) => {
          size += c.length
          if (size > MAX_BODY) {
            clearTimeout(timer)
            req.abort()
            reject(new Error('서버 응답이 너무 커요.'))
            return
          }
          chunks.push(c)
        })
        res.on('end', () => {
          clearTimeout(timer)
          const ct = res.headers['content-type']
          resolve({ status: res.statusCode, contentType: (Array.isArray(ct) ? ct[0] : ct) ?? '', body: new Uint8Array(Buffer.concat(chunks)) })
        })
        res.on('error', (e: Error) => {
          clearTimeout(timer)
          reject(e)
        })
      })
      req.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      if (body !== null) req.write(body)
      req.end()
    })
  }

  /** 일회용 코드와 verifier를 이 세션의 쿠키로 바꾼다 (응답의 Set-Cookie가 전용 세션에 들어간다) */
  async function exchange(code: string, verifier: string): Promise<LoginOutcome> {
    try {
      const r = await request('/api/auth/app-exchange', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier }) })
      return r.status === 200 ? 'ok' : 'error'
    } catch {
      // 쿠키는 받았는데 본문을 받다 끊겼을 수 있다: 결과를 세션으로 다시 확인한다 (보여 주는 결과와 실제 로그인이 어긋나지 않게)
      const me = await request('/api/me', {}).catch(() => null)
      return me?.status === 200 ? 'ok' : 'error'
    }
  }

  /**
   * 기본 브라우저로 Discord 로그인. 결과를 받거나 취소·시간 초과로 끝난다. 이미 진행 중이면 앞 시도를 취소하고 새로 시작한다
   * (코드를 받아 세션으로 바꾸는 중이면 그 시도를 그대로 기다린다: 취소한 시도의 쿠키가 뒤늦게 들어오는 일이 없게)
   */
  function login(): Promise<LoginOutcome> {
    if (attempt && !attempt.cancel()) return attempt.run
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(24).toString('base64url')
    /** force: 교환이 끝났을 때만 쓴다 (교환 중에는 취소·시간 초과·수신 오류로 끝내지 않는다) */
    let finish: (o: LoginOutcome, force?: boolean) => void = () => undefined
    let exchanging = false
    const run = new Promise<LoginOutcome>((resolve) => {
      let done = false
      const server = createServer((req, res) => {
        let u: URL
        try {
          u = new URL(req.url ?? '/', 'http://127.0.0.1')
        } catch {
          // 이상한 요청 줄: 답만 하고 기다림은 그대로 (메인 프로세스 예외로 번지지 않게)
          res.writeHead(400, PAGE_HEADERS)
          res.end()
          return
        }
        // 이 시도의 돌아오는 주소만 받는다. 다른 요청은 무시하고 기다림은 그대로 둔다
        if (done || exchanging || req.method !== 'GET' || u.pathname !== '/callback' || u.searchParams.get('state') !== state) {
          res.writeHead(404, PAGE_HEADERS)
          res.end()
          return
        }
        const code = u.searchParams.get('code')
        if (code) {
          // 여기서부터는 교환이 끝날 때까지 이 시도를 붙잡는다 (시간 초과·취소·새 로그인이 끼어들지 않게)
          exchanging = true
          clearTimeout(timer)
          void exchange(code, verifier).then((o) => {
            page(res, o)
            finish(o, true)
          })
          return
        }
        const err = u.searchParams.get('error')
        const o: LoginOutcome = err === 'cancelled' || err === 'unavailable' ? err : 'error'
        page(res, o)
        finish(o)
      })
      const timer = setTimeout(() => finish('cancelled'), LOGIN_TIMEOUT_MS)
      finish = (o, force = false) => {
        if (done || (exchanging && !force)) return
        done = true
        clearTimeout(timer)
        if (attempt?.run === run) attempt = null
        server.close()
        // 브라우저가 붙잡고 있는 연결도 응답을 보낸 뒤 닫는다
        setTimeout(() => server.closeAllConnections(), 1000)
        resolve(o)
      }
      server.on('error', () => finish('error'))
      // 수신 주소를 먼저 연 뒤에 브라우저를 연다 (포트는 운영체제가 고른다)
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string') {
          finish('error')
          return
        }
        const url = new URL(opts.loginPath ?? '/api/auth/app-login', site)
        url.searchParams.set('port', String(addr.port))
        url.searchParams.set('challenge', challenge)
        url.searchParams.set('state', state)
        ;(opts.open ?? ((u: string) => shell.openExternal(u)))(url.href).catch(() => finish('error'))
      })
    })
    attempt = {
      run,
      cancel: () => {
        if (exchanging) return false
        finish('cancelled')
        return true
      },
    }
    return run
  }

  /** 진행 중인 로그인을 그만둔다 (코드를 세션으로 바꾸는 중이면 끝까지 둔다) */
  function cancelLogin(): void {
    attempt?.cancel()
  }

  /** 로그아웃·계정 삭제 뒤: 전용 세션의 쿠키와 저장소를 지운다 */
  async function clear(): Promise<void> {
    await ses().clearStorageData()
    await ses().clearCache()
  }

  return { request, login, cancelLogin, clear }
}
