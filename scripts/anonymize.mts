// 공개용 스크린샷 익명 처리: 전투 리포트의 양쪽 플레이어 닉네임을 게임과 같은 표기("익명")로 바꾸고,
// 디스코드 오버레이 이름표를 지운다. 레벨("Lv.90")은 원본 그대로 둔다.
// 사용: npx tsx scripts/anonymize.mts <입력 이미지> <출력 PNG/WebP>  (여러 쌍 가능)

import { writeFileSync } from 'node:fs'
import sharp, { type OverlayOptions } from 'sharp'
import { loadImage } from './load-image'
import { locatePanel } from '../src/engine/panel'
import { PanelView } from '../src/engine/layout'
import { luma, type RgbaImage, type Rect } from '../src/engine/image'

const FONT = 'node_modules/pretendard/dist/public/static/Pretendard-Medium.otf'

/** 기준 좌표(1844×798): "Lv.90 닉네임" 줄과 그 밑 구분선 */
const NAME_LINE = {
  left: { x: 490, y: 108, w: 352, h: 52 },
  right: { x: 1445, y: 108, w: 352, h: 52 },
}
/**
 * 디스코드 오버레이를 찾아볼 패널 왼쪽 여백: 칼·방패 아이콘(y<216) 아래, 막대·딜량 라벨 위.
 * 4:3처럼 오버레이가 패널 바깥 왼쪽 여백까지 걸친 경우에는 위쪽(y 185)까지 확장해 지운다.
 */
const OVERLAY = { x: 0, y: 216, w: 130, h: 124 }
/** 패널 왼쪽 바깥 여백에서 오버레이를 지울 기준 세로 범위 */
const OUTER_OVERLAY_Y = { y: 180, h: 180 }

function px(img: RgbaImage, x: number, y: number): [number, number, number] {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4
  return [img.data[i], img.data[i + 1], img.data[i + 2]]
}

/** 영역 안 어두운 글자 픽셀의 열 범위들 (글자 덩어리) */
function inkRuns(img: RgbaImage, r: Rect): Array<{ from: number; to: number }> {
  const runs: Array<{ from: number; to: number }> = []
  let start = -1
  for (let x = Math.floor(r.x); x <= r.x + r.w; x++) {
    let ink = false
    for (let y = Math.floor(r.y); y <= r.y + r.h && !ink; y++) ink = luma(...px(img, x, y)) < 120
    if (ink && start < 0) start = x
    if (!ink && start >= 0) {
      runs.push({ from: start, to: x - 1 })
      start = -1
    }
  }
  if (start >= 0) runs.push({ from: start, to: Math.floor(r.x + r.w) })
  return runs
}

function inkRows(img: RgbaImage, r: Rect): { top: number; bottom: number } {
  let top = Infinity
  let bottom = -Infinity
  for (let y = Math.floor(r.y); y <= r.y + r.h; y++) {
    for (let x = Math.floor(r.x); x <= r.x + r.w; x++) {
      if (luma(...px(img, x, y)) < 120) {
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        break
      }
    }
  }
  return { top, bottom }
}

function average(img: RgbaImage, r: Rect, test: (c: [number, number, number]) => boolean): [number, number, number] {
  const acc = [0, 0, 0]
  let n = 0
  for (let y = Math.floor(r.y); y < r.y + r.h; y++) {
    for (let x = Math.floor(r.x); x < r.x + r.w; x++) {
      const c = px(img, x, y)
      if (!test(c)) continue
      acc[0] += c[0]
      acc[1] += c[1]
      acc[2] += c[2]
      n++
    }
  }
  return n ? [acc[0] / n, acc[1] / n, acc[2] / n].map(Math.round) as [number, number, number] : [60, 60, 60]
}

const hex = (c: [number, number, number]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('')

async function solid(w: number, h: number, c: [number, number, number]): Promise<Buffer> {
  return sharp({ create: { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)), channels: 4, background: { r: c[0], g: c[1], b: c[2], alpha: 1 } } })
    .png()
    .toBuffer()
}

/** 원본 글자 높이에 맞춘 "익명" 글자 이미지 */
async function label(text: string, height: number, color: [number, number, number]): Promise<Buffer> {
  const big = await sharp({ text: { text: `<span foreground="${hex(color)}">${text}</span>`, font: 'Pretendard Medium 96', fontfile: FONT, rgba: true } })
    .png()
    .toBuffer()
  return sharp(await sharp(big).trim().toBuffer()).resize({ height: Math.max(1, Math.round(height)) }).png().toBuffer()
}

