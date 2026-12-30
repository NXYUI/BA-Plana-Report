/// <reference lib="dom" />
// 웹 버전을 실제 브라우저(설치된 Chrome)로 띄워 처음부터 끝까지 확인한다.
//   npm run build:web && npx tsx scripts/e2e-web.mts [스크린샷 폴더]
// 배포와 같은 보안 헤더(CSP 포함)로 미리보기 서버를 띄우고, 매번 새 브라우저 저장소에서 시작한다.
// SchaleDB 아이콘은 tests/.cache/icons에 있으면 그 파일로 대신 응답해 원격 서버에 부담을 주지 않는다.

import { chromium, type Locator, type Page } from 'playwright-core'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { preview } from 'vite'
import type { BaApi } from '../src/preload/api'
import { buildBondFromSchale } from '../src/shared/bond'
import { locatePanel } from '../src/engine/panel'
import { PanelView } from '../src/engine/layout'
import { luma } from '../src/engine/image'
import { loadImage } from './load-image'

const FAKE_OPPONENT = '밀레니엄'
/** 공개 픽스처는 모두 "익명"으로 마스킹되어 있으므로, 닉네임 OCR 점검용 한 장만 메모리에서 가명을 그려 넣는다 */
async function withFakeRightNickname(file: string, text: string): Promise<Buffer> {
  const img = await loadImage(file)
  const found = locatePanel(img)
  if (found.kind !== 'report' || !found.rect) return readFileSync(file)
  const view = new PanelView(img, found.rect)
  const line = view.toSource({ x: 1445, y: 108, w: 352, h: 52 })
  const px = (x: number, y: number): [number, number, number] => {
    const i = (Math.round(y) * img.width + Math.round(x)) * 4
    return [img.data[i], img.data[i + 1], img.data[i + 2]]
  }
  const runs: Array<{ from: number; to: number }> = []
  let start = -1
  for (let x = Math.floor(line.x); x <= line.x + line.w; x++) {
    let ink = false
    for (let y = Math.floor(line.y); y <= line.y + line.h && !ink; y++) ink = luma(...px(x, y)) < 120
    if (ink && start < 0) start = x
    if (!ink && start >= 0) {
      runs.push({ from: start, to: x - 1 })
      start = -1
    }
  }
  const nameIdx = runs.findIndex((r, i) => i > 0 && r.from - runs[i - 1].to - 1 >= 9 * view.scale)
  if (nameIdx < 0) return readFileSync(file)
  const nameFrom = runs[nameIdx].from
  let top = Infinity
  let bottom = -Infinity
  for (let y = Math.floor(line.y); y <= line.y + line.h; y++) {
    for (let x = Math.floor(line.x); x <= line.x + line.w; x++) {
      if (luma(...px(x, y)) < 120) {
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        break
      }
    }
  }
  const textH = bottom - top + 1
  const bgPx = px(line.x + line.w - 15, top + textH / 2)
  const inkPx = px(runs[0].from + 1, top + textH / 2)
  const pad = Math.round(3 * view.scale)
  const cover = await sharp({
    create: { width: Math.round(line.x + line.w - (nameFrom - pad)), height: textH + pad * 2, channels: 4, background: { r: bgPx[0], g: bgPx[1], b: bgPx[2], alpha: 1 } },
  })
    .png()
    .toBuffer()
  const hex = '#' + inkPx.map((v) => v.toString(16).padStart(2, '0')).join('')
  const big = await sharp({
    text: { text: `<span foreground="${hex}">${text}</span>`, font: 'Pretendard Medium 96', fontfile: 'node_modules/pretendard/dist/public/static/Pretendard-Medium.otf', rgba: true },
  })
    .png()
    .toBuffer()
  const label = await sharp(await sharp(big).trim().toBuffer()).resize({ height: textH }).png().toBuffer()
  return sharp(file)
    .composite([
      { input: cover, left: Math.round(nameFrom - pad), top: Math.round(top - pad) },
      { input: label, left: Math.round(nameFrom), top: Math.round(top) },
    ])
    .webp({ lossless: true })
    .toBuffer()
}

const shots = resolve(process.argv[2] ?? 'tests/.cache/e2e-web-shots')
mkdirSync(shots, { recursive: true })
const fixtures = readdirSync('tests/fixtures').map((f) => resolve('tests/fixtures', f))
const fakeNicknameFile = resolve('tests/fixtures/report-16x9-attack-lose.webp')
const fakeNicknameBuf = await withFakeRightNickname(fakeNicknameFile, FAKE_OPPONENT)
const fixtureInput = (f: string) => ({
  name: f.replace(/^.*[\\/]/, ''),
  mimeType: f.endsWith('.png') ? 'image/png' : 'image/webp',
  buffer: f === fakeNicknameFile ? fakeNicknameBuf : readFileSync(f),
})
const iconCache = 'tests/.cache/icons'
const skillIconCache = 'tests/.cache/skill-icons'
/** 전신 일러스트 (scripts/portrait-anchors.mts와 같은 곳): 없으면 SchaleDB에서 한 번만 받아 둔다 */
const portraitCache = 'tests/.cache/portraits'
/** SchaleDB 원본 (미러 흉내를 만들 때) */
const schaleData = (path: string) => fetch(`https://schaledb.com/data/kr/${path}`).then((r) => r.json() as Promise<unknown>)
/**
 * 미러 bond.json 흉내: 시작하기 전에 한 번 만들어 모든 브라우저가 같이 쓴다. 실제 미러는 정적 파일이라 바로 오는데,
 * 점검 중에 만들면(큰 파일 세 개) 저장 알림 카드의 준비 시간 4초를 넘길 수 있다
 */
const bondMirror: unknown = await Promise.all([schaleData('students.min.json'), schaleData('voice.min.json'), schaleData('localization.min.json')]).then(([raw, voice, loc]) => ({
  schema: 1,
  students: Object.entries(buildBondFromSchale(raw, voice, loc)).map(([id, b]) => ({ Id: Number(id), ...b })),
}))

const server = await preview({ configFile: 'vite.web.config.ts', logLevel: 'warn' })
const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5181/'
const browser = await chromium.launch({ channel: 'chrome', headless: true })

const problems: string[] = []
const checks: string[] = []
const ok = (what: string) => {
  checks.push(what)
  console.log(`  ✓ ${what}`)
}
const fail = (what: string) => {
  problems.push(what)
  console.log(`  ✗ ${what}`)
}

/** 베타 안내(처음 한 번)를 이미 본 브라우저로: 첫 브라우저만 안내를 확인하고, 나머지는 안내 없이 시작한다 */
const seenBeta = () => {
  try {
    localStorage.setItem('ba.betaNotice', '1')
  } catch {
    // about:blank 등 저장소가 없는 문서
  }
}
async function newContext(betaSeen = true) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 }, locale: 'ko-KR' })
  if (betaSeen) await context.addInitScript(seenBeta)
  const webp = (body: Buffer) => ({ status: 200, contentType: 'image/webp', body, headers: { 'access-control-allow-origin': '*' } })
  await context.route(/^https:\/\/schaledb\.com\/images\/student\/icon\/(\d+)\.webp$/, async (route) => {
    const id = /(\d+)\.webp$/.exec(route.request().url())![1]
    const file = join(iconCache, `${id}.webp`)
    if (existsSync(file)) await route.fulfill(webp(readFileSync(file)))
    else await route.continue()
  })
  // data 브랜치의 학생 아이콘: 받아 둔 것만 내주고, 없으면 404 (앱이 SchaleDB로 넘어간다)
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/icons\/student\/(\d+)\.webp$/, async (route) => {
    const file = join(iconCache, `${/(\d+)\.webp$/.exec(route.request().url())![1]}.webp`)
    if (existsSync(file)) await route.fulfill(webp(readFileSync(file)))
    else await route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } })
  })
  // data 브랜치의 스킬 아이콘: SchaleDB에서 한 번만 받아 tests/.cache/skill-icons에 두고 그 파일로 응답
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/icons\/skill\/([A-Za-z0-9_]+)\.webp$/, async (route) => {
    const name = /([A-Za-z0-9_]+)\.webp$/.exec(route.request().url())![1]
    const file = join(skillIconCache, `${name}.webp`)
    if (!existsSync(file)) {
      const res = await fetch(`https://schaledb.com/images/skill/${name}.webp`)
      if (!res.ok) return route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } })
      mkdirSync(skillIconCache, { recursive: true })
      writeFileSync(file, Buffer.from(await res.arrayBuffer()))
    }
    await route.fulfill(webp(readFileSync(file)))
  })
  // 공개 미러(data 브랜치)가 학생 속성·스킬을 담은 형식(.github/scripts/sync-students.mjs)을 SchaleDB 원본으로 흉내 낸다
  const schale = (path: string) => fetch(`https://schaledb.com/data/kr/${path}`).then((r) => r.json() as Promise<unknown>)
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/students\.json$/, async (route) => {
    const raw = await schale('students.min.json')
    await route.fulfill({ json: Array.isArray(raw) ? raw : Object.values(raw as object), headers: { 'access-control-allow-origin': '*' } })
  })
  // 미러의 학생 프로필·대사(bond.json, 글자만): 시작 전에 만들어 둔 것 (위 bondMirror)
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/bond\.json$/, (route) => route.fulfill({ json: bondMirror, headers: { 'access-control-allow-origin': '*' } }))
  // 미러의 전신 일러스트
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/portraits\/(\d+)\.webp$/, async (route) => {
    const id = /(\d+)\.webp$/.exec(route.request().url())![1]
    const file = join(portraitCache, `${id}.webp`)
    if (!existsSync(file)) {
      const res = await fetch(`https://schaledb.com/images/student/portrait/${id}.webp`)
      if (!res.ok) return route.fulfill({ status: 404, body: 'not found', headers: { 'access-control-allow-origin': '*' } })
      mkdirSync(portraitCache, { recursive: true })
      writeFileSync(file, Buffer.from(await res.arrayBuffer()))
    }
    await route.fulfill(webp(readFileSync(file)))
  })
  await context.route(/NXYUI\/BA-Plana-Report(?:\/|@)data\/skills\.json$/, async (route) => {
    const [raw, loc] = await Promise.all([schale('students.min.json'), schale('localization.min.json')])
    const list = (Array.isArray(raw) ? raw : Object.values(raw as object)) as Array<{ Id: number; Skills: unknown }>
    const terms = (loc as { BuffName: unknown }).BuffName
    await route.fulfill({ json: { schema: 1, terms, students: list.map((s) => ({ Id: s.Id, Skills: s.Skills })) }, headers: { 'access-control-allow-origin': '*' } })
  })
  return context
}

