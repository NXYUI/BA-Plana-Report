/// <reference lib="dom" />
// README용 앱 화면 캡처. 실제 데이터 폴더를 복사해서(원본은 읽기만) 앱을 띄우고 주요 화면을 찍는다.
// - 가져오기 화면의 예시 스크린샷은 scripts/anonymize.mts로 익명 처리한 뒤 넣는다.
// - 공식 시즌·별칭 프리셋·공유 통계는 이 스크립트가 띄운 예시 서버에서 받는다(BA_TEST_SITE_URL, 개발 빌드만).
//   공유 통계는 복사한 기록을 여러 사람이 나눠 올린 것처럼 같은 규칙(3명 이상)으로 집계한 예시다.
// 사용: npx electron-vite build && npx tsx scripts/readme-shots.mts <BA-DATA 경로> <출력 폴더>

import { _electron as electron } from 'playwright-core'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { anonymize } from './anonymize.mjs'
import type { BaApi } from '../src/preload/api'
import type { BattleRecord, BattleSide } from '../src/shared/types'
import { compositionKey } from '../src/shared/stats'
import { STATS_RULES } from '../worker/stats'

const [dataSrc, outArg] = process.argv.slice(2)
if (!dataSrc || !outArg) throw new Error('사용: npx tsx scripts/readme-shots.mts <BA-DATA 경로> <출력 폴더>')
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const root = resolve('tests/.cache/readme')
rmSync(root, { recursive: true, force: true })
cpSync(dataSrc, join(root, 'BA-DATA'), { recursive: true })
// 실제 상대 이름·메모가 공개 캡처에 섞이지 않게: 복사본의 상대 기록은 지우고 아래에서 예시 상대만 만든다
rmSync(join(root, 'BA-DATA', 'opponents.json'), { force: true })

// 복사본의 기록을 예시 공식 시즌 하나로 옮긴다 (원본 데이터 폴더는 건드리지 않음)
const SEASON_ID = '5e45e45e-0000-4000-8000-000000000001'
const dataPath = join(root, 'BA-DATA', 'data.json')
const data = JSON.parse(readFileSync(dataPath, 'utf8')) as { seasons: unknown[]; battles: BattleRecord[] }
for (const b of data.battles) b.seasonId = SEASON_ID
data.seasons = []
writeFileSync(dataPath, JSON.stringify(data))
// 설정 파일이 없으면(기본 설정) 글로벌 서버
const region = existsSync(join(root, 'BA-DATA', 'settings.json'))
  ? ((JSON.parse(readFileSync(join(root, 'BA-DATA', 'settings.json'), 'utf8')) as { server?: 'global' | 'jp' }).server ?? 'global')
  : 'global'

/** 예시 공유 통계: 기록을 다섯 사람이 차례로 나눠 올렸다고 보고, 서로 다른 3명 이상이 기록한 편성·학생만 */
function exampleStats() {
  const people = 5
  const comps = new Map<string, { role: string; team: string; games: number; wins: number; who: Set<number> }>()
  const students = new Map<string, { role: string; key: string; games: number; wins: number; who: Set<number>; slots: number[] }>()
  const teams = { attack: 0, defense: 0 }
  data.battles.forEach((b, i) => {
    const who = i % people
    for (const side of [b.left, b.right] as BattleSide[]) {
      const win = side.outcome === 'win' ? 1 : 0
      teams[side.role]++
      const team = compositionKey(side)
      const c = comps.get(`${side.role}:${team}`) ?? { role: side.role, team, games: 0, wins: 0, who: new Set<number>() }
      c.games++
      c.wins += win
      c.who.add(who)
      comps.set(`${side.role}:${team}`, c)
      side.slots.forEach((s, slot) => {
        if (!s.studentKey) return
        const k = `${side.role}:${s.studentKey}`
        const st = students.get(k) ?? { role: side.role, key: s.studentKey, games: 0, wins: 0, who: new Set<number>(), slots: [0, 0, 0, 0, 0, 0] }
        st.games++
        st.wins += win
        st.who.add(who)
        st.slots[slot]++
        students.set(k, st)
      })
    }
  })
  const enough = <T extends { who: Set<number> }>(x: T) => x.who.size >= STATS_RULES.minPeople
  return {
    seasonId: SEASON_ID,
    status: 'ready',
    stale: false,
    builtAt: new Date().toISOString(),
    rules: STATS_RULES,
    stats: {
      battles: data.battles.length,
      people,
      compositions: [...comps.values()]
        .filter(enough)
        .map(({ who, ...c }) => ({ ...c, rate: c.wins / c.games, people: who.size }))
        .sort((a, b) => b.games - a.games),
      teams,
      students: [...students.values()]
        .filter(enough)
        .map(({ who, ...s }) => ({ ...s, rate: s.wins / s.games, people: who.size }))
        .sort((a, b) => b.games - a.games),
    },
  }
}

