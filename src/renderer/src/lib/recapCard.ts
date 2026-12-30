// 시즌 결산 그림 (사용자가 고른 시안: mockups/시즌 결산·모모톡 (10-29)/결산 B 샬레 활동 보고서 - 공유 그림).
// 1200×630 캔버스 하나를 결산 창의 미리 보기와 "이미지로 저장"(PNG)에 함께 쓴다. 화면 테마와 상관없이 밝은 색으로 그린다.
// 그림은 /ba-data/·badata://에서 바이트로 받아 그린다 (캔버스가 오염되지 않아 PNG로 내보낼 수 있다, lib/slot.ts와 같다).

import { dataUrl } from '../../../preload/api'
import { faceAnchor, placePortrait } from '../../../shared/portrait'
import { type SeasonRecap, winRate } from '../../../shared/recap'
import { parseCompositionKey } from '../../../shared/stats'
import { loadPortrait } from './slot'

export const RECAP_W = 1200
export const RECAP_H = 630

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface RecapStudentView {
  name: string
  /** 학생 아이콘 (받지 못했으면 null) */
  icon: ImageBitmap | null
  /** 인연 랭크 (모든 시즌, src/shared/bondRank.ts) */
  rank: number
}

export interface RecapDraw {
  season: string
  /** "2026.10.01 – 10.28" */
  period: string
  server: string
  recap: SeasonRecap
  students: Map<string, RecapStudentView>
  /** 당번 의견 (당번을 끄면 없음) */
  duty: { id: number; name: string; line: string; face: ImageBitmap | null } | null
}

// 시안의 아이콘 (lucide: clipboard-list, users, trophy, heart). 24칸 기준 선 그림
const ICONS: Record<'clipboard' | 'users' | 'trophy' | 'heart', Array<string | { cx: number; cy: number; r: number } | { x: number; y: number; w: number; h: number; r: number }>> = {
  clipboard: [{ x: 8, y: 2, w: 8, h: 4, r: 1 }, 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M12 11h4', 'M12 16h4', 'M8 11h.01', 'M8 16h.01'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M16 3.128a4 4 0 0 1 0 7.744', 'M22 21v-2a4 4 0 0 0-3-3.87', { cx: 9, cy: 7, r: 4 }],
  trophy: [
    'M10 14.66V17a1 1 0 0 1-1 1 2 2 0 0 0-2 2v2',
    'M14 14.66V17a1 1 0 0 0 1 1 2 2 0 0 1 2 2v2',
    'M17.916 10H19.5A2.5 2.5 0 0 0 22 7.5V5a1 1 0 0 0-1-1h-3',
    'M4 22h16',
    'M6 9a6 6 0 0 0 12 0V3a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z',
    'M6.084 10H4.5A2.5 2.5 0 0 1 2 7.5V5a1 1 0 0 1 1-1h3',
  ],
  heart: ['M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5'],
}

function icon(g: G, name: keyof typeof ICONS, x: number, y: number, size: number, color: string, fill = false) {
  g.save()
  g.translate(x, y)
  g.scale(size / 24, size / 24)
  g.strokeStyle = color
  g.fillStyle = color
  g.lineWidth = 2
  g.lineCap = 'round'
  g.lineJoin = 'round'
  for (const part of ICONS[name]) {
    const p = new Path2D()
    if (typeof part === 'string') p.addPath(new Path2D(part))
    else if ('cx' in part) p.arc(part.cx, part.cy, part.r, 0, Math.PI * 2)
    else p.roundRect(part.x, part.y, part.w, part.h, part.r)
    if (fill) g.fill(p)
    g.stroke(p)
  }
  g.restore()
}

/** 글자를 폭에 맞춰 자른다 (넘치면 …) */
function fit(g: G, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text
  let t = text
  while (t.length > 1 && g.measureText(`${t}…`).width > width) t = t.slice(0, -1)
  return `${t}…`
}

/** 이어 쓰기: 글자 조각들을 왼쪽부터 (조각마다 글꼴·색), 끝 x를 돌려준다 */
function runs(g: G, x: number, y: number, parts: Array<{ text: string; font: string; color: string; gap?: number }>): number {
  for (const p of parts) {
    x += p.gap ?? 0
    g.font = p.font
    g.fillStyle = p.color
    g.fillText(p.text, x, y)
    x += g.measureText(p.text).width
  }
  return x
}

