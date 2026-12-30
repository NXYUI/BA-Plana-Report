// 상대 닉네임 OCR 결과를 내가 붙인 상대 이름과 맞춰 본다 (상대 정리의 자동 분류).
// 읽은 글자는 맞춰 보는 데만 쓰고 저장하지 않는다. 이름이 같아도 같은 사람이라는 보장은 아니므로, 여기서는 후보만 내고
// 프로필 그림 확인(src/shared/headerMatch.ts)과 사람의 확인을 거쳐 연결한다.

import type { OcrRead } from '../preload/api'
import { OPPONENT_LIMITS, isAnonymousName, nameKey, type Opponent } from './opponents'

/**
 * 이름이 같다고 볼 OCR 신뢰도 (tesseract confidence, 0~100). 내 기록 30장 실측(한국어+영어 모델): 정확히 읽은 줄은 대부분 84~93,
 * 한 줄만 70, 잘못 읽은 줄은 45. 한국어만 모델의 부분 오독은 76까지 나왔다
 */
export const MIN_NAME_CONFIDENCE = 80

/**
 * OCR 한 줄에서 닉네임만: 앞의 레벨 토큰("Lv.90", 오독한 "ㄴ0.90"·"v.90"·"ㄴ/.90")을 빼고 공백을 없앤다.
 * 레벨은 늘 점(또는 /) 뒤에 숫자가 오는 모양이라, 그 모양일 때만 뺀다 ("123abc" 같은 닉네임은 그대로)
 */
export function cleanNickname(raw: string): string {
  const t = raw.normalize('NFKC').trim()
  const spaced = /^(\S+)\s+(.+)$/.exec(t)
  const rest = spaced && /[./]\d{1,3}$/.test(spaced[1]) ? spaced[2] : t.replace(/^\S{0,4}[./]\d{1,3}(?=\D)/, '') // 붙어 읽힌 "Lv.90이름"
  return rest.replace(/\s+/g, '')
}

/** 편집 거리 (닉네임 길이라 단순 동적 계획법) */
export function editDistance(a: string, b: string): number {
  const x = [...a]
  const y = [...b]
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[y.length]
}

export interface NicknameMatch {
  /** 읽은 닉네임 (정리한 것, 중복 없이) */
  reads: string[]
  /** "익명"으로 읽혔다: 이름 맞추기·비슷한 이름·닉네임 변경 의심을 모두 하지 않는다 */
  anonymous: boolean
  /** 신뢰도가 충분한 읽기와 이름이 정확히 같은 이 시즌 상대. 둘 이상이면(서로 다른 상대를 가리키면) 정하지 않고 보류한다 */
  exact: Opponent[]
  /** 이름이 같지만 신뢰도가 낮거나, 비슷한 이름(편집 거리 1~2): 제안만 */
  near: Opponent[]
}

/** 같은 화면을 두 모델로 읽은 결과들을 이 시즌 상대 이름과 맞춰 본다 */
export function matchNickname(reads: Array<OcrRead | null>, opponents: Opponent[]): NicknameMatch {
  const cleaned = reads.filter((r): r is OcrRead => !!r).map((r) => ({ name: cleanNickname(r.text), confidence: r.confidence }))
  const names = [...new Set(cleaned.map((r) => r.name).filter(Boolean))]
  const anonymous = names.some(isAnonymousName)
  if (anonymous) return { reads: names, anonymous, exact: [], near: [] }
  const usable = opponents.filter((o) => !isAnonymousName(o.name))
  const sure = new Set(cleaned.filter((r) => r.confidence >= MIN_NAME_CONFIDENCE).map((r) => nameKey(r.name)))
  const any = new Set(cleaned.map((r) => nameKey(r.name)))
  const exact = usable.filter((o) => sure.has(nameKey(o.name)))
  const near = exact.length
    ? []
    : usable.filter((o) => {
        const k = nameKey(o.name)
        if (any.has(k)) return true
        // 짧은 이름은 한 글자만 달라도 다른 사람일 수 있어 1, 6글자 이상은 2까지
        const limit = [...k].length >= 6 ? 2 : 1
        return [...k].length >= 3 && [...any].some((r) => [...r].length >= 3 && editDistance(r, k) <= limit)
      })
  return { reads: names, anonymous, exact, near }
}

