/// <reference lib="dom" />
// 데스크톱 앱 계정 동기화 점검: 로컬 서버(wrangler dev, .dev.vars에 DEV_LOGIN=1)에 앱을 붙여
// 앱 로그인 교환(서버) → 기본 브라우저 로그인(점검에서는 메인이 주소를 따라감)·취소 → 첫 동기화(병합) → 다른 기기(API)와 주고받기 →
// 상대 기록 금고 → 같은 자리의 다른 데이터 → 다시 켜도 로그인 유지 → 로그아웃 뒤 세션 지움 → 연결 없이 켜기까지 본다.
//   npx electron-vite build && npx tsx scripts/e2e-desktop-cloud.mts [서버 주소]   (서버는 먼저 띄워 둔다)
// Discord 대신 개발용 로그인을 쓴다 (BA_TEST_LOGIN_PATH, 개발 빌드에서만). 앱 프로필도 테스트 폴더에 둔다.

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SYNC_CLIENT_VERSION } from '../src/core/sync/model'
import type { BaApi, CloudState } from '../src/preload/api'

declare global {
  interface Window {
    api: BaApi
  }
}

const base = (process.argv[2] ?? 'http://127.0.0.1:5191').replace(/\/$/, '')
const name = `desk${Date.now().toString(36)}`
const shots = resolve('tests/.cache/e2e-desktop-cloud-shots')
const root = resolve('tests/.cache/e2e-desktop-cloud')
rmSync(root, { recursive: true, force: true })
mkdirSync(join(root, 'BA-DATA'), { recursive: true })
mkdirSync(shots, { recursive: true })
// 명부는 작게 미리 넣어 둔다 (부대·인연 기록에 학생 키가 필요하다)
writeFileSync(
  join(root, 'BA-DATA', 'roster.json'),
  JSON.stringify({
    syncedAt: null,
    students: Array.from({ length: 12 }, (_, i) => {
      const key = String(10000 + i)
      return { key, ids: [10000 + i], name: `학생${i}`, baseName: `학생${i}`, variant: null, squad: i % 6 < 4 ? 'striker' : 'special', released: { jp: true, global: true }, aliases: [], order: i, icons: [], refs: [] }
    }),
  }),
)
const KEYS = Array.from({ length: 6 }, (_, i) => String(10000 + i))

let ok = 0
const fails: string[] = []
function check(cond: unknown, what: string) {
  if (cond) {
    ok++
    console.log(`  ✓ ${what}`)
  } else {
    fails.push(what)
    console.log(`  ✗ ${what}`)
  }
}

/** 다른 기기 흉내: 같은 개발용 이름으로 로그인한 API 세션 */
async function otherDevice() {
  const res = await fetch(`${base}/api/auth/dev-login?name=${name}`, { redirect: 'manual' })
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
  const get = async (path: string) => fetch(`${base}${path}`, { headers: { Cookie: cookie, 'X-BA-Client': String(SYNC_CLIENT_VERSION) } })
  const me = (await (await get('/api/me')).json()) as { csrf: string }
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) },
      body: JSON.stringify(body),
    })
  return { get, post }
}

/** site: 붙을 서버 (닿지 않는 주소로 인터넷 없이 켠 것을 흉내 낸다), hold: 로그인 주소를 열지 않음 (취소 점검) */
async function launch(site = base, hold = false): Promise<{ app: ElectronApplication; win: Page; errors: string[] }> {
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, BA_TEST_DATA_ROOT: root, BA_TEST_SITE_URL: site, BA_TEST_LOGIN_PATH: `/api/auth/dev-login?name=${name}`, BA_TEST_LOGIN_HOLD: hold ? '1' : '' },
  })
  const win = await app.firstWindow()
  const errors: string[] = []
  win.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  win.on('pageerror', (e) => errors.push(e.message))
  await win.waitForSelector('.shell', { timeout: 30_000 })
  return { app, win, errors }
}

