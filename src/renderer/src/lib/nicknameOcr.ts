// 리포트 패널 이미지에서 상대 닉네임 줄(src/shared/headerMatch.ts HEADER_REGIONS.name)을 잘라 기기 안에서 OCR한다.
// 상대 정리의 자동 분류와 가져오기의 상대 제안(src/renderer/src/lib/opponentHints.ts)에만 쓰고, 읽은 글자는 맞춰 보는 동안만
// 메모리에 두며 저장하거나 보내지 않는다. 이미지는 저장된 경로, 또는 가져오기에서 인식한 패널(Blob: 임시 주소는 CSP의 connect-src가
// 막으므로 fetch하지 않고 바이트를 그대로 받는다).
// OCR은 한 번에 하나씩 차례로 돌린다 (한 시즌 수백 건이어도 화면이 멈추지 않게, 작업 스레드는 하나씩).

import { dataUrl, type OcrRead } from '../../../preload/api'
import { HEADER_REGIONS, PANEL_REF_W } from '../../../shared/headerMatch'

export type NicknameReads = { mixed: OcrRead | null; kor: OcrRead | null }

const cache = new Map<string, Promise<NicknameReads | null>>()
let queue: Promise<unknown> = Promise.resolve()

/** 닉네임 줄을 3배로 키운 회색조 PNG (작은 글자를 OCR이 잘 읽게) */
async function nicknamePng(image: string): Promise<Uint8Array | null> {
  const res = await fetch(dataUrl(image))
  if (!res.ok) return null
  return nicknamePngOf(await res.blob())
}

async function nicknamePngOf(blob: Blob): Promise<Uint8Array | null> {
  const bmp = await createImageBitmap(blob)
  try {
    // 정규화 패널(가로 1280, 비율 1844:798)이 아니면 읽지 않는다
    if (Math.abs(bmp.width / bmp.height - PANEL_REF_W / 798) > 0.05) return null
    const r = HEADER_REGIONS.name
    const s = bmp.width / PANEL_REF_W
    const w = Math.round(r.w * s * 3)
    const h = Math.round(r.h * s * 3)
    const canvas = new OffscreenCanvas(w, h)
    const g = canvas.getContext('2d', { willReadFrequently: true })!
    g.imageSmoothingQuality = 'high'
    g.drawImage(bmp, r.x * s, r.y * s, r.w * s, r.h * s, 0, 0, w, h)
    const px = g.getImageData(0, 0, w, h)
    const d = px.data
    for (let i = 0; i < d.length; i += 4) {
      const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
      d[i] = d[i + 1] = d[i + 2] = y
    }
    g.putImageData(px, 0, 0)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bmp.close()
  }
}

/** 이미지 경로 → 한국어+영어·한국어로 읽은 닉네임 줄 (같은 이미지는 한 번만, 원본이 없거나 못 읽으면 null) */
export function readNickname(image: string): Promise<NicknameReads | null> {
  let p = cache.get(image)
  if (!p) {
    p = queue
      .then(async () => {
        const png = await nicknamePng(image)
        return png ? window.api.ocrNickname(png) : null
      })
      .catch(() => null)
    // 차례를 잇는 줄에는 끝났다는 신호만 둔다 (읽은 글자를 여기에 붙잡아 두지 않게)
    queue = p.then(
      () => undefined,
      () => undefined,
    )
    cache.set(image, p)
  }
  return p
}

/** 상대 정리를 닫으면 읽은 글자를 버린다 (돌고 있는 OCR은 끝까지 차례를 지킨다: 둘이 한꺼번에 돌지 않게) */
export function clearNicknameReads(): void {
  cache.clear()
}

/** 가져오기에서 인식한 패널 한 장을 읽는다 (같은 차례 줄을 지키고, 저장된 이미지가 아니라 캐시하지 않는다) */
export function readNicknameOf(panel: Blob): Promise<NicknameReads | null> {
  const p = queue
    .then(async () => {
      const png = await nicknamePngOf(panel)
      return png ? window.api.ocrNickname(png) : null
    })
    .catch(() => null)
  queue = p.then(
    () => undefined,
    () => undefined,
  )
  return p
}