// 예시 서버: 공식 시즌(기간 미정 하나), 별칭 프리셋, 공유 통계
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const send = (body: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(body))
  }
  if (url.pathname === '/api/seasons') {
    return send({ version: 1, seasons: [{ id: SEASON_ID, region, name: '예시 시즌', startsOn: null, endsOn: null, archived: false }] })
  }
  if (url.pathname === '/api/aliases') return send({ version: 1, presets: { '10005': ['아저씨'] } })
  if (url.pathname === `/api/stats/${SEASON_ID}`) return send(exampleStats())
  res.writeHead(404)
  res.end()
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

// 가져오기 화면 예시: 양쪽 닉네임을 "익명"으로 바꾸고 디스코드 오버레이를 지운 샘플
const sample = join(root, 'sample-report.png')
await anonymize('tests/fixtures/report-16x9-attack-win.webp', sample)
const app = await electron.launch({ args: ['.'], env: { ...process.env, BA_TEST_DATA_ROOT: root, BA_TEST_SITE_URL: site } })
try {
  const win = await app.firstWindow()
  await win.waitForSelector('.shell', { timeout: 30_000 })
  // 창 크기: 기본 1440×900, 배치 점검용으로 BA_SHOT_SIZE=1920x1080처럼 바꿀 수 있다
  const [shotW, shotH] = (process.env.BA_SHOT_SIZE ?? '1440x900').split('x').map(Number)
  await app.evaluate(({ BrowserWindow }, [w0, h0]) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setSize(w0, h0)
    w.center()
    w.show()
    w.focus()
  }, [shotW, shotH])
  // 캡처용: 전환 효과와 알림을 끄고 최종 상태만 찍는다
  const calm = () => win.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}.toasts{display:none!important}' })
  await calm()
  const nav = async (label: string) => {
    await win.locator('nav').getByRole('button', { name: new RegExp(`^${label}`) }).click()
    // 설정은 줄을 펼쳐야 안의 내용이 보인다: 모두 펼친다
    if (label === '설정') {
    const closed = win.locator('.setting-row-head[aria-expanded="false"]')
    while (await closed.count()) await closed.first().click()
  }
  }
  const shot = (name: string) => win.screenshot({ path: join(out, `${name}.png`) })
  const idle = () => win.waitForFunction(() => !document.body.innerText.includes('학생 아이콘 준비 중'), null, { timeout: 120_000 })

  // 대전 분석 예시: 상대 셋을 만들어 공격·방어 기록을 나눠 연결하고, 보유 학생은 내 기록에서 쓴 학생 대부분으로 (복사본에만)
  await win.getByText('예시 시즌').first().waitFor({ timeout: 30_000 })
  await win.evaluate(async (season) => {
    const api = (window as unknown as { api: BaApi }).api
    const { battles } = await api.getData()
    const ids: string[] = []
    for (const [name, note] of [
      ['상대 A', ''],
      ['상대 B', ''],
      ['상대 C', '시즌 중반부터 방덱을 자주 바꿈'],
    ])
      ids.push((await api.saveOpponent({ seasonId: season, name, note })).id)
    for (const role of ['attack', 'defense'] as const)
      for (const [i, b] of battles.filter((x) => x.left.role === role).entries()) if (i % 4 !== 3) await api.linkBattle(b.id, ids[i % 3])
    // 매치업 찾기의 내 부대 예시: 내 편으로 가장 많이 쓴 공덱·방덱
    for (const [role, name] of [
      ['attack', '메인 공덱'],
      ['defense', '메인 방덱'],
    ] as const) {
      const count = new Map<string, number>()
      for (const b of battles) {
        if (b.left.role !== role || !b.left.slots.every((x) => x.studentKey)) continue
        const k = b.left.slots.map((x) => x.studentKey).join(',')
        count.set(k, (count.get(k) ?? 0) + 1)
      }
      const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]
      if (top) await api.saveSquad({ name, role, slots: top[0].split(',') })
    }
    const used = [...new Set(battles.flatMap((b) => b.left.slots.map((s) => s.studentKey).filter((k): k is string => !!k)))]
    const s = await api.getSettings()
    // 당번은 내 편으로 가장 많이 쓴 학생으로 고정 (캡처마다 같은 학생), 즐겨찾기는 많이 쓴 학생 몇 명
    const uses = new Map<string, number>()
    for (const b of battles) for (const x of b.left.slots) if (x.studentKey) uses.set(x.studentKey, (uses.get(x.studentKey) ?? 0) + 1)
    const top = [...uses.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
    await api.saveSettings({ ...s, owned: used.slice(0, Math.ceil(used.length * 0.9)), favorites: top.slice(0, 4) })
    if (top[0]) await api.saveDuty({ mode: 'fixed', key: top[0] })
  }, SEASON_ID)
  await win.reload()
  await win.waitForSelector('.shell', { timeout: 30_000 })
  await calm()
  /** 사이드바 당번이 그림까지 섰을 때까지 (명부·학생 자료·일러스트를 처음 받으면 시간이 걸린다) */
  const dutyReady = () =>
    win.waitForFunction(() => [...document.querySelectorAll('.duty-corner.on img')].some((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0), null, { timeout: 120_000 })

  // 학생 속성이 생기기 전의 명부면 앱이 열면서 다시 받는다: 끝날 때까지 기다린다
  await nav('학생 명부')
  await win.locator('.type-chip').first().waitFor({ timeout: 180_000 })
  await idle()
  await win.getByRole('heading', { name: '학생 명부' }).waitFor()
  // 명부 오른쪽의 프로필·스킬: 스킬 아이콘을 받을 때까지 (못 받으면 스킬 종류 글자)
  await win.locator('.roster-profile .skill-list li').first().waitFor({ timeout: 90_000 })
  await win.waitForFunction(() => [...document.querySelectorAll('.roster-profile .skill-icon')].every((e) => e.querySelector('img')?.complete || e.textContent), null, { timeout: 30_000 })
  await win.waitForTimeout(300)
  await shot('roster')

  await nav('조합 통계')
  await win.locator('.comp-toggle').first().click()
  await dutyReady()
  await shot('compositions')

  await nav('학생 리포트')
  await win.locator('table.data tbody tr').first().click()
  await win.locator('.detail .slot-bars li').first().waitFor()
  await shot('students')

  await win.getByRole('button', { name: /프로필·스킬/ }).click()
  await win.getByRole('dialog').locator('.skill-list li').first().waitFor({ timeout: 90_000 })
  // 스킬 아이콘을 받을 때까지 (못 받으면 스킬 종류 글자)
  await win.waitForFunction(() => [...document.querySelectorAll('.skill-icon')].every((e) => e.querySelector('img') || e.textContent), null, { timeout: 30_000 })
  await win.waitForTimeout(300)
  await shot('profile')
  await win.keyboard.press('Escape')

  await win.getByRole('radio', { name: /공유 통계/ }).click()
  // 넓은 창의 기본은 공격·방어 나란히: 표와 상세를 찍는다
  await win.getByRole('radio', { name: '표', exact: true }).click()
  await win.locator('table.data tbody tr').first().click()
  await win.locator('.detail .slot-bars li').first().waitFor()
  await shot('shared-students')
  await win.getByRole('radio', { name: /내 기록/ }).click()

  await nav('공유 통계')
  await win.locator('table.data tbody tr').first().waitFor()
  await shot('shared-stats')

  // 대전 분석 > 상대·기록: 상대를 고르지 않은 처음 화면(모든 전투), 상대를 고른 화면, 내가 방어만
  await nav('대전 분석')
  await win.locator('.opp-records-pane tr.battle-item').first().waitFor()
  await shot('battles')
  await win.locator('.opp-list-pane .row-button').first().click()
  await win.locator('.opponent-summary').waitFor()
  await shot('defense')
  const viewPicker = win.getByRole('radiogroup', { name: '볼 판' })
  await viewPicker.getByRole('radio', { name: /내가 방어/ }).click()
  await win.locator('.opponent-summary .summary-section').first().waitFor()
  await shot('opponent-defense')
  await viewPicker.getByRole('radio', { name: /^전체$/ }).click()
  // 공격 판의 "이 방덱을 뚫은 공덱 찾기" → 매치업 찾기
  await win.getByRole('button', { name: '이 방덱을 뚫은 공덱 찾기' }).first().click()
  await win.locator('.matchup-kpis').waitFor()
  await win.getByLabel('보유 학생으로 짤 수 있는 덱만').uncheck()
  await shot('counters')

  // 당번 크게 보기: 학생 정보·함께한 전술대항전·인연 랭크
  await dutyReady()
  await win.locator('.duty-max').click()
  await win.getByRole('dialog').waitFor()
  await win.waitForFunction(() => [...document.querySelectorAll('[role=dialog] img')].every((i) => (i as HTMLImageElement).complete), null, { timeout: 30_000 })
  await win.waitForTimeout(300)
  await shot('duty-poster')
  await win.keyboard.press('Escape')

  // 시즌 결산: 결산 창의 미리 보기와 같은 공유 그림(1200×630)을 그대로 저장
  await win.locator('.season-actions').getByRole('button', { name: '결산' }).click()
  const recap = win.getByRole('dialog', { name: '시즌 결산' })
  await recap.locator('.recap-preview canvas').waitFor({ timeout: 30_000 })
  await win.waitForTimeout(1500)
  const recapPng = await recap.locator('.recap-preview canvas').evaluate((c) => (c as HTMLCanvasElement).toDataURL('image/png'))
  writeFileSync(join(out, 'recap.png'), Buffer.from(recapPng.split(',')[1], 'base64'))
  await win.keyboard.press('Escape')

  // 학생 뽑기: 눈 단추로 지나가는 학생을 보이게 하고 멈춘 결과
  await nav('학생 뽑기')
  await win.locator('.gacha-stop:not([disabled])').waitFor({ timeout: 120_000 })
  await win.getByRole('button', { name: '지나가는 학생 보기' }).click()
  await win.waitForTimeout(800)
  await win.locator('.gacha-stop').click()
  await win.locator('.gacha-res .gacha-join').waitFor({ timeout: 30_000 })
  await win.waitForFunction(() => [...document.querySelectorAll('.gacha-win img, .gacha-win canvas')].length > 0, null, { timeout: 30_000 })
  await win.waitForTimeout(800)
  await shot('gacha')

  await nav('가져오기')
  await idle()
  await win.locator('input[type=file]').setInputFiles([sample])
  await win.waitForSelector('.battle-editor', { timeout: 60_000 })
  await shot('import')

  // 다크 모드: 복사본의 설정만 바꾼다 (원본 데이터 폴더는 건드리지 않음)
  await win.evaluate(async () => {
    const api = (window as unknown as { api: BaApi }).api
    const s = await api.getSettings()
    await api.saveSettings({ ...s, theme: { mode: 'dark', preset: 'blue' } })
  })
  await win.reload()
  await win.waitForSelector('.shell', { timeout: 30_000 })
  await calm()

  await nav('조합 통계')
  await win.locator('.comp-toggle').first().click()
  await shot('compositions-dark')

  await nav('가져오기')
  await idle()
  await win.locator('input[type=file]').setInputFiles([sample])
  await win.waitForSelector('.battle-editor', { timeout: 60_000 })
  await shot('import-dark')

  // 설정의 "화면" 영역만 (데이터 폴더 경로가 보이지 않게)
  await nav('설정')
  await win.locator('section[aria-labelledby="set-look"]').screenshot({ path: join(out, 'theme-settings-dark.png') })
} finally {
  await app.close()
  server.close()
}
console.log('saved to', out)
