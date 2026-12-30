export const pct = (v: number | null): string => (v === null ? '–' : `${(v * 100).toFixed(1)}%`)

export const int = (v: number | null | undefined): string => (v === null || v === undefined ? '–' : v.toLocaleString('ko-KR'))

export function shortDateTime(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** <input type="datetime-local"> 값(이 PC 시간대)과 ISO 시각 사이 */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function fromLocalInput(v: string): string | null {
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export const roleLabel = { attack: '공격', defense: '방어' } as const

/** 공유 통계의 가중 판수: 정수면 정수로, 아니면 소수 한 자리 */
export const weighted = (v: number): string => (Number.isInteger(v) ? String(v) : v.toFixed(1))
export const regionLabel = { global: '글로벌', jp: '일본' } as const

/** 시즌 기간 'YYYY-MM-DD'×2 → '2026.10.01 – 10.31' (해가 바뀌면 끝에도 연도). 비어 있는 쪽은 '미정' */
export function seasonPeriod(startsOn: string | null | undefined, endsOn: string | null | undefined): string {
  const full = (d: string) => d.replaceAll('-', '.')
  if (!startsOn && !endsOn) return '기간 미정'
  if (!startsOn) return `미정 – ${full(endsOn!)}`
  if (!endsOn) return `${full(startsOn)} – 미정`
  const [y1, m1, d1] = startsOn.split('-')
  const [y2, m2, d2] = endsOn.split('-')
  return `${y1}.${m1}.${d1} – ${y1 === y2 ? '' : `${y2}.`}${m2}.${d2}`
}
export const outcomeLabel = { win: '승리', lose: '패배' } as const

export function bytes(v: number | null | undefined): string {
  if (v === null || v === undefined) return '–'
  if (v < 1024) return `${v} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = v / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`
}

/** 파일 이름에 넣을 지금 시각 (예: 20261015-0907) */
export function fileStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

/** 바이트를 파일로 내려받게 한다 (Electron은 저장 위치를 묻는 창이 뜬다) */
export function downloadBytes(data: Uint8Array, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
