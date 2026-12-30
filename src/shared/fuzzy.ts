// OCR로 읽은 이름과 학생 이름·별칭을 비교한다. 한글은 자모 단위로 풀어서 비교해야 한 획 차이를 작게 본다.

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'
const JONG = ['', ...'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ']

export function toJamo(s: string): string {
  let out = ''
  for (const ch of s) {
    const code = ch.charCodeAt(0) - 0xac00
    if (code >= 0 && code < 11172) {
      out += CHO[Math.floor(code / 588)] + JUNG[Math.floor((code % 588) / 28)] + JONG[code % 28]
    } else {
      out += ch
    }
  }
  return out
}

/** 공백·괄호 모양·기호 차이를 없앤다 ("시로코 * 테러", "시로코（테러）" → "시로코테러") */
export function normalizeName(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[\s()（）[\]*＊·.,_\-]/g, '')
    .toLowerCase()
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  const cur = new Array<number>(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j]
  }
  return prev[b.length]
}

/** 0~1, 1이면 같은 이름 */
export function nameSimilarity(a: string, b: string): number {
  const x = toJamo(normalizeName(a))
  const y = toJamo(normalizeName(b))
  if (!x.length || !y.length) return 0
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length)
}

/** 학생의 이름과 별칭 중 가장 비슷한 값 */
export function bestNameScore(text: string, names: string[]): number {
  return Math.max(0, ...names.map((n) => nameSimilarity(text, n)))
}
