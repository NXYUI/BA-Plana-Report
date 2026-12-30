/// <reference lib="dom" />
// 배포용으로 빌드한 앱(release/win-unpacked) 점검. npm run dist 뒤에 실행한다.
//   npx tsx scripts/check-packaged.mts
// 1) Electron 퓨즈가 electron-builder.yml대로 걸렸는지 exe에서 직접 읽는다
// 2) 앱을 임시 폴더 데이터로 띄워 화면이 열리는지, 학생 이름 OCR과 상대 닉네임 OCR(한국어+영어, asar 밖 파일)이 실제로 도는지 확인한다
//    퓨즈로 Node 디버거 인자를 막았으므로 Playwright의 Electron 실행 대신 Chromium 원격 디버깅 포트로 붙는다.
//    데이터는 임시 폴더(os.tmpdir 아래)에만 쓴다. 배포 exe는 그 밖의 테스트 폴더를 무시하고 실제 폴더를 쓰기 때문이다.

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import fuses from '@electron/fuses'
import { loadImage } from './load-image'
import { locatePanel } from '../src/engine/panel'
import { nameCrop } from '../src/engine/recognize'
import { HEADER_REGIONS, PANEL_REF_W } from '../src/shared/headerMatch'
import type { BaApi } from '../src/preload/api'

const exe = resolve(process.argv[2] ?? 'release/win-unpacked/BA Plana Report.exe')
/** 스크립트 자체를 개발용 Electron으로 시험할 때만: 앱 폴더 (예: node_modules/electron/dist/electron.exe .) */
const appArgs = process.argv[3] ? [resolve(process.argv[3])] : []
if (!existsSync(exe)) {
  console.error(`앱이 없어요: ${exe}\nnpm run dist로 먼저 빌드해 주세요.`)
  process.exit(1)
}
const problems: string[] = []
const ok = (s: string) => console.log(`  ✓ ${s}`)
const bad = (s: string) => {
  problems.push(s)
  console.log(`  ✗ ${s}`)
}

// 1) 퓨즈 (electron-builder가 쓰는 @electron/fuses로 읽는다. 켜짐 상태는 문자 '1'의 코드)
const { FuseV1Options, getCurrentFuseWire } = fuses
type FuseV1Options = (typeof FuseV1Options)[keyof typeof FuseV1Options]
const ENABLED = '1'.charCodeAt(0)
const EXPECTED: Array<[FuseV1Options, boolean, string]> = [
  [FuseV1Options.RunAsNode, false, 'RunAsNode'],
  [FuseV1Options.EnableCookieEncryption, true, 'EnableCookieEncryption'],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, false, 'EnableNodeOptionsEnvironmentVariable'],
  [FuseV1Options.EnableNodeCliInspectArguments, false, 'EnableNodeCliInspectArguments'],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, true, 'EnableEmbeddedAsarIntegrityValidation'],
  [FuseV1Options.OnlyLoadAppFromAsar, true, 'OnlyLoadAppFromAsar'],
]
console.log('퓨즈')
const wire = await getCurrentFuseWire(exe)
for (const [fuse, want, name] of EXPECTED) {
  const on = (wire as unknown as Record<number, number>)[fuse] === ENABLED
  if (on === want) ok(`${name}: ${on ? '켬' : '끔'}`)
  else bad(`${name}: ${on ? '켬' : '끔'} (기대: ${want ? '켬' : '끔'})`)
}

// 2) 실행과 OCR
console.log('실행')
const img = await loadImage('tests/fixtures/report-16x9-attack-win.webp')
const panel = locatePanel(img).rect!
const crops = await Promise.all(
  [1, 3].map(async (slot) => {
    const c = nameCrop(img, panel, 'left', slot)
    return [...(await sharp(Buffer.from(c.data.buffer), { raw: { width: c.width, height: c.height, channels: 4 } }).png().toBuffer())]
  }),
)

// 상대 닉네임 줄: 앱(src/renderer/src/lib/nicknameOcr.ts)과 같이 3배로 키운 회색조
const nickname = await (async () => {
  const r = HEADER_REGIONS.name
  const s = panel.w / PANEL_REF_W
  const left = Math.round(panel.x + r.x * s)
  const top = Math.round(panel.y + r.y * s)
  const width = Math.round(r.w * s)
  const height = Math.round(r.h * s)
  const png = await sharp(Buffer.from(img.data.buffer), { raw: { width: img.width, height: img.height, channels: 4 } })
    .extract({ left, top, width, height })
    .resize({ width: width * 3 })
    .grayscale()
    .png()
    .toBuffer()
  return [...png]
})()

const dataDir = mkdtempSync(join(tmpdir(), 'ba-packaged-'))
const port = 9339
const child = spawn(exe, [...appArgs, `--remote-debugging-port=${port}`], { env: { ...process.env, BA_TEST_DATA_ROOT: dataDir }, stdio: 'ignore' })

async function cdpReady(): Promise<void> {
  const until = Date.now() + 30_000
  while (Date.now() < until) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return
    } catch {
      /* 아직 안 열림 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error('앱의 디버깅 포트가 열리지 않았어요.')
}

try {
  await cdpReady()
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const page = browser.contexts()[0].pages().find((p) => p.url().startsWith('file:')) ?? browser.contexts()[0].pages()[0]
  await page.waitForSelector('.shell', { timeout: 30_000 })
  ok('화면 열림 (IPC 정상)')

  const info = await page.evaluate(() => (window as unknown as { api: BaApi }).api.getInfo())
  if (info.paths && resolve(info.paths.primary).startsWith(resolve(dataDir)) && resolve(info.paths.mirror).startsWith(resolve(dataDir))) {
    ok(`테스트 데이터 폴더 사용 (${info.paths.primary})`)
  } else {
    bad(`테스트 폴더가 아닌 곳을 쓰고 있어요: ${JSON.stringify(info.paths)}`)
  }

  const texts = await page.evaluate(async (list) => {
    const a = (window as unknown as { api: BaApi }).api
    const out: Array<string | null> = []
    for (const bytes of list) out.push(await a.ocrLine(new Uint8Array(bytes)))
    return out
  }, crops)
  if (texts.every((t) => t && t.length > 0)) ok(`이름 OCR: ${texts.join(', ')}`)
  else bad(`이름 OCR이 글자를 읽지 못했어요: ${JSON.stringify(texts)}`)
  // 닉네임은 다른 사람 것이라 글자는 찍지 않고, 읽혔는지와 신뢰도만 본다
  const nick = await page.evaluate(async (bytes) => (window as unknown as { api: BaApi }).api.ocrNickname(new Uint8Array(bytes)), nickname)
  if (nick.mixed && nick.mixed.text.length > 0 && nick.kor) ok(`닉네임 OCR (한국어+영어 신뢰도 ${Math.round(nick.mixed.confidence)}, 한국어 ${Math.round(nick.kor.confidence)})`)
  else bad(`닉네임 OCR이 읽지 못했어요 (한국어+영어 ${!!nick.mixed}, 한국어 ${!!nick.kor})`)
  await browser.close().catch(() => undefined)
} catch (e) {
  bad(`실행 점검 중단: ${(e as Error).message}`)
} finally {
  // Electron은 여러 프로세스를 띄우므로 프로세스 트리째 끈다
  try {
    execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
  } catch {
    child.kill()
  }
  await new Promise((r) => setTimeout(r, 500))
  rmSync(dataDir, { recursive: true, force: true })
}

console.log(problems.length ? `\n문제 ${problems.length}개` : '\n모두 통과')
process.exitCode = problems.length ? 1 : 0
