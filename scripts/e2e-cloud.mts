/// <reference lib="dom" />
// 로그인·서버 동기화 점검: 로컬 서버(wrangler dev + 로컬 D1)를 실제 Chrome 두 개(두 기기)로 조작한다.
//   npm run test:cloud   (웹 빌드 → 로컬 DB 준비 → 서버를 띄워 점검하고 끈다. .dev.vars에 DEV_LOGIN=1 필요)
//   npx tsx scripts/e2e-cloud.mts [주소]   (이미 띄운 서버에 붙을 때)
// Discord 대신 개발용 로그인(/api/auth/dev-login, localhost에서만)을 쓴다. 매번 새 사용자 이름을 써서 이전 실행과 섞이지 않는다.

import { chromium, type BrowserContext, type Page } from 'playwright-core'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SYNC_CLIENT_VERSION } from '../src/core/sync/model'

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '')

/** 서버가 없으면 직접 띄운다 (끝나면 프로세스 트리째 끈다) */
let server: ChildProcess | null = null
async function reachable(): Promise<boolean> {
  try {
    return (await fetch(`${base}/api/me`)).status === 401
  } catch {
    return false
  }
}
if (!(await reachable())) {
  if (!existsSync('.dev.vars')) throw new Error('.dev.vars에 DEV_LOGIN=1이 있어야 개발용 로그인을 쓸 수 있어요.')
  const port = new URL(base).port || '8787'
  // --host: 설정의 routes(실제 도메인) 대신 로컬 주소로 요청을 받게 한다. 개발용 로그인은 localhost에서만 열리기 때문
  // --test-scheduled: /__scheduled 로 예약 작업(공유 통계 계산)을 바로 돌릴 수 있게
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', port, '--ip', '127.0.0.1', '--host', `127.0.0.1:${port}`, '--test-scheduled'], {
    stdio: 'ignore',
  })
  for (let i = 0; i < 60 && !(await reachable()); i++) await new Promise((r) => setTimeout(r, 1000))
  if (!(await reachable())) throw new Error('로컬 서버를 띄우지 못했어요.')
}
function stopServer() {
  if (!server?.pid) return
  try {
    execFileSync('taskkill', ['/pid', String(server.pid), '/t', '/f'], { stdio: 'ignore' })
  } catch {
    server.kill()
  }
}
const shots = resolve('tests/.cache/e2e-cloud-shots')
mkdirSync(shots, { recursive: true })
const fixtures = readdirSync('tests/fixtures').map((f) => resolve('tests/fixtures', f))
const run = Date.now().toString(36)
const userA = `t${run}`
const userB = `o${run}`

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const problems: string[] = []
const ok = (s: string) => console.log(`  ✓ ${s}`)
const fail = (s: string) => {
  problems.push(s)
  console.log(`  ✗ ${s}`)
}

// 기기마다 다른 IP로 보이게 한다: 로컬 서버에는 실제 IP 헤더가 없어 모든 기기가 한 IP로 잡히고, IP별 요청 제한(1분 120번)에 걸린다.
// 운영에서는 Cloudflare가 이 헤더를 직접 채운다
/** 베타 안내(웹, 처음 한 번)를 이미 본 브라우저로 시작한다 (안내는 웹 점검 e2e-web이 확인) */
const seenBeta = () => {
  try {
    localStorage.setItem('ba.betaNotice', '1')
  } catch {
    // about:blank 등 저장소가 없는 문서
  }
}
let ipN = 0
const fakeIp = () => ({ 'CF-Connecting-IP': `10.0.0.${++ipN}` })