export async function anonymize(input: string, output: string): Promise<void> {
  const img = await loadImage(input)
  const found = locatePanel(img)
  if (found.kind !== 'report' || !found.rect) throw new Error(`${input}: 전투 리포트 패널을 찾지 못했어요`)
  const view = new PanelView(img, found.rect)
  const overlays: OverlayOptions[] = []

  for (const side of ['left', 'right'] as const) {
    const line = view.toSource(NAME_LINE[side])
    const runs = inkRuns(img, line)
    // "Lv.90" 글자 사이 틈은 좁고, 레벨과 닉네임 사이 빈칸은 넓다 → 처음으로 넓은 틈 뒤가 닉네임
    const minGap = 9 * view.scale
    const nameIdx = runs.findIndex((r, i) => i > 0 && r.from - runs[i - 1].to - 1 >= minGap)
    if (nameIdx < 0) continue
    const nameFrom = runs[nameIdx].from
    const rows = inkRows(img, line)
    const textH = rows.bottom - rows.top + 1
    const bg = average(img, { x: line.x + line.w - 24 * view.scale, y: rows.top, w: 20 * view.scale, h: textH }, () => true)
    const ink = average(img, { x: runs[0].from, y: rows.top, w: runs[nameIdx - 1].to - runs[0].from, h: textH }, (c) => luma(...c) < 110)
    // 닉네임 자리를 배경색으로 덮고(긴 닉네임까지 덮도록 줄 끝까지) "익명"을 같은 높이로 쓴다
    const pad = 3 * view.scale
    overlays.push({
      input: await solid(line.x + line.w - (nameFrom - pad), textH + pad * 2, bg),
      left: Math.round(nameFrom - pad),
      top: Math.round(rows.top - pad),
    })
    // 한글 "익명"은 레벨 숫자보다 살짝 높게 그려지므로 줄 전체 높이에 맞춘다
    const text = await label('익명', textH, ink)
    overlays.push({ input: text, left: Math.round(nameFrom), top: Math.round(rows.top) })
  }

  const outer = cleanOuterLeftOverlay(img, view)
  if (outer) overlays.push(outer)
  const cleaned = cleanOverlay(img, view, Boolean(outer))
  if (cleaned) overlays.push(cleaned)
  // 같은 경로로 읽고 쓰지 못하므로 메모리 버퍼로 만든 뒤 저장한다
  const base = sharp(input).composite(overlays)
  const buf = output.toLowerCase().endsWith('.webp') ? await base.webp({ lossless: true }).toBuffer() : await base.png().toBuffer()
  writeFileSync(output, buf)
}

/**
 * 디스코드 오버레이는 모니터 화면 왼쪽에 붙어 있어서 해상도마다 패널 기준 위치가 다르다.
 * 패널 왼쪽 여백에서 "원래 있어야 할 색"(배경, 또는 구분선이 지나는 줄이면 그 선의 색)과 다른 픽셀을 찾아
 * 그 범위를 원래 색으로 다시 칠한다.
 * - 16:9 등 바깥 여백에 오버레이가 없는 경우: 칼·방패 아이콘 아래(y>=216)만 지워 아이콘·Win/Lose 글자를 1픽셀도 건드리지 않는다.
 * - 4:3 등 바깥 여백까지 오버레이가 걸친 경우: y>=185로 확장하되 칼/방패의 파란색과 Win 글자의 금색/외곽선은 보존한다.
 */
