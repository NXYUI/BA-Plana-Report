// 학생 전신 일러스트의 얼굴 위치 스냅숏 (src/shared/portrait-anchors.json).
// SchaleDB collection 그림(얼굴 근접)의 가운데를 전신 일러스트(portrait)에서 여러 배율로 찾는다(정규화 상호상관, 성긴 탐색 → 세밀 탐색).
// 당번·학생 뽑기가 이 값으로 상반신·얼굴을 자른다. 값이 없는 학생(새 학생, 점수가 낮은 학생)은 평균 위치를 쓴다 (src/shared/portrait.ts).
// 그림은 tests/.cache/portraits에 받아 두고 다시 받지 않는다. 확인용 모음 그림을 tests/.cache/portrait-anchors/에 만든다(점수 낮은 순).
// 사용: npx tsx scripts/portrait-anchors.mts [Id ...]   (Id를 주면 그 학생만 다시 계산해 기존 값에 합친다)

import sharp from 'sharp'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const OUT = resolve('src/shared/portrait-anchors.json')
const CACHE = resolve('tests/.cache/portraits')
const SHEETS = resolve('tests/.cache/portrait-anchors')
const HEADERS = { 'user-agent': 'BA-Plana-Report portrait anchors (+https://github.com/NXYUI/BA-Plana-Report)' }
/** 이보다 낮으면 믿지 않고 평균 위치를 쓴다 (시험에서 맞은 것은 0.87 이상) */
const MIN_SCORE = 0.7
/** 계산 방식이 바뀌면 올린다 (스냅숏에 적어 둔다) */
const ALGO = 1
mkdirSync(CACHE, { recursive: true })
mkdirSync(SHEETS, { recursive: true })

async function download(url: string, file: string): Promise<Buffer> {
  if (existsSync(file)) return readFileSync(file)
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  const b = Buffer.from(await res.arrayBuffer())
  writeFileSync(file, b)
  return b
}

interface Gray {
  d: Float64Array
  w: number
  h: number
}
async function gray(input: Buffer, w: number, h: number): Promise<Gray> {
  const { data, info } = await sharp(input).flatten({ background: '#808080' }).resize(w, h, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true })
  return { d: Float64Array.from(data), w: info.width, h: info.height }
}
/** 그림의 누적 합(평균·분산을 칸마다 바로 구하려고) */
function integral(P: Gray) {
  const W = P.w + 1
  const s = new Float64Array(W * (P.h + 1))
  const q = new Float64Array(W * (P.h + 1))
  for (let y = 0; y < P.h; y++) {
    let rs = 0
    let rq = 0
    for (let x = 0; x < P.w; x++) {
      const v = P.d[y * P.w + x]
      rs += v
      rq += v * v
      s[(y + 1) * W + x + 1] = s[y * W + x + 1] + rs
      q[(y + 1) * W + x + 1] = q[y * W + x + 1] + rq
    }
  }
  const box = (a: Float64Array, x: number, y: number, w: number, h: number) => a[(y + h) * W + x + w] - a[y * W + x + w] - a[(y + h) * W + x] + a[y * W + x]
  return { sum: (x: number, y: number, w: number, h: number) => box(s, x, y, w, h), sq: (x: number, y: number, w: number, h: number) => box(q, x, y, w, h) }
}
interface Tpl extends Gray {
  mean: number
  norm: number
}
function tpl(T: Gray): Tpl {
  let s = 0
  for (const v of T.d) s += v
  const mean = s / T.d.length
  let n = 0
  for (let i = 0; i < T.d.length; i++) {
    T.d[i] -= mean
    n += T.d[i] * T.d[i]
  }
  return { ...T, mean, norm: Math.sqrt(n) }
}
function score(P: Gray, I: ReturnType<typeof integral>, T: Tpl, x0: number, y0: number): number {
  const n = T.w * T.h
  const sp = I.sum(x0, y0, T.w, T.h)
  const vp = I.sq(x0, y0, T.w, T.h) - (sp * sp) / n
  if (vp < 1e-6 || T.norm < 1e-6) return -1
  let c = 0
  for (let y = 0; y < T.h; y++) {
    const pr = (y0 + y) * P.w + x0
    const tr = y * T.w
    for (let x = 0; x < T.w; x++) c += P.d[pr + x] * T.d[tr + x]
  }
  return c / (Math.sqrt(vp) * T.norm)
}

