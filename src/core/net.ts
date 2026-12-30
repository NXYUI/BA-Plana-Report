// 원격 데이터 받기. 공급처가 변조되거나 응답이 멈춰도 메모리·디스크를 다 쓰거나 작업을 영원히 붙잡지 않도록
// 시간과 크기에 상한을 둔다.

export interface FetchLimits {
  timeoutMs: number
  maxBytes: number
}

export async function fetchBytes(url: string, { timeoutMs, maxBytes }: FetchLimits): Promise<Uint8Array> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > maxBytes) throw new Error(`응답이 너무 커요 (${declared} 바이트)`)
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new Error('응답이 너무 커요')
    return buf
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error('응답이 너무 커요')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.length
  }
  return out
}

/** 받은 파일이 WebP 이미지인가 (RIFF····WEBP 머리) */
export const isWebp = (b: Uint8Array) =>
  b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP'

/**
 * 여러 주소 중 처음 받아지는 곳에서 받는다 (data 브랜치 → CDN → SchaleDB). accept를 통과하지 못한 응답도 실패로 본다.
 * 접속이 안 되거나 시간이 초과된 곳은 skip에 넣어, 같은 작업의 다음 파일부터는 묻지 않는다(막힌 곳마다 시간 초과를 기다리지 않게).
 * 그 파일만 없는 경우(HTTP 4xx)는 다음 주소로 넘어가기만 한다
 */
export async function fetchBytesFirst(
  urls: string[],
  limits: FetchLimits,
  { skip, accept }: { skip?: Set<string>; accept?: (b: Uint8Array) => boolean } = {},
): Promise<Uint8Array> {
  const errors: string[] = []
  for (const url of urls) {
    const host = new URL(url).host
    if (skip?.has(host)) continue
    try {
      const bytes = await fetchBytes(url, limits)
      if (accept && !accept(bytes)) throw new Error('형식이 달라요')
      return bytes
    } catch (e) {
      const message = (e as Error).message
      if (!/^HTTP 4\d\d$/.test(message)) skip?.add(host)
      errors.push(`${host}: ${message}`)
    }
  }
  throw new Error(errors.join(' / ') || '받을 곳이 없어요')
}

export async function fetchJson(url: string, limits: FetchLimits): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await fetchBytes(url, limits)))
}