function cleanOverlay(img: RgbaImage, view: PanelView, expandUp: boolean): OverlayOptions | null {
  const area = view.toSource(expandUp ? { x: 0, y: 185, w: 156, h: 165 } : OVERLAY)
  const lineStartX = view.toSource({ x: 50, y: 0, w: 1, h: 1 }).x
  const roleBottomY = view.toSource({ x: 0, y: 216, w: 1, h: 1 }).y
  const isBlueIcon = (c: [number, number, number]) => c[2] > 140 && c[2] - c[0] > 30
  const dist = (a: [number, number, number], b: [number, number, number]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])
  const y0 = Math.floor(area.y)
  const y1 = Math.ceil(area.y + area.h)
  const x0 = Math.max(0, Math.floor(view.panel.x))
  const x1 = Math.ceil(area.x + area.w)
  // 줄마다 원래 색: 오른쪽 여러 열(기준 x 300~820)의 중앙값. 딜량 라벨처럼 좁은 요소가 끼어도 흔들리지 않는다
  const probes = Array.from({ length: 27 }, (_, i) => Math.round(view.toSource({ x: 300 + i * 20, y: 0, w: 1, h: 1 }).x))
  const rowColor = new Map<number, [number, number, number]>()
  const median = (y: number): [number, number, number] => {
    let c = rowColor.get(y)
    if (!c) {
      const samples = probes.map((x) => px(img, x, y))
      c = [0, 1, 2].map((k) => samples.map((s) => s[k]).sort((a, b) => a - b)[samples.length >> 1]) as [number, number, number]
      rowColor.set(y, c)
    }
    return c
  }
  const bg = median(Math.round(view.toSource({ x: 0, y: 330, w: 1, h: 1 }).y))
  // 구분선은 패널을 가로지르는 한 가지 색의 줄이다: 대부분의 열이 같은 색일 때만 선으로 본다
  // (호감도 배지 테두리처럼 일부 구간에만 있는 색을 선으로 착각해 왼쪽 끝까지 긋지 않도록)
  const isLineRow = new Map<number, boolean>()
  const lineRow = (y: number) => {
    let v = isLineRow.get(y)
    if (v === undefined) {
      const m = median(y)
      const agree = probes.filter((x) => dist(px(img, x, y), m) <= 20).length
      v = dist(m, bg) > 12 && agree >= probes.length * 0.85
      isLineRow.set(y, v)
    }
    return v
  }
  // 구분선이 지나는 줄은 선의 색(선은 기준 x 50부터 시작), 아니면 배경색
  const expected = (x: number, y: number): [number, number, number] => (lineRow(y) && x >= lineStartX ? median(y) : bg)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (expandUp && y < roleBottomY && isBlueIcon(px(img, x, y))) continue
      if (dist(px(img, x, y), expected(x, y)) > 35) {
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
      }
    }
  }
  if (!Number.isFinite(minX)) return null
  const pad = Math.round(4 * view.scale)
  const left = Math.max(x0, minX - pad)
  const top = Math.max(0, minY - pad)
  const w = Math.min(img.width, maxX + pad) - left + 1
  const h = Math.min(img.height, maxY + pad) - top + 1
  const raw = Buffer.alloc(w * h * 4)
  const resultLeftX = view.toSource({ x: 152, y: 0, w: 1, h: 1 }).x
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = left + x
      const sy = top + y
      const cur = px(img, sx, sy)
      let keep = false
      if (expandUp && sy < roleBottomY) {
        if (isBlueIcon(cur)) keep = true
        else if (sx >= resultLeftX) {
          // Win 글자의 금색/검은 외곽선 근처는 남긴다
          const mx = Math.max(cur[0], cur[1], cur[2])
          const mn = Math.min(cur[0], cur[1], cur[2])
          if (mx - mn > 30) keep = true
        }
      }
      const c = keep ? cur : expected(sx, sy)
      raw.set([c[0], c[1], c[2], 255], (y * w + x) * 4)
    }
  }
  return { input: raw, raw: { width: w, height: h, channels: 4 }, left, top }
}

/**
 * 4:3 등 패널 왼쪽 바깥에 어두운 여백이 있는 화면에서, 바깥으로 삐져나온 디스코드 오버레이 아바타를 지운다.
 * 각 열마다 위쪽·아래쪽 깨끗한 배경 픽셀을 선형 보간해 어두운 배경을 유지한다.
 */
function cleanOuterLeftOverlay(img: RgbaImage, view: PanelView): OverlayOptions | null {
  const outerW = Math.floor(view.panel.x)
  if (outerW <= 0) return null
  const span = view.toSource({ x: 0, y: OUTER_OVERLAY_Y.y, w: 1, h: OUTER_OVERLAY_Y.h })
  const y0 = Math.max(0, Math.floor(span.y))
  const y1 = Math.min(img.height - 1, Math.ceil(span.y + span.h))
  const yTop = Math.max(0, y0 - 15)
  const yBot = Math.min(img.height - 1, y1 + 15)
  // 실제로 바깥 여백에 오버레이(위·아래 보간 배경색과 크게 다른 픽셀)가 있는지 확인
  let hit = false
  for (let y = y0; y <= y1 && !hit; y++) {
    const t = (y - yTop) / Math.max(1, yBot - yTop)
    for (let x = 0; x < outerW; x++) {
      const a = px(img, x, yTop)
      const b = px(img, x, yBot)
      const c = px(img, x, y)
      const d = Math.abs(c[0] - (a[0] + (b[0] - a[0]) * t)) + Math.abs(c[1] - (a[1] + (b[1] - a[1]) * t)) + Math.abs(c[2] - (a[2] + (b[2] - a[2]) * t))
      if (d > 40) {
        hit = true
        break
      }
    }
  }
  if (!hit) return null
  const w = outerW
  const h = y1 - y0 + 1
  const raw = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    const t = (y0 + y - yTop) / Math.max(1, yBot - yTop)
    for (let x = 0; x < w; x++) {
      const a = px(img, x, yTop)
      const b = px(img, x, yBot)
      const r = Math.round(a[0] + (b[0] - a[0]) * t)
      const g = Math.round(a[1] + (b[1] - a[1]) * t)
      const bl = Math.round(a[2] + (b[2] - a[2]) * t)
      raw.set([r, g, bl, 255], (y * w + x) * 4)
    }
  }
  return { input: raw, raw: { width: w, height: h, channels: 4 }, left: 0, top: y0 }
}

if (process.argv[1]?.endsWith('anonymize.mts')) {
  const args = process.argv.slice(2)
  for (let i = 0; i + 1 < args.length; i += 2) {
    await anonymize(args[i], args[i + 1])
    console.log('saved', args[i + 1])
  }
}