interface Best {
  s: number
  x: number
  y: number
  tw: number
  th: number
}
async function search(P: Gray, tbuf: Buffer, ratio: number, widths: number[], area: (tw: number, th: number) => { x0: number; x1: number; y0: number; y1: number }): Promise<Best> {
  const I = integral(P)
  let best: Best = { s: -2, x: 0, y: 0, tw: 0, th: 0 }
  for (const tw of widths) {
    const th = Math.round(tw * ratio)
    if (tw < 4 || th < 4 || tw >= P.w || th >= P.h) continue
    const T = tpl(await gray(tbuf, tw, th))
    const a = area(tw, th)
    for (let y = Math.max(0, a.y0); y <= Math.min(P.h - th, a.y1); y++)
      for (let x = Math.max(0, a.x0); x <= Math.min(P.w - tw, a.x1); x++) {
        const s = score(P, I, T, x, y)
        if (s > best.s) best = { s, x, y, tw, th }
      }
  }
  return best
}

export interface Anchor {
  cx: number
  cy: number
  s: number
  score: number
}
async function anchorOf(id: number): Promise<Anchor> {
  const portrait = await download(`https://schaledb.com/images/student/portrait/${id}.webp`, join(CACHE, `${id}.webp`))
  const collection = await download(`https://schaledb.com/images/student/collection/${id}.webp`, join(CACHE, `${id}-collection.webp`))
  const meta = await sharp(portrait).metadata()
  const cm = await sharp(collection).metadata()
  if (!meta.width || !meta.height || !cm.width || !cm.height) throw new Error('그림 크기를 알 수 없어요')
  // 배경을 덜 넣으려고 collection의 가로 25~75%, 세로 20~80%만 쓴다
  const crop = { left: Math.round(cm.width * 0.25), top: Math.round(cm.height * 0.2), width: Math.round(cm.width * 0.5), height: Math.round(cm.height * 0.6) }
  const tbuf = await sharp(collection).extract(crop).toBuffer()
  const ratio = crop.height / crop.width
  // 1) 성긴 탐색: 폭 96px, 얼굴 폭 6~45%, 위쪽 65%만
  const C = 96
  const ch = Math.round((meta.height / meta.width) * C)
  const P1 = await gray(portrait, C, ch)
  const coarse = await search(P1, tbuf, ratio, Array.from({ length: 40 }, (_, i) => 6 + i), () => ({ x0: 0, x1: C, y0: 0, y1: Math.round(ch * 0.65) }))
  // 2) 세밀 탐색: 폭 192px에서 성긴 결과 둘레
  const F = 192
  const fh = Math.round((meta.height / meta.width) * F)
  const P2 = await gray(portrait, F, fh)
  const k = F / C
  const fine = await search(
    P2,
    tbuf,
    ratio,
    Array.from({ length: 9 }, (_, i) => Math.round(coarse.tw * k) - 4 + i),
    () => ({ x0: Math.round(coarse.x * k) - 6, x1: Math.round(coarse.x * k) + 6, y0: Math.round(coarse.y * k) - 6, y1: Math.round(coarse.y * k) + 6 }),
  )
  const r = (v: number) => Math.round(v * 1000) / 1000
  return { cx: r((fine.x + fine.tw / 2) / F), cy: r((fine.y + fine.th / 2) / fh), s: r(fine.th / fh), score: r(fine.s) }
}