async function device(label: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 }, locale: 'ko-KR', extraHTTPHeaders: fakeIp() })
  await ctx.addInitScript(seenBeta)
  await ctx.route(/^https:\/\/schaledb\.com\/images\/student\/icon\/(\d+)\.webp$/, async (route) => {
    const file = join('tests/.cache/icons', `${/(\d+)\.webp$/.exec(route.request().url())![1]}.webp`)
    if (existsSync(file)) await route.fulfill({ status: 200, contentType: 'image/webp', body: readFileSync(file), headers: { 'access-control-allow-origin': '*' } })
    else await route.continue()
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(`[${label}] ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of (401|403)|ERR_FAILED/.test(m.text())) problems.push(`[${label} console] ${m.text()}`)
  })
  await page.goto(base)
  await page.waitForSelector('.shell', { timeout: 30_000 })
  return { ctx, page }
}

const nav = async (page: Page, label: string) => {
  await page.locator('nav').getByRole('button', { name: new RegExp(`^${label}`) }).click()
  // 설정은 줄을 펼쳐야 안의 버튼이 보인다: 점검에서는 모두 펼친다 (펼친 줄은 기억되어 다음에도 열려 있다)
  if (label === '설정') {
    const closed = page.locator('.setting-row-head[aria-expanded="false"]')
    while (await closed.count()) await closed.first().click()
  }
}
const status = (page: Page) => page.locator('.sidebar-status').innerText()
async function waitSynced(page: Page, timeout = 30_000) {
  await page.waitForFunction(() => /동기화됨/.test(document.querySelector('.sidebar-status')?.textContent ?? ''), null, { timeout })
}
async function login(page: Page, name: string) {
  await page.goto(`${base}/api/auth/dev-login?name=${name}`)
  await page.waitForSelector('.shell', { timeout: 30_000 })
}
const battleCount = async (page: Page) => {
  await nav(page, '대전 분석')
  await page.waitForTimeout(300)
  return page.locator('.battle-item').count()
}

// 테스트 시즌은 먼 미래 연도에 만든다 (실행마다 달라서 이전 실행과 기간이 겹치지 않는다)
const year = 2100 + (Date.now() % 700)

try {
  console.log(`서버: ${base}`)
  // ── 공식 시즌 API: 공개 목록, 관리자(개발용 admin 계정) 만들기·고치기·보관, 일반 사용자 거절 ──
  {
    const C = await browser.newContext({ extraHTTPHeaders: fakeIp() })
    await C.addInitScript(seenBeta)
    const page = await C.newPage()
    const pub = await page.request.get(`${base}/api/seasons`)
    const list0 = (await pub.json()) as { version: number; seasons: Array<{ id: string; name: string; archived: boolean }> }
    if (pub.status() === 200 && /public/.test(pub.headers()['cache-control'] ?? '') && Array.isArray(list0.seasons)) ok('공개 시즌 목록 (로그인 없이)')
    else fail(`공개 시즌 목록이 이상해요: ${pub.status()} ${pub.headers()['cache-control']}`)

    await page.goto(`${base}/api/auth/dev-login?name=admin${run}`)
    const meAdmin = (await (await page.request.get(`${base}/api/me`)).json()) as { csrf: string; isAdmin: boolean }
    const h = { Origin: base, 'X-CSRF-Token': meAdmin.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) }
    // 이전 실행이 남긴 시즌은 보관해 둔다: 아래 기기 A가 "고를 시즌이 없는" 상태에서 시작해야 한다
    for (const s of list0.seasons.filter((x) => !x.archived)) await page.request.patch(`${base}/api/admin/seasons/${s.id}`, { headers: h, data: { archived: true } })
    const created = await page.request.post(`${base}/api/admin/seasons`, { headers: h, data: { region: 'global', name: '테스트 시즌', startsOn: `${year}-01-01`, endsOn: `${year}-01-14` } })
    const season = (await created.json()) as { id: string }
    const overlap = await page.request.post(`${base}/api/admin/seasons`, { headers: h, data: { region: 'global', name: '겹침', startsOn: `${year}-01-10`, endsOn: `${year}-01-20` } })
    const renamed = await page.request.patch(`${base}/api/admin/seasons/${season.id}`, { headers: h, data: { name: '테스트 시즌 (고침)' } })
    const list1 = (await (await page.request.get(`${base}/api/seasons`)).json()) as typeof list0
    if (meAdmin.isAdmin && created.status() === 200 && overlap.status() === 409 && renamed.status() === 200 && list1.version > list0.version && list1.seasons.some((s) => s.id === season.id && s.name === '테스트 시즌 (고침)')) {
      ok('관리자: 시즌 만들기·이름 고치기, 기간 겹침 거절')
    } else fail(`관리자 시즌 편집 결과: admin=${meAdmin.isAdmin} ${created.status()} ${overlap.status()} ${renamed.status()}`)

    // 공식 시즌을 가리키는 전투는 동기화로 저장할 수 있다
    const pushed = await page.request.post(`${base}/api/sync/push`, {
      headers: h,
      data: {
        changes: [
          {
            kind: 'battle',
            id: crypto.randomUUID(),
            baseVersion: 0,
            op: 'upsert',
            data: {
              seasonId: season.id,
              createdAt: '2026-10-15T00:00:00Z',
              fileHash: 'b'.repeat(64),
              panelHash: '',
              left: { role: 'attack', outcome: 'win', slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 1), damage: 1 })) },
              right: { role: 'defense', outcome: 'lose', slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 7), damage: 1 })) },
            },
          },
        ],
      },
    })
    const pushStatus = ((await pushed.json()) as { results: Array<{ status: string }> }).results[0]?.status
    if (pushStatus === 'ok') ok('공식 시즌을 가리키는 전투 저장')
    else fail(`공식 시즌 전투 저장 결과: ${pushStatus}`)

    const archived = await page.request.patch(`${base}/api/admin/seasons/${season.id}`, { headers: h, data: { archived: true } })
    const list2 = (await (await page.request.get(`${base}/api/seasons`)).json()) as typeof list0
    if (archived.status() === 200 && list2.seasons.find((s) => s.id === season.id)?.archived) ok('시즌 보관 (목록에는 남음)')
    else fail(`시즌 보관 결과: ${archived.status()}`)

    // 일반 사용자는 거절
    await C.clearCookies()
    await page.goto(`${base}/api/auth/dev-login?name=user${run}`)
    const meUser = (await (await page.request.get(`${base}/api/me`)).json()) as { csrf: string; isAdmin: boolean }
    const denied = await page.request.post(`${base}/api/admin/seasons`, {
      headers: { Origin: base, 'X-CSRF-Token': meUser.csrf },
      data: { region: 'global', name: '몰래', startsOn: `${year + 1}-01-01`, endsOn: `${year + 1}-01-14` },
    })
    if (!meUser.isAdmin && denied.status() === 403) ok('일반 사용자는 시즌을 만들 수 없음')
    else fail(`일반 사용자 결과: admin=${meUser.isAdmin} ${denied.status()}`)
    await C.close()
  }

  // ── 기기 A: 로그인 전 기록 → 로그인하면 계정에 합쳐진다 ──
  const A = await device('A')
  if (/로그인 안 함/.test(await status(A.page))) ok('로그인 전 상태 표시')
  else fail(`로그인 전 상태가 이상해요: ${await status(A.page)}`)
  await A.page.locator('main').getByRole('button', { name: /학생 명부 동기화/ }).click()
  await A.page.getByText(/학생 \d+명을 동기화했어요/).waitFor({ timeout: 180_000 })
  await A.page.waitForFunction(() => !document.body.innerText.includes('학생 아이콘 준비 중'), null, { timeout: 120_000 })
  await A.page.locator('.dropzone input[type=file]').setInputFiles(fixtures)
  await A.page.waitForFunction(
    (n) => [...document.querySelectorAll('.queue-item')].length === n && ![...document.querySelectorAll('.queue-item')].some((el) => /대기|인식 중/.test(el.textContent ?? '')),
    fixtures.length,
    { timeout: 180_000 },
  )
  if (await A.page.getByText(/고를 시즌이 없어서/).count()) ok('시즌이 없으면 임시 기록에 저장한다고 안내')
  else fail('고를 시즌이 없을 때 안내가 보이지 않아요')
  await A.page.getByRole('button', { name: /모두 저장/ }).click()
  await A.page.waitForFunction(() => ![...document.querySelectorAll('.queue .badge')].some((b) => /저장 가능|저장 중/.test(b.textContent ?? '')), null, { timeout: 60_000 })
  const saved = await battleCount(A.page)
  if (saved > 0 && (await A.page.locator('.season-tab.legacy', { hasText: '임시 기록' }).count()) === 1) ok(`로그인 전 저장 ${saved}건 (임시 기록)`)
  else fail(`로그인 전 저장 결과가 이상해요: ${saved}건`)

  await login(A.page, userA)
  await waitSynced(A.page)
  ok(`로그인 후 동기화 (${await status(A.page)})`)
  await nav(A.page, '설정')
  await A.page.locator('#set-cloud').scrollIntoViewIfNeeded()
  await A.page.screenshot({ path: join(shots, '01-settings-signed-in.png') })

  // 위조 요청은 거절
  const me = await (await A.page.request.get(`${base}/api/me`)).json()
  const noToken = await A.page.request.post(`${base}/api/sync/push`, { headers: { Origin: base }, data: { changes: [] } })
  const badOrigin = await A.page.request.post(`${base}/api/sync/push`, { headers: { Origin: 'https://evil.example', 'X-CSRF-Token': me.csrf }, data: { changes: [] } })
  const good = await A.page.request.post(`${base}/api/sync/push`, { headers: { Origin: base, 'X-CSRF-Token': me.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) }, data: { changes: [] } })
  if (noToken.status() === 403 && badOrigin.status() === 403 && good.status() === 200) ok('CSRF 토큰·출처 확인')
  else fail(`CSRF 확인 결과: ${noToken.status()} ${badOrigin.status()} ${good.status()}`)
  // 레코드 뜻이 바뀌기 전의 옛 앱(버전 헤더 없음)은 쓰지 못한다
  const outdated = await A.page.request.post(`${base}/api/sync/push`, { headers: { Origin: base, 'X-CSRF-Token': me.csrf }, data: { changes: [] } })
  // 받기도 막는다: 옛 앱은 모르는 필드를 버린 채 받아 두고, 새로고침 뒤 그 기록을 고치면 서버의 새 필드까지 지운다
  const outdatedPull = await A.page.request.get(`${base}/api/sync/pull?since=0`)
  const newerPull = await A.page.request.get(`${base}/api/sync/pull?since=0`, { headers: { 'X-BA-Client': String(SYNC_CLIENT_VERSION + 1) } })
  const currentPull = await A.page.request.get(`${base}/api/sync/pull?since=0`, { headers: { 'X-BA-Client': String(SYNC_CLIENT_VERSION) } })
  if (outdated.status() === 426 && outdatedPull.status() === 426 && newerPull.status() === 503 && currentPull.status() === 200)
    ok('옛 앱의 동기화 받기·쓰기 거절 (새로고침 안내), 서버보다 새 앱도 멈춤')
  else fail(`옛 앱 결과: 쓰기 ${outdated.status()}, 받기 ${outdatedPull.status()}, 새 앱 ${newerPull.status()}, 지금 앱 ${currentPull.status()}`)

  // ── 기기 B: 같은 계정으로 로그인하면 기록이 온다 ──
  const B = await device('B')
  await login(B.page, userA)
  await waitSynced(B.page)
  const onB = await battleCount(B.page)
  if (onB === saved) ok(`다른 기기에서 받기 (${onB}건)`)
  else fail(`다른 기기의 기록 수가 달라요: ${onB} (A ${saved})`)
  const imageDisabled = await B.page.getByRole('button', { name: '원본 보기' }).first().isDisabled()
  if (imageDisabled) ok('이미지는 기기마다 따로 (받은 기록은 원본 없음)')
  else fail('받은 기록에 원본 보기가 켜져 있어요')
  // 새 기기: 기록을 받았는데 명부가 비어 있으면 명부도 자동으로 받는다 (학생 아이콘이 보이게)
  await B.page.getByText(/학생 \d+명을 동기화했어요/).waitFor({ timeout: 180_000 })
  await nav(B.page, '조합 통계')
  await nav(B.page, '대전 분석')
  const icons = await B.page.locator('.battle-item img.student-icon').count()
  if (icons > 0) ok(`새 기기에서 명부 자동 동기화 (아이콘 ${icons}개)`)
  else fail('새 기기에서 학생 아이콘이 보이지 않아요')
  await B.page.screenshot({ path: join(shots, '02-device-b.png') })

  // 받은 기록(원본 없음)에 같은 스크린샷을 다시 넣으면 기록은 늘리지 않고 원본만 붙인다 (이미지는 이 기기에만)
  {
    const viewable = () => B.page.getByRole('button', { name: '원본 보기', disabled: false }).count()
    const before = await viewable()
    await nav(B.page, '가져오기')
    // 저장된(리포트로 인식된) 파일 하나: A가 저장한 기록의 파일 중 첫 번째
    const records = ((await (await B.page.request.get(`${base}/api/account/export`)).json()) as { records: Array<{ kind: string; data: { fileHash?: string } }> }).records
    const savedOnA = new Set(records.filter((r) => r.kind === 'battle').map((r) => r.data.fileHash))
    const { createHash } = await import('node:crypto')
    const shot = fixtures.find((f) => savedOnA.has(createHash('sha256').update(readFileSync(f)).digest('hex')))!
    await B.page.locator('.dropzone input[type=file]').setInputFiles(shot)
    await B.page.getByRole('button', { name: '원본 붙이기' }).waitFor({ timeout: 120_000 })
    await B.page.getByRole('button', { name: '원본 붙이기' }).click()
    await B.page.getByText(/원본 이미지를 붙였어요/).waitFor({ timeout: 30_000 })
    await nav(B.page, '대전 분석')
    const after = await viewable()
    const count = await battleCount(B.page)
    if (after === before + 1 && count === onB) ok('받은 기록에 같은 스크린샷으로 원본만 붙이기 (기록 수 그대로)')
    else fail(`원본 붙이기가 이상해요: 원본 보기 ${before} → ${after}, 기록 ${onB} → ${count}`)
  }

  // B에서 지우면 A에도
  await B.page.getByRole('button', { name: '삭제', exact: true }).first().click()
  await B.page.getByRole('dialog').getByRole('button', { name: '삭제' }).click()
  await B.page.waitForTimeout(500)
  await nav(B.page, '설정')
  await B.page.getByRole('button', { name: /지금 동기화/ }).click()
  await waitSynced(B.page)
  await nav(A.page, '설정')
  await A.page.getByRole('button', { name: /지금 동기화/ }).click()
  await waitSynced(A.page)
  const afterDelete = await battleCount(A.page)
  if (afterDelete === saved - 1) ok('삭제가 다른 기기로 전달')
  else fail(`삭제 전달 실패: A ${afterDelete}건 (기대 ${saved - 1})`)

  // 내 부대 (매치업 찾기 프리셋): A에서 저장하면 B로 온다. 편성은 A의 기록에 나온 학생으로
  {
    type SquadApi = {
      api: {
        getData(): Promise<{ battles: Array<{ left: { slots: Array<{ studentKey: string | null }> } }> }>
        saveSquad(input: { name: string; role: 'attack' | 'defense'; slots: Array<string | null> }): Promise<unknown>
        getSquads(): Promise<{ squads: Array<{ name: string; slots: Array<string | null> }> }>
      }
    }
    const savedSlots = await A.page.evaluate(async () => {
      const api = (window as unknown as SquadApi).api
      const slots = (await api.getData()).battles[0].left.slots.map((s) => s.studentKey)
      await api.saveSquad({ name: 'e2e 부대', role: 'attack', slots })
      return slots
    })
    await nav(A.page, '설정')
    await A.page.getByRole('button', { name: /지금 동기화/ }).click()
    await waitSynced(A.page)
    await nav(B.page, '설정')
    await B.page.getByRole('button', { name: /지금 동기화/ }).click()
    await waitSynced(B.page)
    const onBSquads = await B.page.evaluate(async () => (await (window as unknown as SquadApi).api.getSquads()).squads)
    if (onBSquads.length === 1 && onBSquads[0].name === 'e2e 부대' && JSON.stringify(onBSquads[0].slots) === JSON.stringify(savedSlots)) ok('내 부대가 다른 기기로 동기화')
    else fail(`내 부대 동기화가 이상해요: B ${JSON.stringify(onBSquads)}`)
  }

  // 서버 데이터 내려받기
  await nav(A.page, '설정')
  const [download] = await Promise.all([A.page.waitForEvent('download'), A.page.getByRole('button', { name: /서버 데이터 파일로 받기/ }).click()])
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8')) as { records: Array<{ kind: string }> }
  const exportedBattles = exported.records.filter((r) => r.kind === 'battle').length
  const exportedSquads = exported.records.filter((r) => r.kind === 'squad').length
  if (exportedBattles === saved - 1 && exportedSquads === 1) ok(`서버 데이터 내려받기 (전투 ${exportedBattles}건, 내 부대 ${exportedSquads}개)`)
  else fail(`내려받은 기록 수가 이상해요: 전투 ${exportedBattles}, 내 부대 ${exportedSquads}`)

  // ── 계정 전환: A 기기(주인 userA)에서 userB로 로그인 → 확인 요청 → 바꾸기 ──
  await login(A.page, userB)
  await nav(A.page, '설정')
  await A.page.getByText(/다른 계정으로 동기화하던 기록이 있어요/).waitFor({ timeout: 15_000 })
  ok('다른 계정 로그인 시 자동 업로드하지 않고 확인 요청')
  await A.page.screenshot({ path: join(shots, '03-account-mismatch.png') })
  await A.page.getByRole('button', { name: /이 계정 기록으로 바꾸기/ }).click()
  await A.page.getByRole('dialog').getByRole('button', { name: /이 기기 기록 지우고 받기/ }).click()
  await waitSynced(A.page)
  const switched = await battleCount(A.page)
  if (switched === 0) ok('다른 계정으로 바꾸면 그 계정 기록(빈 계정)으로')
  else fail(`계정을 바꿨는데 기록이 ${switched}건 남았어요`)

  // ── 로그아웃 + 이 기기 기록 지우기 ──
  await login(B.page, userA)
  await waitSynced(B.page)
  await nav(B.page, '설정')
  // 로그아웃 요청이 실패하면 로그아웃했다고 하지 않고, 이 기기 기록도 지우지 않는다
  await B.page.route('**/api/auth/logout', (r) => r.abort())
  await B.page.getByRole('button', { name: '로그아웃' }).click()
  await B.page.getByRole('dialog').getByLabel(/이 기기의 기록도 지우기/).check()
  await B.page.getByRole('dialog').getByRole('button', { name: '로그아웃' }).click()
  await B.page.getByText(/로그아웃하지 못했어요/).waitFor({ timeout: 15_000 })
  await B.page.getByRole('dialog').getByRole('button', { name: '취소' }).click()
  if (/동기화됨/.test(await status(B.page)) && (await battleCount(B.page)) === saved - 1) ok('로그아웃 실패 시 로그인·기록 유지')
  else fail(`로그아웃 실패 처리 이상: ${await status(B.page)}`)
  await B.page.unroute('**/api/auth/logout')
  await nav(B.page, '설정')
  await B.page.getByRole('button', { name: '로그아웃' }).click()
  await B.page.getByRole('dialog').getByLabel(/이 기기의 기록도 지우기/).check()
  await B.page.getByRole('dialog').getByRole('button', { name: '로그아웃' }).click()
  await B.page.getByText(/로그아웃하고 이 기기의 기록을 지웠어요/).waitFor({ timeout: 15_000 })
  if ((await battleCount(B.page)) === 0) ok('로그아웃하며 이 기기 기록 지우기')
  else fail('로그아웃 후 기록이 남았어요')

  // 다시 로그인하면 서버 기록이 돌아온다 (브라우저 초기화 상황)
  await login(B.page, userA)
  await waitSynced(B.page)
  const back = await battleCount(B.page)
  if (back === saved - 1) ok(`다시 로그인하면 기록 복구 (${back}건)`)
  else fail(`다시 로그인했는데 ${back}건이에요`)

  // ── 관리자 화면에서 공식 시즌 만들기 → 사용자 기기에서 이전 기록(임시 기록)을 그 시즌으로 옮기기 ──
  const AD = await device('admin')
  await login(AD.page, `admin${run}`)
  await nav(AD.page, '관리')
  const uiSeason = `UI 시즌 ${run}`
  await AD.page.getByRole('button', { name: /새 시즌/ }).click()
  const form = AD.page.getByRole('dialog')
  await form.getByLabel('이름', { exact: true }).fill(uiSeason)
  await form.getByLabel('시작일').fill(`${year}-03-01`)
  await form.getByLabel(/종료일/).fill(`${year}-03-14`)
  await form.getByRole('button', { name: '만들기' }).click()
  await AD.page.getByText(/시즌을 만들었어요/).waitFor({ timeout: 15_000 })
  const uiRow = AD.page.locator('table.data tbody tr', { hasText: uiSeason })
  if ((await uiRow.count()) === 1) ok('관리자 화면에서 시즌 만들기')
  else fail('관리자 화면에 만든 시즌이 보이지 않아요')
  await AD.page.screenshot({ path: join(shots, '06-admin-seasons.png') })
  const officialList = (await (await AD.page.request.get(`${base}/api/seasons?fresh=${Date.now()}`)).json()) as { seasons: Array<{ id: string; name: string }> }
  const uiSeasonId = officialList.seasons.find((s) => s.name === uiSeason)?.id ?? ''
  if (!(await B.page.locator('nav').getByRole('button', { name: /^관리/ }).count())) ok('일반 사용자에게는 관리 메뉴가 없음')
  else fail('일반 사용자에게 관리 메뉴가 보여요')

  await nav(B.page, '대전 분석')
  await B.page.getByRole('button', { name: '시즌 목록 새로고침' }).click()
  await B.page.locator('.season-tab', { hasText: uiSeason }).waitFor({ timeout: 15_000 })
  await B.page.locator('.season-tab', { hasText: '임시 기록' }).click()
  await B.page.getByRole('button', { name: /공식 시즌으로 옮기기/ }).click()
  await B.page.getByRole('dialog').getByLabel('옮길 시즌').selectOption(uiSeasonId)
  await B.page.waitForTimeout(400) // 탭 색 전환이 끝난 뒤 찍는다
  await B.page.screenshot({ path: join(shots, '07-move-dialog.png') })
  await B.page.getByRole('dialog').getByRole('button', { name: '옮기기' }).click()
  await B.page.getByText(/건을 .*옮겼어요/).waitFor({ timeout: 15_000 })
  const legacyLeft = await B.page.locator('.season-tab', { hasText: '임시 기록' }).count()
  const movedHere = await battleCount(B.page)
  await nav(B.page, '설정')
  await B.page.getByRole('button', { name: /지금 동기화/ }).click()
  await waitSynced(B.page)
  type Exported = { records: Array<{ kind: string; data: { seasonId?: string; aliases?: string[] } }> }
  const exportB = async () => ((await (await B.page.request.get(`${base}/api/account/export`)).json()) as Exported).records
  const serverBattles = (await exportB()).filter((r) => r.kind === 'battle')
  if (!legacyLeft && movedHere === saved - 1 && serverBattles.length === saved - 1 && serverBattles.every((r) => r.data.seasonId === uiSeasonId)) {
    ok(`이전 기록을 공식 시즌으로 옮기기 (${movedHere}건, 서버에도 반영)`)
  } else fail(`옮기기 결과가 이상해요: 임시 기록 탭 ${legacyLeft}개, 이 시즌 ${movedHere}건, 서버 ${serverBattles.length}건`)
  await nav(B.page, '대전 분석')
  await B.page.waitForTimeout(400)
  await B.page.screenshot({ path: join(shots, '08-after-move.png') })

  // ── 공유 통계: 조합 통계 화면의 스위치로 켜고(처음엔 설명 확인) 끈다 ──
  type Me = { csrf: string; statsSeasons: string[]; user: { id: string; name: string } }
  // 관리 화면의 가명 코드 (worker/ids.ts personCode: 서버 사용자 번호의 앞 10자)
  const codeOf = (userId: string) => userId.replace(/-/g, '').slice(0, 10)
  const meOf = async (p: Page) => (await (await p.request.get(`${base}/api/me`)).json()) as Me
  await nav(B.page, '조합 통계')
  const shareSwitch = B.page.getByRole('switch', { name: /이 시즌 통계 공유/ })
  await shareSwitch.click()
  await B.page.getByRole('dialog').getByRole('button', { name: '공유하기' }).click()
  await B.page.getByText(/공유 통계에 보태요/).waitFor({ timeout: 15_000 })
  const sharedOn = (await meOf(B.page)).statsSeasons.includes(uiSeasonId) && (await shareSwitch.getAttribute('aria-checked')) === 'true'
  await B.page.waitForTimeout(400)
  await B.page.screenshot({ path: join(shots, '09-share-switch.png') })
  await shareSwitch.click()
  await B.page.getByText(/공유를 껐어요/).waitFor({ timeout: 15_000 })
  if (sharedOn && !(await meOf(B.page)).statsSeasons.includes(uiSeasonId)) ok('조합 통계에서 시즌 공유 켜고 끄기')
  else fail('공유 스위치 결과가 이상해요')

  // ── 공유 통계: 서로 다른 3명이 공유한 조합만 공개, 예약 작업이 계산 ──
  {
    const adMe = await meOf(AD.page)
    const created = await AD.page.request.post(`${base}/api/admin/seasons`, {
      headers: { Origin: base, 'X-CSRF-Token': adMe.csrf },
      data: { region: 'global', name: `통계 시즌 ${run}`, startsOn: `${year}-05-01`, endsOn: `${year}-05-14` },
    })
    const statsSeason = ((await created.json()) as { id: string }).id
    // 조합은 실제 학생으로 (B가 올린 기록의 왼쪽 편성)
    const sample = (await exportB()).find((r) => r.kind === 'battle')!.data as unknown as { left: { slots: Array<{ studentKey: string | null }> } }
    const team = sample.left.slots.map((s) => s.studentKey)
    const contributors = [] as BrowserContext[]
    let share0Code = ''
    for (let i = 0; i < 3; i++) {
      const ctx = await browser.newContext({ extraHTTPHeaders: fakeIp() })
      await ctx.addInitScript(seenBeta)
      contributors.push(ctx)
      const p = await ctx.newPage()
      await p.goto(`${base}/api/auth/dev-login?name=share${i}${run}`)
      const me = await meOf(p)
      if (i === 0) share0Code = codeOf(me.user.id)
      const h = { Origin: base, 'X-CSRF-Token': me.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) }
      const side = (role: string, outcome: string, keys: Array<string | null>, d: number) => ({
        role,
        outcome,
        slots: keys.map((k, j) => ({ studentKey: k, damage: k ? d + j : null })),
      })
      await p.request.post(`${base}/api/sync/push`, {
        headers: h,
        data: {
          changes: [
            {
              kind: 'battle',
              id: crypto.randomUUID(),
              baseVersion: 0,
              op: 'upsert',
              data: {
                seasonId: statsSeason,
                createdAt: `${year}-05-02T00:00:00Z`,
                fileHash: (run + i).padEnd(64, 'a').replace(/[^0-9a-f]/g, 'b').slice(0, 64),
                panelHash: '',
                left: side('attack', i < 2 ? 'win' : 'lose', team, 1000 * (i + 1)),
                right: side('defense', i < 2 ? 'lose' : 'win', [...team].reverse(), 500 * (i + 1)),
              },
            },
          ],
        },
      })
      await p.request.put(`${base}/api/stats/consent`, { headers: h, data: { seasonId: statsSeason, share: true } })
    }
    const pending = (await (await AD.page.request.get(`${base}/api/stats/${statsSeason}?fresh=1`)).json()) as { status: string }
    await AD.page.request.get(`${base}/__scheduled?cron=*/10+*+*+*+*`)
    const after = (await (await AD.page.request.get(`${base}/api/stats/${statsSeason}?fresh=2`)).json()) as {
      status: string
      stats: { battles: number; people: number; compositions: Array<{ role: string; games: number; wins: number; people: number }> }
    }
    const atk = after.stats.compositions.find((c) => c.role === 'attack')
    if (pending.status === 'pending' && after.status === 'ready' && after.stats.people === 3 && atk?.people === 3 && atk.games === 3 && atk.wins === 2) {
      ok('공유 통계: 3명 기록 집계 (예약 작업)')
    } else fail(`공유 통계 결과가 이상해요: ${pending.status} → ${JSON.stringify(after).slice(0, 300)}`)
    const firstKey = team.find((k) => k)!
    const stu = (after as unknown as { stats: { students: Array<{ role: string; key: string; people: number; games: number; slots: number[] }> } }).stats.students.find(
      (s) => s.role === 'attack' && s.key === firstKey,
    )
    if (stu?.people === 3 && stu.games === 3) ok('공유 통계: 학생별 지표')
    else fail(`학생별 공유 통계가 이상해요: ${JSON.stringify(stu)}`)
    for (const ctx of contributors) await ctx.close()

    // 관리 화면의 통계 예산: 관리자만 보고, 방금 계산한 시즌과 오늘 쓴 양이 나온다
    const denied = await B.page.request.get(`${base}/api/admin/stats-budget`)
    await nav(AD.page, '관리')
    await AD.page.getByRole('radio', { name: /통계 예산/ }).click()
    await AD.page.getByRole('heading', { name: '오늘 쓴 재계산 읽기' }).waitFor({ timeout: 15_000 })
    const budgetRows = await AD.page.locator('table.data tbody tr').count()
    if (denied.status() === 403 && budgetRows >= 1) ok(`관리 화면 통계 예산 (시즌 ${budgetRows}개, 일반 사용자는 403)`)
    else fail(`통계 예산 화면이 이상해요: 일반 사용자 ${denied.status()}, 시즌 ${budgetRows}개`)
    await AD.page.screenshot({ path: join(shots, '10c-admin-budget.png') })

    // 관리 화면의 공유 상한: 관리자만, 공유 중인 사람을 골라 상한을 정하면 그 사람이 공유한 시즌이 다시 계산 대상이 된다.
    // 사람은 이름·Discord ID 없이 가명 코드로만 보인다
    const shareDenied = await B.page.request.get(`${base}/api/admin/share-limits`)
    const shareJson = await (await AD.page.request.get(`${base}/api/admin/share-limits`)).text()
    await AD.page.getByRole('radio', { name: /공유 상한/ }).click()
    await AD.page.locator('#share-search').fill(`#${share0Code}`)
    await AD.page.locator('.md-item', { hasText: share0Code }).click()
    await AD.page.locator('#share-editor').getByRole('radiogroup', { name: '같은 조합 판수' }).getByRole('radio', { name: '무제한' }).click()
    await AD.page.locator('#share-editor').getByRole('button', { name: '저장', exact: true }).click()
    await AD.page.getByText('저장했어요. 다음 집계 때 반영돼요.').waitFor({ timeout: 15_000 })
    const listed = await AD.page.locator('.md-item', { hasText: share0Code }).textContent()
    const staleAfter = ((await (await AD.page.request.get(`${base}/api/stats/${statsSeason}?fresh=3`)).json()) as { stale: boolean }).stale
    const shareHidesIds = !shareJson.includes(`share0${run}`) && !shareJson.includes('dev:') && !/"(name|discordId)"/.test(shareJson)
    if (shareDenied.status() === 403 && /지정/.test(listed ?? '') && /무제한/.test(listed ?? '') && staleAfter && shareHidesIds) {
      ok('관리 화면 공유 상한 (가명 코드로 찾기, 지정 저장 → 다시 계산 대상, 이름·ID 없음, 일반 사용자는 403)')
    } else fail(`공유 상한 화면이 이상해요: 일반 사용자 ${shareDenied.status()}, 목록 "${listed}", 다시 계산 대상 ${staleAfter}, 이름·ID 숨김 ${shareHidesIds}`)
    await AD.page.screenshot({ path: join(shots, '10d-admin-share-limits.png') })

    // 공유 통계에서 빼기: 기록을 골라 빼면 공개 결과를 바로 가리고, 되돌린 뒤 다시 계산하면 돌아온다
    const editor = AD.page.locator('#share-editor')
    await editor.getByRole('button', { name: /기록 보고 골라서 빼기/ }).click()
    await editor.locator('.share-records tbody tr').first().waitFor({ timeout: 15_000 })
    await editor.locator('.share-records .pick-check').first().check()
    await editor.getByRole('button', { name: '고른 기록 빼기' }).click()
    await AD.page.getByText('고른 기록을 뺐어요.').waitFor({ timeout: 15_000 })
    const hidden = ((await (await AD.page.request.get(`${base}/api/stats/${statsSeason}?fresh=4`)).json()) as { reason?: string }).reason
    const picked = await editor.locator('.share-records tbody tr').first().textContent()
    await editor.locator('.share-records .pick-check').first().check()
    await editor.getByRole('button', { name: '되돌리기' }).click()
    await AD.page.getByText('고른 기록을 되돌렸어요.').waitFor({ timeout: 15_000 })
    await AD.page.request.get(`${base}/__scheduled?cron=*/10+*+*+*+*`)
    const back = (await (await AD.page.request.get(`${base}/api/stats/${statsSeason}?fresh=5`)).json()) as { status: string; stats: { people: number } }
    if (hidden === 'recomputing' && /뺌/.test(picked ?? '') && back.status === 'ready' && back.stats.people === 3) ok('관리 화면 공유 통계에서 빼기 (골라서 빼면 바로 가림 → 되돌리고 다시 계산)')
    else fail(`공유 통계에서 빼기가 이상해요: 가림 ${hidden}, 행 "${picked}", 되돌린 뒤 ${back.status}/${back.stats?.people}`)

    // 관리 화면의 권한: 관리자(주인 아님)는 전술분석가를 Discord ID로 넣을 수 있고, 관리자 칸은 잠겨 있다. 서버도 관리자 지정은 거절, 일반 사용자는 403.
    // 넣은 Discord ID는 키 해시로만 저장돼 목록·응답 어디에도 다시 나오지 않는다(코드와 메모로 알아본다)
    const staffDenied = await B.page.request.get(`${base}/api/admin/staff`)
    await AD.page.getByRole('radio', { name: /권한/ }).click()
    await AD.page.getByRole('button', { name: '사람 추가' }).click()
    const analystId = `7${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(0, 18)
    const staffMemo = `테스트 분석가 ${run}`
    const dialog = AD.page.locator('dialog.modal[open]')
    await dialog.locator('#staff-id').fill(analystId)
    await dialog.locator('#staff-memo').fill(staffMemo)
    const adminLocked = await dialog.getByRole('checkbox', { name: /^관리자/ }).isDisabled()
    await dialog.getByRole('button', { name: '저장' }).click()
    await AD.page.getByText('저장했어요. 다음 요청부터 적용돼요.').waitFor({ timeout: 15_000 })
    const staffRow = await AD.page.locator('table.data tbody tr', { hasText: staffMemo }).textContent()
    const staffHeaders = { Origin: base, 'X-CSRF-Token': adMe.csrf }
    const staffList = await (await AD.page.request.get(`${base}/api/admin/staff`)).text()
    const ref = ((JSON.parse(staffList) as { people: Array<{ ref: string; memo: string | null }> }).people.find((p) => p.memo === staffMemo) ?? { ref: '' }).ref
    const adminTry = await AD.page.request.put(`${base}/api/admin/staff/${encodeURIComponent(ref)}`, { headers: staffHeaders, data: { admin: true, analyst: true } })
    const adminAddTry = await AD.page.request.post(`${base}/api/admin/staff`, { headers: staffHeaders, data: { discordId: `8${analystId.slice(1)}`, admin: true, analyst: true } })
    const dupTry = await AD.page.request.post(`${base}/api/admin/staff`, { headers: staffHeaders, data: { discordId: analystId, admin: false, analyst: true } })
    const removed = await AD.page.request.delete(`${base}/api/admin/staff/${encodeURIComponent(ref)}`, { headers: staffHeaders })
    const idHidden = !staffList.includes(analystId) && !(staffRow ?? '').includes(analystId) && /^k1:/.test(ref)
    if (
      staffDenied.status() === 403 &&
      adminLocked &&
      /전술분석가/.test(staffRow ?? '') &&
      /#\S{8}/.test(staffRow ?? '') &&
      idHidden &&
      adminTry.status() === 403 &&
      adminAddTry.status() === 403 &&
      dupTry.status() === 409 &&
      removed.ok()
    ) {
      ok('관리 화면 권한 (Discord ID는 키 해시로만, 관리자는 전술분석가만, 관리자 지정은 주인만, 같은 사람은 409, 일반 사용자는 403)')
    } else {
      fail(
        `권한 화면이 이상해요: 일반 사용자 ${staffDenied.status()}, 관리자 칸 잠김 ${adminLocked}, 행 "${staffRow}", ID 숨김 ${idHidden}, ` +
          `관리자 지정 ${adminTry.status()}/${adminAddTry.status()}, 중복 ${dupTry.status()}, 빼기 ${removed.status()}`,
      )
    }
    await AD.page.screenshot({ path: join(shots, '10e-admin-staff.png') })

    // 기여자 보기: 관리자에게는 공유 통계의 "기록한 사람" 수가 버튼이고, 누가 몇 판 올렸는지(이름·Discord ID 없이 가명 코드로) 보인 뒤 "관리"로 그 사람의 공유 상한이 열린다
    await nav(AD.page, '공유 통계')
    await AD.page.getByRole('button', { name: '시즌 목록 새로고침' }).click()
    await AD.page.locator('.season-tab', { hasText: `통계 시즌 ${run}` }).click()
    await AD.page.locator('.contributors-button').first().click()
    const contrib = AD.page.locator('dialog.modal[open]')
    await contrib.locator('table.contributors tbody tr').first().waitFor({ timeout: 15_000 })
    const contribRows = await contrib.locator('table.contributors tbody tr').count()
    const contribText = (await contrib.textContent()) ?? ''
    await AD.page.screenshot({ path: join(shots, '10f-admin-contributors.png') })
    const firstCode = ((await contrib.locator('table.contributors tbody tr').first().locator('.strong').textContent()) ?? '').trim()
    await contrib.getByRole('button', { name: '관리' }).first().click()
    await AD.page.locator('#share-editor h2', { hasText: firstCode }).waitFor({ timeout: 15_000 })
    const contribHidesIds = !/Discord \d|dev:|share\d/.test(contribText)
    if (contribRows === 3 && /^#[0-9a-f]{10}$/.test(firstCode) && contribHidesIds) ok(`관리자 기여자 보기 (3명, 가명 코드만, "관리"로 ${firstCode}의 공유 상한)`)
    else fail(`기여자 보기가 이상해요: ${contribRows}명, 코드 "${firstCode}", 이름·ID 숨김 ${contribHidesIds}, "${contribText.slice(0, 120)}"`)
    await AD.page.getByRole('radio', { name: /^시즌/ }).click()

    // 누구나 보는 화면 (B에서)
    await nav(B.page, '공유 통계')
    await B.page.getByRole('button', { name: '시즌 목록 새로고침' }).click()
    await B.page.locator('.season-tab', { hasText: `통계 시즌 ${run}` }).click()
    await B.page.locator('table.data tbody tr').first().waitFor({ timeout: 15_000 })
    await B.page.waitForTimeout(400)
    await B.page.screenshot({ path: join(shots, '10-shared-stats.png') })
    ok('공유 통계 화면에 조합 표시')
    // 학생 리포트의 공유 통계 보기
    await nav(B.page, '학생 리포트')
    await B.page.getByRole('radio', { name: /공유 통계/ }).click()
    await B.page.locator('table.data tbody tr').first().waitFor({ timeout: 15_000 })
    await B.page.locator('table.data tbody tr').first().click()
    await B.page.locator('.detail .slot-bars li').first().waitFor()
    await B.page.waitForTimeout(400)
    await B.page.screenshot({ path: join(shots, '10b-shared-students.png') })
    ok('학생 리포트의 공유 통계 보기')
    await B.page.getByRole('radio', { name: /내 기록/ }).click()

    // 운영자(주인, 개발 서버는 dev:owner*) 기록은 조건 없이: 켜지 않아도 공유되고, 운영자가 아닌 사람이 3명 미만인 조합도 운영자 몫만으로
    // "운영자 기록" 표시를 붙여 보인다. 다른 사람의 같은 조합 기록은 섞지 않는다. 운영자는 공유를 끌 수 없다
    const ownerSeasonRes = await AD.page.request.post(`${base}/api/admin/seasons`, {
      headers: { Origin: base, 'X-CSRF-Token': adMe.csrf },
      data: { region: 'global', name: `운영자 시즌 ${run}`, startsOn: `${year}-06-01`, endsOn: `${year}-06-14` },
    })
    const ownerSeason = ((await ownerSeasonRes.json()) as { id: string }).id
    const ownerCtx = await browser.newContext({ extraHTTPHeaders: fakeIp() })
    await ownerCtx.addInitScript(seenBeta)
    const op = await ownerCtx.newPage()
    await op.goto(`${base}/api/auth/dev-login?name=owner${run}`)
    const ownerMe = await meOf(op)
    const ownerBattle = (who: string, win: boolean) => ({
      changes: [
        {
          kind: 'battle',
          id: crypto.randomUUID(),
          baseVersion: 0,
          op: 'upsert',
          data: {
            seasonId: ownerSeason,
            createdAt: `${year}-06-02T00:00:00Z`,
            fileHash: (run + who).padEnd(64, 'c').replace(/[^0-9a-f]/g, 'd').slice(0, 64),
            panelHash: '',
            left: { role: 'attack', outcome: win ? 'win' : 'lose', slots: team.map((k, j) => ({ studentKey: k, damage: k ? 7000 + j : null })) },
            right: { role: 'defense', outcome: win ? 'lose' : 'win', slots: [...team].reverse().map((k, j) => ({ studentKey: k, damage: k ? (who === 'o' ? 300 : 400) + j : null })) },
          },
        },
      ],
    })
    const ownerHeaders = { Origin: base, 'X-CSRF-Token': ownerMe.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) }
    await op.request.post(`${base}/api/sync/push`, { headers: ownerHeaders, data: ownerBattle('o', true) })
    // 다른 사람 한 명 (B의 기록 수는 뒤 검사가 세므로 따로 만든다)
    const otherCtx = await browser.newContext({ extraHTTPHeaders: fakeIp() })
    await otherCtx.addInitScript(seenBeta)
    const xp = await otherCtx.newPage()
    await xp.goto(`${base}/api/auth/dev-login?name=other${run}`)
    const xMe = await meOf(xp)
    const xHeaders = { Origin: base, 'X-CSRF-Token': xMe.csrf, 'X-BA-Client': String(SYNC_CLIENT_VERSION) }
    await xp.request.post(`${base}/api/sync/push`, { headers: xHeaders, data: ownerBattle('b', false) })
    await xp.request.put(`${base}/api/stats/consent`, { headers: xHeaders, data: { seasonId: ownerSeason, share: true } })
    const ownerOff = await op.request.put(`${base}/api/stats/consent`, { headers: ownerHeaders, data: { seasonId: ownerSeason, share: false } })
    const ownerShares = (await meOf(op)).statsSeasons.includes(ownerSeason)
    await AD.page.request.get(`${base}/__scheduled?cron=*/10+*+*+*+*`)
    const ownerStats = (await (await AD.page.request.get(`${base}/api/stats/${ownerSeason}?fresh=o1`)).json()) as {
      stats: { battles: number | null; people: number | null; ownerOnly?: boolean; compositions: Array<{ role: string; games: number; wins: number; people: number; ownerOnly?: boolean }> }
    }
    const ownerAtk = ownerStats.stats.compositions.find((c) => c.role === 'attack')
    await nav(B.page, '공유 통계')
    await B.page.getByRole('button', { name: '시즌 목록 새로고침' }).click()
    await B.page.locator('.season-tab', { hasText: `운영자 시즌 ${run}` }).click()
    await B.page.locator('table.data tbody tr', { hasText: '운영자 기록' }).first().waitFor({ timeout: 15_000 })
    const ownerNote = (await B.page.locator('.status-note').first().textContent()) ?? ''
    await B.page.waitForTimeout(400) // 탭 색 전환이 끝난 뒤 찍는다
    await B.page.screenshot({ path: join(shots, '10g-shared-owner-only.png') })
    if (
      ownerShares &&
      ownerOff.status() === 409 &&
      ownerAtk?.ownerOnly === true &&
      ownerAtk.games === 1 &&
      ownerAtk.wins === 1 &&
      ownerAtk.people === 1 &&
      ownerStats.stats.ownerOnly === true &&
      ownerStats.stats.battles === 1 &&
      /운영자 기록만/.test(ownerNote)
    ) {
      ok('운영자 기록은 조건 없이 (켜지 않아도 공유, 3명 미만은 운영자 몫만 "운영자 기록", 다른 사람 기록은 섞지 않음, 끄기는 409)')
    } else {
      fail(`운영자 기록이 이상해요: 공유 ${ownerShares}, 끄기 ${ownerOff.status()}, 조합 ${JSON.stringify(ownerAtk)}, 합계 ${JSON.stringify({ ...ownerStats.stats, compositions: undefined })}, 상태 "${ownerNote}"`)
    }
    // 운영자 화면: 조합 통계의 공유 스위치 대신 "늘 공유" 표시
    await op.setViewportSize({ width: 1440, height: 900 })
    await op.goto(base)
    await op.waitForSelector('.shell')
    await nav(op, '조합 통계')
    await op.locator('.season-tab', { hasText: `운영자 시즌 ${run}` }).click()
    const locked = await op.locator('.share-switch', { hasText: '늘 공유' }).count()
    const switches = await op.getByRole('switch', { name: /이 시즌 통계 공유/ }).count()
    await op.waitForTimeout(400)
    await op.screenshot({ path: join(shots, '10h-owner-share-locked.png') })
    if (locked === 1 && switches === 0) ok('운영자 화면: 공유 스위치 대신 "운영자 기록 · 늘 공유"')
    else fail(`운영자 공유 표시가 이상해요: 늘 공유 ${locked}, 스위치 ${switches}`)
    await ownerCtx.close()
    await otherCtx.close()
    // 다음 실행이 기본 시즌 없이 시작하도록 보관
    for (const id of [statsSeason, ownerSeason]) {
      await AD.page.request.patch(`${base}/api/admin/seasons/${id}`, { headers: { Origin: base, 'X-CSRF-Token': adMe.csrf }, data: { archived: true } })
    }
  }

  // ── 별칭 프리셋: 관리자가 정하면 고치지 않은 사용자에게 "기본"으로 보이고, 고치면 내 별칭, 되돌리면 다시 프리셋 ──
  {
    const adMe = await meOf(AD.page)
    const sampleBattle = (await exportB()).find((r) => r.kind === 'battle')!.data as unknown as { left: { slots: Array<{ studentKey: string | null }> } }
    const key = sampleBattle.left.slots.find((s) => s.studentKey)!.studentKey!
    const presetText = `기본${run}`
    const put = await AD.page.request.put(`${base}/api/admin/aliases/${key}`, { headers: { Origin: base, 'X-CSRF-Token': adMe.csrf }, data: { aliases: [presetText] } })
    const denied = await B.page.request.put(`${base}/api/admin/aliases/${key}`, { headers: { Origin: base, 'X-CSRF-Token': (await meOf(B.page)).csrf }, data: { aliases: ['몰래'] } })
    if (put.status() === 200 && denied.status() === 403) ok('관리자만 별칭 프리셋을 정함')
    else fail(`별칭 프리셋 권한 결과: ${put.status()} ${denied.status()}`)
    // 관리 화면의 별칭 프리셋 탭
    await nav(AD.page, '관리')
    await AD.page.getByRole('radio', { name: /별칭 프리셋/ }).click()
    await AD.page.getByRole('heading', { name: '별칭 프리셋' }).waitFor()
    await nav(AD.page, '관리')
    await AD.page.getByRole('radio', { name: /시즌/ }).click()

    await B.page.reload()
    await B.page.waitForSelector('.shell')
    // 명부는 목록 + 고른 학생의 사전: 기본 별칭으로 찾으면 그 학생이 맨 위라 바로 열린다
    const openPresetStudent = async () => {
      await nav(B.page, '학생 명부')
      await B.page.locator('#roster-search').fill(presetText)
    }
    await openPresetStudent()
    const row = B.page.locator('#roster-detail')
    await row.locator('.alias-chip.preset', { hasText: presetText }).waitFor({ timeout: 15_000 })
    ok('고치지 않은 학생에게 관리자 기본 별칭이 보임')
    await row.getByRole('button', { name: / 별칭 추가$/ }).click()
    await row.locator('.alias-input').fill('내별칭')
    await row.locator('.alias-input').press('Enter')
    await row.locator('.alias-chip:not(.preset)', { hasText: '내별칭' }).waitFor()
    await B.page.waitForTimeout(400)
    await B.page.screenshot({ path: join(shots, '11-alias-own.png') })
    const syncB = async () => {
      await nav(B.page, '설정')
      await B.page.getByRole('button', { name: /지금 동기화/ }).click()
      await waitSynced(B.page)
    }
    await syncB()
    const ownRecord = (await exportB()).find((r) => r.kind === 'alias' && (r as unknown as { id: string }).id === key)
    await openPresetStudent()
    await row.getByRole('button', { name: /기본값으로 되돌리기/ }).click()
    await row.locator('.alias-chip.preset', { hasText: presetText }).waitFor()
    await syncB()
    const afterReset = (await exportB()).find((r) => r.kind === 'alias' && (r as unknown as { id: string }).id === key)
    if (ownRecord?.data.aliases?.join() === `${presetText},내별칭` && !afterReset) ok('별칭을 고치면 내 별칭으로 동기화, 되돌리면 다시 프리셋')
    else fail(`별칭 프리셋 덮어쓰기 결과: ${JSON.stringify(ownRecord?.data)} / ${JSON.stringify(afterReset?.data)}`)
    await AD.page.request.put(`${base}/api/admin/aliases/${key}`, { headers: { Origin: base, 'X-CSRF-Token': adMe.csrf }, data: { aliases: [] } })
  }

  // 관리자가 보관해도, 그 시즌에 기록이 있는 사용자에게는 탭이 남는다
  await uiRow.getByRole('button', { name: '보관' }).click()
  await AD.page.getByText(/시즌을 보관했어요/).waitFor({ timeout: 15_000 })
  await nav(B.page, '대전 분석')
  await B.page.getByRole('button', { name: '시즌 목록 새로고침' }).click()
  await B.page.locator('.season-tab.dim', { hasText: uiSeason }).waitFor({ timeout: 15_000 })
  ok('보관한 시즌도 기록이 있으면 탭이 남음')

  // 휴대폰 관리 (시안 10 C): 첫 화면은 확인할 것 + 영역 다섯, 영역을 누르면 그 화면 → 뒤로가기로 첫 화면
  {
    await AD.page.setViewportSize({ width: 390, height: 844 })
    await AD.page.locator('.phone-bar .phone-switch').click()
    await AD.page.locator('nav').getByRole('button', { name: /^관리/ }).click()
    await AD.page.locator('.padmin-area').first().waitFor()
    const areas = await AD.page.locator('.padmin-area').count()
    await AD.page.waitForTimeout(300)
    await AD.page.screenshot({ path: join(shots, '12-phone-admin.png') })
    await AD.page.locator('.padmin-area', { hasText: '통계 예산' }).click()
    await AD.page.locator('.pbudget-row, .schedule-item').first().waitFor({ timeout: 15_000 })
    await AD.page.waitForTimeout(200)
    await AD.page.screenshot({ path: join(shots, '12-phone-admin-budget.png') })
    await AD.page.goBack()
    await AD.page.locator('.padmin-area').first().waitFor()
    const adminOverflow = await AD.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (areas === 5 && adminOverflow <= 1) ok('휴대폰 관리: 확인할 것 + 영역 5개 → 통계 예산 → 뒤로')
    else fail(`휴대폰 관리가 이상해요: 영역 ${areas}, 넘침 ${adminOverflow}`)
    await AD.page.setViewportSize({ width: 1440, height: 900 })
  }
  await AD.ctx.close()

  // ── 서버 기록 가져오기: 덮어쓰기 / 합치기 ──
  // 서버로 올리지 못하게 막은 채 이 기기에서만 학생 별칭을 붙인다
  const aliasText = `e2e${run}`
  const aliasShown = async () => {
    await nav(B.page, '학생 명부')
    await B.page.waitForTimeout(300)
    return B.page.locator('.alias-chip', { hasText: aliasText }).count()
  }
  const localOnlyAlias = async () => {
    await B.page.route('**/api/sync/push', (r) => r.abort())
    await nav(B.page, '학생 명부')
    await B.page.getByRole('button', { name: / 별칭 추가$/ }).first().click()
    await B.page.locator('.alias-input').fill(aliasText)
    await B.page.locator('.alias-input').press('Enter')
    await B.page.locator('.alias-chip', { hasText: aliasText }).waitFor()
    await B.page.waitForTimeout(4000) // 자동 동기화가 한 번 시도했다가 실패하게
    await B.page.unroute('**/api/sync/push')
  }
  const pull = async (mode: '합치기' | '덮어쓰기') => {
    await nav(B.page, '설정')
    await B.page.getByRole('button', { name: /서버 기록 가져오기/ }).click()
    await B.page.getByRole('dialog').getByLabel(new RegExp(mode)).check()
    await B.page.waitForTimeout(400) // 색 전환이 끝난 뒤 찍는다
    await B.page.screenshot({ path: join(shots, `05-pull-${mode === '덮어쓰기' ? 'replace' : 'merge'}.png`) })
    await B.page.getByRole('dialog').getByRole('button', { name: mode, exact: true }).click()
    await B.page.getByText(mode === '덮어쓰기' ? /서버 기록으로 바꿨어요/ : /서버 기록과 합쳤어요/).waitFor({ timeout: 30_000 })
    await nav(B.page, '대전 분석')
  }
  await localOnlyAlias()
  await pull('덮어쓰기')
  const aliasAfterReplace = await aliasShown()
  if (aliasAfterReplace === 0 && (await battleCount(B.page)) === saved - 1) ok('덮어쓰기: 이 기기에서만 붙인 별칭은 사라지고 서버 기록으로')
  else fail(`덮어쓰기 결과가 이상해요: 별칭 ${aliasAfterReplace}개`)
  await localOnlyAlias()
  await pull('합치기')
  const aliasAfterMerge = await aliasShown()
  const serverAliases = (await exportB()).filter((r) => r.kind === 'alias' && r.data.aliases?.includes(aliasText)).length
  if (aliasAfterMerge === 1 && serverAliases === 1) ok('합치기: 이 기기에서만 붙인 별칭도 남고 서버에 올라감')
  else fail(`합치기 결과가 이상해요: 이 기기 ${aliasAfterMerge}개, 서버 ${serverAliases}개`)
  await nav(B.page, '대전 분석')
  await B.page.screenshot({ path: join(shots, '05-after-merge.png') })

  // 휴대폰 설정 (시안 09 C): 동기화·백업 두 칸, 위험 구역 네 줄, 계정 지우기는 지워지는 것·남는 것을 먼저 보여 주고 취소
  {
    await B.page.setViewportSize({ width: 390, height: 844 })
    await B.page.locator('.phone-bar .phone-switch').click()
    await B.page.locator('nav').getByRole('button', { name: /^설정/ }).click()
    await B.page.locator('.pset-card').first().waitFor()
    const cards = await B.page.locator('.pset-card').count()
    const dangerRows = await B.page.locator('.pdanger-row').count()
    await B.page.screenshot({ path: join(shots, '12-phone-settings.png') })
    await B.page.locator('.pdanger-row', { hasText: '계정 지우기' }).click()
    const sheet = B.page.getByRole('dialog', { name: '계정 지우기' })
    await sheet.waitFor()
    const explains = (await sheet.getByText('지워지는 것 · 서버').count()) === 1 && (await sheet.getByText('남는 것 · 이 기기').count()) === 1
    await B.page.waitForTimeout(300)
    await B.page.screenshot({ path: join(shots, '12-phone-settings-delete.png') })
    await sheet.getByRole('button', { name: '취소' }).click()
    await sheet.waitFor({ state: 'hidden' })
    const settingsOverflow = await B.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (cards === 2 && dangerRows === 4 && explains && settingsOverflow <= 1) ok('휴대폰 설정: 동기화·백업 두 칸, 위험 구역 4줄, 계정 지우기 확인(지워지는 것·남는 것) → 취소')
    else fail(`휴대폰 설정이 이상해요: 칸 ${cards}, 위험 ${dangerRows}, 설명 ${explains}, 넘침 ${settingsOverflow}`)
    await B.page.setViewportSize({ width: 1440, height: 900 })
  }

  // ── 상대 기록 금고 (docs/opponent-vault.md): V1에서 켜기(복구 코드) → 서버에는 암호문만 → V2는 비밀번호로 잠금 풀기 → 양쪽 편집 →
  //    V1이 열쇠 새로 만들기 → V2는 새 복구 코드로 다시 풀기 → 기기 목록 → V1이 끄기 (기기 안 기록은 남음) ──
  {
    const vUser = `v${run}`
    const V1 = await device('V1')
    await login(V1.page, vUser)
    await waitSynced(V1.page)
    type Api = {
      ensureScratchSeason(): Promise<{ id: string }>
      saveBattle(input: unknown, img: null, force: boolean): Promise<{ record: { id: string } | null }>
      saveOpponent(input: unknown): Promise<{ id: string }>
      linkBattle(b: string, o: string | null): Promise<unknown>
      getOpponents(): Promise<{ opponents: Array<{ id: string; name: string; note: string }>; links: Record<string, string> }>
      cloud: { syncNow(): Promise<void>; vault: { getView(): { status: string; lockReason: string | null; isMain: boolean } } }
    }
    const seed = await V1.page.evaluate(async () => {
      const api = (window as unknown as { api: Api }).api
      const s = await api.ensureScratchSeason()
      // 이름 붙은 함수를 두지 않는다 (tsx가 붙이는 __name 도우미가 브라우저에는 없다)
      const slots = Array.from({ length: 6 }, (_, i) => ({ studentKey: String(10000 + i), damage: 100 + i }))
      const fileHash = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('')
      const r = await api.saveBattle({ seasonId: s.id, fileHash, panelHash: 'ab', left: { role: 'attack', outcome: 'win', slots }, right: { role: 'defense', outcome: 'lose', slots } }, null, true)
      const o = await api.saveOpponent({ seasonId: s.id, name: '금고상대', note: '비밀 메모' })
      await api.linkBattle(r.record!.id, o.id)
      await api.cloud.syncNow()
      return { season: s.id, battle: r.record!.id, opp: o.id }
    })
    const PW1 = '나만 아는 전술대항전 문장'
    const PW2 = '새로 정한 다른 긴 비밀번호'
    const fillPasswords = async (page: Page, pw: string) => {
      const d = page.getByRole('dialog')
      await d.getByLabel('새 비밀번호').fill(pw)
      await d.getByLabel('한 번 더').fill(pw)
    }
    const takeCode = async (page: Page, title: string) => {
      const d = page.getByRole('dialog', { name: title })
      await d.locator('.vault-code').waitFor({ timeout: 60_000 })
      const code = (await d.locator('.vault-code').innerText()).trim()
      await d.getByLabel('안전한 곳에 적어 뒀어요').check()
      await d.getByRole('button', { name: '다 했어요' }).click()
      await d.waitFor({ state: 'hidden' })
      return code
    }
    const view = (page: Page) => page.evaluate(() => (window as unknown as { api: Api }).api.cloud.vault.getView())
    const opponents = (page: Page) => page.evaluate(() => (window as unknown as { api: Api }).api.getOpponents())
    const syncBoth = async (page: Page) => page.evaluate(() => (window as unknown as { api: Api }).api.cloud.syncNow())

    // V1: 켜기 (비밀번호 두 번 → 복구 코드를 한 번 보여 줌)
    await nav(V1.page, '설정')
    await V1.page.getByRole('button', { name: '상대 기록 동기화 켜기' }).click()
    await fillPasswords(V1.page, PW1)
    await V1.page.getByRole('dialog').getByRole('button', { name: '켜기' }).click()
    const code1 = await takeCode(V1.page, '복구 코드')
    await V1.page.waitForFunction(() => /켜짐 · 암호화/.test(document.body.textContent ?? ''), null, { timeout: 30_000 })
    await syncBoth(V1.page)
    const exported = await (await V1.page.request.get(`${base}/api/account/export`)).text()
    const vaultItems = (JSON.parse(exported) as { vault?: { items: unknown[] } }).vault?.items.length ?? 0
    // 상대 이름·메모·상대 ID는 어디에도 평문으로 없어야 한다 (전투 ID는 전투 기록 자체에 있다)
    const plain = /금고상대|비밀 메모/.test(exported) || exported.includes(seed.opp)
    await V1.page.screenshot({ path: join(shots, '13-vault-on.png') })
    if (/^[0-9A-Z]{4}(-[0-9A-Z]{1,4}){6}$/.test(code1) && vaultItems === 2 && !plain) ok('상대 기록 금고 켜기: 복구 코드 한 번, 서버에는 암호문 2건(상대·연결)만, 이름·메모·상대 ID 평문 없음')
    else fail(`상대 기록 금고 켜기가 이상해요: 코드 "${code1}", 항목 ${vaultItems}, 평문 ${plain}`)

    // V2: 같은 계정으로 로그인 → 대전 분석의 잠김 안내에서 비밀번호로 풀기 → 상대·메모·연결이 온다
    const V2 = await device('V2')
    await login(V2.page, vUser)
    await waitSynced(V2.page)
    await nav(V2.page, '대전 분석')
    await V2.page.locator('.vault-notice').waitFor({ timeout: 30_000 })
    const lockedBefore = (await opponents(V2.page)).opponents.length
    await V2.page.locator('.vault-notice').getByRole('button', { name: '잠금 풀기' }).click()
    const unlock = V2.page.getByRole('dialog', { name: '상대 기록 잠금 풀기' })
    await unlock.getByLabel('비밀번호', { exact: true }).fill('틀린 비밀번호입니다아아')
    await unlock.getByRole('button', { name: '잠금 풀기' }).click()
    await unlock.getByText('비밀번호가 맞지 않아요.').waitFor({ timeout: 30_000 })
    await unlock.getByLabel('비밀번호', { exact: true }).fill(PW1)
    await unlock.getByRole('button', { name: '잠금 풀기' }).click()
    await unlock.waitFor({ state: 'hidden', timeout: 60_000 })
    // 받기가 끝날 때까지 (waitForFunction은 async 조건의 Promise를 기다리지 않아 직접 되풀이해 본다)
    let got = await opponents(V2.page)
    for (let i = 0; i < 60 && got.opponents.length !== 1; i++) {
      await V2.page.waitForTimeout(500)
      got = await opponents(V2.page)
    }
    if (lockedBefore === 0 && got.opponents[0]?.name === '금고상대' && got.opponents[0]?.note === '비밀 메모' && got.links[seed.battle] === seed.opp)
      ok('다른 기기: 잠김 안내 → 틀린 비밀번호는 거절 → 맞는 비밀번호로 상대·메모·연결을 받음')
    else fail(`다른 기기에서 받은 상대 기록이 이상해요: ${JSON.stringify(got)} · 금고 ${JSON.stringify(await view(V2.page))}`)

    // 양쪽 편집: V2가 메모를 고치면 V1에 온다
    await V2.page.evaluate(
      async ({ opp, season }) => {
        const api = (window as unknown as { api: Api }).api
        await api.saveOpponent({ id: opp, seasonId: season, name: '금고상대', note: 'V2가 고친 메모' })
        await api.cloud.syncNow()
      },
      { opp: seed.opp, season: seed.season },
    )
    await syncBoth(V1.page)
    const v1Note = (await opponents(V1.page)).opponents[0]?.note
    if (v1Note === 'V2가 고친 메모') ok('다른 기기에서 고친 메모가 메인 기기로 옴')
    else fail(`메모가 오지 않았어요: ${v1Note}`)

    // 기기 목록 (V1 설정): 두 대, 이 기기·메인 표시 (설정을 다시 열면 새로 받는다)
    await nav(V1.page, '대전 분석')
    await nav(V1.page, '설정')
    await V1.page.locator('.vault-device').nth(1).waitFor()
    const devices = await V1.page.locator('.vault-device').count()
    const marks = await V1.page.locator('.vault-device', { hasText: '이 기기' }).locator('.badge', { hasText: '메인' }).count()

    // V1: 열쇠 새로 만들기 (새 비밀번호, 새 복구 코드) → V2는 잠김(열쇠 바뀜) → 새 복구 코드로 풀기 → 기록은 그대로
    await V1.page.getByRole('button', { name: '열쇠 새로 만들기' }).click()
    await fillPasswords(V1.page, PW2)
    await V1.page.getByRole('dialog').getByRole('button', { name: '새로 만들기' }).click()
    const code2 = await takeCode(V1.page, '새 복구 코드')
    await syncBoth(V2.page)
    const v2Locked = await view(V2.page)
    await nav(V2.page, '설정')
    const lockedForm = V2.page.locator('#set-vault-body')
    await lockedForm.getByRole('radio', { name: '복구 코드' }).click()
    await lockedForm.getByLabel(/복구 코드/).fill(code1)
    await lockedForm.getByRole('button', { name: '잠금 풀기' }).click()
    await lockedForm.getByText('복구 코드가 맞지 않아요.').waitFor({ timeout: 30_000 })
    await lockedForm.getByLabel(/복구 코드/).fill(code2.toLowerCase().replace(/-/g, ' '))
    await lockedForm.getByRole('button', { name: '잠금 풀기' }).click()
    await V2.page.waitForFunction(() => (window as unknown as { api: Api }).api.cloud.vault.getView().status === 'ready', null, { timeout: 60_000 })
    await syncBoth(V2.page)
    const afterRekey = await opponents(V2.page)
    const items2 = (JSON.parse(await (await V1.page.request.get(`${base}/api/account/export`)).text()) as { vault?: { epoch: number; items: unknown[] } }).vault
    if (devices === 2 && marks === 1 && v2Locked.status === 'locked' && v2Locked.lockReason === 'rekeyed' && afterRekey.opponents[0]?.note === 'V2가 고친 메모' && items2?.epoch === 2 && items2.items.length === 2)
      ok('열쇠 새로 만들기: 새 복구 코드 → 다른 기기는 "열쇠 바뀜"으로 잠김 → 옛 코드 거절, 새 코드로 풀기 → 기록 그대로 (서버는 2세대 2건), 기기 목록 2대')
    else fail(`열쇠 새로 만들기가 이상해요: 기기 ${devices}/${marks}, V2 ${JSON.stringify(v2Locked)}, 기록 ${JSON.stringify(afterRekey.opponents)}, 서버 ${JSON.stringify(items2 && { epoch: items2.epoch, n: items2.items.length })}`)

    // 휴대폰 설정 시트 (V2)
    await V2.page.setViewportSize({ width: 390, height: 844 })
    await V2.page.locator('.phone-bar .phone-switch').click()
    await V2.page.locator('nav').getByRole('button', { name: /^설정/ }).click()
    await V2.page.locator('.pset-row', { hasText: '상대 기록 동기화' }).click()
    await V2.page.getByRole('dialog', { name: '상대 기록 동기화' }).locator('.vault-device').first().waitFor()
    await V2.page.waitForTimeout(300)
    await V2.page.screenshot({ path: join(shots, '13-vault-phone.png') })
    const vaultOverflow = await V2.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await V2.page.keyboard.press('Escape')
    await V2.page.setViewportSize({ width: 1440, height: 900 })
    if (vaultOverflow <= 1) ok('휴대폰 설정의 상대 기록 동기화 시트 (넘침 없음)')
    else fail(`휴대폰 금고 시트가 ${vaultOverflow}px 넘쳐요`)

    // V1: 끄기 → 서버 금고 없음, V2는 꺼짐으로, 두 기기 안의 기록은 그대로
    await nav(V1.page, '설정')
    await V1.page.locator('#set-vault-body').getByRole('button', { name: '끄기' }).click()
    await V1.page.getByRole('dialog', { name: '상대 기록 동기화 끄기' }).getByRole('button', { name: '끄기' }).click()
    await V1.page.getByText('상대 기록 동기화를 껐어요.').waitFor({ timeout: 30_000 })
    await syncBoth(V2.page)
    const serverOff = (await (await V1.page.request.get(`${base}/api/vault`)).json()) as { on: boolean }
    const v2Off = await view(V2.page)
    const keptV1 = (await opponents(V1.page)).opponents.length
    const keptV2 = (await opponents(V2.page)).opponents.length
    if (!serverOff.on && v2Off.status === 'off' && keptV1 === 1 && keptV2 === 1) ok('끄기: 서버 금고를 지우고 다른 기기도 꺼짐, 두 기기 안의 상대 기록은 남음')
    else fail(`끄기 결과가 이상해요: 서버 ${serverOff.on}, V2 ${v2Off.status}, 남은 상대 ${keptV1}/${keptV2}`)
    await V1.ctx.close()
    await V2.ctx.close()
  }

  // ── 계정 삭제 ──
  await nav(B.page, '설정')
  await B.page.getByRole('button', { name: /계정 삭제/ }).click()
  await B.page.getByRole('dialog').getByRole('button', { name: /계정과 서버 기록 삭제/ }).click()
  await B.page.getByText(/계정과 서버의 기록을 모두 지웠어요/).waitFor({ timeout: 15_000 })
  const meAfter = await B.page.request.get(`${base}/api/me`)
  if (meAfter.status() === 401 && (await battleCount(B.page)) === saved - 1) ok('계정 삭제 (서버 기록 삭제, 이 기기 기록은 남음)')
  else fail(`계정 삭제 결과가 이상해요: ${meAfter.status()}`)

  // 좁은 화면에서 동기화 상태 아이콘
  await B.page.setViewportSize({ width: 390, height: 844 })
  await B.page.screenshot({ path: join(shots, '04-narrow.png') })
  const overflow = await B.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  if (overflow <= 1) ok('좁은 화면 가로 넘침 없음')
  else fail(`좁은 화면에서 ${overflow}px 넘쳐요`)
} catch (e) {
  fail(`중단: ${(e as Error).message}`)
} finally {
  await browser.close()
  stopServer()
  console.log(`\n문제 ${problems.length}개`)
  for (const p of problems) console.log(`  - ${p}`)
  console.log(`스크린샷: ${shots}`)
  process.exitCode = problems.length ? 1 : 0
}
