// 스크린샷에서 "전투 리포트" 패널을 찾는다.
// 팝업이 뜨면 게임이 배경을 어둡게 깔기 때문에, 패널은 "밝은 큰 사각형"으로 드러난다.
// 해상도·창 크기·전체 화면 비율과 무관하게 패널은 같은 모양(약 2.31:1)으로 크기만 바뀌고 가운데 놓인다.

import { type RgbaImage, type Rect, luma } from './image'

/**
 * 밝기 기준을 높은 것부터 차례로 시도한다. 원본 패널은 왼쪽 약 247, 오른쪽(분홍) 약 231이고 어둡게 깔린 배경은 130 이하다.
 * 화면 밝기·감마·HDR 캡처로 전체가 어두워지면 분홍 쪽이 첫 기준 아래로 떨어지므로 낮은 기준으로 다시 본다.
 */
const BRIGHT_LEVELS = [185, 165, 145]
/** 상세 리포트 패널의 가로/세로 비율 (16:9 1844×798, 4:3 1230×531에서 측정) */
export const REPORT_ASPECT = 2.311
/** 대전 이력 목록 다이얼로그의 비율 (4:3 806×426에서 측정) */
export const HISTORY_ASPECT = 1.89

export type ScreenKind = 'report' | 'history' | 'unknown'

export interface PanelResult {
  kind: ScreenKind
  rect: Rect | null
  /** 후보를 찾지 못했거나 판단이 애매할 때 사람이 읽을 이유 */
  reason?: string
}

interface Component {
  minX: number
  minY: number
  maxX: number
  maxY: number
  count: number
}

/** 밝은 픽셀 덩어리(연결 요소)를 성긴 격자에서 찾는다. */
function brightComponents(img: RgbaImage, step: number, bright: number): Component[] {
  const gw = Math.floor(img.width / step)
  const gh = Math.floor(img.height / step)
  const mask = new Uint8Array(gw * gh)
  const { data, width } = img
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      // 칸 중앙 2×2 평균으로 압축 잡음을 줄인다
      let sum = 0
      let n = 0
      const bx = gx * step + Math.floor(step / 2)
      const by = gy * step + Math.floor(step / 2)
      for (let dy = 0; dy < Math.min(2, step); dy++) {
        for (let dx = 0; dx < Math.min(2, step); dx++) {
          const i = ((by + dy) * width + (bx + dx)) * 4
          sum += luma(data[i], data[i + 1], data[i + 2])
          n++
        }
      }
      mask[gy * gw + gx] = sum / n >= bright ? 1 : 0
    }
  }

  const label = new Int32Array(gw * gh).fill(-1)
  const comps: Component[] = []
  const stack: number[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start] !== -1) continue
    const id = comps.length
    const c: Component = { minX: gw, minY: gh, maxX: 0, maxY: 0, count: 0 }
    comps.push(c)
    label[start] = id
    stack.push(start)
    while (stack.length) {
      const p = stack.pop()!
      const x = p % gw
      const y = (p - x) / gw
      c.count++
      if (x < c.minX) c.minX = x
      if (x > c.maxX) c.maxX = x
      if (y < c.minY) c.minY = y
      if (y > c.maxY) c.maxY = y
      const nb = [x > 0 ? p - 1 : -1, x < gw - 1 ? p + 1 : -1, y > 0 ? p - gw : -1, y < gh - 1 ? p + gw : -1]
      for (const q of nb) {
        if (q >= 0 && mask[q] && label[q] === -1) {
          label[q] = id
          stack.push(q)
        }
      }
    }
  }
  return comps
}

/** 한 줄(행 또는 열)에서 밝은 픽셀 비율 */
function lineBrightness(img: RgbaImage, vertical: boolean, at: number, from: number, to: number, bright: number): number {
  const { data, width } = img
  let hit = 0
  let n = 0
  for (let t = Math.round(from); t < Math.round(to); t += 2) {
    const x = vertical ? at : t
    const y = vertical ? t : at
    if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue
    const i = (y * width + x) * 4
    if (luma(data[i], data[i + 1], data[i + 2]) >= bright) hit++
    n++
  }
  return n ? hit / n : 0
}