async function sheet(rows: Array<{ id: number; a: Anchor }>, name: string) {
  const tiles = []
  for (const { id, a } of rows) {
    const buf = readFileSync(join(CACHE, `${id}.webp`))
    const m = await sharp(buf).metadata()
    const W = m.width!
    const H = m.height!
    const side = Math.round(a.s * H * 3.4)
    const left = Math.round(a.cx * W - side / 2)
    const top = Math.round(a.cy * H - side * 0.3)
    const ext = { top: Math.max(0, -top), left: Math.max(0, -left), bottom: Math.max(0, top + side - H), right: Math.max(0, left + side - W), background: { r: 0, g: 0, b: 0, alpha: 0 } }
    const big = await sharp(buf).extend(ext).toBuffer()
    const img = await sharp(big).extract({ left: left + ext.left, top: top + ext.top, width: side, height: side }).resize(160, 160).flatten({ background: '#e6ecf5' }).png().toBuffer()
    const label = Buffer.from(`<svg width="160" height="20"><rect width="160" height="20" fill="#0f172a"/><text x="4" y="14" font-size="12" fill="#fff" font-family="sans-serif">${id} ${a.score}</text></svg>`)
    const n: number = tiles.length / 2
    tiles.push({ input: img, left: (n % 8) * 166, top: Math.floor(n / 8) * 186 }, { input: label, left: (n % 8) * 166, top: Math.floor(n / 8) * 186 + 160 })
  }
  const count = tiles.length / 2
  await sharp({ create: { width: 8 * 166, height: Math.ceil(count / 8) * 186, channels: 3, background: '#ffffff' } })
    .composite(tiles)
    .png()
    .toFile(join(SHEETS, name))
}

const only = process.argv.slice(2).map(Number).filter(Number.isInteger)
const raw = (await (await fetch('https://schaledb.com/data/kr/students.min.json', { headers: HEADERS })).json()) as unknown
const ids = (Array.isArray(raw) ? raw : Object.values(raw as Record<string, unknown>))
  .map((s) => (s as { Id?: unknown }).Id)
  .filter((id): id is number => Number.isInteger(id))
  .sort((a, b) => a - b)
const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as { anchors: Record<string, [number, number, number]> }).anchors : {}
const todo = only.length ? ids.filter((id) => only.includes(id)) : ids
const results: Array<{ id: number; a: Anchor }> = []
const failed: string[] = []
let next = 0
async function worker() {
  for (let i = next++; i < todo.length; i = next++) {
    const id = todo[i]
    try {
      results.push({ id, a: await anchorOf(id) })
    } catch (e) {
      failed.push(`${id} (${(e as Error).message})`)
    }
    if (results.length % 20 === 0) console.log(`${results.length}/${todo.length}`)
  }
}
const t0 = Date.now()
await Promise.all(Array.from({ length: 4 }, worker))
results.sort((a, b) => a.a.score - b.a.score)
const anchors: Record<string, [number, number, number]> = only.length ? { ...prev } : {}
for (const { id, a } of results) {
  if (a.score >= MIN_SCORE) anchors[String(id)] = [a.cx, a.cy, a.s]
  else delete anchors[String(id)]
}
const sorted = Object.fromEntries(Object.entries(anchors).sort((a, b) => Number(a[0]) - Number(b[0])))
writeFileSync(OUT, JSON.stringify({ schema: 1, algo: ALGO, note: 'scripts/portrait-anchors.mts가 만든 값: [얼굴 중심 x, y (그림 폭·높이 비율), 얼굴 높이 / 그림 높이]', anchors: sorted }) + '\n')
for (let p = 0; p * 64 < results.length; p++) await sheet(results.slice(p * 64, p * 64 + 64), `sheet-${String(p + 1).padStart(2, '0')}.png`)
const low = results.filter((r) => r.a.score < MIN_SCORE)
console.log(`완료 ${results.length}명, ${Math.round((Date.now() - t0) / 1000)}초. 낮은 점수(평균 위치 사용) ${low.length}명: ${low.map((r) => `${r.id}(${r.a.score})`).join(', ')}`)
if (failed.length) console.log(`실패 ${failed.length}명: ${failed.join(', ')}`)
