// 초상화 매칭. SchaleDB 아이콘(투명 배경)과 게임 화면 속 초상화를 같은 격자로 맞춰 비교한다.
// 측정 결과 아이콘은 슬롯 중심에 한 변 66(기준 좌표) 크기로 놓이며, 같은 그림이라 일치도가 0.95 안팎이다.

import { type RgbaImage, resample } from './image'
import { type PanelView, type Side, ICON_SIZE, PORTRAIT_SAFE, iconRect } from './layout'

export const FEAT_N = 32

/** 아이콘 정사각형 안에서, 기울어진 틀에 가리지 않고 항상 보이는 영역 (0~1) */
const SAFE_U0 = (ICON_SIZE / 2 + PORTRAIT_SAFE.left) / ICON_SIZE
const SAFE_U1 = (ICON_SIZE / 2 + PORTRAIT_SAFE.right) / ICON_SIZE
const SAFE_V0 = 0.04
const SAFE_V1 = 0.96

const SAFE_MASK = (() => {
  const m = new Uint8Array(FEAT_N * FEAT_N)
  for (let y = 0; y < FEAT_N; y++) {
    for (let x = 0; x < FEAT_N; x++) {
      const u = (x + 0.5) / FEAT_N
      const v = (y + 0.5) / FEAT_N
      m[y * FEAT_N + x] = u >= SAFE_U0 && u <= SAFE_U1 && v >= SAFE_V0 && v <= SAFE_V1 ? 1 : 0
    }
  }
  return m
})()

export interface PortraitFeature {
  /** 비교에 쓸 픽셀 (1 = 사용) */
  mask: Uint8Array
  gray: Float32Array
  rgb: Float32Array
}

function toFeature(img: RgbaImage, useAlpha: boolean): PortraitFeature {
  const s = img.width === FEAT_N && img.height === FEAT_N ? img : resample(img, { x: 0, y: 0, w: img.width, h: img.height }, FEAT_N, FEAT_N)
  const n = FEAT_N * FEAT_N
  const mask = new Uint8Array(n)
  const gray = new Float32Array(n)
  const rgb = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const r = s.data[i * 4]
    const g = s.data[i * 4 + 1]
    const b = s.data[i * 4 + 2]
    const a = s.data[i * 4 + 3]
    rgb[i * 3] = r
    rgb[i * 3 + 1] = g
    rgb[i * 3 + 2] = b
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b
    // 아이콘은 투명한 배경을 빼고 캐릭터만 비교한다. 게임 화면에는 하늘색 배경이 깔려 있어서다.
    mask[i] = SAFE_MASK[i] && (!useAlpha || a >= 230) ? 1 : 0
  }
  return { mask, gray, rgb }
}

/** SchaleDB 아이콘 → 특징 */
export function iconFeature(icon: RgbaImage): PortraitFeature {
  return toFeature(icon, true)
}

/** 사용자가 확인해 저장한 게임 화면 초상화(iconRect 크기로 자른 것) → 특징 */
export function refFeature(crop: RgbaImage): PortraitFeature {
  return toFeature(crop, false)
}

/** 스크린샷의 슬롯 초상화를 아이콘과 같은 격자로 뽑는다 */
export function slotCrop(view: PanelView, side: Side, slot: number, size = FEAT_N): RgbaImage {
  return view.region(iconRect(side, slot), size, size)
}

export function slotFeature(view: PanelView, side: Side, slot: number): PortraitFeature {
  return toFeature(slotCrop(view, side, slot), false)
}

/**
 * 두 특징의 닮은 정도. 1에 가까울수록 같은 그림.
 * 회색조 정규화 상관(모양)과 평균 색 차이(색)를 함께 본다. 이격끼리는 얼굴이 같고 옷·머리색이 달라서 색이 중요하다.
 */
export function similarity(query: PortraitFeature, ref: PortraitFeature): number {
  const n = FEAT_N * FEAT_N
  let sa = 0
  let sb = 0
  let saa = 0
  let sbb = 0
  let sab = 0
  let color = 0
  let m = 0
  for (let i = 0; i < n; i++) {
    if (!query.mask[i] || !ref.mask[i]) continue
    const a = query.gray[i]
    const b = ref.gray[i]
    sa += a
    sb += b
    saa += a * a
    sbb += b * b
    sab += a * b
    color +=
      Math.abs(query.rgb[i * 3] - ref.rgb[i * 3]) +
      Math.abs(query.rgb[i * 3 + 1] - ref.rgb[i * 3 + 1]) +
      Math.abs(query.rgb[i * 3 + 2] - ref.rgb[i * 3 + 2])
    m++
  }
  // 아이콘에서 캐릭터가 차지하는 부분이 너무 적으면 비교를 믿을 수 없다
  if (m < n * 0.15) return -1
  const cov = sab / m - (sa / m) * (sb / m)
  // 부동소수 오차로 분산이 음수가 되면 제곱근이 NaN이 되고, NaN은 모든 비교를 통과해 버린다.
  // 단색(가려지거나 빈) 초상화는 모양 정보가 없으므로 상관을 0으로 본다.
  const va = Math.max(0, saa / m - (sa / m) ** 2)
  const vb = Math.max(0, sbb / m - (sb / m) ** 2)
  const ncc = va < 4 || vb < 4 ? 0 : cov / Math.sqrt(va * vb)
  const colorDiff = color / (m * 3) / 255
  return ncc - colorDiff * 2
}

/** 슬롯이 비어 있는지: 틀 안이 패널 배경색과 거의 같으면 빈칸 */
export function isEmptySlot(view: PanelView, side: Side, slot: number): boolean {
  const crop = slotCrop(view, side, slot, 16)
  const bg = side === 'left' ? [247, 247, 245] : [255, 225, 217]
  let same = 0
  const n = 16 * 16
  for (let i = 0; i < n; i++) {
    const d =
      Math.abs(crop.data[i * 4] - bg[0]) + Math.abs(crop.data[i * 4 + 1] - bg[1]) + Math.abs(crop.data[i * 4 + 2] - bg[2])
    if (d < 30) same++
  }
  return same / n > 0.85
}
