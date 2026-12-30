import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadImage } from '../scripts/load-image'
import { locatePanel } from '../src/engine/panel'
import { PanelView, SIDES } from '../src/engine/layout'
import { readSides } from '../src/engine/sides'
import { readDamage } from '../src/engine/damage'
import { recognize, type MatchCandidate } from '../src/engine/recognize'
import { iconFeature } from '../src/engine/portrait'
import { buildRoster } from '../src/shared/roster'
import { EXPECTED_REPORTS, HISTORY_FIXTURES } from './expected'

const fixture = (f: string) => loadImage(`tests/fixtures/${f}`)

describe('패널 찾기', () => {
  it.each(EXPECTED_REPORTS.map((e) => e.file))('%s: 전투 리포트 패널을 비율 2.31로 찾는다', async (file) => {
    const r = locatePanel(await fixture(file))
    expect(r.kind).toBe('report')
    expect(r.rect!.w / r.rect!.h).toBeCloseTo(2.31, 1)
  })

  it.each(HISTORY_FIXTURES)('%s: 대전 이력 목록은 리포트가 아니라고 알려 준다', async (file) => {
    expect(locatePanel(await fixture(file)).kind).toBe('history')
  })

  it('창 모드 4:3 캡처의 제목 표시줄을 패널로 착각하지 않는다', async () => {
    const r = locatePanel(await fixture('report-4x3-attack-win.png'))
    expect(r.rect).toEqual({ x: 26, y: 245, w: 1230, h: 531 })
  })
})

describe('역할·승패', () => {
  it.each(EXPECTED_REPORTS)('$file', async (exp) => {
    const img = await fixture(exp.file)
    const sides = readSides(new PanelView(img, locatePanel(img).rect!))
    expect(sides.left).toEqual({ role: exp.left.role, outcome: exp.left.result })
    expect(sides.right).toEqual({ role: exp.right.role, outcome: exp.right.result })
    expect(sides.confidence).toBeGreaterThan(0.8)
    expect(sides.warnings).toEqual([])
  })
})

describe('딜량 숫자', () => {
  it.each(EXPECTED_REPORTS)('$file', async (exp) => {
    const img = await fixture(exp.file)
    const view = new PanelView(img, locatePanel(img).rect!)
    for (const side of SIDES) {
      const got = exp[side].damage.map((_, slot) => readDamage(view, side, slot).value)
      expect(got).toEqual(exp[side].damage)
    }
  })
})

// 초상화 매칭은 SchaleDB 데이터가 필요하다: npm run test:prepare
const hasCache = existsSync('tests/.cache/students.kr.json')
describe.skipIf(!hasCache)('초상화 매칭 (전체 글로벌 학생 대상)', () => {
  let candidates: MatchCandidate[] = []
  let nameOf = new Map<string, string>()
  beforeAll(async () => {
    const roster = buildRoster(JSON.parse(readFileSync('tests/.cache/students.kr.json', 'utf8'))).filter((s) => s.released.global)
    nameOf = new Map(roster.map((s) => [s.key, s.name]))
    candidates = await Promise.all(
      roster.map(async (s) => ({
        key: s.key,
        name: s.name,
        baseName: s.baseName,
        squad: s.squad,
        icons: await Promise.all(s.ids.map(async (id) => iconFeature(await loadImage(`tests/.cache/icons/${id}.webp`)))),
        refs: [],
      })),
    )
  })

  it.each(EXPECTED_REPORTS)('$file: 12칸 모두 자동 확정', async (exp) => {
    const rec = recognize(await fixture(exp.file), candidates)
    expect(rec.kind).toBe('report')
    for (const side of SIDES) {
      const slots = rec[side]!.slots
      expect(slots.map((s) => nameOf.get(s.pick ?? ''))).toEqual(exp[side].students)
      expect(slots.map((s) => s.status)).toEqual(Array(6).fill('ok'))
    }
  })
})
