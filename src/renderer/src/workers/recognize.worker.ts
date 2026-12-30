// 인식 전용 Worker. 화면이 멈추지 않도록 이미지 해석과 초상화 비교를 모두 여기서 한다.

import { type MatchCandidate, type Recognition, recognize, normalizedPanel, portraitCrop, nameCrop } from '../../../engine/recognize'
import { iconFeature, refFeature, type PortraitFeature } from '../../../engine/portrait'
import type { RgbaImage } from '../../../engine/image'
import { SIDES, SLOT_COUNT } from '../../../engine/layout'

export interface CandidateSpec {
  key: string
  name: string
  baseName: string
  squad: 'striker' | 'special'
  iconUrls: string[]
  refUrls: string[]
}

export type WorkerRequest =
  | { type: 'candidates'; reqId: number; gen: number; candidates: CandidateSpec[] }
  | { type: 'recognize'; reqId: number; bytes: ArrayBuffer }

export interface RecognizeOutput {
  recognition: Recognition
  /** 정규화 패널 JPEG (가로 1280) */
  panelJpeg: Uint8Array | null
  /** [side][slot] 64×64 PNG */
  portraits: Record<'left' | 'right', Uint8Array[]> | null
  /** [side][slot] 이름 글자 PNG (OCR용) */
  names: Record<'left' | 'right', Uint8Array[]> | null
}

export type WorkerResponse =
  | { type: 'candidates'; reqId: number; loaded: number; missing: string[]; stale: boolean }
  | { type: 'recognize'; reqId: number; output: RecognizeOutput }
  | { type: 'error'; reqId: number; message: string }

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void
}

const featureCache = new Map<string, PortraitFeature>()
let candidates: MatchCandidate[] = []
/** 가장 최근에 받은 후보 요청의 세대. 늦게 끝난 옛 요청이 새 후보를 덮지 못하게 한다 */
let latestGen = 0
/**
 * 마지막으로 받은 후보 올리기가 끝나면 끝나는 약속. 인식은 이것을 기다린 뒤에 돈다.
 * (메시지는 순서대로 오지만 처리는 비동기라, Worker를 새로 띄운 직후의 인식이 빈 후보로 돌 수 있다)
 */
let candidatesSettled: Promise<unknown> = Promise.resolve()

/** 이보다 큰 이미지는 풀지 않는다 (게임 화면은 4K라도 약 830만 화소). 압축 폭탄 같은 파일로 메모리가 바닥나지 않게 */
const MAX_PIXELS = 40_000_000

async function decode(blob: Blob): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob)
  if (bmp.width * bmp.height > MAX_PIXELS) {
    bmp.close()
    throw new Error(`이미지가 너무 커요 (${bmp.width}×${bmp.height}). 게임 화면 캡처만 넣어 주세요.`)
  }
  const canvas = new OffscreenCanvas(bmp.width, bmp.height)
  const g = canvas.getContext('2d', { willReadFrequently: true })
  if (!g) throw new Error('이미지를 읽을 수 없어요.')
  g.drawImage(bmp, 0, 0)
  bmp.close()
  const d = g.getImageData(0, 0, canvas.width, canvas.height)
  return { width: d.width, height: d.height, data: d.data }
}

async function encode(img: RgbaImage, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(img.width, img.height)
  const g = canvas.getContext('2d')
  if (!g) throw new Error('이미지를 만들 수 없어요.')
  g.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0)
  const blob = await canvas.convertToBlob({ type, quality })
  return new Uint8Array(await blob.arrayBuffer())
}

async function loadFeature(url: string, kind: 'icon' | 'ref'): Promise<PortraitFeature | null> {
  const cached = featureCache.get(url)
  if (cached) return cached
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const img = await decode(await res.blob())
    const f = kind === 'icon' ? iconFeature(img) : refFeature(img)
    featureCache.set(url, f)
    return f
  } catch {
    return null
  }
}

async function setCandidates(specs: CandidateSpec[], gen: number): Promise<{ loaded: number; missing: string[]; stale: boolean }> {
  latestGen = Math.max(latestGen, gen)
  const next: MatchCandidate[] = []
  const missing: string[] = []
  const queue = [...specs]
  const work = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const present = (f: PortraitFeature | null): f is PortraitFeature => !!f
      const icons = (await Promise.all(s.iconUrls.map((u) => loadFeature(u, 'icon')))).filter(present)
      const refs = (await Promise.all(s.refUrls.map((u) => loadFeature(u, 'ref')))).filter(present)
      if (icons.length || refs.length) next.push({ key: s.key, name: s.name, baseName: s.baseName, squad: s.squad, icons, refs })
      else missing.push(s.name)
    }
  }
  await Promise.all(Array.from({ length: 6 }, work))
  if (gen < latestGen) return { loaded: next.length, missing, stale: true }
  candidates = next
  // 지금 후보가 쓰지 않는 주소의 특징은 버린다 (백업 복원 뒤 ?v=가 바뀐 옛 주소 등)
  const live = new Set(specs.flatMap((s) => [...s.iconUrls, ...s.refUrls]))
  for (const url of featureCache.keys()) if (!live.has(url)) featureCache.delete(url)
  return { loaded: next.length, missing, stale: false }
}

async function run(bytes: ArrayBuffer): Promise<{ output: RecognizeOutput; transfer: Transferable[] }> {
  const img = await decode(new Blob([bytes]))
  const recognition = recognize(img, candidates)
  if (recognition.kind !== 'report' || !recognition.panel) {
    return { output: { recognition, panelJpeg: null, portraits: null, names: null }, transfer: [] }
  }
  const panel = recognition.panel
  const panelJpeg = await encode(normalizedPanel(img, panel), 'image/jpeg', 0.86)
  const portraits = { left: [] as Uint8Array[], right: [] as Uint8Array[] }
  const names = { left: [] as Uint8Array[], right: [] as Uint8Array[] }
  for (const side of SIDES) {
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      portraits[side].push(await encode(portraitCrop(img, panel, side, slot), 'image/png'))
      names[side].push(await encode(nameCrop(img, panel, side, slot), 'image/png'))
    }
  }
  const transfer = [panelJpeg, ...portraits.left, ...portraits.right, ...names.left, ...names.right].map(
    (u) => u.buffer as ArrayBuffer,
  )
  return { output: { recognition, panelJpeg, portraits, names }, transfer }
}

ctx.onmessage = (e) => {
  const msg = e.data
  void (async () => {
    try {
      if (msg.type === 'candidates') {
        const job = setCandidates(msg.candidates, msg.gen)
        candidatesSettled = job.catch(() => undefined)
        const r = await job
        ctx.postMessage({ type: 'candidates', reqId: msg.reqId, ...r })
      } else {
        await candidatesSettled
        const { output, transfer } = await run(msg.bytes)
        ctx.postMessage({ type: 'recognize', reqId: msg.reqId, output }, transfer)
      }
    } catch (err) {
      ctx.postMessage({ type: 'error', reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) })
    }
  })()
}
