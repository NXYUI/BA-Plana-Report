// 스크린샷 한 장 → 인식 결과. 파일 읽기·저장과 무관한 순수 계산이다.

import { type RgbaImage, type Rect, fraction, luma, resample } from './image'
import { type ScreenKind, locatePanel } from './panel'
import { BASELINE_Y, PanelView, type Side, SIDES, SLOT_COUNT, STRIKER_SLOTS, nameRect } from './layout'
import { type Outcome, type Role, readSides } from './sides'
import { type PortraitFeature, isEmptySlot, similarity, slotCrop, slotFeature } from './portrait'
import { readDamage } from './damage'

export type Squad = 'striker' | 'special'

export interface MatchCandidate {
  key: string
  name: string
  baseName: string
  squad: Squad
  /** SchaleDB 아이콘 */
  icons: PortraitFeature[]
  /** 사용자가 확인해 준 게임 화면 초상화 */
  refs: PortraitFeature[]
}

export interface ScoredCandidate {
  key: string
  score: number
}

/**
 * ok      자동으로 확정
 * variant 같은 학생의 이격끼리 점수가 비슷함 → 사용자가 이격을 고른다
 * low     가장 높은 점수도 낮음 → 사용자가 고른다
 * empty   빈 슬롯
 */
export type SlotStatus = 'ok' | 'variant' | 'low' | 'empty'

export interface SlotRecognition {
  status: SlotStatus
  pick: string | null
  candidates: ScoredCandidate[]
  /** status가 variant일 때 고를 수 있는 같은 학생의 이격들 */
  variants: string[]
  /** 기준 이미지 때문에 아이콘 판정과 다른 학생이 뽑혔음 (잘못 저장된 기준 이미지일 수 있음) */
  refConflict: boolean
  damage: number | null
  /** ok: 숫자를 확실히 읽음, check: 못 읽었거나 헷갈림 → 사용자 확인 */
  damageStatus: 'ok' | 'check'
}

export interface SideRecognition {
  role: Role
  outcome: Outcome
  slots: SlotRecognition[]
}

export interface Recognition {
  kind: ScreenKind
  reason?: string
  panel: Rect | null
  left: SideRecognition | null
  right: SideRecognition | null
  sidesConfidence: number
  warnings: string[]
  panelHash: string
}

/** 자동 확정 기준. 샘플 48칸에서 정답 최저 0.78, 오답 최고 0.38이었다. */
export const MATCH_MIN_SCORE = 0.6
export const MATCH_MIN_MARGIN = 0.15
/** 이 차이보다 가까운 두 후보가 같은 학생의 이격이면 사용자에게 고르게 한다 */
export const VARIANT_MARGIN = 0.2
/** 딜량 자동 확정 기준. 샘플 48칸에서 일치도 최저 0.945, 1·2위 차이 최저 0.05였다. */
export const DAMAGE_MIN_CONFIDENCE = 0.9
export const DAMAGE_MIN_MARGIN = 0.02
/** 기준 이미지 보강을 허용하는 아이콘 점수 하한. 이보다 낮으면 아이콘이 사실상 아무것도 말해 주지 않는다 */
const REF_ICON_FLOOR = 0.25

const bestOf = (q: PortraitFeature, list: PortraitFeature[]) => list.reduce((m, f) => Math.max(m, similarity(q, f)), -Infinity)

type SlotMatch = Pick<SlotRecognition, 'status' | 'pick' | 'candidates' | 'variants' | 'refConflict'>

