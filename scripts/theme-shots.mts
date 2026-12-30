/// <reference lib="dom" />
// 테마 확인용 캡처: e2e-smoke가 만든 테스트 데이터(tests/.cache/e2e)로 앱을 띄워 모드·프리셋별로 주요 화면을 찍는다.
// 사용: npx electron-vite build && npx tsx scripts/e2e-smoke.mts && npx tsx scripts/theme-shots.mts <출력 폴더>

import { _electron as electron } from 'playwright-core'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BaApi } from '../src/preload/api'
import type { ThemeMode, ThemePresetId } from '../src/shared/theme'

const out = resolve(process.argv[2] ?? 'tests/.cache/theme-shots')
mkdirSync(out, { recursive: true })
const root = resolve('tests/.cache/e2e')
if (!existsSync(join(root, 'BA-DATA', 'data.json'))) throw new Error('먼저 scripts/e2e-smoke.mts를 돌려 테스트 데이터를 만들어 주세요.')

const app = await electron.launch({ args: ['.'], env: { ...process.env, BA_TEST_DATA_ROOT: root } })
try {
  const win = await app.firstWindow()
  await win.waitForSelector('.shell', { timeout: 30_000 })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(1280, 820)
    w.show()
    w.focus()
  })
  await win.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}.toasts{display:none!important}' })
  const nav = (label: string) => win.locator('nav').getByRole('button', { name: new RegExp(`^${label}`) }).click()
  const setTheme = (mode: ThemeMode, preset: ThemePresetId) =>
    win.evaluate(
      async ([m, p]) => {
        const api = (window as unknown as { api: BaApi }).api
        const s = await api.getSettings()
        await api.saveSettings({ ...s, theme: { mode: m, preset: p } })
      },
      [mode, preset] as const,
    )
  const cases: Array<[ThemeMode, ThemePresetId]> = [
    ['dark', 'blue'],
    ['dark', 'pink'],
    ['light', 'violet'],
    ['dark', 'teal'],
  ]
  for (const [mode, preset] of cases) {
    await setTheme(mode, preset)
    // 앱이 설정을 다시 읽도록 새로 고침
    await win.reload()
    await win.waitForSelector('.shell')
    await win.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}.toasts{display:none!important}' })
    for (const page of ['조합 통계', '설정']) {
      await nav(page)
      if (page === '조합 통계') await win.locator('.comp-toggle').first().click()
      await win.screenshot({ path: join(out, `${mode}-${preset}-${page === '설정' ? 'settings' : 'compositions'}.png`) })
    }
  }
  // 기록 수정 대화상자 (다크)
  await setTheme('dark', 'blue')
  await win.reload()
  await win.waitForSelector('.shell')
  await nav('기록')
  await win.getByRole('button', { name: '수정' }).first().click()
  await win.screenshot({ path: join(out, 'dark-blue-edit.png') })
  // 원래대로
  await setTheme('system', 'blue')
} finally {
  await app.close()
}
console.log('saved to', out)