function studentIcon(g: G, img: ImageBitmap | null, x: number, y: number, size: number, r = 8) {
  g.save()
  g.beginPath()
  g.roundRect(x, y, size, size, r)
  g.fillStyle = '#e2e8f0'
  g.fill()
  g.clip()
  if (img) g.drawImage(img, x, y, size, size)
  g.restore()
}

const monthDay = (d: string) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일`
const dotDate = (d: string) => `${d.slice(5, 7)}.${d.slice(8, 10)}`

/** 결산 그림을 그린다 (g는 1200×630 좌표. 미리 보기는 배율을 걸고 부른다) */
export function drawRecap(g: G, v: RecapDraw, font: string) {
  const W = RECAP_W
  const H = RECAP_H
  const r = v.recap
  const ink = '#0f172a'
  const sub = '#475569'
  const blue = '#1e40af'
  const line = '#e2e8f0'
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, W, H)
  const band = g.createLinearGradient(0, 0, W, 0)
  band.addColorStop(0, '#1e40af')
  band.addColorStop(1, '#38bdf8')
  g.fillStyle = band
  g.fillRect(0, 0, W, 10)
  g.textBaseline = 'alphabetic'

  // 머리: 제목과 문서 칸
  const L = 44
  const R = W - 44
  g.font = `700 14px ${font}`
  g.fillStyle = blue
  g.fillText('샬레 · 전술대항전', L, 62)
  g.font = `800 34px ${font}`
  g.fillStyle = ink
  if ('letterSpacing' in g) g.letterSpacing = '-0.7px'
  g.fillText(fit(g, `활동 보고서 · ${v.season}`, 690), L, 104)
  if ('letterSpacing' in g) g.letterSpacing = '0px'
  const doc: Array<[string, string]> = [
    ['보고 기간', v.period],
    ['서버', v.server],
    ['작성', 'BA Plana Report'],
  ]
  g.font = `700 13px ${font}`
  const lw = Math.max(...doc.map(([k]) => g.measureText(k).width)) + 20
  g.font = `500 13px ${font}`
  const vw = Math.max(...doc.map(([, x]) => g.measureText(x).width)) + 20
  const rowH = 27
  const dx = R - lw - vw
  const dy = 34
  g.fillStyle = '#f1f5f9'
  g.fillRect(dx, dy, lw, rowH * 3)
  g.strokeStyle = '#cbd5e1'
  g.lineWidth = 1
  for (let i = 1; i < 3; i++) {
    g.beginPath()
    g.moveTo(dx, dy + rowH * i + 0.5)
    g.lineTo(R, dy + rowH * i + 0.5)
    g.stroke()
  }
  g.beginPath()
  g.moveTo(dx + lw + 0.5, dy)
  g.lineTo(dx + lw + 0.5, dy + rowH * 3)
  g.stroke()
  g.strokeStyle = '#94a3b8'
  g.strokeRect(dx + 0.5, dy + 0.5, lw + vw - 1, rowH * 3 - 1)
  doc.forEach(([k, x], i) => {
    g.font = `700 13px ${font}`
    g.fillStyle = sub
    g.fillText(k, dx + 10, dy + rowH * i + 18)
    g.font = `500 13px ${font}`
    g.fillStyle = ink
    g.fillText(x, dx + lw + 10, dy + rowH * i + 18)
  })
  g.fillStyle = ink
  g.fillRect(L, 134, R - L, 2)

  // 왼쪽: 활동 기록
  const top = 166
  g.font = `800 14px ${font}`
  icon(g, 'clipboard', L, top - 12, 15, blue)
  g.fillStyle = blue
  g.fillText('활동 기록 (내 편)', L + 21, top)
  const small = (text: string) => ({ text, font: `500 14px ${font}`, color: sub, gap: 6 })
  const bold = (text: string, color = ink) => ({ text, font: `700 16px ${font}`, color })
  const rows: Array<[string, (y: number) => void]> = [
    ['출전', (y) => runs(g, L + 134, y, [bold(`${r.games}판`)])],
    ['결과', (y) => runs(g, L + 134, y, [bold(`${r.wins}승`, '#15803d'), { ...bold(`${r.losses}패`, '#b91c1c'), gap: 5 }, small(`승률 ${winRate(r)}`)])],
    ['공격', (y) => runs(g, L + 134, y, [bold(`${r.attack.wins}승 ${r.attack.losses}패`), small(winRate(r.attack))])],
    ['방어', (y) => runs(g, L + 134, y, [bold(`${r.defense.wins}승 ${r.defense.losses}패`), small(winRate(r.defense))])],
    ['함께한 학생', (y) => runs(g, L + 134, y, [bold(`${r.students}명`)])],
    ['가장 바빴던 날', (y) => (r.busiest ? runs(g, L + 134, y, [bold(monthDay(r.busiest.date)), small(`${r.busiest.games}판`)]) : runs(g, L + 134, y, [bold('–')]))],
    [
      '최고 딜량',
      (y) => {
        const t = r.topDamage
        if (!t) return runs(g, L + 134, y, [bold('–')])
        const s = v.students.get(t.key)
        studentIcon(g, s?.icon ?? null, L + 134, y - 20, 28, 6)
        runs(g, L + 134 + 36, y, [bold(t.damage.toLocaleString('ko-KR')), small(`${s?.name ?? ''} · ${dotDate(t.date)}`)])
      },
    ],
  ]
  rows.forEach(([label, draw], i) => {
    const y0 = top + 8 + i * 40
    g.font = `600 16px ${font}`
    g.fillStyle = sub
    g.fillText(label, L + 4, y0 + 26)
    draw(y0 + 26)
    g.fillStyle = line
    g.fillRect(L, y0 + 39, 500, 1)
  })

  // 오른쪽: 함께한 학생
  const RX = L + 500 + 36
  const RW = R - RX
  g.font = `800 14px ${font}`
  icon(g, 'users', RX, top - 12, 15, blue)
  g.fillStyle = blue
  g.fillText('함께한 학생', RX + 21, top)
  const most = r.top[0]?.games ?? 1
  const nameW = 100
  const valueW = 128
  const barX = RX + 22 + 10 + 40 + 10 + nameW + 10
  const barW = RW - (barX - RX) - 10 - valueW
  r.top.forEach((t, i) => {
    const y0 = top + 8 + i * 44
    const cy = y0 + 22
    const s = v.students.get(t.key)
    g.font = `italic 800 18px ${font}`
    g.fillStyle = blue
    g.textAlign = 'center'
    g.fillText(String(i + 1), RX + 11, cy + 7)
    g.textAlign = 'left'
    studentIcon(g, s?.icon ?? null, RX + 32, cy - 20, 40)
    g.font = `700 15px ${font}`
    g.fillStyle = ink
    g.fillText(fit(g, s?.name ?? t.key, nameW), RX + 82, cy + 5)
    g.fillStyle = '#e0f2fe'
    g.beginPath()
    g.roundRect(barX, cy - 4, barW, 8, 4)
    g.fill()
    g.fillStyle = '#38bdf8'
    g.beginPath()
    g.roundRect(barX, cy - 4, Math.max(8, (barW * t.games) / most), 8, 4)
    g.fill()
    // 판·승률, 인연 랭크 (오른쪽 맞춤)
    g.font = `700 14px ${font}`
    const rank = String(s?.rank ?? 0)
    const rw = g.measureText(rank).width
    g.fillStyle = '#be123c'
    g.fillText(rank, R - rw, cy + 5)
    icon(g, 'heart', R - rw - 15, cy - 6, 12, '#be123c', true)
    g.font = `500 14px ${font}`
    g.fillStyle = sub
    const stat = `${t.games}판 · ${Math.round((t.wins / t.games) * 100)}%`
    g.fillText(stat, R - rw - 20 - g.measureText(stat).width, cy + 5)
    g.fillStyle = line
    g.fillRect(RX, y0 + 43, RW, 1)
  })
  if (r.bestTeam) {
    const y = top + 8 + 5 * 44 + 32
    g.font = `800 14px ${font}`
    icon(g, 'trophy', RX, y - 12, 15, blue)
    g.fillStyle = blue
    g.fillText('가장 많이 이긴 편성', RX + 21, y)
    let x = RX + 21 + g.measureText('가장 많이 이긴 편성').width + 14
    const { strikers, specials } = parseCompositionKey(r.bestTeam.key)
    const draw = (keys: string[]) => {
      for (const k of keys) {
        studentIcon(g, k === '-' ? null : (v.students.get(k)?.icon ?? null), x, y - 23, 36)
        x += 40
      }
    }
    draw(strikers)
    g.fillStyle = line
    g.fillRect(x + 1, y - 18, 1, 26)
    x += 8
    draw(specials)
    g.font = `700 15px ${font}`
    g.fillStyle = ink
    g.fillText(`${r.bestTeam.wins}승 ${r.bestTeam.losses}패`, x + 10, y)
  }

  // 당번 의견 (확인 도장)
  if (v.duty) {
    const bx = L
    const bw = R - L
    const bh = 110
    const by = H - 46 - bh
    g.save()
    g.beginPath()
    g.roundRect(bx + 0.5, by + 0.5, bw - 1, bh - 1, 12)
    g.fillStyle = '#f0f9ff'
    g.fill()
    g.setLineDash([5, 4])
    g.strokeStyle = '#93c5fd'
    g.stroke()
    g.restore()
    const fx = bx + 18
    const fy = by + (bh - 76) / 2
    g.save()
    g.beginPath()
    g.arc(fx + 38, fy + 38, 38, 0, Math.PI * 2)
    g.fillStyle = '#e0f2fe'
    g.fill()
    g.clip()
    if (v.duty.face) {
      // 시안 data-face=0.42, fx 0.5, fy 0.44
      const p = placePortrait(faceAnchor(v.duty.id), { w: v.duty.face.width, h: v.duty.face.height }, { w: 76, h: 76 }, { face: 0.42 * 76, fx: 0.5, fy: 0.44 })
      g.drawImage(v.duty.face, fx + p.left, fy + p.top, p.width, p.height)
    }
    g.restore()
    g.lineWidth = 3
    g.strokeStyle = '#ffffff'
    g.beginPath()
    g.arc(fx + 38, fy + 38, 37, 0, Math.PI * 2)
    g.stroke()
    g.lineWidth = 2
    g.strokeStyle = '#38bdf8'
    g.beginPath()
    g.arc(fx + 38, fy + 38, 40, 0, Math.PI * 2)
    g.stroke()
    const tx = fx + 76 + 16
    g.font = `800 13px ${font}`
    g.fillStyle = blue
    g.fillText(`당번 의견 · ${v.duty.name}`, tx, by + 44)
    g.font = `650 19px ${font}`
    g.fillStyle = ink
    g.fillText(fit(g, v.duty.line, bw - (tx - bx) - 130), tx, by + 72)
    // 도장
    g.save()
    g.translate(bx + bw - 18 - 42, by + bh / 2)
    g.rotate((-12 * Math.PI) / 180)
    g.globalAlpha = 0.85
    g.lineWidth = 3
    g.strokeStyle = '#e11d48'
    g.beginPath()
    g.arc(0, 0, 40.5, 0, Math.PI * 2)
    g.stroke()
    g.fillStyle = '#e11d48'
    g.font = `800 15px ${font}`
    g.textAlign = 'center'
    g.fillText('확인', 0, -3)
    g.fillText(fit(g, v.duty.name, 66), 0, 15)
    g.restore()
  }

  // 출처 (그림·대사의 권리)
  g.font = `450 12px ${font}`
  g.fillStyle = '#64748b'
  const credit = 'Blue Archive © NEXON Games · 학생 그림 SchaleDB · BA Plana Report'
  g.fillText(credit, W - 36 - g.measureText(credit).width, H - 18)
}

/** 그리는 데 필요한 그림(학생 아이콘, 당번 상반신)을 받는다. 받지 못한 그림은 빈 칸으로 */
export async function loadRecapImages(
  iconPaths: Map<string, string>,
  duty: { id: number; name: string; line: string } | null,
): Promise<{ icons: Map<string, ImageBitmap | null>; duty: RecapDraw['duty'] }> {
  const icons = new Map<string, ImageBitmap | null>()
  await Promise.all(
    [...iconPaths].map(async ([key, path]) => {
      try {
        const res = await fetch(dataUrl(path))
        icons.set(key, res.ok ? await createImageBitmap(await res.blob()) : null)
      } catch {
        icons.set(key, null)
      }
    }),
  )
  let face: ImageBitmap | null = null
  if (duty) {
    const ok = await window.api.ensurePortraits([duty.id]).catch(() => [] as number[])
    if (ok.includes(duty.id)) face = await loadPortrait(duty.id).catch(() => null)
  }
  return { icons, duty: duty ? { ...duty, face } : null }
}

/** 1200×630 PNG */
export async function recapPng(v: RecapDraw, font: string): Promise<Uint8Array> {
  const c = document.createElement('canvas')
  c.width = RECAP_W
  c.height = RECAP_H
  const g = c.getContext('2d')
  if (!g) throw new Error('그림을 만들지 못했어요')
  drawRecap(g, v, font)
  const blob = await new Promise<Blob>((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('그림을 만들지 못했어요'))), 'image/png'))
  return new Uint8Array(await blob.arrayBuffer())
}