const state = (win: Page) => win.evaluate(() => window.api.cloud!.getState())
async function waitState(win: Page, test: (s: CloudState) => boolean, what: string, timeout = 20_000) {
  const end = Date.now() + timeout
  let s = await state(win)
  while (!test(s) && Date.now() < end) {
    await win.waitForTimeout(200)
    s = await state(win)
  }
  check(test(s), `${what} (상태 ${s.status}, ${s.user?.name ?? '로그인 안 함'})`)
  return s
}
async function openSettings(win: Page) {
  await win.locator('nav').getByRole('button', { name: /^설정/ }).click()
  const head = win.locator('.setting-row-head', { hasText: '계정과 동기화' })
  await head.waitFor({ timeout: 10_000 })
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
}

try {
  console.log(`서버 ${base}, 사용자 ${name}`)
  // ── 0. 앱 로그인 교환 (서버): 브라우저 세션 없이 일회용 코드, 틀린 verifier·다시 쓰기·출처 없음 거절 ──
  {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const st = randomBytes(24).toString('base64url')
    const r = await fetch(`${base}/api/auth/dev-login?name=${name}&port=40001&challenge=${challenge}&state=${st}`, { redirect: 'manual' })
    const loc = new URL(r.headers.get('location') ?? '/', base)
    check(
      loc.host === '127.0.0.1:40001' && loc.pathname === '/callback' && loc.searchParams.get('state') === st && !r.headers.getSetCookie().some((c) => c.startsWith('__Host-ba_session=')),
      '앱 로그인은 브라우저 세션 없이 일회용 코드를 앱 수신 주소로',
    )
    const code = loc.searchParams.get('code') ?? ''
    const ex = (body: unknown, origin: string | null = base) =>
      fetch(`${base}/api/auth/app-exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify(body) })
    check((await ex({ code, verifier }, null)).status === 403, '출처 없는 교환 거절')
    check((await ex({ code, verifier: randomBytes(32).toString('base64url') })).status === 400, '틀린 verifier 거절 (코드는 그대로)')
    const good = await ex({ code, verifier })
    check(good.status === 200 && good.headers.getSetCookie().some((c) => c.startsWith('__Host-ba_session=')), '맞는 verifier면 세션 쿠키')
    check((await ex({ code, verifier })).status === 400, '같은 코드는 한 번만')
    const bad = await fetch(`${base}/api/auth/app-login?port=80&challenge=x&state=y`, { redirect: 'manual' })
    check(bad.status === 302 && bad.headers.get('location') === '/?login=error', '틀린 앱 값은 앱 쪽으로 돌려보내지 않음')
  }

  // ── 1. 브라우저에서 끝내지 않은 로그인은 취소할 수 있다 ──
  let { app, win, errors } = await launch(base, true)
  await openSettings(win)
  await win.getByRole('button', { name: 'Discord로 로그인' }).first().click()
  await waitState(win, (s) => s.signingIn, '로그인을 누르면 브라우저에서 끝내기를 기다림')
  await win.screenshot({ path: join(shots, '00-waiting.png') })
  await win.locator('#set-cloud-body').getByRole('button', { name: '취소' }).click()
  await waitState(win, (s) => !s.signingIn && s.status === 'signed-out' && !s.user, '취소하면 로그인하지 않은 상태로')
  await app.close()

  // ── 2. 처음 켬: 로그인 전 기록 → 기본 브라우저 로그인 → 병합 ──
  ;({ app, win, errors } = await launch())
  const first = await state(win)
  check((await win.evaluate(() => window.api.platform)) === 'electron' && first.status === 'signed-out', '앱에 계정 동기화가 있고 처음에는 로그인하지 않은 상태')
  await win.evaluate((slots) => window.api.saveSquad({ name: '앱에서 만든 부대', role: 'attack', slots }), KEYS)
  await openSettings(win)
  await win.screenshot({ path: join(shots, '01-signed-out.png') })
  await win.getByRole('button', { name: 'Discord로 로그인' }).first().click()
  await waitState(win, (s) => s.user?.name === `개발 ${name}` && s.status === 'idle' && !!s.lastSyncedAt, '브라우저 로그인(루프백 + PKCE)으로 로그인하고 첫 동기화를 마침')
  await win.screenshot({ path: join(shots, '02-signed-in.png') })

  const other = await otherDevice()
  type Rec = { kind: string; id: string; data: Record<string, unknown> | null; deleted?: boolean }
  const pull = async () => ((await (await other.get(`/api/sync/pull?since=0`)).json()) as { changes: Rec[] }).changes
  check((await pull()).some((r) => r.kind === 'squad' && r.data?.name === '앱에서 만든 부대'), '로그인 전에 만든 부대가 서버에 올라감 (병합)')

  // ── 2. 다른 기기에서 만든 것을 받고, 앱에서 바꾼 것을 올린다 ──
  const webSquad = randomUUID()
  const pushed = await other.post('/api/sync/push', {
    changes: [{ kind: 'squad', id: webSquad, baseVersion: 0, op: 'upsert', data: { name: '웹에서 만든 부대', role: 'defense', slots: [...KEYS].reverse(), updatedAt: new Date().toISOString() } }],
  })
  check(pushed.ok, '다른 기기에서 부대를 올림')
  await win.evaluate(() => window.api.cloud!.syncNow())
  const squads = await win.evaluate(() => window.api.getSquads())
  check(squads.squads.some((s) => s.id === webSquad && s.name === '웹에서 만든 부대'), '다른 기기의 부대를 앱이 받아 저장함 (메인의 적용 검사 통과)')

  const today = await win.evaluate(() => new Date().toLocaleDateString('sv-SE'))
  await win.evaluate(([key, date]) => window.api.grantBond({ type: 'talk', key, date }), [KEYS[0], today] as const)
  // 바꾸면 몇 초 뒤 저절로 동기화한다 (지금 동기화를 누르지 않는다)
  const end = Date.now() + 15_000
  let bondUp = false
  while (!bondUp && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 500))
    bondUp = (await pull()).some((r) => r.kind === 'bondDay' && r.id === today && (r.data?.talk as string[] | undefined)?.includes(KEYS[0]))
  }
  check(bondUp, '앱에서 말 걸기(인연)를 하면 몇 초 뒤 저절로 서버에 올라감')

  // 다른 기기에서 고친 것은 앱 창을 다시 누르면(마지막 동기화에서 30초 넘게 지났을 때) 받는다
  const focusSquad = randomUUID()
  await other.post('/api/sync/push', {
    changes: [{ kind: 'squad', id: focusSquad, baseVersion: 0, op: 'upsert', data: { name: '창 누르면 오는 부대', role: 'attack', slots: KEYS, updatedAt: new Date().toISOString() } }],
  })
  const lastSync = Date.parse((await state(win)).lastSyncedAt ?? new Date().toISOString())
  await new Promise((r) => setTimeout(r, Math.max(0, lastSync + 31_000 - Date.now())))
  const hasFocusSquad = async () => (await win.evaluate(() => window.api.getSquads())).squads.some((x) => x.id === focusSquad)
  const beforeFocus = await hasFocusSquad()
  await win.evaluate(() => window.dispatchEvent(new Event('focus')))
  let arrived = false
  for (let i = 0; i < 40 && !arrived; i++) {
    await new Promise((r) => setTimeout(r, 250))
    arrived = await hasFocusSquad()
  }
  check(!beforeFocus && arrived, `앱 창을 다시 누르면 다른 기기의 변경을 받음 (누르기 전 ${beforeFocus ? '이미 있음' : '없음'})`)

  // ── 3. 상대 기록 금고: 기기 등록 → 켜기 → 상대 기록이 잠겨서 올라감 ──
  const devices = (await (await other.get('/api/devices')).json()) as { devices?: Array<{ name: string }> } | Array<{ name: string }>
  const list = Array.isArray(devices) ? devices : (devices.devices ?? [])
  check(list.some((d) => d.name === 'PC 앱 · Windows'), '금고용 기기 등록 (이름 "PC 앱 · Windows")')
  const code = await win.evaluate(() => window.api.cloud!.vault.setup('desktop-e2e-password-1234'))
  check(typeof code === 'string' && code.length > 10, '앱에서 상대 기록 동기화를 켬 (복구 코드 받음)')
  const seasonId = await win.evaluate(async () => (await window.api.getData()).seasons[0]?.id ?? (await window.api.ensureScratchSeason()).id)
  await win.evaluate((sid) => window.api.saveOpponent({ seasonId: sid, name: '앱 상대' }), seasonId)
  await win.evaluate(() => window.api.cloud!.syncNow())
  const vault = (await (await other.get('/api/vault')).json()) as { on?: boolean; epoch?: number }
  const items = vault.on ? ((await (await other.get(`/api/vault/pull?epoch=${vault.epoch}&since=0`)).json()) as { items?: unknown[] }).items ?? [] : []
  check(vault.on === true && items.length > 0, `상대 기록이 금고에 잠겨 올라감 (항목 ${items.length}개)`)
  check(!JSON.stringify(items).includes('앱 상대'), '서버의 금고 항목에 상대 이름이 평문으로 없음')
  await win.screenshot({ path: join(shots, '03-synced.png') })
  check(errors.length === 0, `화면 오류 없음${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`)
  await app.close()

  // ── 4. 같은 자리에 다른 데이터 묶음(다른 dataId, 부대 없음)을 넣어도 서버 기록을 지우지 않고 병합한다 ──
  const dataFile = join(root, 'BA-DATA', 'data.json')
  writeFileSync(dataFile, JSON.stringify({ ...JSON.parse(readFileSync(dataFile, 'utf8')), dataId: randomUUID() }))
  const squadsFile = join(root, 'BA-DATA', 'squads.json')
  writeFileSync(squadsFile, JSON.stringify({ ...JSON.parse(readFileSync(squadsFile, 'utf8')), squads: [] }))
  ;({ app, win, errors } = await launch())
  const before = (await state(win)).lastSyncedAt
  await waitState(win, (s) => s.user?.name === `개발 ${name}` && s.status === 'idle' && s.lastSyncedAt !== before, '다른 데이터 묶음으로 켜고 동기화')
  const live = (await pull()).filter((r) => r.kind === 'squad' && !r.deleted).map((r) => r.data?.name)
  check(live.includes('앱에서 만든 부대') && live.includes('웹에서 만든 부대'), `바뀐 데이터 묶음이 서버 부대를 지우지 않음 (서버: ${live.join(', ')})`)
  check((await win.evaluate(() => window.api.getSquads())).squads.length >= 2, '서버 부대를 다시 받아 옴 (병합)')

  // ── 5. 다시 켜면 로그인이 이어지고, 로그아웃하면 로그인 세션을 지운다 ──
  await waitState(win, (s) => s.user?.name === `개발 ${name}` && s.status === 'idle', '다시 켜도 로그인이 이어짐')
  await openSettings(win)
  await win.locator('#set-cloud-body').getByRole('button', { name: '로그아웃' }).click()
  const dialog = win.getByRole('dialog', { name: '로그아웃' })
  await dialog.getByRole('button', { name: '로그아웃' }).click()
  await waitState(win, (s) => s.status === 'signed-out' && !s.user, '로그아웃')
  check((await win.evaluate(() => window.api.getSquads())).squads.length >= 2, '로그아웃해도 이 PC의 기록은 그대로 (지우기를 고르지 않음)')
  await win.screenshot({ path: join(shots, '04-signed-out-again.png') })
  await app.close()
  ;({ app, win, errors } = await launch())
  await win.waitForTimeout(1500)
  check((await state(win)).status === 'signed-out', '로그아웃한 뒤 다시 켜면 로그인하지 않은 상태 (세션 쿠키를 지움)')
  check(errors.length === 0, `화면 오류 없음${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`)
  await app.close()

  // ── 6. 서버에 닿지 않을 때 켜기: 알림 없이 로그인하지 않은 상태로 두고, 기록은 그대로 쓴다 ──
  ;({ app, win, errors } = await launch('http://127.0.0.1:9'))
  await win.waitForTimeout(2500)
  const offline = await state(win)
  check(offline.status === 'signed-out' && !offline.notice, `연결 없이 켜도 오류 알림 없음 (상태 ${offline.status}${offline.notice ? `, 알림 ${offline.notice.text}` : ''})`)
  check((await win.evaluate(() => window.api.getSquads())).squads.length >= 2, '연결 없이도 이 PC의 기록을 씀')
  await app.close()
} catch (e) {
  fails.push(`중단: ${(e as Error).message}`)
  console.log(`  ✗ 중단: ${(e as Error).stack}`)
}

console.log(`\n확인 ${ok}개, 문제 ${fails.length}개`)
if (fails.length) {
  for (const f of fails) console.log(`  - ${f}`)
  process.exit(1)
}
