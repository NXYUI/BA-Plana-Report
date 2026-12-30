// 막대 위 딜량 숫자 읽기. 라벨은 어두운 둥근 사각형 안의 흰 숫자이고, 막대 높이에 따라 위아래로 움직인다.

import { type RgbaImage, luma } from './image'
import { type PanelView, type Side, barColumnRect } from './layout'
import { DIGIT_TEMPLATES, GLYPH_H, GLYPH_W } from './digitTemplates'

export interface Glyph {
  /** GLYPH_W×GLYPH_H 밝기(0~1) */
  pixels: Float32Array
  width: number
  height: number
}

export interface DamageReading {
  value: number | null
  text: string
  /** 0~1, 글자별 템플릿 일치도의 최솟값 */
  confidence: number
  /** 글자별 (1위 일치도 - 2위 일치도)의 최솟값. 작으면 두 숫자 사이에서 헷갈린 것 */
  margin: number
  glyphs: Glyph[]
}

const isBar = (r: number, g: number, b: number) => (r > 190 && g < 140 && b < 110) || (b > 190 && r < 110 && g < 190)
const isDark = (r: number, g: number, b: number) => luma(r, g, b) < 105 && Math.max(r, g, b) - Math.min(r, g, b) < 40

function px(img: RgbaImage, x: number, y: number): [number, number, number] {
  const i = (y * img.width + x) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2]]
}

/** 라벨 위치를 찾고 흰 글자를 글자 단위로 자른다. */
export function extractGlyphs(col: RgbaImage): Glyph[] | null {
  const W = col.width
  const H = col.height
  const cx = Math.floor(W / 2)

  // 1) 막대 꼭대기: 바닥에서 위로 올라가며 막대 색이 끊기는 곳
  let barTop = H - 1
  let misses = 0
  for (let y = H - 2; y >= 0; y--) {
    let hit = false
    for (let dx = -4; dx <= 4 && !hit; dx++) if (isBar(...px(col, cx + dx, y))) hit = true
    if (hit) {
      barTop = y
      misses = 0
    } else if (++misses >= 3) break
  }

  // 2) 막대 바로 위의 어두운 라벨 행들
  const darkCount = (y: number) => {
    let n = 0
    for (let x = 4; x < W - 4; x++) if (isDark(...px(col, x, y))) n++
    return n
  }
  // "0" 라벨은 폭이 좁아서(약 26px) 기준을 낮게 잡는다
  let bottom = -1
  for (let y = barTop - 1; y >= Math.max(0, barTop - 30); y--) {
    if (darkCount(y) > W * 0.1) {
      bottom = y
      break
    }
  }
  if (bottom < 0) return null
  let top = bottom
  for (let y = bottom - 1; y >= 0; y--) {
    if (darkCount(y) > W * 0.08) top = y
    else break
  }
  if (bottom - top < 10) return null

  // 3) 라벨 좌우 끝
  let left = W
  let right = -1
  for (let x = 0; x < W; x++) {
    let n = 0
    for (let y = top; y <= bottom; y++) if (isDark(...px(col, x, y))) n++
    if (n > (bottom - top + 1) * 0.3) {
      left = Math.min(left, x)
      right = Math.max(right, x)
    }
  }
  if (right <= left) return null

  // 4) 라벨 안의 흰 글자 → 세로 투영으로 글자 나누기
  const y0 = top + 2
  const y1 = bottom - 2
  const x0 = left + 2
  const x1 = right - 2
  const white = (x: number, y: number) => {
    const [r, g, b] = px(col, x, y)
    return Math.max(0, Math.min(1, (luma(r, g, b) - 110) / 110))
  }
  const colInk: number[] = []
  for (let x = x0; x <= x1; x++) {
    let s = 0
    for (let y = y0; y <= y1; y++) s += white(x, y)
    colInk.push(s)
  }
  const maxInk = Math.max(...colInk)
  const inkOn = Math.max(0.6, maxInk * 0.12)
  const rawRuns: Array<[number, number]> = []
  let start = -1
  colInk.forEach((v, i) => {
    if (v > inkOn && start < 0) start = i
    if (v <= inkOn && start >= 0) {
      rawRuns.push([start, i - 1])
      start = -1
    }
  })
  if (start >= 0) rawRuns.push([start, colInk.length - 1])

  // 글자끼리 붙어 하나로 잡힌 덩어리는 예상 글자 폭으로 나눈다 (잉크가 가장 옅은 열에서 자름)
  const digitW = (y1 - y0 + 1) * 0.62
  const runs: Array<[number, number]> = []
  for (const [a, b] of rawRuns) {
    const width = b - a + 1
    const parts = Math.max(1, Math.round(width / digitW))
    if (parts === 1 || width < digitW * 1.35) {
      runs.push([a + x0, b + x0])
      continue
    }
    let from = a
    for (let p = 1; p < parts; p++) {
      const ideal = a + (width * p) / parts
      let cut = Math.round(ideal)
      for (let x = Math.round(ideal - digitW * 0.3); x <= Math.round(ideal + digitW * 0.3); x++) {
        if (x > from && x < b && colInk[x] < colInk[cut]) cut = x
      }
      runs.push([from + x0, cut - 1 + x0])
      from = cut + 1
    }
    runs.push([from + x0, b + x0])
  }

  const glyphs: Glyph[] = []
  for (const [gx0, gx1] of runs) {
    // 글자의 세로 범위
    let gy0 = y1
    let gy1 = y0
    for (let y = y0; y <= y1; y++) {
      for (let x = gx0; x <= gx1; x++) {
        if (white(x, y) > 0.5) {
          gy0 = Math.min(gy0, y)
          gy1 = Math.max(gy1, y)
        }
      }
    }
    if (gy1 - gy0 < 4) continue
    glyphs.push(normalizeGlyph(col, gx0, gy0, gx1, gy1, white))
  }
  return glyphs
}

