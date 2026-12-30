/// <reference lib="dom" />
// 앱을 실제로 띄워서 명부 동기화 → 스크린샷 가져오기 → 저장 → 통계 화면까지 확인한다.
// 사용: npx electron-vite build && npx tsx scripts/e2e-smoke.mts <스크린샷 저장 폴더>
// 실제 데이터 폴더를 건드리지 않도록 tests/.cache/e2e에 기본·미러 폴더를 따로 만든다.

import { _electron as electron } from 'playwright-core'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BaApi } from '../src/preload/api'

const shots = resolve(process.argv[2] ?? 'tests/.cache/e2e-shots')
mkdirSync(shots, { recursive: true })
const root = resolve('tests/.cache/e2e')
rmSync(root, { recursive: true, force: true })
mkdirSync(join(root, 'BA-DATA', 'icons'), { recursive: true })
// 아이콘을 미리 넣어 두면 동기화 때 학생 목록만 받는다
if (existsSync('tests/.cache/icons')) cpSync('tests/.cache/icons', join(root, 'BA-DATA', 'icons'), { recursive: true })

const app = await electron.launch({ args: ['.'], env: { ...process.env, BA_TEST_DATA_ROOT: root } })
const win = await app.firstWindow()
const errors: string[] = []
win.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`)
})
win.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
const shot = (name: string) => win.screenshot({ path: join(shots, `${name}.png`) })
const nav = async (label: string) => {
  await win.locator('nav').getByRole('button', { name: new RegExp(`^${label}`) }).click()
  // 설정은 줄을 펼쳐야 안의 내용이 보인다: 모두 펼친다
  if (label === '설정') {
    const closed = win.locator('.setting-row-head[aria-expanded="false"]')
    while (await closed.count()) await closed.first().click()
  }
}

try {
  await win.waitForSelector('.shell', { timeout: 20_000 })
  await shot('01-import-empty')

  await nav('학생 명부')
  await win.locator('main').getByRole('button', { name: /동기화/ }).click()
  await win.getByText(/학생 \d+명을 동기화했어요/).waitFor({ timeout: 120_000 })
  await shot('02-roster')

  await nav('가져오기')
  await win.waitForFunction(() => !document.body.innerText.includes('학생 아이콘 준비 중'), null, { timeout: 60_000 })
  const fixtures = readdirSync('tests/fixtures').map((f) => resolve('tests/fixtures', f))
  await win.locator('input[type=file]').setInputFiles(fixtures)
  await win.waitForFunction(
    (n) => {
      const items = document.querySelectorAll('.queue-item')
      if (items.length !== n) return false
      return [...items].every((el) => !/대기|인식 중/.test(el.textContent ?? ''))
    },
    fixtures.length,
    { timeout: 120_000 },
  )
  await shot('03-import-first')
  const queue = await win.locator('.queue-item').allTextContents()
  console.log('queue:', queue)

  // 4:3 샘플(중복)과 대전 이력 화면도 확인
  for (const name of ['history-list-4x3', 'report-4x3-attack-win']) {
    await win.locator('.queue-item', { hasText: name }).click()
    await shot(`04-review-${name}`)
  }

  await win.getByRole('button', { name: /모두 저장/ }).click()
  await win.waitForFunction(() => document.querySelectorAll('.queue .badge').length > 0 && ![...document.querySelectorAll('.queue .badge')].some((b) => b.textContent?.includes('저장 가능')), null, { timeout: 30_000 })
  console.log('after save:', await win.locator('.queue-item').allTextContents())
  await shot('05-import-saved')
  // 16:9와 같은 전투를 4:3으로 찍은 샘플은 저장 단계에서 "같은 전투 있음"으로 멈춰야 한다
  await win.locator('.queue-item', { hasText: 'report-4x3-attack-win' }).click()
  await shot('05b-conflict')

  await nav('조합 통계')
  await win.locator('.comp-toggle').first().click()
  await shot('06-compositions')
  await nav('학생 리포트')
  await win.locator('table.data tbody tr').first().click()
  await shot('07-students')
  await nav('대전 분석')
  await shot('08-battles')
  await win.getByRole('button', { name: '수정' }).first().click()
  await shot('09-battle-edit')
  await win.keyboard.press('Escape')
  await nav('설정')
  await shot('10-settings')
  // 커뮤니티 링크: 앱 창은 그대로 두고 기본 브라우저로 연다 (테스트에서는 여는 함수만 가로챈다)
  await app.evaluate(({ shell }) => {
    ;(globalThis as { __opened?: string[] }).__opened = []
    shell.openExternal = async (url: string) => {
      ;(globalThis as unknown as { __opened: string[] }).__opened.push(url)
    }
  })
  await win.locator('#set-community a[href^="https://"]').first().click()
  await win.waitForTimeout(500)
  const opened = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? [])
  console.log('opened externally:', opened, 'windows:', app.windows().length)
  if (opened.length !== 1 || !/^https:\/\/(discord\.gg\/|github\.com\/)/.test(opened[0]) || app.windows().length !== 1) errors.push(`[link] 외부 링크 처리가 이상해요: ${JSON.stringify(opened)}`)
  await win.locator('#set-community').scrollIntoViewIfNeeded()
  await shot('11-community')

  // 백업 왕복 (IPC): 내보낸 것을 그대로 복원하면 기록 수가 같고, 복원 전 데이터는 before-restore 폴더에 남는다
  const roundTrip = await win.evaluate(async () => {
    const api = (window as unknown as { api: BaApi }).api
    const before = (await api.getData()).battles.length
    const zip = await api.exportBackup()
    const r = await api.importBackup(zip)
    return { before, zipBytes: zip.length, ...r }
  })
  console.log('backup round trip:', roundTrip)
  if (roundTrip.battles !== roundTrip.before || !roundTrip.previousSavedTo) errors.push(`[backup] 왕복 결과가 이상해요: ${JSON.stringify(roundTrip)}`)

  const mirrorFiles = readdirSync(join(root, 'mirror', 'BA-DATA'))
  console.log('mirror files:', mirrorFiles)
} finally {
  console.log('errors:', errors.length ? errors : 'none')
  await app.close()
}