export function matchSlot(query: PortraitFeature, slot: number, candidates: MatchCandidate[]): SlotMatch {
  const squad: Squad = slot < STRIKER_SLOTS ? 'striker' : 'special'
  const pool = candidates.filter((c) => c.squad === squad)
  const scored = pool
    .map((c) => {
      const icon = bestOf(query, c.icons)
      const ref = bestOf(query, c.refs)
      return { c, icon, ref, score: Math.max(icon, ref) }
    })
    .sort((a, b) => b.score - a.score)
  const top = scored[0]
  const second = scored[1]
  const candidatesOut = scored.slice(0, 6).map((s) => ({ key: s.c.key, score: s.score }))
  if (!top || !Number.isFinite(top.score)) return { status: 'low', pick: null, candidates: candidatesOut, variants: [], refConflict: false }

  // 기준 이미지는 아이콘 판정을 보강할 뿐 뒤집지 못한다. 잘못 확인된 기준 이미지가(같은 그림 여러 장이라도)
  // 오답을 자동 확정하지 않도록, 기준 이미지 덕에 1위가 된 학생은 아이콘으로도 뚜렷한 1위여야 한다.
  // 아이콘 점수 자체는 낮아도 된다: 게임 화면 색이 아이콘보다 옅은 학생(예: 이오리(수영복) 0.43 vs 2위 0.10)이
  // 바로 기준 이미지가 필요한 경우다.
  if (top.ref > top.icon) {
    const byIcon = [...scored].sort((a, b) => b.icon - a.icon)
    const iconAgrees =
      byIcon[0].c.key === top.c.key &&
      top.icon >= REF_ICON_FLOOR &&
      top.icon - (byIcon[1]?.icon ?? -Infinity) >= MATCH_MIN_MARGIN
    if (!iconAgrees) return { status: 'low', pick: top.c.key, candidates: candidatesOut, variants: [], refConflict: true }
  }

  const margin = second ? top.score - second.score : 1
  if (second && margin < VARIANT_MARGIN && second.c.baseName === top.c.baseName) {
    const variants = pool.filter((c) => c.baseName === top.c.baseName).map((c) => c.key)
    return { status: 'variant', pick: top.c.key, candidates: candidatesOut, variants, refConflict: false }
  }
  if (top.score < MATCH_MIN_SCORE || margin < MATCH_MIN_MARGIN) {
    return { status: 'low', pick: top.c.key, candidates: candidatesOut, variants: [], refConflict: false }
  }
  return { status: 'ok', pick: top.c.key, candidates: candidatesOut, variants: [], refConflict: false }
}

/** VS 로고의 어두운 빨강 비율, 양쪽 막대 바닥선(가장 진한 한 줄)의 회색 비율 */
export function reportAnchors(view: PanelView): { vs: number; lineL: number; lineR: number } {
  const vs = fraction(view.region({ x: 850, y: 400, w: 125, h: 85 }, 63, 43), (r, g, b) => r - g > 35 && r - b > 25 && luma(r, g, b) < 130)
  const gray = (r: number, g: number, b: number) => {
    const l = luma(r, g, b)
    return l > 110 && l < 220 && Math.max(r, g, b) - Math.min(r, g, b) < 50
  }
  // 선은 1~2px라 여러 줄 평균은 축소 캡처에서 묽어진다. 바닥선 근처에서 가장 진한 한 줄을 본다
  const bestRow = (x: number) => {
    const rows = view.region({ x, y: BASELINE_Y - 4.5, w: 760, h: 9 }, 380, 9)
    let best = 0
    for (let y = 0; y < rows.height; y++) {
      let hit = 0
      for (let i = 0; i < rows.width; i++) {
        const k = (y * rows.width + i) * 4
        if (gray(rows.data[k], rows.data[k + 1], rows.data[k + 2])) hit++
      }
      best = Math.max(best, hit / rows.width)
    }
    return best
  }
  return { vs, lineL: bestRow(60), lineR: bestRow(1020) }
}

/** 비율만 맞는 다른 팝업을 리포트로 오인하지 않도록 VS 로고와 막대 바닥선을 확인한다 */
export function hasReportAnchors(view: PanelView): boolean {
  const a = reportAnchors(view)
  return a.vs > 0.12 && a.lineL > 0.5 && a.lineR > 0.5
}

/** 이름 칸에 글자(어두운 픽셀)가 있는지. 빈 슬롯 판정을 교차 확인하는 데 쓴다 */
function hasNameText(view: PanelView, side: Side, slot: number): boolean {
  const r = nameRect(side, slot)
  const crop = view.region(r, Math.round(r.w / 2), Math.round(r.h / 2))
  return fraction(crop, (red, g, b) => luma(red, g, b) < 120) > 0.02
}

