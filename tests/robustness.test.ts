// 변형된 스크린샷에서는 "정답이거나, 사용자 확인으로 넘기거나" 둘 중 하나여야 한다. 틀린 값을 자동 확정하면 실패.

import sharp, { type Sharp } from 'sharp'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RgbaImage } from '../src/engine/image'
import { recognize, type MatchCandidate, type Recognition } from '../src/engine/recognize'
import { refFeature } from '../src/engine/portrait'
import { SIDES, iconRect } from '../src/engine/layout'
import { locatePanel } from '../src/engine/panel'
import { PanelView } from '../src/engine/layout'
import { loadImage } from '../scripts/load-image'
import { EXPECTED_REPORTS, type ExpectedReport } from './expected'
import { hasSchaleCache, loadCandidates } from './helpers'

const BASE = EXPECTED_REPORTS[0] // 16:9 attack-win

async function variant(file: string, fn: (s: Sharp) => Sharp): Promise<RgbaImage> {
  const buf = await fn(sharp(`tests/fixtures/${file}`)).toBuffer()
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) }
}

/** 자동 확정된 값은 모두 정답이어야 한다. 확인 요청으로 넘긴 칸 수를 돌려준다 */
function assertCorrectOrHeld(rec: Recognition, exp: ExpectedReport, nameOf: Map<string, string>): number {
  expect(rec.kind).toBe('report')
  let held = 0
  const sidesTrusted = rec.sidesConfidence >= 0.6 && rec.warnings.length === 0
  for (const side of SIDES) {
    const s = rec[side]!
    if (sidesTrusted) {
      expect(s.role).toBe(exp[side].role)
      expect(s.outcome).toBe(exp[side].result)
    }
    s.slots.forEach((slot, i) => {
      if (slot.status === 'ok') expect(nameOf.get(slot.pick ?? '')).toBe(exp[side].students[i])
      else held++
      if (slot.damageStatus === 'ok') expect(slot.damage).toBe(exp[side].damage[i])
      else held++
      expect(slot.status).not.toBe('empty')
    })
  }
  return held
}