function normalizeGlyph(
  col: RgbaImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  white: (x: number, y: number) => number,
): Glyph {
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  const pixels = new Float32Array(GLYPH_W * GLYPH_H)
  // 글자 높이를 GLYPH_H에 맞추고, 가로는 같은 배율로 가운데 정렬 ("1"처럼 좁은 글자의 모양 유지)
  const s = h / GLYPH_H
  const offX = (GLYPH_W - w / s) / 2
  for (let gy = 0; gy < GLYPH_H; gy++) {
    for (let gx = 0; gx < GLYPH_W; gx++) {
      // 2×2 슈퍼샘플
      let acc = 0
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 2; i++) {
          const sx = x0 + (gx - offX + (i + 0.5) / 2) * s
          const sy = y0 + (gy + (j + 0.5) / 2) * s
          const ix = Math.floor(sx)
          const iy = Math.floor(sy)
          if (ix < x0 || ix > x1 || iy < y0 || iy > y1) continue
          acc += white(ix, iy)
        }
      }
      pixels[gy * GLYPH_W + gx] = acc / 4
    }
  }
  void col
  return { pixels, width: w, height: h }
}

export function classifyGlyph(g: Glyph): { digit: string; score: number; margin: number } {
  let best = { digit: '?', score: -Infinity }
  let second = -Infinity
  for (const [digit, tpl] of Object.entries(DIGIT_TEMPLATES)) {
    let d = 0
    for (let i = 0; i < tpl.length; i++) {
      const e = g.pixels[i] - tpl[i]
      d += e * e
    }
    const score = 1 - d / tpl.length
    if (score > best.score) {
      second = best.score
      best = { digit, score }
    } else if (score > second) {
      second = score
    }
  }
  return { ...best, margin: best.score - second }
}

export function readDamage(view: PanelView, side: Side, slot: number): DamageReading {
  const r = barColumnRect(side, slot)
  // 기준 해상도의 2배로 뽑아 작은 스크린샷에서도 글자 경계를 살린다
  const col = view.region(r, Math.round(r.w * 2), Math.round(r.h * 2))
  const glyphs = extractGlyphs(col)
  if (!glyphs || !glyphs.length) return { value: null, text: '', confidence: 0, margin: 0, glyphs: [] }
  let text = ''
  let confidence = 1
  let margin = 1
  for (const g of glyphs) {
    const c = classifyGlyph(g)
    text += c.digit
    confidence = Math.min(confidence, c.score)
    margin = Math.min(margin, c.margin)
  }
  // 앞자리가 0인 여러 자리 숫자는 분할이 잘못된 것 (딜량 "0"은 한 자리)
  const value = /^(0|[1-9]\d*)$/.test(text) ? Number(text) : null
  return { value, text, confidence, margin, glyphs }
}