/** 성긴 격자에서 얻은 경계를 원본 해상도에서 1px 단위로 다듬는다. */
function refineEdges(img: RgbaImage, coarse: Rect, step: number, bright: number): Rect {
  const span = step * 2
  const rowFrom = coarse.y + coarse.h * 0.2
  const rowTo = coarse.y + coarse.h * 0.8
  const colFrom = coarse.x + coarse.w * 0.2
  const colTo = coarse.x + coarse.w * 0.8
  const inside = (v: number) => v >= 0.5

  let left = coarse.x
  for (let x = Math.max(0, coarse.x - span); x <= coarse.x + span; x++) {
    if (inside(lineBrightness(img, true, x, rowFrom, rowTo, bright))) {
      left = x
      break
    }
  }
  let right = coarse.x + coarse.w
  for (let x = Math.min(img.width - 1, coarse.x + coarse.w + span); x >= coarse.x + coarse.w - span; x--) {
    if (inside(lineBrightness(img, true, x, rowFrom, rowTo, bright))) {
      right = x + 1
      break
    }
  }
  let top = coarse.y
  for (let y = Math.max(0, coarse.y - span); y <= coarse.y + span; y++) {
    if (inside(lineBrightness(img, false, y, colFrom, colTo, bright))) {
      top = y
      break
    }
  }
  let bottom = coarse.y + coarse.h
  for (let y = Math.min(img.height - 1, coarse.y + coarse.h + span); y >= coarse.y + coarse.h - span; y--) {
    if (inside(lineBrightness(img, false, y, colFrom, colTo, bright))) {
      bottom = y + 1
      break
    }
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

function locateAt(img: RgbaImage, bright: number): PanelResult {
  const step = Math.max(1, Math.floor(Math.min(img.width, img.height * 1.78) / 480))
  const candidates = brightComponents(img, step, bright)
    .map((c) => {
      const w = (c.maxX - c.minX + 1) * step
      const h = (c.maxY - c.minY + 1) * step
      const fill = c.count / ((c.maxX - c.minX + 1) * (c.maxY - c.minY + 1))
      return { c, w, h, fill, aspect: w / h, area: w * h }
    })
    // 패널은 화면 폭의 상당 부분을 차지하고 속이 대부분 밝다. 창 제목 표시줄처럼 가로로 긴 띠는 비율에서 걸러진다.
    .filter((k) => k.w >= img.width * 0.25 && k.h >= img.height * 0.15 && k.fill >= 0.45)
    .sort((a, b) => b.area - a.area)

  if (!candidates.length) {
    return { kind: 'unknown', rect: null, reason: '밝은 패널을 찾지 못했어요. 전투 리포트 화면을 캡처했는지 확인해 주세요.' }
  }

  for (const k of candidates) {
    const coarse: Rect = { x: k.c.minX * step, y: k.c.minY * step, w: k.w, h: k.h }
    const rect = refineEdges(img, coarse, step, bright)
    const aspect = rect.w / rect.h
    if (Math.abs(aspect - REPORT_ASPECT) <= 0.12) return { kind: 'report', rect }
    if (Math.abs(aspect - HISTORY_ASPECT) <= 0.15) return { kind: 'history', rect }
  }

  const best = candidates[0]
  return {
    kind: 'unknown',
    rect: { x: best.c.minX * step, y: best.c.minY * step, w: best.w, h: best.h },
    reason: `패널 비율(${best.aspect.toFixed(2)})이 전투 리포트(${REPORT_ASPECT})와 달라요. 팝업이 다 열린 뒤에 캡처했는지, 다른 창이 가리지 않았는지 확인해 주세요.`,
  }
}

export function locatePanel(img: RgbaImage): PanelResult {
  let first: PanelResult | null = null
  for (const bright of BRIGHT_LEVELS) {
    const r = locateAt(img, bright)
    if (r.kind !== 'unknown') return r
    first ??= r
  }
  return first!
}