/** 256비트 dHash. 같은 리포트를 다시 찍은 스크린샷을 찾는 데 쓴다. */
export function panelHash(view: PanelView): string {
  const small = view.region({ x: 0, y: 0, w: 1844, h: 798 }, 17, 16)
  let bits = ''
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const i = (y * 17 + x) * 4
      const j = i + 4
      const a = small.data[i] + small.data[i + 1] + small.data[i + 2]
      const b = small.data[j] + small.data[j + 1] + small.data[j + 2]
      bits += a > b ? '1' : '0'
    }
  }
  let hex = ''
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex
}

export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return Infinity
  let d = 0
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16)
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

export function recognize(img: RgbaImage, candidates: MatchCandidate[]): Recognition {
  const found = locatePanel(img)
  const empty: Recognition = {
    kind: found.kind,
    reason: found.reason,
    panel: found.rect,
    left: null,
    right: null,
    sidesConfidence: 0,
    warnings: [],
    panelHash: '',
  }
  if (found.kind === 'history') {
    return { ...empty, reason: '대전 이력 목록 화면이에요. 목록에서 "리포트" 버튼을 눌러 상세 화면을 캡처해 주세요.' }
  }
  if (found.kind !== 'report' || !found.rect) return empty

  const view = new PanelView(img, found.rect)
  if (!hasReportAnchors(view)) {
    return {
      ...empty,
      kind: 'unknown',
      reason: '전투 리포트와 비율은 같지만 VS 로고나 막대 바닥선이 보이지 않아요. 다른 화면이거나, 게임 업데이트로 화면 구성이 바뀌었을 수 있어요.',
    }
  }
  const sides = readSides(view)
  const warnings = [...sides.warnings]
  if (view.scale < 0.5) warnings.push('스크린샷 해상도가 낮아 인식이 불안정할 수 있어요. 더 큰 창에서 캡처해 주세요.')

  const readSide = (side: Side): SideRecognition => {
    const slots: SlotRecognition[] = []
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const dmg = readDamage(view, side, slot)
      const damageOk = dmg.value !== null && dmg.confidence >= DAMAGE_MIN_CONFIDENCE && dmg.margin >= DAMAGE_MIN_MARGIN
      // 초상화 칸이 배경색이어도 막대 라벨이나 이름 글자가 있으면 무언가에 가려진 것이지 빈칸이 아니다
      if (isEmptySlot(view, side, slot) && dmg.value === null && !hasNameText(view, side, slot)) {
        slots.push({ status: 'empty', pick: null, candidates: [], variants: [], refConflict: false, damage: null, damageStatus: 'ok' })
        continue
      }
      const match = matchSlot(slotFeature(view, side, slot), slot, candidates)
      slots.push({ ...match, damage: dmg.value, damageStatus: damageOk ? 'ok' : 'check' })
    }
    return { ...sides[side], slots }
  }

  return {
    kind: 'report',
    panel: found.rect,
    left: readSide('left'),
    right: readSide('right'),
    sidesConfidence: sides.confidence,
    warnings,
    panelHash: panelHash(view),
  }
}

/** 저장·미리보기용 정규화 패널 */
export function normalizedPanel(img: RgbaImage, panel: Rect, width = 1280): RgbaImage {
  return new PanelView(img, panel).normalized(width)
}

/** 학생 이름 글자 영역 (OCR용, 기준 해상도의 3배) */
export function nameCrop(img: RgbaImage, panel: Rect, side: Side, slot: number): RgbaImage {
  const view = new PanelView(img, panel)
  const r = nameRect(side, slot)
  return view.region(r, Math.round(r.w * 3), Math.round(r.h * 3))
}

/** 사용자가 확인한 초상화를 기준 이미지로 저장할 때 쓰는 자르기 (64×64) */
export function portraitCrop(img: RgbaImage, panel: Rect, side: Side, slot: number): RgbaImage {
  return slotCrop(new PanelView(img, panel), side, slot, 64)
}

export { SIDES, resample }
