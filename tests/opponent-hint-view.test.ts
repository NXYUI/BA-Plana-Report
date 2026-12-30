// 가져오기의 상대 제안 → 화면: 기존 상대 제안 옆에 읽은 닉네임으로 새 상대. 같은 이름이 있으면(taken)·오독일 수 있으면(confirm)
// 칸에 채우기만, 그사이 지운 상대는 빼고, 그사이 생긴 같은 이름의 상대는 고르기로.

import { describe, expect, it } from 'vitest'
import { opponentHintView } from '../src/renderer/src/lib/opponentHintView'
import type { Opponent } from '../src/shared/opponents'

const opp = (name: string, id = name): Opponent => ({ id, seasonId: 's', name, note: '', createdAt: '2026-10-01T00:00:00.000Z' })

describe('가져오기 상대 제안 화면', () => {
  const a = opp('김철수선생', 'a')
  const b = opp('가나', 'b')
  const season = [a, b]

  it('미리 골라 둔 상대: 같은 이름이라 새 상대는 칸에 채우기만', () => {
    expect(opponentHintView({ kind: 'confirmed', opponent: a, read: '김철수선생' }, season, 'a')).toEqual({
      kind: 'hint',
      auto: '김철수선생',
      reason: null,
      picks: [],
      read: { name: '김철수선생', taken: true, confirm: false },
    })
  })

  it('미리 골라 둔 상대를 그사이 지웠으면 읽은 이름으로 새 상대를 다시 제안한다', () => {
    expect(opponentHintView({ kind: 'confirmed', opponent: a, read: '김철수선생' }, [b], 'a')).toEqual({
      kind: 'hint',
      auto: null,
      reason: '읽은 닉네임과 같은 상대가 없어요',
      picks: [],
      read: { name: '김철수선생', taken: false, confirm: false },
    })
  })

  it('이름만 같음·프로필이 다름: 그 상대 고르기 + 다른 사람이면 새 상대로 (대소문자·공백이 달라도 같은 이름)', () => {
    const v = opponentHintView({ kind: 'conflict', opponent: a, read: '김철수 선생' }, season, null)
    expect(v).toEqual({
      kind: 'hint',
      auto: null,
      reason: '이름은 같지만 프로필이 달라요',
      picks: [{ id: 'a', name: '김철수선생' }],
      read: { name: '김철수 선생', taken: true, confirm: false },
    })
  })

  it('비슷한 이름은 오독일 수 있어 칸에 채워 확인, 닉네임 변경 의심은 읽은 이름으로 바로 새 상대', () => {
    expect(opponentHintView({ kind: 'near', opponents: [a], read: '김철수선셍' }, season, null)).toMatchObject({
      picks: [{ id: 'a' }],
      read: { name: '김철수선셍', taken: false, confirm: true },
    })
    expect(opponentHintView({ kind: 'renamed', opponents: [a, b], read: '새상대' }, season, null)).toMatchObject({
      picks: [{ id: 'a' }, { id: 'b' }],
      read: { name: '새상대', taken: false, confirm: false },
    })
  })

  it('아무와도 안 맞으면 새 상대만. 그사이 다른 항목에서 그 이름으로 만들었으면 그 상대 고르기', () => {
    expect(opponentHintView({ kind: 'new', name: '새상대' }, season, null)).toEqual({
      kind: 'hint',
      auto: null,
      reason: '읽은 닉네임과 같은 상대가 없어요',
      picks: [],
      read: { name: '새상대', taken: false, confirm: false },
    })
    const c = opp('새상대', 'c')
    expect(opponentHintView({ kind: 'new', name: '새상대' }, [...season, c], null)).toEqual({
      kind: 'hint',
      auto: null,
      reason: '읽은 닉네임과 이름이 같은 상대가 있어요',
      picks: [{ id: 'c', name: '새상대' }],
      read: { name: '새상대', taken: true, confirm: false },
    })
  })

  it('그사이 지운 상대는 빼고 이름은 지금 이름으로, 보일 것이 없으면 없음. 익명·못 읽음도 없음', () => {
    const renamedA = { ...a, name: '김철수' }
    expect(opponentHintView({ kind: 'ambiguous', opponents: [a, b], read: null }, [renamedA], null)).toMatchObject({ picks: [{ id: 'a', name: '김철수' }], read: null })
    expect(opponentHintView({ kind: 'nameOnly', opponent: a, read: null }, [b], null)).toBeUndefined()
    expect(opponentHintView({ kind: 'anonymous' }, season, null)).toBeUndefined()
    expect(opponentHintView({ kind: 'none' }, season, null)).toBeUndefined()
    expect(opponentHintView(undefined, season, null)).toBeUndefined()
  })
})