/**
 * 상대 정리에서 전투 하나를 어떻게 보여 줄지:
 * - confirmed: 이름이 같은 상대가 하나이고 그 상대의 연결된 전투 이미지와 프로필(초상화·플레이트)도 비슷하다 → 자동 분류에 기본 체크
 * - nameOnly: 이름은 같지만 그 상대에 비교할 이미지가 없다 → 자동 분류에 보여 주되 체크하지 않음
 * - conflict: 이름은 같지만 프로필이 다르다 (같은 이름의 다른 사람이거나 프로필을 바꿨다) → 보여 주되 체크하지 않음
 * - ambiguous: 같은 이름의 상대가 여럿이다 → 직접 정한다
 * - near: 비슷한 이름 → 제안
 * - renamed: 이름은 아무와도 안 맞지만 프로필이 비슷한 상대가 있다 → 닉네임을 바꿨을 수 있다는 제안 (여럿이면 모두)
 * - new: 읽은 이름으로 새 상대를 만들 수 있다
 * - anonymous: "익명"으로 읽혔다 → 이름·프로필로 아무것도 제안하지 않는다
 * 상대를 제안할 때도 read(읽은 닉네임)를 함께 내놓는다: 다른 사람이면 그 이름으로 새 상대를 만들 수 있게 (사용자 결정 2026-10-27)
 */
export type SortHint =
  | { kind: 'confirmed' | 'nameOnly' | 'conflict'; opponent: Opponent; read: string | null }
  | { kind: 'ambiguous' | 'near' | 'renamed'; opponents: Opponent[]; read: string | null }
  | { kind: 'new'; name: string }
  | { kind: 'anonymous' }
  | { kind: 'none' }

/**
 * 새 상대 이름으로 내놓을 읽은 닉네임: 맞춘 상대와 이름이 같게 읽힌 것이 있으면 그것, 아니면 첫 읽기.
 * 두 글자보다 짧으면 없다 (한두 획 오독을 이름으로 만들지 않게)
 */
function readName(match: NicknameMatch, matched: Opponent[] = []): string | null {
  const keys = new Set(matched.map((o) => nameKey(o.name)))
  const name = match.reads.find((r) => keys.has(nameKey(r))) ?? match.reads[0]
  return name && [...name].length >= 2 ? name.slice(0, OPPONENT_LIMITS.name) : null
}

export function classifySort(match: NicknameMatch, profileLike: Opponent[], withImages: Set<string>): SortHint {
  if (match.anonymous) return { kind: 'anonymous' }
  if (match.exact.length > 1) return { kind: 'ambiguous', opponents: match.exact, read: readName(match, match.exact) }
  if (match.exact.length === 1) {
    const o = match.exact[0]
    const read = readName(match, [o])
    if (!withImages.has(o.id)) return { kind: 'nameOnly', opponent: o, read }
    return { kind: profileLike.some((p) => p.id === o.id) ? 'confirmed' : 'conflict', opponent: o, read }
  }
  if (match.near.length) return { kind: 'near', opponents: match.near, read: readName(match, match.near) }
  // 이름을 못 읽었으면 바뀐 이름의 근거가 없으니 닉네임 변경을 의심하지 않는다
  if (!match.reads.length) return { kind: 'none' }
  const renamed = profileLike.filter((o) => !isAnonymousName(o.name))
  if (renamed.length) return { kind: 'renamed', opponents: renamed, read: readName(match) }
  const name = readName(match)
  return name ? { kind: 'new', name } : { kind: 'none' }
}
