// 상대 닉네임 OCR 맞춰 보기: 레벨 토큰 빼기(실제 오독 모양), 정확히 같은 이름·신뢰도·비슷한 이름·익명.

import { describe, expect, it } from 'vitest'
import { classifySort, cleanNickname, editDistance, matchNickname, MIN_NAME_CONFIDENCE } from '../src/shared/nicknameMatch'
import type { Opponent } from '../src/shared/opponents'

const opp = (name: string, id = name): Opponent => ({ id, seasonId: 's', name, note: '', createdAt: '2026-10-01T00:00:00.000Z' })
const read = (text: string, confidence = 90) => ({ text, confidence })

describe('닉네임 정리', () => {
  it('앞의 레벨 토큰을 뺀다 (실제 OCR 오독 포함)', () => {
    for (const raw of ['Lv.90 김철수선생', 'ㄴ0.90 김철수선생', 'ㄴ.90 김철수선생', '1ㄴ0.90 김철수선생', 'v.90 김철수선생', 'ㄴ/.90 김철수선생', 'Lv.90김철수선생'])
      expect(cleanNickname(raw)).toBe('김철수선생')
    expect(cleanNickname('Lv.90 sensei')).toBe('sensei')
  })
  it('닉네임 끝의 숫자와 레벨이 없는 줄은 그대로 (레벨은 점 뒤 숫자 모양일 때만 뺀다)', () => {
    expect(cleanNickname('Lv.90 player99')).toBe('player99')
    expect(cleanNickname('123abc')).toBe('123abc')
    expect(cleanNickname('Lv.90 123abc')).toBe('123abc')
    expect(cleanNickname('김철수선생')).toBe('김철수선생')
    expect(cleanNickname('sensei2')).toBe('sensei2')
  })
  it('편집 거리', () => {
    expect(editDistance('아비도스모래늑대단갑', '아비도스모래늑대을')).toBe(2)
    expect(editDistance('abc', 'abc')).toBe(0)
  })
})

describe('상대 이름과 맞춰 보기', () => {
  const list = [opp('김철수선생'), opp('sensei'), opp('아비도스모래늑대단갑'), opp('가나')]
  it('정확히 같은 이름 하나 (두 모델 중 하나만 맞아도, 대소문자·공백 무시)', () => {
    const m = matchNickname([read('Lv.90 Sensei'), read('ㄴ.90 02390', 34)], list)
    expect(m.exact.map((o) => o.name)).toEqual(['sensei'])
    expect(m.near).toEqual([])
  })
  it('신뢰도가 낮으면 자동 후보가 아니라 제안', () => {
    const m = matchNickname([read('Lv.90 김철수선생', MIN_NAME_CONFIDENCE - 1), null], list)
    expect(m.exact).toEqual([])
    expect(m.near.map((o) => o.name)).toEqual(['김철수선생'])
  })
  it('긴 이름의 한두 글자 오독은 비슷한 이름으로 제안 (짧은 이름은 제안하지 않음)', () => {
    expect(matchNickname([read('1ㄴ0.90 아비도스모래늑대을')], list).near.map((o) => o.name)).toEqual(['아비도스모래늑대단갑'])
    expect(matchNickname([read('Lv.90 가다')], list).near).toEqual([])
  })
  it('같은 이름이 둘이면 둘 다 나온다 (부르는 쪽에서 자동 후보로 쓰지 않는다)', () => {
    const m = matchNickname([read('Lv.90 가나')], [...list, opp('가 나', 'other')])
    expect(m.exact).toHaveLength(2)
  })
  it('"익명"으로 읽히면 자동 분류도 제안도 하지 않는다', () => {
    const m = matchNickname([read('ㄴ0.90 익명')], [...list, opp('익명', 'anon')])
    expect(m).toMatchObject({ anonymous: true, exact: [], near: [] })
  })
})

describe('상대 정리 분류', () => {
  const a = opp('김철수선생', 'a')
  const b = opp('가나', 'b')
  const m = (exact: Opponent[], near: Opponent[] = [], reads = ['x'], anonymous = false) => ({ reads, anonymous, exact, near })
  it('이름이 같은 상대 하나: 프로필도 비슷하면 확인, 다르면 충돌, 비교할 이미지가 없으면 이름만', () => {
    const reads = ['김철수선생']
    expect(classifySort(m([a], [], reads), [a], new Set(['a']))).toEqual({ kind: 'confirmed', opponent: a, read: '김철수선생' })
    expect(classifySort(m([a], [], reads), [b], new Set(['a']))).toEqual({ kind: 'conflict', opponent: a, read: '김철수선생' })
    expect(classifySort(m([a], [], reads), [], new Set())).toEqual({ kind: 'nameOnly', opponent: a, read: '김철수선생' })
  })
  it('상대를 제안해도 읽은 닉네임을 함께 낸다 (다른 사람이면 새 상대로): 맞춘 이름과 같게 읽힌 것을 먼저, 두 글자 미만은 없음', () => {
    // 두 모델 중 뒤의 읽기가 맞았으면 그 읽기를 (앞의 오독이 아니라)
    expect(classifySort(m([a], [], ['김철소선생', '김철수선생']), [], new Set())).toMatchObject({ kind: 'nameOnly', read: '김철수선생' })
    expect(classifySort(m([], [a], ['김철수선셍']), [], new Set())).toEqual({ kind: 'near', opponents: [a], read: '김철수선셍' })
    expect(classifySort(m([], [], ['새상대']), [a], new Set(['a']))).toEqual({ kind: 'renamed', opponents: [a], read: '새상대' })
    expect(classifySort(m([], [a], ['김']), [], new Set())).toEqual({ kind: 'near', opponents: [a], read: null })
  })
  it('같은 이름 여럿은 보류, 비슷한 이름은 제안, 프로필만 비슷하면 닉네임 변경 의심(여럿이면 모두)', () => {
    expect(classifySort(m([a, b]), [], new Set()).kind).toBe('ambiguous')
    expect(classifySort(m([], [a]), [b], new Set())).toEqual({ kind: 'near', opponents: [a], read: null })
    expect(classifySort(m([], [], ['새상대']), [a, b], new Set(['a', 'b']))).toEqual({ kind: 'renamed', opponents: [a, b], read: '새상대' })
  })
  it('이름을 못 읽었으면 프로필이 비슷해도 닉네임 변경을 의심하지 않는다', () => {
    expect(classifySort(m([], [], []), [a], new Set(['a']))).toEqual({ kind: 'none' })
  })
  it('아무것도 안 맞으면 읽은 이름으로 새 상대, 익명은 아무 제안도 하지 않는다', () => {
    expect(classifySort(m([], [], ['새상대']), [], new Set())).toEqual({ kind: 'new', name: '새상대' })
    expect(classifySort(m([], [], ['익명'], true), [a], new Set(['a']))).toEqual({ kind: 'anonymous' })
  })
})
