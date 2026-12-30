// 가져오기 화면의 상대 제안을 상대 칸 아래 한 줄의 모양으로 (src/renderer/src/lib/opponentHints.ts가 맞춰 본 결과 → 화면).
// 기존 상대를 제안할 때도 읽은 닉네임으로 새 상대를 만드는 버튼을 함께 둔다. 같은 시즌에 같은 이름은 둘 수 없으므로,
// 같은 이름의 상대가 이미 있으면(taken) 새 상대 입력칸에 그 이름을 채워 구분할 말을 덧붙이게 한다 (사용자 결정 2026-10-27).
// 비슷한 이름(near)은 글자를 잘못 읽었을 수 있어 바로 만들지 않고, 입력칸에 채워 이름을 확인하게 한다(confirm).

import { nameKey, type Opponent } from '../../../shared/opponents'
import type { SortHint } from '../../../shared/nicknameMatch'

export type OpponentHintView =
  | { kind: 'reading' }
  | {
      kind: 'hint'
      /** 이름·프로필이 맞아 미리 골라 둔 상대 이름 (바꿀 수 있다) */
      auto: string | null
      /** 제안하는 까닭 (미리 골라 뒀으면 없음) */
      reason: string | null
      /** 눌러서 고를 이 시즌 상대 */
      picks: Array<{ id: string; name: string }>
      /**
       * 읽은 닉네임. taken: 같은 이름의 상대가 있어 입력칸에 채우기만 한다(구분할 말을 덧붙이게).
       * confirm: 오독일 수 있어 입력칸에 채워 이름을 확인하게 한다
       */
      read: { name: string; taken: boolean; confirm: boolean } | null
    }

const REASON: Record<Exclude<SortHint['kind'], 'anonymous' | 'none'>, string> = {
  confirmed: '닉네임과 프로필이 같은 상대가 있어요',
  nameOnly: '이름이 같은 상대가 있어요(비교할 프로필 없음)',
  conflict: '이름은 같지만 프로필이 달라요',
  ambiguous: '이름이 같은 상대가 여럿이에요',
  near: '닉네임이 비슷한 상대가 있어요(글자를 잘못 읽었을 수 있어요)',
  renamed: '닉네임이 맞는 상대는 없지만 프로필이 비슷해요(닉네임을 바꿨을 수 있어요)',
  new: '읽은 닉네임과 같은 상대가 없어요',
}
/** 맞춰 본 뒤에 읽은 이름의 상대가 생겼을 때 (다른 항목에서 그 이름으로 만들었다) */
const SAME_NAME_NOW = '읽은 닉네임과 이름이 같은 상대가 있어요'

/**
 * 맞춰 본 결과(hint)와 미리 골라 둔 상대(autoId)를 화면 모양으로. season은 지금 시즌의 이름 있는 상대다
 * (맞춰 본 뒤에 지우거나 합친 상대는 빼고, 이름은 지금 이름으로 보인다). 보일 것이 없으면 undefined
 */
export function opponentHintView(hint: SortHint | undefined, season: Opponent[], autoId: string | null): OpponentHintView | undefined {
  const byId = new Map(season.map((o) => [o.id, o]))
  const name = !hint ? null : hint.kind === 'new' ? hint.name : 'read' in hint ? hint.read : null
  const sameNamed = name ? season.find((o) => nameKey(o.name) === nameKey(name)) : undefined
  const read = name ? { name, taken: !!sameNamed, confirm: hint?.kind === 'near' } : null
  const auto = autoId ? byId.get(autoId) : undefined
  if (auto) return { kind: 'hint', auto: auto.name, reason: null, picks: [], read }
  // 미리 골라 둔 상대를 그사이 지우거나 합쳤으면 아래에서 제안으로 다시 보인다 (읽은 이름으로 새 상대는 남긴다)
  if (!hint || hint.kind === 'anonymous' || hint.kind === 'none') return undefined
  const listed = hint.kind === 'new' ? [] : 'opponent' in hint ? [hint.opponent] : hint.opponents
  const picks = listed.flatMap((o) => {
    const now = byId.get(o.id)
    return now ? [{ id: now.id, name: now.name }] : []
  })
  const suggested = picks.length > 0
  if (sameNamed && !picks.some((p) => p.id === sameNamed.id)) picks.push({ id: sameNamed.id, name: sameNamed.name })
  if (!picks.length && !read) return undefined
  return { kind: 'hint', auto: null, reason: suggested ? REASON[hint.kind] : sameNamed ? SAME_NAME_NOW : REASON.new, picks, read }
}
