// 리포트 패널 이미지에서 상대 머리 영역의 비교용 특징을 뽑는다 (src/shared/headerMatch.ts). 저장된 경로, 또는 가져오기에서 인식한 패널(Blob).
// 이 화면을 여는 동안만 메모리에 두고 어디에도 저장하지 않는다. 원본이 없거나 읽지 못하면 null.

import { dataUrl } from '../../../preload/api'
import { HEADER_REGIONS, PANEL_REF_W, normalizeGray, type HeaderFeatures, type HeaderRegion } from '../../../shared/headerMatch'

const cache = new Map<string, Promise<HeaderFeatures | null>>()

function grayOf(bmp: ImageBitmap, r: HeaderRegion): Float32Array {
  const s = bmp.width / PANEL_REF_W
  const canvas = new OffscreenCanvas(r.ow, r.oh)
  const g = canvas.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingQuality = 'high'
  g.drawImage(bmp, r.x * s, r.y * s, r.w * s, r.h * s, 0, 0, r.ow, r.oh)
  const d = g.getImageData(0, 0, r.ow, r.oh).data
  const out = new Float32Array(r.ow * r.oh)
  for (let i = 0; i < out.length; i++) out[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]
  return normalizeGray(out)
}

async function extract(image: string): Promise<HeaderFeatures | null> {
  try {
    const res = await fetch(dataUrl(image))
    if (!res.ok) return null
    return await headerFeaturesOf(await res.blob())
  } catch {
    return null
  }
}

/** 이미지 바이트에서 바로 (가져오기에서 인식한 패널: 캐시하지 않는다) */
export async function headerFeaturesOf(blob: Blob): Promise<HeaderFeatures | null> {
  try {
    const bmp = await createImageBitmap(blob)
    try {
      // 정규화 패널(가로 1280, 비율 1844:798)이 아니면 비교하지 않는다
      if (Math.abs(bmp.width / bmp.height - PANEL_REF_W / 798) > 0.05) return null
      return { name: grayOf(bmp, HEADER_REGIONS.name), portrait: grayOf(bmp, HEADER_REGIONS.portrait), banner: grayOf(bmp, HEADER_REGIONS.banner) }
    } finally {
      bmp.close()
    }
  } catch {
    return null
  }
}

/** 이미지 경로 → 특징 (같은 이미지는 한 번만 읽는다) */
export function headerFeatures(image: string): Promise<HeaderFeatures | null> {
  let p = cache.get(image)
  if (!p) {
    p = extract(image)
    cache.set(image, p)
  }
  return p
}

/** 백업 복원처럼 이미지가 통째로 바뀌면 비운다 */
export function clearHeaderFeatures() {
  cache.clear()
}
