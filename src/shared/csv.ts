// 지표를 엑셀·구글 시트에서 바로 여는 CSV로 만든다 (UTF-8 BOM, CRLF).
// 스프레드시트 수식 주입 방어: 글자 칸이 공백·제어문자 뒤에 = + - @ (전각 ＝＋－＠ 포함)로 시작하거나 탭·줄바꿈으로 시작하면 앞에 '를 붙여 글자로만 읽히게 한다.
// 숫자 칸은 유한한 숫자만 그대로 쓰고(음수도 수식이 아니라 숫자), 값이 없으면 빈칸.

export type CsvCell = string | number | null | undefined

const FORMULA_START = /^[\s\u0000-\u001f]*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/

export function csvCell(v: CsvCell): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  const text = FORMULA_START.test(v) ? `'${v}` : v
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 머리글과 행으로 CSV 파일 바이트 (엑셀이 한글을 깨뜨리지 않게 BOM을 붙인다) */
export function toCsv(header: string[], rows: CsvCell[][]): Uint8Array {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','))
  return new TextEncoder().encode('\uFEFF' + lines.join('\r\n') + '\r\n')
}

/** 비율(0~1)을 % 숫자로. 화면(format.ts pct)과 같은 반올림(toFixed)이라 51.25%도 화면처럼 51.2 */
const percent = (rate: number): number => Number((rate * 100).toFixed(1))

/** 승률을 % 숫자로 (소수 첫째 자리). 판수가 없으면 빈칸 */
export const pctCell = (wins: number, games: number): number | null => (games > 0 ? percent(wins / games) : null)

/** 이미 계산된 비율(0~1)을 % 숫자로 */
export const rateCell = (rate: number | null | undefined): number | null =>
  rate === null || rate === undefined || !Number.isFinite(rate) ? null : percent(rate)

/** 파일 이름에 쓸 수 없는 글자와, 글자 방향을 바꿔 확장자를 속여 보이게 할 수 있는 제어문자를 뺀다 (시즌 이름 등) */
export const fileSafe = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '시즌'