/** 일부러 막히는지 확인하는 요청의 오류는 빼고 센다 */
let expectedErrors = 0
function watch(page: Page, label: string) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    if (expectedErrors > 0 && /status of 403/.test(m.text())) {
      expectedErrors--
      return
    }
    // 받지 못한 파일은 주소도 남긴다 (콘솔 글에는 주소가 없다)
    const where = /Failed to load resource/.test(m.text()) ? ` ${m.location().url}` : ''
    problems.push(`[${label} console] ${m.text()}${where}`)
  })
  page.on('pageerror', (e) => problems.push(`[${label} pageerror] ${e.message}`))
  // CSP 위반은 콘솔 오류로도 나오지만, 어떤 지시어인지 남긴다
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP 위반: ${e.violatedDirective} ${e.blockedURI}`))
  })
}

const nav = async (page: Page, label: string) => {
  // 휴대폰 화면(900px 이하)은 위쪽 막대의 화면 이름을 눌러 메뉴를 연다
  const phoneBar = page.locator('.phone-bar .phone-switch')
  if (await phoneBar.isVisible()) await phoneBar.click()
  await page.locator('nav').getByRole('button', { name: new RegExp(`^${label}`) }).click()
  // 설정은 줄을 펼쳐야 안의 버튼이 보인다: 점검에서는 모두 펼친다 (펼친 줄은 기억되어 다음에도 열려 있다)
  if (label === '설정') {
    const closed = page.locator('.setting-row-head[aria-expanded="false"]')
    while (await closed.count()) await closed.first().click()
  }
}
/** 상대 콤보박스: 이름을 적고 목록에서 고른다 (목록은 그 칸이 있는 곳 안에 popover로 뜬다) */
async function pickOpponent(scope: Locator, label: string, query: string, option: string | RegExp) {
  const input = scope.getByRole('combobox', { name: label })
  await input.click()
  await input.fill(query)
  await scope.getByRole('option', { name: option }).click()
}
const shot = (page: Page, name: string) => page.screenshot({ path: join(shots, `${name}.png`) })
const MOBILE_SHOT: Record<string, string> = {
  가져오기: 'import',
  '조합 통계': 'compositions',
  '학생 리포트': 'students',
  '대전 분석': 'defense',
  설정: 'settings',
  '학생 명부': 'roster',
  '공유 통계': 'shared',
}

try {
  console.log(`미리보기: ${url}`)
  const context = await newContext(false)
  const page = await context.newPage()
  watch(page, 'main')
  await page.goto(url)
  await page.waitForSelector('.shell', { timeout: 30_000 })
  ok('처음 열기 (서비스 워커·저장소 준비)')
  // 처음 들어오면 한 번 베타 안내, 확인하면 다시 열어도 나오지 않는다
  {
    const notice = page.getByRole('dialog', { name: '아직 베타 버전이에요' })
    await notice.waitFor({ timeout: 10_000 })
    await shot(page, '00-beta-notice')
    await notice.getByRole('button', { name: '확인했어요' }).click()
    await notice.waitFor({ state: 'hidden' })
    await page.reload()
    await page.waitForSelector('.shell', { timeout: 30_000 })
    await page.waitForTimeout(500)
    if (await page.getByRole('dialog', { name: '아직 베타 버전이에요' }).isVisible()) fail('베타 안내가 확인한 뒤에도 다시 나와요')
    else ok('처음 한 번 베타 안내, 확인 뒤에는 나오지 않음')
  }

  // 보안 헤더가 실제로 붙는지
  const res = await page.request.get(url)
  if (/frame-ancestors 'none'/.test(res.headers()['content-security-policy'] ?? '')) ok('보안 헤더(CSP frame-ancestors)')
  else fail('미리보기 응답에 CSP 헤더가 없어요')

  // 한 탭 잠금
  const second = await context.newPage()
  await second.goto(url)
  await second.getByText(/다른 탭에서 열려 있어요/).waitFor({ timeout: 15_000 })
  ok('두 번째 탭은 막고 안내')
  await shot(second, '00-second-tab')
  await second.close()

  // 명부 동기화 (가져오기 화면의 안내 버튼으로)
  await page.locator('main').getByRole('button', { name: /학생 명부 동기화/ }).click()
  await page.getByText(/학생 \d+명을 동기화했어요/).waitFor({ timeout: 180_000 })
  await page.waitForFunction(() => !document.body.innerText.includes('학생 아이콘 준비 중'), null, { timeout: 120_000 })
  ok('명부 동기화와 인식 후보 준비')

  // 당번: 사이드바 메뉴 아래에 서 있고, 누르면 다음 대사, "크게"는 화면 전체 포스터 (Esc로 닫으면 크게 버튼으로 돌아옴)
  {
    // 빈 가져오기 화면: 안내 아이콘 자리에 당번 얼굴과 대사
    const emptyDuty = page.locator('main .duty-empty')
    await emptyDuty.locator('.duty-bust img').waitFor({ timeout: 90_000 })
    const emptyText = await emptyDuty.innerText()
    if (/스크린샷을 넣어 주세요/.test(emptyText) && (await emptyDuty.locator('.duty-bust-say').innerText()).length > 4) ok('빈 화면의 당번 (얼굴·대사 + 안내)')
    else fail(`빈 화면의 당번이 이상해요: ${emptyText.slice(0, 60)}`)

    await page.locator('.duty-corner.on .duty-figure img').waitFor({ timeout: 90_000 })
    const shown = await page.locator('.duty-figure img').evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : new Promise<number>((r) => (img.onload = () => r(img.naturalWidth)))))
    const before = (await page.locator('.duty-say-text').textContent()) ?? ''
    await page.locator('.duty-figure').click()
    const after = (await page.locator('.duty-say-text').textContent()) ?? ''
    await page.locator('.duty-max').click()
    const poster = page.locator('dialog.modal-full[open]')
    await poster.locator('.duty-poster-art img').waitFor({ timeout: 60_000 })
    const posterText = await poster.innerText()
    await shot(page, '00b-duty-poster')
    await page.keyboard.press('Escape')
    await poster.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined)
    const back = await page.evaluate(() => document.activeElement?.classList.contains('duty-max') ?? false)
    // 낮은 창에서는 그리지 않는다 (메뉴·바닥글을 가리지 않게)
    await page.setViewportSize({ width: 1440, height: 560 })
    await page.waitForTimeout(300)
    const hiddenLow = (await page.locator('.duty-corner.on').count()) === 0
    await page.setViewportSize({ width: 1440, height: 900 })
    // 새로고침하면 다른 학생이 당번 (지난번 당번은 피한다)
    const who = async () => {
      await page.locator('.duty-corner.on .duty-figure img').waitFor({ timeout: 90_000 })
      return ((await page.locator('.duty-figure').getAttribute('aria-label')) ?? '').replace(/^당번 |: 다음 대사$/g, '')
    }
    const firstDuty = await who()
    await page.reload()
    const secondDuty = await who()
    if (shown > 0 && before && after && before !== after && /선생님과 함께한 전술대항전/.test(posterText) && /생일/.test(posterText) && back && hiddenLow && firstDuty && secondDuty && firstDuty !== secondDuty)
      ok(`당번 (사이드바 그림·대사 "${before.slice(0, 16)}…" → 다음 대사, 크게 보기 포스터, Esc로 닫고 포커스 복귀, 낮은 창에서는 숨김, 새로고침 ${firstDuty} → ${secondDuty})`)
    else fail(`당번이 이상해요: 그림 ${shown}, 대사 ${before} → ${after}, 포스터 ${/생일/.test(posterText)}, 포커스 ${back}, 낮은 창 숨김 ${hiddenLow}, 새로고침 ${firstDuty} → ${secondDuty}`)
  }

  // 서비스 워커가 IndexedDB 이미지를 내주는지
  const icon = await page.evaluate(async () => {
    const r = await fetch('/ba-data/icons/10000.webp')
    return { status: r.status, type: r.headers.get('content-type') }
  })
  if (icon.status === 200 && icon.type === 'image/webp') ok('/ba-data/ 이미지 응답')
  else fail(`/ba-data/ 이미지 응답이 이상해요: ${JSON.stringify(icon)}`)
  expectedErrors++
  const forbidden = await page.evaluate(async () => (await fetch('/ba-data/data.json')).status)
  if (forbidden === 403) ok('/ba-data/로 이미지가 아닌 파일은 내주지 않음')
  else fail(`/ba-data/data.json 응답이 ${forbidden}`)

  // OCR: 같은 출처 파일로 tesseract를 띄워 한글 한 줄을 읽는다 (CSP 헤더 아래에서)
  const ocr = await page.evaluate(async () => {
    const c = new OffscreenCanvas(240, 48)
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'
    g.fillRect(0, 0, 240, 48)
    g.fillStyle = '#222'
    g.font = 'bold 30px sans-serif'
    g.fillText('호시노', 12, 36)
    const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())
    return (window as unknown as { api: BaApi }).api.ocrLine(png)
  })
  if (ocr && /호|시|노/.test(ocr)) ok(`OCR (읽은 글자: ${ocr})`)
  else fail(`OCR이 글자를 읽지 못했어요: ${ocr}`)

  // 스크린샷 가져오기 → 확인 → 저장
  await page.locator('.dropzone input[type=file]').setInputFiles(fixtures.map(fixtureInput))
  await page.waitForFunction(
    (n) => {
      const items = document.querySelectorAll('.queue-item')
      return items.length === n && [...items].every((el) => !/대기|인식 중/.test(el.textContent ?? ''))
    },
    fixtures.length,
    { timeout: 180_000 },
  )
  console.log('    인식 결과:', await page.locator('.queue-item').allTextContents())
  await shot(page, '01-import')
  await page.getByRole('button', { name: /모두 저장/ }).click()
  await page.waitForFunction(
    () => ![...document.querySelectorAll('.queue .badge')].some((b) => /저장 가능|저장 중/.test(b.textContent ?? '')),
    null,
    { timeout: 60_000 },
  )
  const saved = await page.locator('.queue-item', { hasText: '저장됨' }).count()
  if (saved >= 3) ok(`저장 ${saved}건`)
  else fail(`저장된 기록이 ${saved}건뿐이에요`)
  // 여러 판을 한꺼번에 저장했으니 승리 카드 대신 당번이 모모톡으로 정리해 알린다 (앱이 쓴 문장, 학생 아이콘)
  {
    const momo = page.locator('.momo')
    const shown = await momo.waitFor({ timeout: 15_000 }).then(() => true, () => false)
    await shot(page, '01b-momotalk')
    const lines = shown ? await momo.locator('.momo-b').allInnerTexts() : []
    const av = shown ? await momo.locator('.momo-av').evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : new Promise<number>((r) => (img.onload = () => r(img.naturalWidth))))).catch(() => 0) : 0
    const victory = await page.locator('.toast-victory').count()
    // "진 판 보기": 대전 분석이 이 시즌 기록을 진 판만 거른 채 열린다 (확인한 뒤 조건을 지워 다음 점검이 모든 판을 보게)
    let lossOnly = '진 판 없음'
    if (shown && (await momo.getByRole('button', { name: /진 판 보기/ }).count())) {
      await momo.getByRole('button', { name: /진 판 보기/ }).click()
      await page.locator('#bf-outcome').waitFor({ timeout: 10_000 })
      lossOnly = await page.locator('#bf-outcome').inputValue()
      await page.getByRole('button', { name: '조건 지우기' }).first().click()
      await momo.getByRole('button', { name: '모모톡 펼치기' }).click()
    }
    if (shown && /판을 정리했어요/.test(lines[0] ?? '') && lines.length >= 2 && av > 0 && victory === 0 && (lossOnly === 'lose' || lossOnly === '진 판 없음'))
      ok(`모모톡 (${lines.length}줄 "${(lines[1] ?? '').slice(0, 24)}…", 승리 카드 대신, 진 판 보기 → 승패 ${lossOnly})`)
    else fail(`모모톡이 이상해요: ${shown ? lines.join(' / ').slice(0, 120) : `안 보임 (알림: ${(await page.locator('.toast').allInnerTexts()).join(' / ').slice(0, 120)})`}, 아이콘 ${av}, 승리 카드 ${victory}, 진 판 보기 ${lossOnly}`)
    // "고마워"를 보내면 잠깐 뒤 닫힌다 (다른 점검의 단추를 가리지 않게)
    if (shown) {
      await momo.getByRole('button', { name: '고마워' }).click()
      await momo.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined)
    }
  }

  // 저장된 리포트 이미지가 대전 분석의 전투 기록에서 보이는지 (서비스 워커 → <img>). 기록 메뉴는 대전 분석으로 합쳤다
  await nav(page, '대전 분석')
  const recordCount = await page.locator('.opp-records-pane tr.battle-item').count()
  if (recordCount >= 3) ok(`대전 분석의 전투 기록 (상대를 고르지 않으면 모든 전투 ${recordCount}건)`)
  else fail(`대전 분석 전투 기록이 ${recordCount}건뿐이에요`)
  await page.getByRole('button', { name: '원본 보기' }).first().click()
  const imgOk = await page.locator('img.full-image').evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth > 0, () => false))
  if (imgOk) ok('저장한 리포트 이미지 표시')
  else fail('저장한 리포트 이미지를 표시하지 못했어요')
  await page.keyboard.press('Escape')
  await shot(page, '02-battles')

  // 대전 분석: 저장한 공격 리포트 이미지에서 상대 프로필 부분을 잘라 보여 주는 상대 정리 (기기 안에서만 비교)
  await nav(page, '대전 분석')
  const sortButton = page.getByRole('button', { name: /이미지 보며 상대 정리/ })
  if (await sortButton.count()) {
    await sortButton.click()
    const sortDialog = page.getByRole('dialog')
    // 이미지 비교 뒤 닉네임을 기기 안에서 읽는다 (처음에는 OCR 학습 데이터를 받느라 조금 걸린다)
    await sortDialog.locator('.sort-list li').first().waitFor({ timeout: 120_000 })
    const hintText = (await sortDialog.locator('.sort-hint').first().textContent().catch(() => '')) ?? ''
    if (/읽은 닉네임|닉네임이|익명이에요|비슷해요/.test(hintText)) ok(`상대 정리: 닉네임을 읽어 제안 ("${hintText.replace(/\s+/g, ' ').slice(0, 40)}…")`)
    else fail(`상대 정리에 닉네임 제안이 없어요: "${hintText}"`)
    const cropOk = await sortDialog
      .locator('.header-crop img')
      .first()
      .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : new Promise<number>((r) => (img.onload = () => r(img.naturalWidth)))))
    const groups = (await sortDialog.locator('.sort-head').innerText()).match(/묶음 (\d+)\/(\d+)/)?.[2]
    if (cropOk > 0 && groups) ok(`상대 정리 (프로필 부분 미리보기, 묶음 ${groups}개)`)
    else fail('상대 정리 화면에서 프로필 부분을 보여 주지 못했어요')
    await shot(page, '02b-opponent-sort')
    // 좁은 화면에서도 미리보기가 대화상자 안에 맞게 줄어드는지
    const wide = page.viewportSize()
    await page.setViewportSize({ width: 390, height: 800 })
    const overflow = await sortDialog.evaluate((d) => {
      const crops = [...d.querySelectorAll('.header-crop')].map((c) => c.getBoundingClientRect().right)
      return Math.max(0, d.scrollWidth - d.clientWidth, ...crops.map((r) => r - d.getBoundingClientRect().right))
    })
    if (overflow <= 1) ok('상대 정리 좁은 화면(390px)에서 넘침 없음')
    else fail(`상대 정리 좁은 화면에서 ${Math.round(overflow)}px 넘침`)
    await shot(page, '02c-opponent-sort-narrow')
    if (wide) await page.setViewportSize(wide)

    // 콤보박스에 적은 이름으로 바로 새 상대를 만들면 그 상대가 골라진다 (키보드: ↓·Enter, Esc는 목록만 닫음)
    await pickOpponent(sortDialog, '이 묶음의 상대', '상대 A', '새 상대로 추가: 상대 A')
    const combo = sortDialog.getByRole('combobox', { name: '이 묶음의 상대' })
    await page
      .waitForFunction((el) => (el as HTMLInputElement).value === '상대 A', await combo.elementHandle(), { timeout: 10_000 })
      .catch(async () => fail(`새 상대 추가 뒤 콤보박스 값: "${await combo.inputValue()}" ${await sortDialog.locator('.field-error').allInnerTexts()}`))
    await combo.click()
    await combo.press('Escape')
    const comboKeeps = (await combo.inputValue()) === '상대 A' && (await sortDialog.isVisible())
    // 목록 모양 (찾기 중)
    await combo.click()
    await combo.fill('상대')
    await sortDialog.getByRole('option').first().waitFor()
    await shot(page, '02g-opponent-combo')
    await combo.press('Escape')
    await sortDialog.getByRole('button', { name: /^\d+건 연결$/ }).click()
    await sortDialog.locator('.sort-heading', { hasText: '묶음 2/' }).waitFor()
    const announced = await sortDialog.locator('p.visually-hidden[role="status"]').innerText()
    const focused = await page
      .waitForFunction(() => document.activeElement?.classList.contains('sort-heading'), null, { timeout: 3000 })
      .then(() => true)
      .catch(() => false)
    // 다음 묶음은 모르는 익명이라 상대 분석에서 뺀다
    await pickOpponent(sortDialog, '이 묶음의 상대', '익명', '분석 제외')
    await sortDialog.getByRole('button', { name: /건 빼기$/ }).click()
    // 남은 묶음(방어 전투도 나온다)은 같은 상대로 연결한다. 끝 화면에서도 이전·되돌리기가 남는다
    const done = sortDialog.getByRole('heading', { name: '모든 묶음을 봤어요' })
    for (let i = 3; i < 8; i++) {
      await Promise.race([done.waitFor(), sortDialog.locator('.sort-heading', { hasText: `묶음 ${i}/` }).waitFor()])
      if (await done.isVisible()) break
      await pickOpponent(sortDialog, '이 묶음의 상대', '상대 A', /^상대 A$/)
      await sortDialog.getByRole('button', { name: /건 연결$/ }).click()
    }
    await done.waitFor()
    const doneKeeps =
      (await sortDialog.getByRole('button', { name: /^방금 .+ 되돌리기$/ }).count()) === 1 &&
      (await sortDialog.getByRole('button', { name: '이전' }).isEnabled()) &&
      (await sortDialog.locator('.sort-done').innerText()).includes('익명이라 뺀 기록은 1건')
    if (comboKeeps && announced.includes('연결했어요') && focused && doneKeeps) ok('상대 정리로 연결·익명 빼기 (콤보박스로 새 상대, Esc는 목록만, 결과 알림, 포커스 이동, 끝에서 되돌리기)')
    else fail(`상대 정리 연결 흐름: 콤보박스 ${comboKeeps}, 알림 "${announced}", 포커스 ${focused}, 끝 화면 ${doneKeeps}`)
    // "알림 닫기"(알림·승리 카드)와 섞이지 않게 정확한 이름으로
    await sortDialog.getByRole('button', { name: '닫기', exact: true }).last().click()
    // 뺀 전투는 전투 기록의 상대 칸에 "분석 제외"로 남고, 익명이라는 이름의 상대는 만들 수 없다
    const excludedCells = await page
      .locator('.opp-records-pane [role="combobox"]')
      .evaluateAll((els) => els.filter((e) => (e as HTMLInputElement).value === '분석 제외').length)
    await page.getByRole('button', { name: '새 상대' }).first().click()
    const newDialog = page.getByRole('dialog')
    await newDialog.getByLabel(/이름/).first().fill('익명')
    await newDialog.getByRole('button', { name: /저장|만들기|추가/ }).first().click()
    const refused = await newDialog.getByText(/익명은 여러 사람이 섞일 수 있어/).isVisible()
    await page.keyboard.press('Escape')
    if (excludedCells === 1 && refused) ok('익명이라 뺀 전투는 상대 칸에 표시, "익명" 상대 이름 막음')
    else fail(`익명 처리: 뺀 전투 칸 ${excludedCells}개, 이름 막음 ${refused}`)
    await shot(page, '02e-records')

    // 상대를 고르면 그 상대와의 전투만 남고 위에 요약 (이 상대에게 쓸 덱: 점수는 승률이 아니라고 함께 보여 준다)
    const firstOpponent = page.locator('.opp-list-pane .row-button').first()
    await firstOpponent.click()
    await page.locator('.opponent-summary').waitFor()
    const filtered = await page.locator('.opp-records-pane tr.battle-item').count()
    if (filtered === 2 && (await firstOpponent.getAttribute('aria-pressed')) === 'true') ok('상대를 고르면 그 상대 전투만 (2건) + 요약')
    else fail(`상대 고르기: 전투 ${filtered}건`)
    // 고른 상대가 검색에서 빠지면 다른 상대를 대신 고르지 않고 알린다
    await page.locator('#opp-search').fill('없는 상대 이름')
    const outNotice = await page.getByText('이 상대는 지금 검색·보기 조건에 없어요').isVisible()
    await page.getByRole('button', { name: '조건 지우기' }).click()
    const cleared = (await page.locator('#opp-search').inputValue()) === ''
    const backToRow = await page
      .waitForFunction(() => document.activeElement?.classList.contains('row-button'), null, { timeout: 2000 })
      .then(() => true)
      .catch(() => false)
    if (outNotice && cleared && backToRow) ok('검색에서 빠진 상대는 요약에 알림, 조건 지우기 뒤 그 행으로 포커스')
    else fail(`검색에서 빠진 상대: 알림 ${outNotice}, 지움 ${cleared}, 행 포커스 ${backToRow}`)
    const picks = page.locator('.picks')
    await picks.locator('.pick-item').first().waitFor({ timeout: 10_000 })
    const pickText = await picks.innerText()
    if (pickText.includes('1위') && pickText.includes('승률 아님') && /검증 \d+\s*\/\s*\d+종/.test(pickText)) ok('이 상대에게 쓸 덱 (순위, 정렬용 점수, 검증 방덱 수)')
    else fail(`이 상대에게 쓸 덱 표시가 이상해요: ${pickText.slice(0, 200)}`)
    await shot(page, '02d-opponent-picks')

    // 뺀 전투도 전투 기록의 상대 칸에서 상대에 연결하면 이 상대의 공격 2판·방어 1판이 모두 잡히고, 방어 판은 "상대 공덱"으로 따로 본다
    await page.getByRole('button', { name: '모든 전투 보기' }).click()
    const excludedCell = page.locator('.opp-records-pane tr.battle-item').filter({ has: page.locator('[role="combobox"]') }).first()
    const excludedInput = excludedCell.getByRole('combobox').first()
    await excludedInput.click()
    await excludedInput.fill('상대 A')
    await excludedCell.getByRole('option', { name: /^상대 A$/ }).click()
    await firstOpponent.click()
    const summary = page.locator('.opponent-summary')
    await summary.getByText(/상대가 공격 1번/).waitFor({ timeout: 10_000 })
    const defenseText = await summary.locator('.summary-section').filter({ hasText: '상대 공덱' }).innerText()
    const viewPicker = page.getByRole('radiogroup', { name: '볼 판' })
    await viewPicker.getByRole('radio', { name: /내가 방어/ }).click()
    const onlyDefense = (await summary.locator('.summary-section').count()) === 1 && (await summary.locator('.picks').count()) === 0
    const defenseRows = await page.locator('.opp-records-pane tr.battle-item').count()
    if ((await summary.innerText()).includes('내가 공격 2번') && defenseText.includes('내 방어') && defenseText.includes('승/판') && onlyDefense && defenseRows === 1)
      ok('상대·기록: 내가 공격 2판·상대가 공격 1판, 방어 판은 상대 공덱으로 (내가 방어만 보기, 전투 1건)')
    else fail(`상대·기록 공·방 구분이 이상해요: 전투 ${defenseRows}건, ${(await summary.innerText()).slice(0, 160)}`)
    await shot(page, '02f-opponent-defense')
    await viewPicker.getByRole('radio', { name: /^전체$/ }).click()
    await page.getByRole('button', { name: '모든 전투 보기' }).click()

    // 닉네임 자동 분류: 상대 이름이 리포트 닉네임("밀레니엄")과 같으면 "닉네임으로 찾은 상대"에 나온다.
    // 그 상대에 비교할 프로필 기록이 없으면 고르지 않은 채 보여 주고, 체크해 한 번에 연결하고 되돌릴 수 있다 (준비는 앱 API로)
    await page.evaluate(async () => {
      const api = (window as unknown as { api: BaApi }).api
      const { battles } = await api.getData()
      await api.linkBattles(
        battles.map((b) => b.id),
        null,
      )
      await api.saveOpponent({ seasonId: battles[0].seasonId, name: '밀레니엄' })
    })
    await page.reload()
    await page.waitForSelector('.shell', { timeout: 30_000 })
    await nav(page, '대전 분석')
    await page.getByRole('button', { name: /이미지 보며 상대 정리/ }).click()
    const autoDialog = page.getByRole('dialog')
    await autoDialog.getByRole('heading', { name: '닉네임으로 찾은 상대' }).waitFor({ timeout: 120_000 })
    const autoText = await autoDialog.locator('.auto-group').first().innerText()
    const startsUnchecked = await autoDialog.getByRole('button', { name: /^0건 연결$/ }).isDisabled()
    await autoDialog.locator('.auto-group input[type="checkbox"]').first().check()
    await autoDialog.getByRole('button', { name: /^1건 연결$/ }).click()
    const undoAuto = autoDialog.getByRole('button', { name: /닉네임으로 연결한 1건 되돌리기/ })
    await undoAuto.waitFor()
    const linkedToName = await page.evaluate(async () => {
      const api = (window as unknown as { api: BaApi }).api
      const o = await api.getOpponents()
      const id = o.opponents.find((x) => x.name === '밀레니엄')?.id
      return Object.values(o.links).filter((v) => v === id).length
    })
    await undoAuto.click()
    await autoDialog.getByRole('heading', { name: '닉네임으로 찾은 상대' }).waitFor()
    const afterUndo = await page.evaluate(async () => Object.keys((await (window as unknown as { api: BaApi }).api.getOpponents()).links).length)
    await shot(page, '02h-auto-sort')
    await autoDialog.getByRole('button', { name: '닫기', exact: true }).last().click()
    if (autoText.includes('밀레니엄') && autoText.includes('이름만 일치') && startsUnchecked && linkedToName === 1 && afterUndo === 0)
      ok('상대 정리 자동 분류: 닉네임이 같은 상대 (프로필 기록이 없어 체크 안 함) → 한 번에 연결 → 되돌리기')
    else fail(`자동 분류: "${autoText.slice(0, 80)}", 처음 미체크 ${startsUnchecked}, 연결 ${linkedToName}, 되돌린 뒤 연결 ${afterUndo}`)
  } else fail('대전 분석에 상대 정리 버튼이 없어요 (저장한 공격 기록이 있어야 해요)')

  // 가져오기의 상대 제안: 이 시즌 상대(밀레니엄)에 그 사람 전투가 연결돼 있으면(프로필 비교 가능), 같은 사람의 리포트를 다시 가져올 때
  // 닉네임·프로필이 맞아 상대를 미리 골라 둔다("자동 선택", 바꿀 수 있음). 파일 끝에 바이트를 붙여 새 파일로 넣는다(내용은 같아 저장은 안 함)
  {
    await page.evaluate(async () => {
      const api = (window as unknown as { api: BaApi }).api
      const { battles } = await api.getData()
      const id = (await api.getOpponents()).opponents.find((x) => x.name === '밀레니엄')!.id
      await api.linkBattles(
        battles.map((b) => b.id),
        id,
      )
    })
    await page.reload()
    await page.waitForSelector('.shell', { timeout: 30_000 })
    await nav(page, '가져오기')
    const reports = fixtures.filter((f) => /report-/.test(f))
    await page.locator('.dropzone input[type=file]').setInputFiles(
      reports.map((f) => ({
        name: `copy-${f.replace(/^.*[\\/]/, '')}`,
        mimeType: f.endsWith('.png') ? 'image/png' : 'image/webp',
        buffer: Buffer.concat([f === fakeNicknameFile ? fakeNicknameBuf : readFileSync(f), Buffer.from('copy')]),
      })),
    )
    await page.waitForFunction(
      (n) => {
        const copies = [...document.querySelectorAll('.queue-item')].filter((el) => (el.textContent ?? '').includes('copy-'))
        return copies.length === n && copies.every((el) => !/대기|인식 중/.test(el.textContent ?? ''))
      },
      reports.length,
      { timeout: 180_000 },
    )
    let auto = ''
    let picker = ''
    for (const item of await page.locator('.queue-item', { hasText: 'copy-' }).all()) {
      await item.click()
      await page
        .waitForFunction(() => !/읽는 중/.test(document.querySelector('.opponent-hint')?.textContent ?? ''), null, { timeout: 120_000 })
        .catch(() => undefined)
      const hint = page.locator('.opponent-hint')
      const text = (await hint.count()) ? ((await hint.first().textContent()) ?? '') : ''
      if (/자동 선택/.test(text)) {
        auto = text
        picker = await page.locator('.side-card-opponent input[role="combobox"]').first().inputValue()
        await page.locator('.side-card-opponent').first().scrollIntoViewIfNeeded()
        await shot(page, '01h-import-opponent-auto')
        break
      }
    }
    if (/밀레니엄/.test(auto) && /밀레니엄/.test(picker)) ok('가져오기 상대 자동 선택 (닉네임·프로필 일치 → 미리 골라 둠, 바꿀 수 있음)')
    else fail(`가져오기 상대 자동 선택이 이상해요: 안내 "${auto}", 상대 칸 "${picker}"`)
    // 다른 사람이면: 같은 이름은 둘 수 없으니 상대 칸에 읽은 닉네임을 채우고, 구분할 말을 덧붙여 새 상대로 만든다
    if (auto) {
      await page.locator('.opponent-hint').getByRole('button', { name: '다른 사람이면 새 상대로' }).click()
      const combo = page.locator('.side-card-opponent input[role="combobox"]').first()
      const filled = await combo.inputValue()
      const focused = await combo.evaluate((el) => el === document.activeElement && (el as HTMLInputElement).selectionStart === (el as HTMLInputElement).value.length)
      const note = await page.locator('.combo-list .combo-empty', { hasText: '같은 이름의 상대가 있어요' }).isVisible()
      await shot(page, '01i-import-opponent-same-name')
      await combo.pressSequentially(' 2')
      await combo.press('Enter')
      await page
        .waitForFunction((el) => (el as HTMLInputElement).value === '밀레니엄 2', await combo.elementHandle(), { timeout: 10_000 })
        .catch(() => undefined)
      const made = await combo.inputValue()
      const hintGone = !(await page.locator('.opponent-hint').count())
      if (filled === '밀레니엄' && focused && note && made === '밀레니엄 2' && hintGone) ok('가져오기 "다른 사람이면 새 상대로" (읽은 닉네임을 채우고 구분할 말을 덧붙여 새 상대)')
      else fail(`다른 사람이면 새 상대로: 채움 "${filled}", 커서 끝 ${focused}, 같은 이름 안내 ${note}, 만든 상대 "${made}", 제안 사라짐 ${hintGone}`)
      await page.evaluate(async () => {
        const api = (window as unknown as { api: BaApi }).api
        const made = (await api.getOpponents()).opponents.find((x) => x.name === '밀레니엄 2')
        if (made) await api.deleteOpponent(made.id)
      })
    }
    // 정리: 넣은 사본은 목록에서 빼고, 연결은 처음처럼 비운다
    const copies = page.locator('.queue-item', { hasText: 'copy-' })
    while ((await copies.count()) > 0) {
      await copies.first().click()
      await page.getByRole('button', { name: '목록에서 빼기' }).click()
    }
    await page.evaluate(async () => {
      const api = (window as unknown as { api: BaApi }).api
      const { battles } = await api.getData()
      await api.linkBattles(
        battles.map((b) => b.id),
        null,
      )
    })
    await page.reload()
    await page.waitForSelector('.shell', { timeout: 30_000 })
  }

  await nav(page, '조합 통계')
  await shot(page, '03-compositions')
  // 지표 CSV 내보내기: 엑셀용 BOM, 머리글, 화면의 행 수
  {
    const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /CSV로 내보내기/ }).click()])
    const bytes = readFileSync(await csv.path())
    const lines = bytes.toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n')
    const shown = await page.locator('table.data tbody tr:not(.comp-detail-row)').count()
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf && lines[0].startsWith('STRIKER 1,') && lines.length - 1 >= 1 && csv.suggestedFilename().endsWith('.csv'))
      ok(`조합 통계 CSV 내보내기 (${csv.suggestedFilename()}, ${lines.length - 1}행, 화면 ${shown}행)`)
    else fail(`조합 통계 CSV가 이상해요: ${csv.suggestedFilename()} / ${lines[0]}`)
    // 기대 승률(상대 강도): 승률 셀 아래 한 줄, 다른 판에서도 만난 상대가 있으면 차이(%p)까지(근거가 적으면 괄호). CSV에도 열이 있다
    const expected = await page.evaluate(() => ({
      lines: document.querySelectorAll('#comp-table .expected-line').length,
      gaps: [...document.querySelectorAll('#comp-table .expected-gap')].map((e) => e.textContent ?? ''),
    }))
    if (expected.lines > 0 && expected.gaps.length > 0 && expected.gaps.every((g) => /^\(?[+−±]\d+%p\)?$/.test(g)) && lines[0].includes('전체 기대 대비(%p)'))
      ok(`조합 통계 기대 승률 (${expected.lines}칸, 차이 ${expected.gaps.slice(0, 3).join(' ')})`)
    else fail(`조합 통계 기대 승률이 이상해요: ${expected.lines}칸, 차이 ${expected.gaps.join(' ')}`)
    // 물음표 도움말: 머리글의 ?를 누르면 설명 카드가 뜨고(정렬은 그대로), Esc로 닫힌다. 머리글·기대 줄의 마우스 설명(title)은 없다(초상의 학생 이름은 그대로)
    const tip = page.getByRole('button', { name: '전체 승률 설명' })
    const sortBefore = await page.locator('th', { has: tip }).getAttribute('aria-sort')
    await tip.click()
    const card = page.locator('.info-pop:popover-open')
    await card.waitFor({ timeout: 5_000 })
    const cardText = (await card.textContent()) ?? ''
    const sortAfter = await page.locator('th', { has: tip }).getAttribute('aria-sort')
    await shot(page, '03-compositions-help')
    await page.keyboard.press('Escape')
    const closed = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(() => true).catch(() => false)
    const titles = await page.locator('#comp-table th[title], #comp-table .expected-line[title], #comp-table th [title]').count()
    // 마우스로 잠깐 연 카드도 Esc로 닫힌다 (WCAG 1.4.13). 누른 뒤 마우스가 아직 ? 위에 있으므로 한 번 비켰다 다시 올린다
    await page.mouse.move(0, 0)
    await tip.hover()
    await card.waitFor({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    const hoverClosed = await card.waitFor({ state: 'hidden', timeout: 5_000 }).then(() => true).catch(() => false)
    await page.mouse.move(0, 0)
    if (/기대/.test(cardText) && sortBefore === sortAfter && closed && hoverClosed && titles === 0) ok('물음표 도움말 (카드, 정렬 그대로, 고정·마우스 모두 Esc로 닫힘, 칸 마우스 설명 없음)')
    else fail(`물음표 도움말이 이상해요: 카드 "${cardText.slice(0, 30)}", 정렬 ${sortBefore}→${sortAfter}, 닫힘 ${closed}/${hoverClosed}, title ${titles}개`)
  }
  // 근거 전투: 조합 줄을 펼치면 그 조합이 나온 전투를 표로 연다 (원본·고치기는 전투 표 그대로)
  {
    await page.locator('.comp-toggle').first().click()
    const games = Number(((await page.locator('table.data tbody tr:not(.detail-row)').first().locator('td').nth(4).textContent()) ?? '').trim())
    await page.locator('.detail-row').getByRole('button', { name: /근거 전투/ }).click()
    const dlg = page.getByRole('dialog')
    await dlg.locator('tr.battle-item').first().waitFor()
    const rows = await dlg.locator('tr.battle-item').count()
    const n = Number(((await dlg.locator('.th-count').first().textContent()) ?? '').trim())
    // 근거 전투 안에서 고친 결과 알림도 대화상자 위에 보인다 (모달 뒤에 가려지지 않게)
    await dlg.locator('tr.battle-item').first().getByRole('button', { name: '수정' }).click()
    await page.locator('dialog.modal[open]').last().getByRole('button', { name: '저장', exact: true }).click()
    const toast = page.locator('dialog.modal[open] .toast', { hasText: '기록을 고쳤어요' }).first()
    const toastShown = await toast.waitFor({ timeout: 10_000 }).then(() => toast.isVisible()).catch(() => false)
    await page.waitForTimeout(300)
    await shot(page, '03a-composition-evidence')
    if (toastShown) ok('대화상자 안에서도 알림이 보임 (근거 전투에서 고치기)')
    else fail('근거 전투 안에서 고친 뒤 알림이 대화상자 위에 보이지 않아요')
    if (n > 0 && rows === n && rows === games) ok(`조합의 근거 전투 (${n}건 = 판수, 원본·고치기 가능)`)
    else fail(`근거 전투가 이상해요: 머리글 ${n}건, 표 ${rows}행, 판수 ${games}`)
    await page.keyboard.press('Escape')
  }
  // 편 필터: 양쪽 = 내 편 + 상대 편 (판수 합), 승률 머리글 설명도 그 편 입장으로. 대전 분석에는 "기준 · 내 입장"
  {
    const sum = async () =>
      (await page.locator('table.data tbody tr:not(.detail-row) td:nth-child(5)').allTextContents()).reduce((n, c) => n + (Number(c.trim()) || 0), 0)
    const both = await sum()
    await page.locator('#comp-sides').selectOption('mine')
    const mine = await sum()
    const hintMine = (await page.locator('table.data thead').textContent()) ?? ''
    await page.locator('#comp-sides').selectOption('theirs')
    const theirs = await sum()
    await shot(page, '03-compositions-theirs')
    await page.locator('#comp-sides').selectOption('both')
    await nav(page, '대전 분석')
    const scope = (await page.locator('.scope-badge').first().textContent()) ?? ''
    await nav(page, '조합 통계')
    if (both > 0 && both === mine + theirs && mine > 0 && theirs > 0 && /내 입장/.test(scope)) ok(`편 필터 (양쪽 ${both} = 내 편 ${mine} + 상대 편 ${theirs}), 대전 분석 기준 표시`)
    else fail(`편 필터가 이상해요: 양쪽 ${both}, 내 편 ${mine}, 상대 편 ${theirs}, 기준 "${scope}", 머리글 "${hintMine.slice(0, 40)}"`)
  }
  // 화면 상태 기억과 뒤로가기: 조합 통계에서 찾기를 넣고 학생 리포트로 갔다가 뒤로가기로 돌아오면 찾기가 그대로, 주소는 화면 이름만
  {
    await page.locator('#comp-search').fill('호시노')
    await nav(page, '학생 리포트')
    const there = await page.evaluate(() => location.hash)
    await page.goBack()
    await page.locator('#comp-search').waitFor()
    const kept = await page.locator('#comp-search').inputValue()
    const back = await page.evaluate(() => location.hash)
    await page.goForward()
    await page.waitForFunction(() => location.hash === '#/students')
    const active = (await page.locator('.nav-item.active').textContent()) ?? ''
    await page.goBack()
    await page.locator('#comp-search').fill('')
    if (there === '#/students' && back === '#/compositions' && kept === '호시노' && /학생 리포트/.test(active)) ok('화면 상태 기억 + 뒤로·앞으로 (주소는 #/화면 이름만)')
    else fail(`화면 기억·뒤로가기가 이상해요: 주소 ${there} → ${back}, 찾기 "${kept}", 앞으로 뒤 "${active}"`)
  }
  // 대전 분석 기록 거르기: 승패(내 입장)·학생(어느 편이든)·지우기
  {
    await nav(page, '대전 분석')
    const rowsNow = () => page.locator('.opp-records-pane tr.battle-item').count()
    const all = await rowsNow()
    await page.locator('#bf-outcome').selectOption('win')
    const wins = await rowsNow()
    const note = (await page.locator('.battle-filter .status-note').textContent()) ?? ''
    await page.locator('#bf-student').fill('없는학생이름')
    const none = await page.getByText('거르기 조건에 맞는 전투가 없어요').count()
    await shot(page, '02i-battle-filter')
    await page.getByRole('button', { name: '조건 지우기' }).click()
    const cleared = await rowsNow()
    if (all > 0 && wins > 0 && wins < all && note.replace(/\s+/g, '').includes(`${all}건중${wins}건`) && none === 1 && cleared === all)
      ok(`대전 분석 기록 거르기 (전체 ${all} → 이긴 판 ${wins}, 없는 학생 → 안내, 지우기)`)
    else fail(`기록 거르기가 이상해요: 전체 ${all}, 이긴 판 ${wins}, 안내 "${note}", 없음 ${none}, 지운 뒤 ${cleared}`)
    await nav(page, '조합 통계')
  }

  // 매치업 찾기: 기록에 나온 방덱을 넣으면 그 방덱과 맞붙은 공덱, 방향을 바꾸면 막은 방덱.
  // 칸에 이름·별칭을 적어 넣고(자동 완성), 부대로 저장하면 칩이 생기고 다시 열어도 남는다
  {
    await nav(page, '대전 분석')
    await page.getByRole('radio', { name: /매치업 찾기/ }).click()
    await page.locator('.formation').waitFor()
    await page.getByRole('button', { name: /기록에 나온 방덱에서 고르기/ }).click()
    await page.locator('dialog.modal[open] .faced-card').first().click()
    await page.locator('.matchup-kpis').waitFor()
    await shot(page, '02j-matchup-results')
    const beatHead = (await page.locator('.defense-section table thead').first().textContent()) ?? ''
    const beatRows = await page.locator('.defense-section table tbody tr').count()
    await page.getByRole('radio', { name: '공덱 → 막은 방덱' }).click()
    await page.getByRole('button', { name: /기록에 나온 공덱에서 고르기/ }).click()
    await page.locator('dialog.modal[open] .faced-card').first().click()
    await page.locator('.matchup-kpis').waitFor()
    // 결과 덱이 상대 방덱이면 "보유 학생으로 짤 수 있는 덱만"에 숨을 수 있으므로 요약의 말로 방향을 확인한다
    const stopHead = (await page.locator('.matchup-kpis').textContent()) ?? ''
    // 지우고 첫 칸에 이름 일부를 적으면 후보가 뜨고, Enter로 넣는다
    await page.getByRole('button', { name: '지우기', exact: true }).click()
    const slot = page.getByRole('combobox', { name: /STRIKER 1 학생/ })
    await slot.fill('호시')
    const options = page.getByRole('option')
    await options.first().waitFor({ timeout: 5_000 })
    const optionText = (await options.first().textContent()) ?? ''
    await slot.press('Enter')
    const placed = await page.locator('.fslot.filled').count()
    // 고른 뒤 포커스는 그 칸(얼굴 버튼)에 남는다
    const focusAfterPick = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
    // 자리 바꾸기·Tab (사용자 요청 2026-10-21): Tab은 다음 칸 입력으로, 목록이 열린 채 Tab이면 넣고 다음 칸으로.
    // 끌어 놓기(마우스), Alt+→, 다른 칸 학생 이름 고르기, 손가락으로 길게 눌러 끌기로 자리를 바꾼다
    {
      const activeLabel = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
      const names = () => page.locator('.formation .fslot').evaluateAll((els) => els.map((e) => e.querySelector('.fslot-name')?.textContent ?? ''))
      const center = async (i: number) => {
        const b = (await page.locator(`.fslot[data-slot="${i}"] .fslot-face`).boundingBox())!
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
      }
      await page.keyboard.press('Tab')
      const tab1 = await activeLabel()
      await page.keyboard.type('유우')
      await page.getByRole('option').first().waitFor({ timeout: 5_000 })
      await page.keyboard.press('Tab')
      const tab2 = await activeLabel()
      const start = await names()
      // 마우스로 1번 칸을 2번 칸에 끌어 놓기 (놓을 칸 강조, 놓은 뒤 바꾸기가 열리지 않음)
      const [p1, p2] = [await center(0), await center(1)]
      await page.mouse.move(p1.x, p1.y)
      await page.mouse.down()
      await page.mouse.move(p1.x + 20, p1.y, { steps: 4 })
      await page.mouse.move(p2.x, p2.y, { steps: 8 })
      const marked = await page.locator('.fslot[data-slot="1"][data-drag="target"]').count()
      await shot(page, '02j-matchup-drag')
      await page.mouse.up()
      const dragged = await names()
      const editingAfterDrag = await page.locator('.formation .fslot-input').count()
      // Alt+→: 1번 칸 학생을 2번 칸으로 (포커스도 따라간다)
      await page.locator('.fslot[data-slot="0"] .fslot-face').focus()
      await page.keyboard.press('Alt+ArrowRight')
      await page.waitForTimeout(100)
      const alted = await names()
      const focusAlt = await activeLabel()
      // 다른 칸 학생 이름을 고르면 자리 바꾸기
      await page.locator('.fslot[data-slot="0"] .fslot-face').click()
      await page.keyboard.type(alted[1])
      await page.getByRole('option').first().waitFor({ timeout: 5_000 })
      const swapOption = (await page.getByRole('option').first().textContent()) ?? ''
      await page.keyboard.press('Enter')
      const picked = await names()
      // 손가락: 길게 누른 뒤 끌기 (CDP 터치 이벤트)
      const cdp = await page.context().newCDPSession(page)
      const [q1, q2] = [await center(0), await center(1)]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: q1.x, y: q1.y }] })
      await page.waitForTimeout(500)
      for (let s = 1; s <= 8; s++)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: q1.x + ((q2.x - q1.x) * s) / 8, y: q1.y + ((q2.y - q1.y) * s) / 8 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(100)
      const touched = await names()
      await cdp.detach()
      // Shift+Tab으로 학생이 든 앞 칸에 가면 바꾸기로 열린다(바로 입력). 편성 끝의 Tab은 편성 밖으로.
      // Alt+←는 구분의 끝이어도 브라우저 뒤로 가기를 하지 않는다
      await page.getByRole('combobox', { name: /STRIKER 3 학생/ }).focus()
      await page.keyboard.press('Shift+Tab')
      const backInto = await activeLabel()
      const openedRemove = await page.locator('.fslot[data-slot="1"] .fslot-remove').count()
      await page.keyboard.press('Escape')
      const afterEsc = await activeLabel()
      await page.getByRole('combobox', { name: /SPECIAL 2 학생/ }).focus()
      await page.keyboard.press('Tab')
      const leftFormation = await page.evaluate(() => {
        const el = document.activeElement
        return !!el && el !== document.body && !el.closest('.formation')
      })
      const hashBefore = await page.evaluate(() => location.hash)
      await page.locator('.fslot[data-slot="0"] .fslot-face').focus()
      await page.keyboard.press('Alt+ArrowLeft')
      await page.waitForTimeout(200)
      const hashAfter = await page.evaluate(() => location.hash)
      const swapped = (x: string[], y: string[]) => x[0] === y[1] && x[1] === y[0] && x.slice(2).join() === y.slice(2).join()
      const fine =
        /^STRIKER 2 학생/.test(tab1) &&
        /^STRIKER 3 학생/.test(tab2) &&
        start[0] !== '' &&
        start[1] !== '' &&
        marked === 1 &&
        swapped(start, dragged) &&
        editingAfterDrag === 4 &&
        swapped(dragged, alted) &&
        /^STRIKER 2: /.test(focusAlt) &&
        /자리 바꾸기 · STRIKER 2/.test(swapOption) &&
        swapped(alted, picked) &&
        swapped(picked, touched) &&
        /^STRIKER 2 학생/.test(backInto) &&
        openedRemove === 1 &&
        /^STRIKER 2: /.test(afterEsc) &&
        leftFormation &&
        hashBefore === hashAfter
      if (fine) ok(`편성 칸: Tab으로 다음 칸(학생 칸은 바꾸기로, 끝이면 밖으로), 끌어 놓기·Alt+→·이름 고르기·길게 눌러 끌기로 자리 바꾸기 (${start.slice(0, 2).join(' ↔ ')})`)
      else
        fail(
          `편성 칸 자리 바꾸기가 이상해요: Tab "${tab1}" → "${tab2}", 처음 ${start}, 강조 ${marked}, 끈 뒤 ${dragged} (입력 ${editingAfterDrag}), Alt ${alted} (포커스 "${focusAlt}"), 후보 "${swapOption}", 고른 뒤 ${picked}, 터치 ${touched}, Shift+Tab "${backInto}"(빼기 ${openedRemove}) Esc "${afterEsc}", 끝 Tab 밖 ${leftFormation}, Alt+← ${hashBefore}→${hashAfter}`,
        )
    }
    await shot(page, '02j-matchup')
    // 기록에서 다시 고른 편성을 부대로 저장 → 칩, 새로고침해도 남는다 → 지우기
    await page.getByRole('button', { name: /기록에 나온 공덱에서 고르기/ }).click()
    await page.locator('dialog.modal[open] .faced-card').first().click()
    await page.getByRole('button', { name: '새 부대로 저장' }).click()
    const dlg = page.getByRole('dialog', { name: '새 부대로 저장' })
    await dlg.getByLabel('이름').fill('e2e 공덱')
    await dlg.getByRole('button', { name: '저장', exact: true }).click()
    await page.locator('.squad-chip', { hasText: 'e2e 공덱' }).waitFor()
    await page.reload()
    await page.waitForSelector('.shell', { timeout: 30_000 })
    await page.getByRole('radio', { name: /매치업 찾기/ }).click()
    const chipKept = await page.locator('.squad-chip', { hasText: 'e2e 공덱' }).count()
    await page.locator('.squad-chip', { hasText: 'e2e 공덱' }).click()
    await page.getByRole('button', { name: '부대 지우기' }).click()
    await page.getByRole('dialog', { name: '부대 지우기' }).getByRole('button', { name: '지우기' }).click()
    await page.locator('.squad-chip', { hasText: 'e2e 공덱' }).waitFor({ state: 'detached' })
    if (/공덱/.test(beatHead) && /뚫은 비율/.test(beatHead) && beatRows > 0 && /막은 비율/.test(stopHead) && /호시/.test(optionText) && placed === 1 && /^STRIKER 1: .+눌러서 바꾸기/.test(focusAfterPick) && chipKept === 1)
      ok(`매치업 찾기 (방덱 → 공덱 ${beatRows}줄, 방향 바꾸기, 이름 자동 완성 "${optionText.trim().slice(0, 12)}", 부대 저장·유지·지우기)`)
    else
      fail(`매치업 찾기가 이상해요: 머리 "${beatHead.slice(0, 30)}" ${beatRows}줄, 반대 "${stopHead.slice(0, 20)}", 후보 "${optionText}", 넣은 칸 ${placed}, 포커스 "${focusAfterPick}", 칩 ${chipKept}`)
    await page.getByRole('radio', { name: /상대·기록/ }).click()
    // 기록 줄에서 바로: 방어 판은 "이 공덱을 막은 방덱 찾기" → 공덱 → 막은 방덱 방향으로 열린다
    const fromRow = page.getByRole('button', { name: '이 공덱을 막은 방덱 찾기' }).first()
    await fromRow.waitFor()
    await fromRow.click()
    await page.locator('.matchup-kpis').waitFor()
    const rowHead = (await page.locator('.matchup-kpis').textContent()) ?? ''
    const rowDir = await page.getByRole('radio', { name: '공덱 → 막은 방덱' }).getAttribute('aria-checked')
    if (/막은 비율/.test(rowHead) && rowDir === 'true') ok('방어 판 줄에서 매치업 찾기 (공덱 → 막은 방덱)')
    else fail(`방어 판 줄에서 연 매치업 찾기가 이상해요: "${rowHead.slice(0, 30)}", 방향 ${rowDir}`)
    await page.getByRole('radio', { name: /상대·기록/ }).click()
    await nav(page, '조합 통계')
  }

  // 학생 리포트: 학생을 고르면 세부 지표, 프로필(속성·스킬)
  await nav(page, '학생 리포트')
  await page.locator('table.data tbody tr').first().click()
  await page.locator('.detail .slot-bars li').first().waitFor()
  await shot(page, '03b-student-detail')
  // 프로필 카드(얼굴·학교·생일·성우·소개)와 인연 랭크: 표의 인연 칸, 학생 칸 맨 위, 카드 보기의 학생 앨범
  {
    const card = page.locator('.detail .spc')
    await card.locator('.duty-poster-tags').waitFor({ timeout: 60_000 }).catch(() => undefined)
    const cardText = await card.innerText()
    const rankCell = (await page.locator('table.data tbody tr').first().locator('.bond-rank').textContent().catch(() => '')) ?? ''
    const boxRank = (await card.locator('.bond-box .bond-rank').textContent()) ?? ''
    await page.getByRole('radio', { name: '카드' }).click()
    await page.locator('.album-card').first().waitFor()
    const albumArt = await page
      .locator('.album-card .album-art img')
      .first()
      .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : new Promise<number>((r) => (img.onload = () => r(img.naturalWidth)))), null, { timeout: 60_000 })
      .catch(() => 0)
    const albumRank = await page.locator('.album-card .bond-rank').count()
    await shot(page, '03b-student-album')
    await page.getByRole('radio', { name: '표' }).click()
    await page.locator('table.data tbody tr').first().waitFor()
    if (/생일/.test(cardText) && /인연 랭크/.test(cardText) && Number(rankCell) > 0 && rankCell.trim() === boxRank.trim() && albumArt > 0 && albumRank > 0)
      ok(`학생 프로필 카드와 인연 랭크 (표 ♥${rankCell.trim()}, 앨범 ${albumRank}명)`)
    else fail(`프로필 카드·인연 랭크가 이상해요: 카드 "${cardText.slice(0, 40)}", 표 ${rankCell}, 칸 ${boxRank}, 앨범 그림 ${albumArt}, 앨범 하트 ${albumRank}`)
  }
  {
    await page.locator('.detail').getByRole('button', { name: /근거 전투/ }).click()
    const dlg = page.getByRole('dialog')
    await dlg.locator('tr.battle-item').first().waitFor()
    const rows = await dlg.locator('tr.battle-item').count()
    const n = Number(((await dlg.locator('.th-count').first().textContent()) ?? '').trim())
    if (n > 0 && rows === n) ok(`학생의 근거 전투 (${n}건)`)
    else fail(`학생 근거 전투가 이상해요: 버튼 ${n}건, 표 ${rows}행`)
    await page.keyboard.press('Escape')
  }
  await page.getByRole('button', { name: /프로필·스킬/ }).click()
  const profile = page.getByRole('dialog')
  await profile.locator('.skill-list li').first().waitFor({ timeout: 90_000 })
  const attrText = await profile.locator('.profile-info').innerText()
  const skillCount = await profile.locator('.skill-list > li').count()
  if (/공격 타입\s*\S+/.test(attrText) && /무기/.test(attrText) && skillCount >= 3) ok(`학생 프로필 (속성, 스킬 ${skillCount}개)`)
  else fail(`학생 프로필이 이상해요: 스킬 ${skillCount}개, ${attrText.slice(0, 80)}`)
  // 스킬 아이콘: data 브랜치에서 받아 /ba-data/로 보여 준다
  const iconsShown = await profile
    .locator('.skill-icon img')
    .first()
    .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : new Promise<number>((r) => (img.onload = () => r(img.naturalWidth)))), null, { timeout: 30_000 })
    .catch(() => 0)
  if (iconsShown > 0) ok('스킬 아이콘 표시')
  else fail('스킬 아이콘이 보이지 않아요')
  await page.waitForTimeout(300)
  await shot(page, '03c-student-profile')
  await page.keyboard.press('Escape')

  // 학생 뽑기: 창은 기본으로 물음표(그림이 그대로), 눈 단추를 누르면 학생이 한 프레임에 한 명씩 바뀐다(멈추기 전에는 이름이 없다).
  // Space로 멈추면 결과(이름·모집 대사), 공유 그림 PNG, 당번으로 세우기
  {
    await nav(page, '학생 뽑기')
    await page.locator('.gacha-stop:not([disabled])').waitFor({ timeout: 90_000 })
    await page.waitForTimeout(1500)
    // 이어지는 프레임 여덟 개의 창 그림 가짓수 (같은 학생이 두 프레임 이어지지 않으니 돌면 거의 모두 다르다).
    // 글자로 넘긴다: tsx가 함수 안의 이름 붙은 함수에 __name을 덧붙여 페이지에서 깨진다
    const kinds = () =>
      page.evaluate<number>(`new Promise((resolve) => {
      const c = document.querySelector('.gacha-win canvas')
      const g = c.getContext('2d')
      const seen = new Set()
      let n = 0
      const step = () => {
        const d = g.getImageData(0, 0, c.width, c.height).data
        let h = 0
        for (let i = 0; i < d.length; i += 4093) h = (h * 31 + d[i]) | 0
        seen.add(h)
        if (++n < 8) requestAnimationFrame(step)
        else resolve(seen.size)
      }
      requestAnimationFrame(step)
    })`)
    const hiddenKinds = await kinds()
    const mystery = await page.locator('.gacha-q').isVisible()
    const peek = page.getByRole('button', { name: '지나가는 학생 보기' })
    await peek.click()
    const pressed = await peek.getAttribute('aria-pressed')
    const frameKinds = await kinds()
    const peekMystery = await page.locator('.gacha-q').count()
    const namedWhileSpinning = await page.locator('.gacha-win-name').count()
    await page.locator('.gacha-head h1').click()
    await page.keyboard.press('Space')
    const res = page.locator('.gacha-res')
    await res.waitFor({ timeout: 10_000 })
    await res.locator('.gacha-join').waitFor({ timeout: 30_000 }).catch(() => undefined)
    await shot(page, '03d-gacha')
    const name = (await res.locator('.gacha-name').innerText()).trim()
    const said = await res.locator('.gacha-join').innerText().catch(() => '')
    const [png] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), res.getByRole('button', { name: '이미지로 저장' }).click()])
    const pngPath = join(shots, 'gacha-share.png')
    await png.saveAs(pngPath)
    const head = readFileSync(pngPath).subarray(0, 8).toString('hex')
    await res.getByRole('button', { name: '당번으로 세우기' }).click()
    await res.getByRole('button', { name: '지금 당번이에요' }).waitFor({ timeout: 5000 })
    const duty = await page.evaluate(() => (window as unknown as { api: BaApi }).api.getDuty())
    await page.keyboard.press('Space')
    const again = await page.locator('.gacha-res').count()
    const hidden = mystery && hiddenKinds === 1 && pressed === 'true' && peekMystery === 0
    if (hidden && frameKinds >= 5 && namedWhileSpinning === 0 && name && said.length > name.length && head === '89504e470d0a1a0a' && duty.mode === 'fixed' && again === 0)
      ok(`학생 뽑기 (기본은 물음표, 눈 단추 → 프레임 8개에 그림 ${frameKinds}가지, 돌 때는 이름 없음, 멈춤 → ${name}, 모집 대사, 공유 그림 PNG, 당번으로 세우기, Space로 다시)`)
    else
      fail(
        `학생 뽑기가 이상해요: 물음표 ${mystery}·그림 ${hiddenKinds}가지, 눈 단추 ${pressed}·물음표 ${peekMystery}, 프레임 그림 ${frameKinds}가지, 돌 때 이름 ${namedWhileSpinning}, ${name}, 대사 "${said.slice(0, 30)}", PNG ${head}, 당번 ${duty.mode}, 다시 ${again}`,
      )
    // 다른 점검이 고른 당번을 기대하지 않게 열 때마다 바뀜으로 되돌린다
    await page.evaluate(() => (window as unknown as { api: BaApi }).api.saveDuty({ mode: 'random' }))
  }

  // 즐겨찾기: 학생 명부 목록의 별을 누르면 설정에 남고, 당번은 새로고침해도 즐겨찾기한 학생 중에서 선다
  {
    await nav(page, '학생 명부')
    const items = page.locator('.roster-item')
    await items.first().waitFor({ timeout: 30_000 })
    const picked: string[] = []
    for (const i of [1, 3]) {
      await items.nth(i).locator('.fav-star').click()
      picked.push((await items.nth(i).locator('.student-chip-name').innerText()).trim())
    }
    const pressed = await items.nth(1).locator('.fav-star').getAttribute('aria-pressed')
    await page.waitForTimeout(900)
    const saved = (await page.evaluate(() => (window as unknown as { api: BaApi }).api.getSettings())).favorites ?? []
    const seen: string[] = []
    for (let i = 0; i < 3; i++) {
      await page.reload()
      await page.locator('.duty-corner.on .duty-figure img').waitFor({ timeout: 90_000 })
      seen.push(((await page.locator('.duty-figure').getAttribute('aria-label')) ?? '').replace(/^당번 |: 다음 대사$/g, ''))
    }
    if (pressed === 'true' && saved.length === 2 && seen.every((n) => picked.includes(n)) && seen[0] !== seen[1] && seen[1] !== seen[2])
      ok(`즐겨찾기 (명부 별 ${picked.join('·')} → 설정에 남음, 새로고침 당번 ${seen.join(' → ')})`)
    else fail(`즐겨찾기가 이상해요: 별 ${pressed}, 저장 ${saved.join(',')}, 고른 학생 ${picked.join(',')}, 당번 ${seen.join(' → ')}`)
    // 다른 점검이 즐겨찾기를 기대하지 않게 비운다
    await page.evaluate(async () => {
      const api = (window as unknown as { api: BaApi }).api
      await api.saveSettings({ ...(await api.getSettings()), favorites: null })
    })
  }

  // 선물 (시안 mockups/인연 올리기 (10-29)/선물 A·C): 사이드바 "선물 n" → 학생 찾기 → 모두 주기 → 인연 기록에 남고 남은 선물 0.
  // 줄 수 있는 수 = 오늘 무료 1 + 내 편이 이긴 판 수
  {
    const wins = (await page.evaluate(() => (window as unknown as { api: BaApi }).api.getData())).battles.filter((b) => b.left.outcome === 'win').length
    await page.locator('.duty-gift').click()
    const dlg = page.getByRole('dialog', { name: '선물하기' })
    await dlg.waitFor({ timeout: 10_000 })
    const before = (await dlg.locator('.gift-left b').innerText()).trim()
    await dlg.getByRole('textbox', { name: '학생 찾기' }).fill('아루')
    await dlg.locator('.gift-row', { hasText: '아루' }).first().getByRole('button', { name: '선물' }).click()
    await dlg.getByRole('button', { name: '모두' }).click()
    const count = (await dlg.locator('.gift-count').innerText()).trim()
    await dlg.locator('.gift-go').click()
    await page.waitForTimeout(1500)
    await shot(page, '03f-gift')
    const after = (await dlg.locator('.gift-left b').innerText()).trim()
    const log = await page.evaluate(() => (window as unknown as { api: BaApi }).api.getBondLog())
    const given = log.gifts.reduce((n, g) => n + g.count, 0)
    const shownToast = (await page.locator('.toast').allInnerTexts()).join(' / ')
    await page.keyboard.press('Escape')
    if (before === String(wins + 1) && count === before && after === '0' && given === wins + 1 && /선물/.test(shownToast))
      ok(`선물 (남은 선물 ${before} = 무료 1 + 이긴 판 ${wins} → 모두 주기 → 0, "${shownToast.replace(/\s+/g, ' ').slice(0, 40)}")`)
    else fail(`선물이 이상해요: 남은 선물 ${before}(이긴 판 ${wins}) → ${after}, 고른 수 ${count}, 기록 ${given}, 알림 ${shownToast.slice(0, 60)}`)
  }

  // 시즌 결산: 시즌 줄의 "결산" → 샬레 활동 보고서 그림, 같은 내용의 글(상대 이름 없음), 이미지로 저장(PNG)
  {
    await nav(page, '조합 통계')
    await page.locator('.season-actions').getByRole('button', { name: '결산' }).click()
    const dlg = page.getByRole('dialog', { name: '시즌 결산' })
    const canvas = dlg.locator('.recap-preview canvas')
    const drawn = await canvas.waitFor({ timeout: 30_000 }).then(() => true, () => false)
    await page.waitForTimeout(300)
    await shot(page, '03e-season-recap')
    // 흰 바탕이 아닌 칸의 비율 (그림이 그려졌는가)
    const inked = drawn
      ? await canvas.evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
          let n = 0
          for (let i = 0; i < d.length; i += 4 * 97) if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) n++
          return n / (d.length / (4 * 97))
        })
      : 0
    const text = (await dlg.locator('.recap-text-copy').textContent()) ?? ''
    const [png] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), dlg.getByRole('button', { name: '이미지로 저장' }).click()])
    const pngPath = join(shots, 'season-recap.png')
    await png.saveAs(pngPath)
    const head = readFileSync(pngPath).subarray(0, 8).toString('hex')
    if (inked > 0.05 && /활동 보고서/.test(text) && /출전 \d+판/.test(text) && !text.includes('밀레니엄') && head === '89504e470d0a1a0a')
      ok(`시즌 결산 (그림 ${Math.round(inked * 100)}% 채움, "${text.split(/\n/)[1]}", 상대 이름 없음, PNG)`)
    else fail(`시즌 결산이 이상해요: 그림 ${inked}, 글 "${text.slice(0, 80)}", PNG ${head}`)
    await page.keyboard.press('Escape')
  }

  // 백업 내보내기
  await nav(page, '설정')
  await shot(page, '04-settings')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /백업 파일 만들기/ }).click()])
  const backupPath = join(shots, 'backup.zip')
  await download.saveAs(backupPath)
  ok(`백업 내보내기 (${download.suggestedFilename()})`)

  // 새 브라우저 저장소에 복원
  const context2 = await newContext()
  const page2 = await context2.newPage()
  watch(page2, 'restore')
  await page2.goto(url)
  await page2.waitForSelector('.shell', { timeout: 30_000 })
  await nav(page2, '설정')
  await page2.locator('input[type=file][accept*="zip"]').setInputFiles(backupPath)
  await page2.getByRole('dialog').getByRole('button', { name: '복원' }).click()
  await page2.getByText(/기록 \d+건을 복원했어요/).waitFor({ timeout: 60_000 })
  await nav(page2, '대전 분석')
  const restored = await page2.locator('.battle-item').count()
  if (restored === saved) ok(`새 저장소에 복원 (${restored}건)`)
  else fail(`복원한 기록이 ${restored}건이에요 (저장 ${saved}건)`)
  await page2.getByRole('button', { name: '원본 보기' }).first().click()
  const img2 = await page2.locator('img.full-image').evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth > 0, () => false))
  if (img2) ok('복원한 리포트 이미지 표시')
  else fail('복원한 리포트 이미지를 표시하지 못했어요')
  await context2.close()

  // 같은 탭에서 복원: 데이터 세대·이미지 주소 버전이 바뀐 뒤에도 이미지와 인식이 그대로 되는지
  await nav(page, '설정')
  await page.locator('input[type=file][accept*="zip"]').setInputFiles(backupPath)
  await page.getByRole('dialog').getByRole('button', { name: '복원' }).click()
  await page.getByText(/기록 \d+건을 복원했어요/).waitFor({ timeout: 60_000 })
  await nav(page, '대전 분석')
  await page.getByRole('button', { name: '원본 보기' }).first().click()
  const versioned = await page.locator('img.full-image').evaluate((img: HTMLImageElement) =>
    img.decode().then(() => ({ ok: img.naturalWidth > 0, src: img.getAttribute('src') ?? '' }), () => ({ ok: false, src: '' })),
  )
  if (versioned.ok && versioned.src.includes('?v=')) ok('같은 탭 복원 뒤 이미지 (새 주소 버전)')
  else fail(`같은 탭 복원 뒤 이미지가 이상해요: ${JSON.stringify(versioned)}`)
  await page.keyboard.press('Escape')
  await nav(page, '가져오기')
  await page.waitForFunction(() => !document.body.innerText.includes('학생 아이콘 준비 중'), null, { timeout: 120_000 })
  await page.getByRole('button', { name: /끝난 항목 정리/ }).click()
  const before = await page.locator('.queue-item').count()
  await page.locator('.dropzone input[type=file]').setInputFiles(fixtures.filter((f) => f.endsWith('report-4x3-attack-win.png')))
  await page.waitForFunction(
    (n) => {
      const items = document.querySelectorAll('.queue-item')
      return items.length === n + 1 && !/대기|인식 중/.test(items[n].textContent ?? '')
    },
    before,
    { timeout: 120_000 },
  )
  const again = (await page.locator('.queue-item').nth(before).textContent()) ?? ''
  if (/저장 가능|같은 전투|확인/.test(again)) ok(`복원 뒤 다시 인식 (${again.replace(/^.*\.png/, '')})`)
  else fail(`복원 뒤 인식 결과가 이상해요: ${again}`)

  // 좁은 화면과 데스크톱 최소 창(1100×700): 가로 스크롤 없이
  for (const [w, h] of [
    [390, 844],
    [820, 1180],
    [1100, 700],
  ]) {
    await page.setViewportSize({ width: w, height: h })
    for (const label of ['가져오기', '조합 통계', '학생 리포트', '대전 분석', '설정', '학생 명부', '공유 통계']) {
      await nav(page, label)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      if (overflow > 1) fail(`${w}px ${label}: 가로로 ${overflow}px 넘쳐요`)
      // 도구 막대: 검색칸이 제 칸 밖으로 넘치거나 칸끼리 겹치지 않는다 (줄바꿈은 괜찮다)
      const clash = await page.evaluate(() => {
        const bar = document.querySelector('.toolbar')
        if (!bar) return null
        const field = bar.querySelector('.toolbar-search')
        const input = field?.querySelector('input')
        if (field && input && input.getBoundingClientRect().right > field.getBoundingClientRect().right + 0.5) return '검색칸이 칸 밖으로 넘쳐요'
        const boxes = [...bar.querySelectorAll(':scope > *, :scope > .toolbar-slot > *')]
          .filter((e) => !e.classList.contains('toolbar-slot'))
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width > 1 && r.height > 1)
        for (let a = 0; a < boxes.length; a++)
          for (let b = a + 1; b < boxes.length; b++) {
            const [p, q] = [boxes[a], boxes[b]]
            if (p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5) return '도구 막대 칸이 겹쳐요'
          }
        return null
      })
      if (clash) fail(`${w}px ${label}: ${clash}`)
      // 매치업 찾기: 편성 칸 6개(좁으면 3칸씩 두 줄)와 기록에서 고른 방덱의 결과가 넘치지 않는다
      if (label === '대전 분석') {
        const matchupOverflow = () =>
          page.evaluate(() =>
            Math.max(
              document.documentElement.scrollWidth - window.innerWidth,
              ...[...document.querySelectorAll('.matchup-top, .formation, .pmx-top, .pmx-form')].map((e) => e.scrollWidth - e.clientWidth),
            ),
          )
        // 휴대폰 폭은 시안 05 B 편성 카드 (기록에서 고르기 칩, 결과 위 한 줄 요약)
        const phoneW = w <= 900
        const pickSeen = phoneW ? /^기록에서 고르기$/ : /기록에 나온 방덱에서 고르기/
        const resultHead = phoneW ? '.pmx-sum' : '.matchup-kpis'
        await page.getByRole('radio', { name: /매치업 찾기/ }).click()
        await page.locator(phoneW ? '.pmx-form' : '.formation').waitFor()
        await page.getByRole('button', { name: pickSeen }).click()
        await page.locator('dialog.modal[open] .faced-card').first().click()
        await page.locator(resultHead).waitFor()
        if ((await matchupOverflow()) > 1) fail(`${w}px 매치업 찾기: 가로로 넘쳐요`)
        // 칸의 X(빼기)가 보이면 칸 이름과 겹치지 않는다 (좁으면 숨고, 바꾸는 중의 "빼기"로 뺀다)
        const clash = await page.evaluate(() =>
          [...document.querySelectorAll('.fslot')].some((s) => {
            const x = s.querySelector('.fslot-clear')
            const l = s.querySelector('.fslot-label')
            if (!x || !l || getComputedStyle(x).display === 'none') return false
            const a = x.getBoundingClientRect()
            const b = l.getBoundingClientRect()
            return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
          }),
        )
        if (clash) fail(`${w}px 매치업 찾기: 칸의 X가 칸 이름과 겹쳐요`)
        await page.locator('.fslot-face').first().click()
        const removeBtn = page.locator('.fslot-remove')
        await removeBtn.click()
        const afterRemove = await page.evaluate(() => ({
          empty: document.querySelectorAll('.fslot.empty').length,
          focus: document.activeElement?.getAttribute('aria-label') ?? '',
        }))
        if (afterRemove.empty !== 1 || !/STRIKER 1 학생/.test(afterRemove.focus)) fail(`${w}px 매치업 찾기: 바꾸는 중 빼기가 이상해요 (빈 칸 ${afterRemove.empty}, 포커스 "${afterRemove.focus}")`)
        await page.getByRole('button', { name: pickSeen }).click()
        await page.locator('dialog.modal[open] .faced-card').first().click()
        await page.locator('.main-content').evaluate((m) => (m.scrollTop = 0))
        await page.screenshot({ path: join(shots, `08-matchup-${w}.png`), fullPage: false })
        await page.getByRole('radio', { name: /상대·기록/ }).click()
      }
      // 휴대폰 화면 전체 (세로로 얼마나 길어지는지 보는 용도)
      // 내용은 안쪽 영역에서 스크롤되므로, 창 높이를 내용 높이만큼 잠시 늘려 찍는다
      if (w === 390) {
        await page.waitForTimeout(200)
        const full = await page.evaluate(() => {
          const m = document.querySelector('.main-content')!
          return Math.ceil(m.getBoundingClientRect().top + m.scrollHeight + (window.innerHeight - m.getBoundingClientRect().bottom))
        })
        await page.setViewportSize({ width: w, height: Math.min(Math.max(full, h), 8000) })
        await page.waitForTimeout(200)
        await page.screenshot({ path: join(shots, `08-mobile-${MOBILE_SHOT[label]}.png`) })
        await page.setViewportSize({ width: w, height: h })
      }
    }
    if (w === 1100) {
      // 상세를 연 학생 리포트: 넘치지 않고, 1200px 이하에서는 상세가 표 아래로 가며 표가 접히지 않는다.
      // 1280px에서는 나란히 두되 표가 너무 좁지 않다. 대전 분석은 이 폭에서 상대 목록 아래에 전투 기록
      for (const [vw, vh] of [
        [1100, 700],
        [1280, 800],
      ]) {
        await page.setViewportSize({ width: vw, height: vh })
        await nav(page, '대전 분석')
        const stack = await page.evaluate(() => {
          const l = document.querySelector('.opp-list-pane')!.getBoundingClientRect()
          const r = document.querySelector('.opp-records-pane')!.getBoundingClientRect()
          return { overflow: document.documentElement.scrollWidth - window.innerWidth, stacked: r.top >= l.bottom - 1 }
        })
        if (stack.overflow > 1) fail(`${vw}px 대전 분석: 가로로 ${stack.overflow}px 넘쳐요`)
        if (!stack.stacked) fail(`${vw}px 대전 분석: 전투 기록이 상대 목록 아래로 가지 않았어요`)
        await shot(page, `05-window-${vw}-defense`)
        for (const label of ['학생 리포트']) {
          await nav(page, label)
          const row = page.locator('table.data tbody tr').first()
          if (!(await row.count())) continue
          if (!(await page.locator('.split.with-detail').count())) await row.click()
          await page.locator('.split.with-detail > .detail').waitFor()
          const box = await page.evaluate(() => {
            const t = document.querySelector('.split.with-detail > .paged-list, .split.with-detail > .table-wrap')!.getBoundingClientRect()
            const d = document.querySelector('.split.with-detail > .detail')!.getBoundingClientRect()
            return { overflow: document.documentElement.scrollWidth - window.innerWidth, tableH: t.height, tableW: t.width, stacked: d.top >= t.bottom - 1, side: d.left >= t.right - 1 }
          })
          const tag = `${vw}px ${label} 상세`
          if (box.overflow > 1) fail(`${tag}: 가로로 ${box.overflow}px 넘쳐요`)
          if (box.tableH < 80) fail(`${tag}: 표가 ${Math.round(box.tableH)}px로 접혔어요`)
          if (vw <= 1200 && !box.stacked) fail(`${tag}: 상세가 표 아래로 가지 않았어요`)
          if (vw > 1200 && (!box.side || box.tableW < 480)) fail(`${tag}: 나란히 놓인 표가 ${Math.round(box.tableW)}px로 좁아요`)
          await shot(page, `05-window-${vw}-students`)
        }
      }
      await page.setViewportSize({ width: w, height: h })
    }
    await nav(page, '가져오기')
    await shot(page, `05-narrow-${w}`)
    // 학생 명부의 프로필·스킬(고른 학생의 사전)도 가로로 넘치지 않는다. 휴대폰(900px 이하)은 학생 화면의 "스킬" 접힘을 펼쳐서
    await nav(page, '학생 명부')
    const phoneRoster = w <= 900
    if (phoneRoster) {
      await page.locator('.proster-main').first().click()
      await page.locator('.proster-fold-head', { hasText: '스킬' }).click()
    }
    await page.locator(phoneRoster ? '.pfold-body .skill-card' : '.roster-profile .skill-card').first().waitFor({ timeout: 60_000 })
    const rosterOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (rosterOverflow > 1) fail(`${w}px 학생 명부(프로필): 가로로 ${rosterOverflow}px 넘쳐요`)
    await page.waitForTimeout(300)
    await shot(page, `05-narrow-${w}-profile`)
    if (phoneRoster) {
      await page.goBack()
      await page.locator('.proster-main').first().waitFor()
    }
  }
  ok('좁은 화면(390px, 820px)·최소 창(1100px) 가로 넘침 검사')

  // 휴대폰 앱 틀 (사용자 결정 2026-10-21, 시안 C): 화면 이름 메뉴, 뒤로가기는 메뉴·시트부터 닫음, 시즌 시트, 가져오기 버튼, 900↔901 전환
  {
    await page.setViewportSize({ width: 390, height: 844 })
    await nav(page, '대전 분석')
    const state = () =>
      page.evaluate(() => ({
        hash: location.hash,
        menu: !!document.querySelector('dialog.modal-drop[open]'),
        sheet: !!document.querySelector('dialog.modal[open]:not(.modal-drop)'),
        title: document.querySelector('.phone-bar .phone-switch-title')?.textContent ?? '',
      }))
    const switcher = page.locator('.phone-bar .phone-switch')
    await switcher.click()
    await page.locator('dialog.modal-drop[open] .phone-menu-item').first().waitFor()
    const groups = await page.locator('dialog.modal-drop[open] .phone-menu-label').allTextContents()
    await page.waitForTimeout(350)
    await shot(page, '09-phone-menu')
    await page.goBack()
    await page.waitForTimeout(200)
    const afterBack = await state()
    // 메뉴에서 다른 화면 → 뒤로가기는 앞 화면으로 (메뉴가 다시 열리지 않음)
    await switcher.click()
    await page.locator('dialog.modal-drop[open]').getByRole('button', { name: /^조합 통계/ }).click()
    await page.waitForTimeout(200)
    const moved = await state()
    await page.goBack()
    await page.waitForTimeout(200)
    const backed = await state()
    // 시즌 알약 → 시즌 시트, 뒤로가기로 닫힘
    await page.locator('.phone-bar .season-pill').click()
    await page.locator('dialog.modal[open] .season-choice').first().waitFor()
    await page.waitForTimeout(350)
    await shot(page, '09-phone-season')
    const sheetOpen = (await state()).sheet
    await page.goBack()
    await page.waitForTimeout(200)
    const sheetBack = await state()
    // 가져오기 버튼: 다른 화면에서 보이고, 누르면 가져오기 (가져오기에서는 없음)
    await page.locator('.phone-fab').click()
    await page.waitForTimeout(200)
    const fabTo = await state()
    const fabOnImport = await page.locator('.phone-fab').count()
    // 900 ↔ 901: 넓으면 왼쪽 메뉴, 좁으면 위쪽 막대 (화면은 그대로)
    await page.setViewportSize({ width: 901, height: 844 })
    await page.waitForTimeout(200)
    const wide = await page.evaluate(() => ({ sidebar: !!document.querySelector('.sidebar'), bar: !!document.querySelector('.phone-bar'), phone: document.documentElement.hasAttribute('data-phone') }))
    await page.setViewportSize({ width: 900, height: 844 })
    await page.waitForTimeout(200)
    const narrow = await page.evaluate(() => ({ sidebar: !!document.querySelector('.sidebar'), bar: !!document.querySelector('.phone-bar'), phone: document.documentElement.hasAttribute('data-phone') }))
    const fine =
      groups.join() === '시즌,기록,통계,관리' &&
      !afterBack.menu &&
      afterBack.hash === '#/defense' &&
      moved.hash === '#/compositions' &&
      !moved.menu &&
      backed.hash === '#/defense' &&
      !backed.menu &&
      backed.title === '대전 분석' &&
      sheetOpen &&
      !sheetBack.sheet &&
      sheetBack.hash === '#/defense' &&
      fabTo.hash === '#/import' &&
      fabOnImport === 0 &&
      wide.sidebar &&
      !wide.bar &&
      !wide.phone &&
      !narrow.sidebar &&
      narrow.bar &&
      narrow.phone
    if (fine) ok('휴대폰 앱 틀: 화면 이름 메뉴(기록·통계·관리), 뒤로가기로 메뉴·시즌 시트 닫기, 메뉴로 옮긴 뒤 뒤로가기, 가져오기 버튼, 900↔901 전환')
    else
      fail(
        `휴대폰 앱 틀이 이상해요: 묶음 ${groups}, 메뉴 뒤로 ${JSON.stringify(afterBack)}, 옮김 ${JSON.stringify(moved)} → 뒤로 ${JSON.stringify(backed)}, 시트 ${sheetOpen} → ${JSON.stringify(sheetBack)}, 버튼 ${JSON.stringify(fabTo)} (${fabOnImport}), 901 ${JSON.stringify(wide)}, 900 ${JSON.stringify(narrow)}`,
      )
    // 휴대폰 당번 (시안 mockups/휴대폰 당번 (10-29)/자리 A·C, 크게 보기 가): 위쪽 얼굴 → 말풍선(누르면 바로 닫힘) → 크게 보기(위 그림·아래 정보·단추 고정),
    // 가져오기 첫 화면은 빈 곳이 넉넉하면 상반신과 그 밑의 "크게"
    {
      await page.setViewportSize({ width: 390, height: 844 })
      await nav(page, '학생 명부')
      const face = page.locator('.phone-bar .pduty-face')
      await face.waitFor({ timeout: 30_000 })
      // 처음 인사 말풍선이 떠 있으면 닫고 시작한다
      if (await page.locator('.pduty-pop').count()) await page.locator('.pduty-pop-text').click()
      await face.click()
      const opened = await page.locator('.pduty-pop').isVisible()
      const said = (await page.locator('.pduty-pop-text').innerText().catch(() => '')).trim()
      await page.locator('.pduty-pop-text').click()
      const closed = (await page.locator('.pduty-pop').count()) === 0
      await face.click()
      await page.locator('.pduty-pop').getByRole('button', { name: '크게' }).click()
      const poster = page.locator('.duty-poster.phone')
      await poster.waitFor({ timeout: 10_000 })
      await page.waitForTimeout(500)
      await shot(page, '09b-phone-duty-poster')
      const posterText = await poster.innerText()
      const acts = await poster.locator('.duty-poster-actions .btn').count()
      await poster.locator('.duty-pposter-x').click()
      await poster.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined)
      await nav(page, '가져오기')
      await page.waitForTimeout(800)
      const stand = await page.evaluate(() => {
        const el = document.querySelector('.pduty-stand')
        const fig = el?.querySelector('.pduty-stand-figure')?.getBoundingClientRect()
        const max = el?.querySelector('.pduty-stand-max')?.getBoundingClientRect()
        return el ? { h: Math.round(el.getBoundingClientRect().height), fig: !!fig, below: !!fig && !!max && max.top >= fig.bottom - 1 } : null
      })
      if (stand?.fig) await shot(page, '09c-phone-duty-stand')
      // 첫 화면이 아니거나(가져온 목록이 있음) 빈 곳이 좁으면 서지 않는 게 맞다
      const standOk = !stand || stand.h < 138 ? !stand?.fig : stand.fig && stand.below
      if (opened && said.length > 1 && closed && /선생님과 함께한 전술대항전/.test(posterText) && acts >= 2 && standOk)
        ok(`휴대폰 당번 (위쪽 얼굴 → 말풍선 "${said.slice(0, 14)}…" → 눌러 닫힘, 크게 보기, 가져오기 ${stand ? (stand.fig ? `상반신·밑에 크게 (빈 곳 ${stand.h}px)` : `빈 곳 ${stand.h}px라 서지 않음`) : '첫 화면 아님'})`)
      else fail(`휴대폰 당번이 이상해요: 말풍선 ${opened}/${said}/닫힘 ${closed}, 크게 보기 ${posterText.slice(0, 40)} 단추 ${acts}, 가져오기 ${JSON.stringify(stand)}`)
    }

    // 휴대폰 대전 분석 (시안 04 A/C, 06 B): 상대 목록 → 상대 화면 → 뒤로, 카드 보기, 모든 전투 + 작업 시트, 내 방덱 → 상세 → 뒤로
    await page.setViewportSize({ width: 390, height: 844 })
    await nav(page, '대전 분석')
    await page.getByRole('radio', { name: /상대·기록/ }).click()
    await page.locator('.prows .popp').first().waitFor()
    // 목록 보기로 맞춘다 (이전 실행에서 카드로 바꿨을 수 있다)
    await page.getByRole('radio', { name: '목록' }).click()
    await page.waitForTimeout(300)
    await shot(page, '10-phone-opponents')
    const oppRows = await page.locator('.prows .popp').count()
    await page.locator('.prows .popp').first().click()
    await page.locator('.psub .pkpis').waitFor()
    await page.waitForTimeout(200)
    await shot(page, '10-phone-opponent')
    const toolbarHidden = await page.locator('.defense-page > .toolbar').isHidden()
    await page.goBack()
    await page.waitForTimeout(250)
    const backToList = (await page.locator('.psub').count()) === 0 && (await page.locator('.prows .popp').count()) === oppRows && (await page.evaluate(() => location.hash)) === '#/defense'
    // 카드 보기 → 기록(타임라인) → 뒤로
    await page.getByRole('radio', { name: '카드' }).click()
    await page.locator('.pcards .pcard').first().waitFor()
    await page.waitForTimeout(200)
    await shot(page, '10-phone-opponent-cards')
    const cards = await page.locator('.pcards .pcard').count()
    await page.locator('.pcards .pcard').first().getByRole('button', { name: /^기록/ }).click()
    await page.locator('.psub .pkpis').waitFor()
    await page.goBack()
    await page.waitForTimeout(250)
    await page.getByRole('radio', { name: '목록' }).click()
    // 모든 전투 → … 작업 시트 → 뒤로(시트) → 뒤로(목록)
    await page.locator('.pall-row').click()
    await page.locator('.psub .pbattle').first().waitFor()
    const allBattles = await page.locator('.psub .pbattle').count()
    await page.locator('.psub .pbattle-more').first().click()
    await page.locator('dialog.modal[open] .paction').first().waitFor()
    await page.waitForTimeout(300)
    await shot(page, '10-phone-battle-actions')
    const actionCount = await page.locator('dialog.modal[open] .paction').count()
    await page.goBack()
    await page.waitForTimeout(250)
    const sheetClosed = (await page.locator('dialog.modal[open]').count()) === 0 && (await page.locator('.psub').count()) === 1
    await page.goBack()
    await page.waitForTimeout(250)
    const allClosed = (await page.locator('.psub').count()) === 0
    // 매치업 찾기 (시안 05 B): 편성 STRIKER 4칸 한 줄 + SPECIAL 2칸 한 줄, 결과는 카드, 편성이 지나가면 위에 띠
    await page.getByRole('radio', { name: /매치업 찾기/ }).click()
    await page.getByRole('radio', { name: '방덱 → 뚫은 공덱' }).click()
    await page.getByRole('button', { name: /^기록에서 고르기$/ }).click()
    await page.locator('dialog.modal[open] .faced-card').first().click()
    await page.locator('.pmx-card').first().waitFor()
    await page.waitForTimeout(250)
    const slotTops = await page.locator('.pmx-form .fslot').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
    const fourTwo = slotTops.length === 6 && slotTops[0] === slotTops[3] && slotTops[4] === slotTops[5] && slotTops[4] > slotTops[0]
    const mxCards = await page.locator('.pmx-card').count()
    await shot(page, '10-phone-matchup')
    const canHide = await page.evaluate(() => {
      const m = document.querySelector('.main-content')!
      const top = document.querySelector('.pmx-top')!.getBoundingClientRect()
      return m.scrollHeight - m.clientHeight > top.bottom - m.getBoundingClientRect().top
    })
    await page.locator('.main-content').evaluate((m) => (m.scrollTop = m.scrollHeight))
    await page.waitForTimeout(300)
    const mini = await page.locator('.matchup-mini').isVisible()
    await shot(page, '10-phone-matchup-scrolled')
    await page.locator('.main-content').evaluate((m) => (m.scrollTop = 0))
    if (fourTwo && mxCards > 0 && (!canHide || mini)) ok(`휴대폰 매치업 찾기: 편성 4+2, 결과 카드 ${mxCards}개${canHide ? ', 내리면 편성 띠' : ''}`)
    else fail(`휴대폰 매치업 찾기가 이상해요: 칸 위치 ${slotTops}, 카드 ${mxCards}, 띠 ${mini} (내릴 수 있음 ${canHide})`)
    // 내 방덱을 뚫은 덱: 목록 → 상세 → 뒤로
    await page.getByRole('radio', { name: /내 방덱을 뚫은 덱/ }).click()
    await page.locator('.pdr').first().waitFor()
    await shot(page, '10-phone-breakers')
    await page.locator('.pdr').first().click()
    await page.locator('.psub .prk').first().waitFor()
    await page.waitForTimeout(200)
    await shot(page, '10-phone-breaker')
    await page.goBack()
    await page.waitForTimeout(250)
    const breakerBack = (await page.locator('.psub').count()) === 0 && (await page.locator('.pdr').count()) > 0
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    await page.getByRole('radio', { name: /상대·기록/ }).click()
    // 휴대폰 가져오기 (시안 01 A): 처음 화면 → 새 스크린샷 하나(같은 그림, 다른 파일)를 고르면 확인 화면(앱 위쪽 막대 대신 이 화면의 머리),
    // 상태 줄 한 장 = 한 칸, 칸 한 줄(≤56px), 아래 고정 막대, 학생 시트, ⋯ 메뉴로 빼기, ×로 처음 화면
    {
      const src = fixtures.find((f) => f.endsWith('report-4x3-attack-win.png'))!
      const copy = join(shots, 'phone-import-copy.png')
      writeFileSync(copy, Buffer.concat([readFileSync(src), Buffer.from('e2e-phone')]))
      await nav(page, '가져오기')
      await page.locator('.pimp-start').waitFor()
      await shot(page, '11-phone-import-start')
      await page.locator('.import-page.phone input[type=file]').setInputFiles(copy)
      await page.locator('.prail').waitFor()
      const barHidden = !(await page.locator('.phone-bar').isVisible())
      const before = await page.locator('.prail-st').count()
      await page.locator('.prail-st').last().click()
      await page.locator('.pslot').first().waitFor({ timeout: 120_000 })
      await page.waitForTimeout(300)
      const rowHeights = await page.locator('.pslot:not(.att) .pslot-main').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)))
      const barFixed = await page.evaluate(() => {
        const bar = document.querySelector('.pimp-bar')!.getBoundingClientRect()
        return Math.abs(bar.bottom - window.innerHeight) <= 2
      })
      const importOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await shot(page, '11-phone-import')
      await page.locator('.pslot-who').first().click()
      const sheetTiles = await page.locator('.ptiles .ptile').first().waitFor().then(() => page.locator('.ptile').count())
      await shot(page, '11-phone-import-sheet')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '이 스크린샷 작업' }).click()
      await page.getByRole('dialog', { name: '이 스크린샷' }).getByRole('button', { name: '목록에서 빼기' }).click()
      await page.waitForTimeout(200)
      const after = await page.locator('.prail-st').count()
      if (after) await page.getByRole('button', { name: /확인 그만두기/ }).click()
      await page.locator('.pimp-start').waitFor()
      const barBack = await page.locator('.phone-bar').isVisible()
      const oneLine = rowHeights.length > 0 && rowHeights.every((h) => h <= 56)
      if (barHidden && oneLine && barFixed && importOverflow <= 0 && sheetTiles > 0 && after === before - 1 && barBack)
        ok(`휴대폰 가져오기: 처음 화면 → 확인 화면(위쪽 막대 숨김), 칸 ${rowHeights.length}개 한 줄(≤56px), 아래 고정 막대, 학생 시트, ⋯로 빼기, ×로 처음 화면`)
      else
        fail(
          `휴대폰 가져오기가 이상해요: 막대 숨김 ${barHidden}, 칸 높이 ${rowHeights}, 막대 바닥 ${barFixed}, 넘침 ${importOverflow}, 시트 ${sheetTiles}, 장 수 ${before} → ${after}, 막대 돌아옴 ${barBack}`,
        )
    }
    // 휴대폰 통계 (시안 02 A, 03 A·C, 07): 조합 역할 스위치·펼침·필터 시트(뒤로가기로 닫기), 학생 목록 → 상세 → 뒤로, 마주 막대 펼침, 공유 통계 빈 화면
    {
      await nav(page, '조합 통계')
      await page.locator('.pcomp').first().waitFor()
      const compAll = await page.locator('.pcomp').count()
      await page.locator('.pmetric').getByRole('radio', { name: /^공격/ }).click()
      const compAttack = await page.locator('.pcomp').count()
      await page.locator('.pcomp-toggle').first().click()
      const compOpen = await page.locator('.pcomp-detail').count()
      await shot(page, '12-phone-comp')
      await page.getByRole('button', { name: /^필터$/ }).click()
      const compSheet = page.getByRole('dialog', { name: '필터·정렬' })
      await compSheet.waitFor()
      await shot(page, '12-phone-comp-sheet')
      await page.goBack()
      await page.waitForTimeout(250)
      const compSheetClosed = !(await compSheet.isVisible())
      await page.locator('.pmetric').getByRole('radio', { name: /^전체/ }).click()
      const compOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

      await nav(page, '학생 리포트')
      await page.locator('.pstu').first().waitFor()
      const stuRows = await page.locator('.pstu').count()
      await page.locator('.pstu').first().click()
      await page.locator('.pstu-hero').waitFor()
      await shot(page, '12-phone-student')
      await page.goBack()
      await page.waitForTimeout(250)
      const stuBack = (await page.locator('.pstu').count()) === stuRows
      await page.locator('.pfilter-row').getByRole('radio', { name: '공격·방어 마주 막대' }).click()
      await page.locator('.pdiv-row').first().click()
      const barsOpen = await page.locator('.pdiv-detail').count()
      await shot(page, '12-phone-student-bars')
      const stuOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await page.locator('.pdiv-row').first().click()
      await page.locator('.pfilter-row').getByRole('radio', { name: '목록' }).click()

      await nav(page, '공유 통계')
      await page.getByText('공식 시즌을 골라 주세요').waitFor()
      const sharedOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      await shot(page, '12-phone-shared-empty')
      const fine = compAll > 0 && compAttack > 0 && compAttack <= compAll && compOpen === 1 && compSheetClosed && stuRows > 0 && stuBack && barsOpen === 1
      if (fine && compOverflow <= 0 && stuOverflow <= 0 && sharedOverflow <= 0)
        ok(`휴대폰 통계: 조합 ${compAll}개(공격 ${compAttack}) 펼침·필터 시트 → 뒤로, 학생 ${stuRows}명 → 상세 → 뒤로, 마주 막대 펼침, 공유 통계 빈 화면`)
      else
        fail(
          `휴대폰 통계가 이상해요: 조합 ${compAll}/${compAttack}, 펼침 ${compOpen}, 시트 닫힘 ${compSheetClosed}, 학생 ${stuRows} 뒤로 ${stuBack}, 막대 펼침 ${barsOpen}, 넘침 ${compOverflow}/${stuOverflow}/${sharedOverflow}`,
        )
    }
    // 휴대폰 학생 명부 (시안 08 A)·설정 (시안 09 C, 로그인 전): 줄 → 학생 화면 → 다음 학생 → 뒤로, 설정은 백업 칸 하나·위험 구역(복원) 한 줄
    {
      await nav(page, '학생 명부')
      await page.locator('.proster-main').first().waitFor()
      const rosterRows = await page.locator('.proster').count()
      const ownCells = await page.locator('.proster-own input.owned-check').count()
      await page.locator('.proster-main').first().click()
      await page.locator('.proster-hero').waitFor()
      const first = await page.locator('.proster-hero h3').innerText()
      await page.getByRole('button', { name: '다음 학생' }).click()
      const second = await page.locator('.proster-hero h3').innerText()
      await shot(page, '13-phone-roster-detail')
      await page.goBack()
      await page.waitForTimeout(250)
      const rosterBack = (await page.locator('.proster').count()) === rosterRows
      await shot(page, '13-phone-roster')
      const rosterOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)

      await nav(page, '설정')
      await page.locator('.pset-card').first().waitFor()
      const setCards = await page.locator('.pset-card').count()
      const dangerRows = await page.locator('.pdanger-row').count()
      await shot(page, '13-phone-settings')
      const setOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      if (rosterRows > 0 && ownCells === rosterRows && first !== second && rosterBack && setCards >= 1 && dangerRows >= 1 && rosterOverflow <= 0 && setOverflow <= 0)
        ok(`휴대폰 학생 명부·설정: 학생 ${rosterRows}줄(보유 칸) → 학생 화면 → 다음 학생 → 뒤로, 설정 자주 쓰는 칸 ${setCards}·위험 구역 ${dangerRows}줄`)
      else
        fail(
          `휴대폰 학생 명부·설정이 이상해요: 줄 ${rosterRows}, 보유 칸 ${ownCells}, 학생 ${first} → ${second}, 뒤로 ${rosterBack}, 설정 칸 ${setCards}, 위험 ${dangerRows}, 넘침 ${rosterOverflow}/${setOverflow}`,
        )
    }
    if (oppRows > 0 && toolbarHidden && backToList && cards === oppRows && allBattles > 0 && actionCount === 5 && sheetClosed && allClosed && breakerBack && overflow <= 0)
      ok(`휴대폰 대전 분석: 상대 ${oppRows}명 목록·카드 → 상대 화면 → 뒤로, 모든 전투 ${allBattles}판 + 작업 시트(5) → 뒤로 두 번, 내 방덱 → 상세 → 뒤로`)
    else
      fail(
        `휴대폰 대전 분석이 이상해요: 줄 ${oppRows}, 막대 숨김 ${toolbarHidden}, 목록으로 ${backToList}, 카드 ${cards}, 전투 ${allBattles}, 작업 ${actionCount}, 시트 닫힘 ${sheetClosed}, 목록으로 ${allClosed}, 방덱 뒤로 ${breakerBack}, 넘침 ${overflow}`,
      )
    await page.setViewportSize({ width: 1100, height: 700 })
    // 휴대폰 틀이 PC 틀로 바뀐 뒤에 다음 화면으로 (바뀌는 중의 위쪽 막대를 누르지 않게)
    await page.locator('.phone-bar').waitFor({ state: 'detached' })
  }

  // 내 기록에서 내 편으로 쓴 학생은 저장할 때 자동으로 보유가 되고, 기록에 남아 있는 동안은 해제할 수 없다
  await nav(page, '학생 명부')
  await page.locator('input.owned-check').first().waitFor()
  const lockedOwned = await page.locator('input.owned-check:checked:disabled').count()
  if (lockedOwned >= 4) ok(`내 기록의 학생 자동 보유 (${lockedOwned}명, 해제 막음)`)
  else fail(`자동 보유 학생 수: ${lockedOwned}`)

  // 넓은 창(1920×1080): 설정은 줄 목록, 학생 상세는 안쪽 두 열, 대전 분석은 상대 목록과 전투 기록을 나란히. 가로로 넘치지 않는다
  await page.setViewportSize({ width: 1920, height: 1080 })
  for (const [label, name] of [
    ['설정', 'settings'],
    ['학생 리포트', 'students'],
    ['대전 분석', 'defense'],
  ] as const) {
    await nav(page, label)
    if (label === '학생 리포트') {
      const row = page.locator('table.data tbody tr').first()
      if ((await row.count()) && !(await page.locator('.split.with-detail').count())) await row.click()
    }
    await page.waitForTimeout(250)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (overflow > 1) fail(`1920px ${label}: 가로로 ${overflow}px 넘쳐요`)
    await shot(page, `07-wide-${name}`)
  }
  // 대전 분석: 상대 목록 오른쪽에 전투 기록, 상대를 고르면 요약과 그 상대 전투만
  await nav(page, '대전 분석')
  const side = await page.evaluate(() => {
    const l = document.querySelector('.opp-list-pane > .opp-list-card')!.getBoundingClientRect()
    const r = document.querySelector('.opp-records-pane')!.getBoundingClientRect()
    return r.left >= l.right - 1 && Math.abs(r.top - l.top) < 80
  })
  await page.locator('.opp-list-pane .row-button').first().click()
  await page.locator('.opponent-summary').waitFor()
  await shot(page, '07-wide-defense-selected')
  if (side) ok('넓은 창 대전 분석: 상대 목록과 전투 기록 나란히')
  else fail('넓은 창 대전 분석: 상대 목록과 전투 기록이 나란히 놓이지 않았어요')
  // 나란히 놓인 전투 기록은 표만 칸 안에서 끝까지 스크롤된다: 위의 거르기는 제자리에 있고, 칸 전체는 스크롤되지 않는다.
  // 왼쪽 상대 목록과 오른쪽 기록 표의 아래 끝은 같은 줄이다. 기록이 몇 건뿐이라 모든 전투를 보이고 창 높이를 낮춰 표가 칸보다 길게 만든다
  await page.getByRole('button', { name: '모든 전투 보기' }).click()
  await page.setViewportSize({ width: 1920, height: 400 })
  await page.waitForTimeout(250)
  const records = await page.evaluate(() => {
    const pane = document.querySelector('.opp-records-pane')!
    const wrap = pane.querySelector<HTMLElement>('.battle-table-wrap')
    const list = document.querySelector('.opp-list-pane > .opp-list-card')
    const filter = pane.querySelector('.battle-filter')
    if (!wrap || !list || !filter) return null
    const filterTop = filter.getBoundingClientRect().top
    wrap.scrollTop = wrap.scrollHeight
    const rows = wrap.querySelectorAll('tbody tr')
    const last = rows[rows.length - 1]?.getBoundingClientRect()
    const w = wrap.getBoundingClientRect()
    return {
      rows: rows.length,
      scrolls: wrap.scrollHeight - wrap.clientHeight,
      lastBelow: last ? last.bottom - w.bottom : 0,
      paneScroll: pane.scrollHeight - pane.clientHeight,
      filterMoved: Math.abs(filter.getBoundingClientRect().top - filterTop),
      bottomGap: Math.abs(list.getBoundingClientRect().bottom - w.bottom),
    }
  })
  await page.setViewportSize({ width: 1920, height: 1080 })
  if (!records) fail('넓은 창 전투 기록: 표·상대 목록·거르기를 찾지 못했어요')
  else if (records.rows && records.scrolls > 0 && records.lastBelow <= 2 && records.paneScroll <= 1 && records.filterMoved <= 1 && records.bottomGap <= 1)
    ok(`넓은 창 전투 기록: 표만 칸 안에서 끝까지 스크롤, 거르기 제자리, 두 표 아래 끝 맞음 (${records.rows}행)`)
  else
    fail(
      `넓은 창 전투 기록: 표 스크롤 ${records.scrolls}px, 마지막 행 ${Math.round(records.lastBelow)}px 아래, 칸 스크롤 ${records.paneScroll}px, 거르기 ${Math.round(records.filterMoved)}px 움직임, 두 표 아래 끝 ${Math.round(records.bottomGap)}px 차이`,
    )
  // 설정은 줄(이름 · 지금 값) 목록: 줄마다 펼치는 버튼이 있고 넓은 창에서도 넘치지 않는다
  const settingsRows = await (async () => {
    await nav(page, '설정')
    return page.evaluate(() => ({ rows: document.querySelectorAll('.setting-row-head').length, overflow: document.documentElement.scrollWidth - innerWidth }))
  })()
  if (settingsRows.rows >= 5 && settingsRows.overflow <= 1) ok(`넓은 창 배치 (설정 ${settingsRows.rows}줄, 가로 넘침 없음)`)
  else fail(`넓은 창 설정: 줄 ${settingsRows.rows}개, 가로 ${settingsRows.overflow}px 넘침`)

  // 데스크톱 배치에서는 내용이 안쪽 영역에서만 스크롤된다: 브라우저 전체 스크롤이 생기면 끝까지 내린 뒤에도 빈 공간으로 더 내려간다
  // (안쪽 스크롤 영역의 숨김 글자가 문서 기준으로 자리를 잡던 문제)
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const label of ['조합 통계', '학생 리포트', '대전 분석', '학생 명부', '설정']) {
    await nav(page, label)
    await page.waitForTimeout(200)
    // 기록이 적어도 재현되게, 안쪽 영역 맨 아래에 긴 내용과 숨김 글자를 잠시 넣어 본다
    const extra = await page.evaluate(() => {
      const main = document.querySelector('.main-content')!
      const probe = document.createElement('div')
      probe.innerHTML = '<div style="height:3000px"></div><span class="visually-hidden">probe</span>'
      main.appendChild(probe)
      const over = document.documentElement.scrollHeight - window.innerHeight
      probe.remove()
      return over
    })
    if (extra > 1) fail(`${label}: 브라우저 전체가 ${extra}px 더 스크롤돼요`)
  }
  ok('데스크톱 화면에 빈 전체 스크롤 없음')

  // 다크 모드
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await nav(page, '조합 통계')
  await shot(page, '06-dark')
  // 다크 모드의 매치업 찾기: 결과, 그리고 칸에 이름을 적는 중(자동 완성 목록)
  await nav(page, '대전 분석')
  await page.getByRole('radio', { name: /매치업 찾기/ }).click()
  await page.getByRole('button', { name: /기록에 나온 방덱에서 고르기/ }).click()
  await page.locator('dialog.modal[open] .faced-card').first().click()
  await page.locator('.matchup-kpis').waitFor()
  await shot(page, '06-dark-matchup')
  await page.locator('.fslot-clear').first().click()
  await page.getByRole('combobox', { name: /STRIKER 1 학생/ }).fill('호')
  await page.getByRole('option').first().waitFor({ timeout: 5_000 })
  await shot(page, '06-dark-matchup-combo')
  await page.getByRole('radio', { name: /상대·기록/ }).click()
} catch (e) {
  fail(`중단: ${(e as Error).message}`)
} finally {
  await browser.close()
  await new Promise<void>((r) => server.httpServer.close(() => r()))
  console.log(`\n확인 ${checks.length}개, 문제 ${problems.length}개`)
  for (const p of problems) console.log(`  - ${p}`)
  console.log(`스크린샷: ${shots}`)
  process.exitCode = problems.length ? 1 : 0
}
