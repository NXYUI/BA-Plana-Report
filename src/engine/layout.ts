// 전투 리포트 패널 안의 고정 좌표. 16:9(1920×1080) 스크린샷의 패널 1844×798을 기준 좌표계로 쓴다.
// 실제 스크린샷의 패널 크기가 달라도 같은 비율로 커지고 작아지므로, PanelView가 기준 좌표를 원본 좌표로 바꿔 준다.

import { type RgbaImage, type Rect, resample } from './image'

export const REF_W = 1844
export const REF_H = 798

export type Side = 'left' | 'right'
export const SIDES: Side[] = ['left', 'right']

const SLOT_START: Record<Side, number> = { left: 157.5, right: 1113.5 }
const SLOT_STEP = 112.85

/** 슬롯 0~3은 STRIKER, 4~5는 SPECIAL */
export const SLOT_COUNT = 6
export const STRIKER_SLOTS = 4

export function slotCenterX(side: Side, slot: number): number {
  return SLOT_START[side] + slot * SLOT_STEP
}

/** 막대 그래프 바닥 선 */
export const BASELINE_Y = 647.5
/** 초상화 평행사변형 틀 */
export const PORTRAIT_TOP = 657
export const PORTRAIT_BOTTOM = 726
/** SchaleDB 아이콘(정사각형)이 놓이는 위치: 슬롯 중심 x, 이 y를 중심으로 한 변 ICON_SIZE */
export const ICON_CENTER_Y = 691.5
export const ICON_SIZE = 66
/** 기울어진 틀 안쪽에서 항상 초상화만 보이는 직사각형 (슬롯 중심 기준 오프셋) */
export const PORTRAIT_SAFE = { left: -26, right: 28, top: 661, bottom: 722 }
/** 학생 이름 글자 */
export const NAME_BOX = { halfWidth: 56, top: 729, bottom: 761 }

/** 칼/방패 아이콘과 Win/Lose 글자 영역 */
export const ROLE_ICON_BOX: Record<Side, Rect> = {
  left: { x: 44, y: 134, w: 80, h: 80 },
  right: { x: 996, y: 134, w: 80, h: 80 },
}
export const RESULT_TEXT_BOX: Record<Side, Rect> = {
  left: { x: 136, y: 138, w: 176, h: 86 },
  right: { x: 1086, y: 138, w: 180, h: 86 },
}

export function iconRect(side: Side, slot: number): Rect {
  const cx = slotCenterX(side, slot)
  return { x: cx - ICON_SIZE / 2, y: ICON_CENTER_Y - ICON_SIZE / 2, w: ICON_SIZE, h: ICON_SIZE }
}

export function nameRect(side: Side, slot: number): Rect {
  const cx = slotCenterX(side, slot)
  return { x: cx - NAME_BOX.halfWidth, y: NAME_BOX.top, w: NAME_BOX.halfWidth * 2, h: NAME_BOX.bottom - NAME_BOX.top }
}

/** 막대와 딜량 숫자가 들어가는 세로 띠 */
export function barColumnRect(side: Side, slot: number): Rect {
  const cx = slotCenterX(side, slot)
  return { x: cx - 56, y: 250, w: 112, h: BASELINE_Y - 250 }
}

/** 기준 좌표(REF)로 패널 일부를 원본에서 뽑아 주는 창 */
export class PanelView {
  readonly img: RgbaImage
  readonly panel: Rect
  readonly scale: number
  constructor(img: RgbaImage, panel: Rect) {
    this.img = img
    this.panel = panel
    this.scale = panel.w / REF_W
  }

  toSource(r: Rect): Rect {
    const sx = this.panel.w / REF_W
    const sy = this.panel.h / REF_H
    return { x: this.panel.x + r.x * sx, y: this.panel.y + r.y * sy, w: r.w * sx, h: r.h * sy }
  }

  /** 기준 좌표 영역을 outW×outH로. 생략하면 기준 해상도 그대로(1 REF px = 1 px). */
  region(r: Rect, outW = Math.round(r.w), outH = Math.round(r.h)): RgbaImage {
    return resample(this.img, this.toSource(r), outW, outH)
  }

  /** 패널 전체를 기준 해상도로 정규화한 이미지 (저장·미리보기용) */
  normalized(width = REF_W): RgbaImage {
    return resample(this.img, this.panel, width, Math.round((width * REF_H) / REF_W))
  }
}
