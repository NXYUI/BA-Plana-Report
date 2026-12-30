// 학생 뽑기의 그림 (pages/GachaPage.tsx): 슬롯 창에 넣을 상반신을 미리 잘라 두고, 멈추면 원본 해상도로 다시 그린다.
// 278장을 한 프레임마다 그대로 바꾸면 매번 불러오고 풀어 깜빡이고 메모리도 많이 든다: 창 크기의 절반 해상도로 잘라 둔 그림(약 0.15MB씩)만 돌린다.
// 그림은 /ba-data/·badata://에서 바이트로 받아 그린다 (캔버스가 오염되지 않아 공유 그림으로 내보낼 수 있다).

import { dataUrl } from '../../../preload/api'
import { portraitPath } from '../../../shared/bond'
import { faceAnchor, placePortrait } from '../../../shared/portrait'

/** 슬롯 창 (CSS px) 과 얼굴 자리: 시안 mockups/학생 뽑기 (10-29)/A 슬롯 창 */
export const SLOT = { w: 460, h: 640, face: 0.2, fx: 0.5, fy: 0.27 }

export async function loadPortrait(id: number): Promise<ImageBitmap> {
  const res = await fetch(dataUrl(portraitPath(id)))
  if (!res.ok) throw new Error(`그림을 읽지 못했어요 (${res.status})`)
  return createImageBitmap(await res.blob())
}

function canvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** 칸(w×h)에 얼굴 기준으로 그린다 (칸 밖은 잘린다) */
export function drawPortrait(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, img: ImageBitmap, id: number, w: number, h: number, x = 0, y = 0) {
  const p = placePortrait(faceAnchor(id), { w: img.width, h: img.height }, { w, h }, { face: SLOT.face * h, fx: SLOT.fx, fy: SLOT.fy })
  g.drawImage(img, x + p.left, y + p.top, p.width, p.height)
}

/** 돌릴 때 쓰는 작은 그림: 창 크기의 scale배로 잘라 둔다 */
export async function slotFrame(img: ImageBitmap, id: number, scale = 0.5): Promise<ImageBitmap> {
  const w = Math.round(SLOT.w * scale)
  const h = Math.round(SLOT.h * scale)
  const c = canvas(w, h)
  const g = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  g.imageSmoothingQuality = 'high'
  drawPortrait(g, img, id, w, h)
  return createImageBitmap(c)
}

function roundRect(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.roundRect(x, y, w, h, r)
}

/** 띄어쓰기 단위로 줄을 나누고, 한 낱말이 너무 길면 글자 단위로 */
function wrap(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, width: number, max: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (g.measureText(next).width <= width) {
      line = next
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const ch of word) {
      if (g.measureText(line + ch).width > width) {
        lines.push(line)
        line = ''
      }
      line += ch
    }
  }
  if (line) lines.push(line)
  if (lines.length > max) {
    const cut = lines.slice(0, max)
    cut[max - 1] = `${cut[max - 1].slice(0, -1)}…`
    return cut
  }
  return lines
}

export interface ShareInfo {
  id: number
  name: string
  star: number | null
  school: string | null
  club: string | null
  line: string | null
}

/**
 * 공유 그림 (1200×630 PNG): 왼쪽 슬롯 창(상반신), 오른쪽 성급·이름·학교·동아리·모집 대사, 아래에 출처.
 * 화면 테마와 상관없이 밝은 색으로 그린다
 */
export async function shareCard(info: ShareInfo, font: string): Promise<Uint8Array> {
  const W = 1200
  const H = 630
  const c = canvas(W, H)
  const g = c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  const bg = g.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, '#ffffff')
  bg.addColorStop(1, '#e0e7ff')
  g.fillStyle = bg
  g.fillRect(0, 0, W, H)
  // 슬롯 창
  const win = { x: 64, y: 40, w: 395, h: 550 }
  g.save()
  roundRect(g, win.x, win.y, win.w, win.h, 28)
  const wbg = g.createRadialGradient(win.x + win.w / 2, win.y + win.h * 0.2, 10, win.x + win.w / 2, win.y + win.h * 0.2, win.h)
  wbg.addColorStop(0, '#e0f2fe')
  wbg.addColorStop(0.55, '#eef2ff')
  wbg.addColorStop(1, '#f1f5f9')
  g.fillStyle = wbg
  g.fill()
  g.clip()
  const img = await loadPortrait(info.id)
  g.imageSmoothingQuality = 'high'
  drawPortrait(g, img, info.id, win.w, win.h, win.x, win.y)
  img.close()
  g.restore()
  g.lineWidth = 4
  g.strokeStyle = '#93c5fd'
  roundRect(g, win.x - 2, win.y - 2, win.w + 4, win.h + 4, 30)
  g.stroke()
  // 오른쪽 글
  const x = 520
  let y = 120
  g.textBaseline = 'alphabetic'
  if (info.star) {
    g.fillStyle = '#f59e0b'
    g.font = `700 34px ${font}`
    g.fillText('★'.repeat(info.star), x, y)
    y += 82
  } else y += 40
  g.fillStyle = '#0f172a'
  g.font = `750 72px ${font}`
  g.fillText(info.name, x, y)
  y += 52
  g.font = `600 24px ${font}`
  let tx = x
  for (const tag of [info.school, info.club].filter((t): t is string => !!t)) {
    const tw = g.measureText(tag).width + 28
    g.fillStyle = '#e9eef6'
    roundRect(g, tx, y - 30, tw, 42, 8)
    g.fill()
    g.fillStyle = '#0f172a'
    g.fillText(tag, tx + 14, y)
    tx += tw + 10
  }
  y += 44
  if (info.line) {
    g.font = `500 30px ${font}`
    const lines = wrap(g, info.line, 560, 4)
    const bh = 70 + lines.length * 44
    g.fillStyle = '#ffffff'
    roundRect(g, x, y, 616, bh, 20)
    g.fill()
    g.lineWidth = 2
    g.strokeStyle = '#bfdbfe'
    g.stroke()
    g.fillStyle = '#1e40af'
    g.font = `700 20px ${font}`
    g.fillText(info.name, x + 28, y + 40)
    g.fillStyle = '#0f172a'
    g.font = `500 30px ${font}`
    lines.forEach((l, i) => g.fillText(l, x + 28, y + 84 + i * 44))
  }
  // 출처 (그림·대사의 권리)
  g.fillStyle = '#64748b'
  g.font = `600 20px ${font}`
  g.fillText('BA Plana Report · 학생 뽑기', x, H - 64)
  g.font = `450 16px ${font}`
  g.fillText('Blue Archive © NEXON Games · 그림·대사: SchaleDB', x, H - 38)
  const blob = c instanceof HTMLCanvasElement ? await new Promise<Blob>((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('그림을 만들지 못했어요'))), 'image/png')) : await c.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await blob.arrayBuffer())
}