describe.skipIf(!hasSchaleCache)('변형 입력: 정답 또는 확인 요청', () => {
  let candidates: MatchCandidate[] = []
  let nameOf = new Map<string, string>()
  let keyOf = new Map<string, string>()
  beforeAll(async () => {
    ;({ candidates, nameOf, keyOf } = await loadCandidates())
  })

  const cases: Array<[string, (s: Sharp) => Sharp]> = [
    ['절반 크기(960x540)', (s) => s.resize(960, 540)],
    ['3분의 1 크기(640x360)', (s) => s.resize(640, 360)],
    ['JPEG 품질 30', (s) => s.jpeg({ quality: 30 })],
    ['어둡게(밝기 80%)', (s) => s.modulate({ brightness: 0.8 })],
    ['감마 변경', (s) => s.gamma(3.0)],
    ['채도 낮춤', (s) => s.modulate({ saturation: 0.6 })],
  ]
  it.each(cases)('%s', async (_, fn) => {
    const rec = recognize(await variant(BASE.file, fn), candidates)
    const held = assertCorrectOrHeld(rec, BASE, nameOf)
    // 참고용: 얼마나 많이 사용자에게 넘겼는지
    console.log(`${_}: 확인 요청 ${held}칸`)
  })

  it('초상화가 배경색으로 가려진 칸은 빈칸으로 확정하지 않는다', async () => {
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const panel = locatePanel(img).rect!
    const view = new PanelView(img, panel)
    const r = view.toSource(iconRect('left', 1))
    // 패널 배경색으로 초상화를 덮는다
    for (let y = Math.floor(r.y) - 6; y < r.y + r.h + 6; y++) {
      for (let x = Math.floor(r.x) - 10; x < r.x + r.w + 10; x++) {
        const i = (y * img.width + x) * 4
        img.data[i] = 247
        img.data[i + 1] = 247
        img.data[i + 2] = 245
      }
    }
    const slot = recognize(img, candidates).left!.slots[1]
    expect(slot.status).not.toBe('empty')
    expect(slot.status).not.toBe('ok')
  })

  it('잘못 저장된 기준 이미지 한 장으로는 오답을 자동 확정하지 않는다', async () => {
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const view = new PanelView(img, locatePanel(img).rect!)
    // 왼쪽 1번(에이미) 초상화를 "아루"의 기준 이미지로 잘못 저장했다고 가정
    const wrongRef = refFeature(view.region(iconRect('left', 0), 64, 64))
    const aru = keyOf.get('아루')!
    const poisoned = candidates.map((c) => (c.key === aru ? { ...c, refs: [wrongRef] } : c))
    const slot = recognize(img, poisoned).left!.slots[0]
    expect(slot.status).not.toBe('ok')
    expect(slot.refConflict).toBe(true)
  })

  it('같은 그림의 잘못된 기준 이미지가 여러 장이어도 아이콘 판정을 뒤집지 않는다', async () => {
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const view = new PanelView(img, locatePanel(img).rect!)
    const crop = view.region(iconRect('left', 0), 64, 64)
    const aru = keyOf.get('아루')!
    const poisoned = candidates.map((c) => (c.key === aru ? { ...c, refs: [refFeature(crop), refFeature(crop), refFeature(crop)] } : c))
    const slot = recognize(img, poisoned).left!.slots[0]
    expect(slot.status).not.toBe('ok')
    expect(slot.refConflict).toBe(true)
  })

  it('아이콘이 없는 학생은 기준 이미지만으로 자동 확정하지 않는다', async () => {
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const view = new PanelView(img, locatePanel(img).rect!)
    const crop = view.region(iconRect('left', 0), 64, 64)
    const aru = keyOf.get('아루')!
    const iconless = candidates.map((c) => (c.key === aru ? { ...c, icons: [], refs: [refFeature(crop)] } : { ...c, icons: [] }))
    const slot = recognize(img, iconless).left!.slots[0]
    expect(slot.status).not.toBe('ok')
  })

  it('게임 화면 색이 옅어 아이콘 점수가 낮아도, 아이콘이 뚜렷이 고른 학생이면 기준 이미지로 확정한다', async () => {
    // 실사용에서 나온 경우(이오리(수영복): 아이콘 0.43 vs 2위 0.10)를 흉내 낸다: 초상화를 흰색과 섞어 옅게
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const view = new PanelView(img, locatePanel(img).rect!)
    const r = view.toSource(iconRect('left', 0))
    for (let y = Math.floor(r.y) - 4; y < r.y + r.h + 4; y++) {
      for (let x = Math.floor(r.x) - 8; x < r.x + r.w + 8; x++) {
        const i = (y * img.width + x) * 4
        for (let c = 0; c < 3; c++) img.data[i + c] = img.data[i + c] * 0.15 + 255 * 0.85
      }
    }
    const amy = keyOf.get('에이미')!
    const plain = recognize(img, candidates).left!.slots[0]
    expect(plain.pick).toBe(amy)
    expect(plain.status).toBe('low')
    const crop = new PanelView(img, locatePanel(img).rect!).region(iconRect('left', 0), 64, 64)
    const taught = recognize(img, candidates.map((c) => (c.key === amy ? { ...c, refs: [refFeature(crop)] } : c))).left!.slots[0]
    expect(taught.refConflict).toBe(false)
    expect(taught.status).toBe('ok')
    expect(taught.pick).toBe(amy)
  })

  it('기준 이미지는 아이콘과 같은 학생일 때 점수를 보강한다', async () => {
    const img = await loadImage(`tests/fixtures/${BASE.file}`)
    const view = new PanelView(img, locatePanel(img).rect!)
    const crop = view.region(iconRect('left', 0), 64, 64)
    const amy = keyOf.get('에이미')!
    const plain = recognize(img, candidates).left!.slots[0]
    const taught = recognize(img, candidates.map((c) => (c.key === amy ? { ...c, refs: [refFeature(crop)] } : c))).left!.slots[0]
    expect(taught.status).toBe('ok')
    expect(taught.pick).toBe(amy)
    expect(taught.candidates[0].score).toBeGreaterThan(plain.candidates[0].score)
  })
})
