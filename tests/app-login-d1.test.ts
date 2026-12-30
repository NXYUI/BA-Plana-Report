// 데스크톱 앱 로그인(기본 브라우저, 루프백 + PKCE)의 서버 쪽 (worker/auth.ts)을 로컬 D1(마이그레이션 그대로)로 확인한다:
// 앱 값 검사, OAuth 상태에 묶인 돌아갈 곳, 웹·앱 nonce 쿠키 구분, 일회용 코드(틀린 verifier로 소진되지 않음·한 번만·만료)

import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { D1Like } from '../worker/d1Repo'
import { startLocalD1 } from './local-d1'
import { appReturnUrl, consumeAppCode, consumeOAuthState, createAppCode, createOAuthState, normalizeAppLogin } from '../worker/auth'

let db: D1Like
let dispose: (() => Promise<void>) | undefined

beforeAll(async () => {
  ;({ db, dispose } = await startLocalD1('ba-applogin-'))
}, 180_000)
afterAll(async () => {
  await dispose?.()
})

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
let n = 0
async function user(): Promise<string> {
  const id = `u-${Date.now()}-${n++}`
  await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, `d-${id}`, 'tester', Date.now()).run()
  return id
}

describe('앱 로그인 값', () => {
  it('포트·challenge·state 모양이 틀리면 받지 않고, 돌아갈 곳은 127.0.0.1의 /callback로 고정', () => {
    const { challenge } = pkce()
    const state = randomBytes(24).toString('base64url')
    const app = normalizeAppLogin({ port: '51234', challenge, state })
    expect(app).toEqual({ port: 51234, challenge, state })
    for (const bad of [
      { port: '80', challenge, state },
      { port: '70000', challenge, state },
      { port: '5123.5', challenge, state },
      { port: '51234', challenge: challenge.slice(1), state },
      { port: '51234', challenge, state: 'short' },
      { port: '51234', challenge, state: `${state}/x` },
      { port: null, challenge: null, state: null },
    ])
      expect(normalizeAppLogin(bad)).toBeNull()
    const back = new URL(appReturnUrl(app!, { code: 'c0de' }))
    expect([back.protocol, back.hostname, back.port, back.pathname]).toEqual(['http:', '127.0.0.1', '51234', '/callback'])
    expect(back.searchParams.get('state')).toBe(state)
  })
})

describe('OAuth 상태', () => {
  it('앱 상태는 앱 nonce 쿠키와만, 웹 상태는 웹 nonce 쿠키와만 맞고, 한 번만 쓴다', async () => {
    const { challenge } = pkce()
    const app = normalizeAppLogin({ port: 40000, challenge, state: randomBytes(24).toString('base64url') })!
    const a = await createOAuthState(db, app)
    // 웹 쿠키로는 앱 상태를 받지 않는다 (쓰면서 지워지므로 새로 만든다)
    expect(await consumeOAuthState(db, a.state, a.nonce, null)).toBeNull()
    const a2 = await createOAuthState(db, app)
    expect(await consumeOAuthState(db, a2.state, null, a2.nonce)).toEqual({ app })
    expect(await consumeOAuthState(db, a2.state, null, a2.nonce)).toBeNull()

    const w = await createOAuthState(db)
    expect(await consumeOAuthState(db, w.state, null, w.nonce)).toBeNull()
    const w2 = await createOAuthState(db)
    expect(await consumeOAuthState(db, w2.state, w2.nonce, 'other')).toEqual({ app: null })
  })

  it('nonce가 없거나 틀린 요청은 정상 시도의 state를 써 버리지 못하고, 만료된 state는 받지 않는다', async () => {
    const w = await createOAuthState(db)
    expect(await consumeOAuthState(db, w.state, null, null)).toBeNull()
    expect(await consumeOAuthState(db, w.state, 'wrong', 'wrong')).toBeNull()
    expect(await consumeOAuthState(db, w.state, w.nonce, null)).toEqual({ app: null })

    const old = await createOAuthState(db)
    await db.prepare('UPDATE oauth_states SET expires_at = ?').bind(Date.now() - 1).run()
    expect(await consumeOAuthState(db, old.state, old.nonce, null)).toBeNull()
  })
})

describe('일회용 코드', () => {
  it('맞는 verifier로 한 번만 바꾸고, 틀린 verifier는 코드를 써 버리지 않는다', async () => {
    const uid = await user()
    const { verifier, challenge } = pkce()
    const code = await createAppCode(db, uid, challenge)
    expect(await consumeAppCode(db, code, pkce().verifier)).toBeNull()
    expect(await consumeAppCode(db, code, 'too-short')).toBeNull()
    expect(await consumeAppCode(db, code, verifier)).toBe(uid)
    expect(await consumeAppCode(db, code, verifier)).toBeNull()
  })

  it('2분이 지난 코드는 받지 않고, 계정을 지우면 코드도 사라진다', async () => {
    const uid = await user()
    const { verifier, challenge } = pkce()
    const code = await createAppCode(db, uid, challenge)
    const raw = db
    await raw.prepare('UPDATE app_login_codes SET expires_at = ? WHERE user_id = ?').bind(Date.now() - 1, uid).run()
    expect(await consumeAppCode(db, code, verifier)).toBeNull()

    const uid2 = await user()
    await createAppCode(db, uid2, pkce().challenge)
    await raw.prepare('PRAGMA foreign_keys = ON').run()
    await raw.prepare('DELETE FROM users WHERE id = ?').bind(uid2).run()
    expect((await raw.prepare('SELECT COUNT(*) AS n FROM app_login_codes WHERE user_id = ?').bind(uid2).first<{ n: number }>())?.n).toBe(0)
  })
})
