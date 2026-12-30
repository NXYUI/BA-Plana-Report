// 인식 엔진이 다루는 이미지 기본 연산. 브라우저(Worker)와 Node(테스트) 양쪽에서 같은 코드가 돈다.

export interface RgbaImage {
  width: number
  height: number
  /** RGBA 순서, 길이 = width * height * 4 */
  data: Uint8ClampedArray | Uint8Array
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

export function createImage(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) }
}

function sampleBilinear(img: RgbaImage, x: number, y: number, out: number[]): void {
  const { width, height, data } = img
  const cx = Math.min(Math.max(x - 0.5, 0), width - 1)
  const cy = Math.min(Math.max(y - 0.5, 0), height - 1)
  const x0 = Math.floor(cx)
  const y0 = Math.floor(cy)
  const x1 = Math.min(x0 + 1, width - 1)
  const y1 = Math.min(y0 + 1, height - 1)
  const fx = cx - x0
  const fy = cy - y0
  const i00 = (y0 * width + x0) * 4
  const i10 = (y0 * width + x1) * 4
  const i01 = (y1 * width + x0) * 4
  const i11 = (y1 * width + x1) * 4
  for (let c = 0; c < 4; c++) {
    const top = data[i00 + c] * (1 - fx) + data[i10 + c] * fx
    const bottom = data[i01 + c] * (1 - fx) + data[i11 + c] * fx
    out[c] = top * (1 - fy) + bottom * fy
  }
}

/**
 * 원본의 사각 영역(실수 좌표 허용)을 outW×outH로 다시 뽑는다.
 * 축소할 때는 여러 점을 평균해서(슈퍼샘플링) 계단 현상과 잡음을 줄인다.
 */
export function resample(img: RgbaImage, src: Rect, outW: number, outH: number): RgbaImage {
  const out = createImage(outW, outH)
  const sx = src.w / outW
  const sy = src.h / outH
  const kx = Math.min(8, Math.max(1, Math.ceil(sx)))
  const ky = Math.min(8, Math.max(1, Math.ceil(sy)))
  const px = [0, 0, 0, 0]
  const acc = [0, 0, 0, 0]
  const n = kx * ky
  for (let oy = 0; oy < outH; oy++) {
    for (let ox = 0; ox < outW; ox++) {
      acc[0] = acc[1] = acc[2] = acc[3] = 0
      for (let j = 0; j < ky; j++) {
        const y = src.y + (oy + (j + 0.5) / ky) * sy
        for (let i = 0; i < kx; i++) {
          const x = src.x + (ox + (i + 0.5) / kx) * sx
          sampleBilinear(img, x, y, px)
          acc[0] += px[0]
          acc[1] += px[1]
          acc[2] += px[2]
          acc[3] += px[3]
        }
      }
      const o = (oy * outW + ox) * 4
      out.data[o] = acc[0] / n
      out.data[o + 1] = acc[1] / n
      out.data[o + 2] = acc[2] / n
      out.data[o + 3] = acc[3] / n
    }
  }
  return out
}

export function crop(img: RgbaImage, r: Rect): RgbaImage {
  const x0 = Math.max(0, Math.round(r.x))
  const y0 = Math.max(0, Math.round(r.y))
  const x1 = Math.min(img.width, Math.round(r.x + r.w))
  const y1 = Math.min(img.height, Math.round(r.y + r.h))
  const w = Math.max(0, x1 - x0)
  const h = Math.max(0, y1 - y0)
  const out = createImage(w, h)
  for (let y = 0; y < h; y++) {
    const s = ((y0 + y) * img.width + x0) * 4
    out.data.set(img.data.subarray(s, s + w * 4), y * w * 4)
  }
  return out
}

/** 밝기 평균 */
export function meanLuma(img: RgbaImage): number {
  const { data } = img
  let sum = 0
  const n = img.width * img.height
  for (let i = 0; i < n; i++) sum += luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])
  return n ? sum / n : 0
}

/** 조건을 만족하는 픽셀 비율 */
export function fraction(img: RgbaImage, test: (r: number, g: number, b: number) => boolean): number {
  const { data } = img
  const n = img.width * img.height
  let hit = 0
  for (let i = 0; i < n; i++) if (test(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])) hit++
  return n ? hit / n : 0
}
