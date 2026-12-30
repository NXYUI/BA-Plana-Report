// 방덱 분석 계산: 일치 구간(서로 겹치지 않게), Wilson 정렬, 상대별 이력(변경 횟수·순서 추정), 내 방덱을 뚫은 덱(분모 = 만난 판).

import { describe, expect, it } from 'vitest'
import { defenseDecks, facedDefenses, findCounters, findMatchups, matchTier, seenDecks, missingStudents, opponentDeckWeights, picksForOpponent, summarizeOpponents, wilsonLower } from '../src/shared/defense'
import { groupSimilar, looksSame, normalizeGray, type HeaderFeatures } from '../src/shared/headerMatch'
import { compositionKey } from '../src/shared/stats'
import type { Opponent } from '../src/shared/opponents'
import type { BattleRecord, BattleSide } from '../src/shared/types'

const team = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k) => ({ studentKey: k === '-' ? null : k, damage: 1 })),
})
let n = 0
const battle = (left: BattleSide, right: BattleSide, playedAt?: string): BattleRecord => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  seasonId: 's',
  createdAt: `2026-10-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`,
  ...(playedAt ? { playedAt, playedAtSource: 'manual' as const } : {}),
  fileHash: '',
  panelHash: '',
  contentKey: '',
  left,
  right,
  image: null,
})
const key = (keys: string[]) => compositionKey(team('defense', 'win', keys))
const T = ['1', '2', '3', '4', '5', '6']

describe('일치 구간', () => {
  it('완전 일치 · 같은 학생 배치만 다름 · 4명 이상 같음은 서로 겹치지 않는다. 빈 칸은 세지 않는다', () => {
    expect(matchTier(key(T), key(T))?.tier).toBe('exact')
    // 스페셜 순서는 원래 무시(같은 키)
    expect(matchTier(key(T), key(['1', '2', '3', '4', '6', '5']))?.tier).toBe('exact')
    expect(matchTier(key(T), key(['2', '1', '3', '4', '5', '6']))?.tier).toBe('sameMembers')
    // 스트라이커와 스페셜을 서로 바꾼 것은 같은 학생이라도 배치 차이가 아니다 → 6명 같음이라 참고 구간
    expect(matchTier(key(T), key(['5', '2', '3', '4', '1', '6']))).toEqual({ tier: 'similar', common: 6 })
    expect(matchTier(key(T), key(['1', '2', '3', '4', '7', '8']))).toEqual({ tier: 'similar', common: 4 })
    expect(matchTier(key(T), key(['1', '2', '3', '7', '8', '9']))).toBeNull()
    expect(matchTier(key(T), key(['1', '2', '3', '-', '-', '-']))).toBeNull()
  })
})

describe('카운터', () => {
  it('구간마다 내 공격덱을 모으고, 판수가 적은 100%보다 표본이 큰 높은 승률을 위로', () => {
    const A = ['11', '12', '13', '14', '15', '16']
    const B = ['21', '22', '23', '24', '25', '26']
    const list: BattleRecord[] = [
      battle(team('attack', 'win', A), team('defense', 'lose', T)),
      ...Array.from({ length: 10 }, (_, i) => battle(team('attack', i < 9 ? 'win' : 'lose', B), team('defense', i < 9 ? 'lose' : 'win', T))),
      battle(team('attack', 'win', A), team('defense', 'lose', ['2', '1', '3', '4', '5', '6'])),
      // 방어 기록은 카운터에 들지 않는다
      battle(team('defense', 'lose', A), team('attack', 'win', T)),
    ]
    const c = findCounters(list, key(T))
    expect(c.exact.map((r) => [r.key, r.wins, r.games])).toEqual([
      [key(B), 9, 10],
      [key(A), 1, 1],
    ])
    expect(c.sameMembers.map((r) => r.key)).toEqual([key(A)])
    expect(c.similar).toEqual([])
    expect(wilsonLower(1, 1)).toBeLessThan(wilsonLower(60, 100))
  })

  it('보유 학생으로 짤 수 없으면 빠진 학생을 알려 주고, 보유를 정하지 않았으면 따지지 않는다', () => {
    expect(missingStudents(key(['1', '2', '3', '4', '5', '6']), new Set(['1', '2', '3', '4']))).toEqual(['5', '6'])
    expect(missingStudents(key(T), null)).toEqual([])
  })

  it('내가 만난 방덱: 만난 횟수 많은 순', () => {
    const list = [battle(team('attack', 'win', T), team('defense', 'lose', ['9', '8', '7', '6', '5', '4'])), battle(team('attack', 'lose', T), team('defense', 'win', T)), battle(team('attack', 'win', T), team('defense', 'lose', T))]
    expect(facedDefenses(list).map((x) => [x.key, x.games])).toEqual([
      [key(T), 2],
      [key(['9', '8', '7', '6', '5', '4']), 1],
    ])
  })
})

describe('상대별 방덱', () => {
  const opp = (id: string): Opponent => ({ id, seasonId: 's', name: id, note: '', createdAt: '' })

  it('시간순 관측에서 방덱이 바뀐 횟수, 최신이 먼저, 시각을 모르면 순서가 추정이라고 알린다', () => {
    const X = ['31', '32', '33', '34', '35', '36']
    const b1 = battle(team('attack', 'win', T), team('defense', 'lose', X), '2026-10-01T10:00:00.000Z')
    const b2 = battle(team('attack', 'lose', T), team('defense', 'win', T), '2026-10-01T11:00:00.000Z')
    const b3 = battle(team('attack', 'win', T), team('defense', 'lose', X), '2026-10-01T12:00:00.000Z')
    const a = opp('a')
    const [s] = summarizeOpponents([a], [b3, b1, b2], new Map([b1, b2, b3].map((b) => [b.id, a])))
    expect(s.observations.map((o) => o.battle.id)).toEqual([b3.id, b2.id, b1.id])
    expect(s).toMatchObject({ games: 3, wins: 2, orderUncertain: false, lastSeen: '2026-10-01T12:00:00.000Z' })
    expect(s.attack).toMatchObject({ games: 3, wins: 2, changes: 2 })
    expect(s.defense.games).toBe(0)
    const b4 = battle(team('attack', 'win', T), team('defense', 'lose', X))
    const [u] = summarizeOpponents([a], [b1, b4], new Map([b1, b4].map((b) => [b.id, a])))
    expect(u.orderUncertain).toBe(true)
  })
})

describe('내 방덱을 뚫은 덱', () => {
  it('분모는 그 방덱으로 만난 모든 판이고, 이긴 판만 모으지 않는다', () => {
    const mine = T
    const X = ['41', '42', '43', '44', '45', '46']
    const list = [
      battle(team('defense', 'lose', mine), team('attack', 'win', X)),
      battle(team('defense', 'win', mine), team('attack', 'lose', X)),
      battle(team('defense', 'win', mine), team('attack', 'lose', X)),
    ]
    const [d] = defenseDecks(list)
    expect(d).toMatchObject({ key: key(mine), games: 3, wins: 2 })
    expect(d.attackers[0]).toMatchObject({ key: key(X), games: 3, wins: 1 })
  })
})

describe('상대 맞춤 추천', () => {
  const obs = (defense: string[], n: number) =>
    Array.from({ length: n }, () => ({
      battle: battle(team('attack', 'win', ['0']), team('defense', 'lose', defense)),
      time: '',
      timeKnown: true,
      myRole: 'attack' as const,
      theirKey: key(defense),
      myKey: '',
      defenseKey: key(defense),
      attackKey: '',
      win: true,
    }))
  const X = ['51', '52', '53', '54', '55', '56']
  const Y = ['61', '62', '63', '64', '65', '66']
  const A = ['71', '72', '73', '74', '75', '76']

  it('방덱 비중은 최근 관측일수록 크고 합이 1', () => {
    const w = opponentDeckWeights([...obs(X, 1), ...obs(Y, 2)])
    expect(w.reduce((s, d) => s + d.weight, 0)).toBeCloseTo(1, 6)
    // X(최신 1회 = 1) vs Y(0.7 + 0.49 = 1.19)
    expect(w.map((d) => d.defenseKey)).toEqual([key(Y), key(X)])
  })

  it('많이 시험한 방덱이 상대의 비중보다 크게 반영되지 않는다 (판수를 합치지 않음), 기록 없는 방덱은 0', () => {
    // 상대는 X와 Y를 같은 비중으로 쓴다 (최근 순서: X, Y, X, Y → 비중이 거의 같다)
    const o = [...obs(X, 1), ...obs(Y, 1), ...obs(X, 1), ...obs(Y, 1)]
    const mine = [
      ...Array.from({ length: 10 }, (_, i) => battle(team('attack', i < 9 ? 'win' : 'lose', A), team('defense', i < 9 ? 'lose' : 'win', X))),
      battle(team('attack', 'lose', A), team('defense', 'win', Y)),
    ]
    const [p] = picksForOpponent(o, mine)
    const wx = opponentDeckWeights(o).find((d) => d.defenseKey === key(X))!.weight
    const wy = 1 - wx
    expect(p.key).toBe(key(A))
    expect(p.index).toBeCloseTo(wx * wilsonLower(9, 10) + wy * wilsonLower(0, 1), 6)
    expect(p.coverage).toBeCloseTo(1, 6)
    expect(p.battles).toBe(11)
    // 판수를 합쳐 계산했다면 9/11 쪽으로 쏠린다
    expect(p.index).toBeLessThan(wilsonLower(9, 11))
  })

  it('같은 학생·배치만 다른 방덱 기록은 참고로만 세고 지수에 넣지 않는다', () => {
    const o = obs(X, 1)
    const swapped = ['52', '51', '53', '54', '55', '56']
    const [p] = picksForOpponent(o, [battle(team('attack', 'win', A), team('defense', 'lose', swapped))])
    expect(p).toMatchObject({ key: key(A), index: 0, coverage: 0, nearWins: 1, nearGames: 1 })
  })
})

describe('같은 상대 묶음 제안', () => {
  const f = (seed: number, noise = 0): HeaderFeatures => {
    const v = (n: number, s: number) => normalizeGray(Array.from({ length: n }, (_, i) => Math.sin(i * s) * 100 + Math.cos(i * noise + s) * noise * 10))
    return { name: v(96 * 12, seed), portrait: v(16 * 14, seed + 1), banner: v(48 * 6, seed + 2) }
  }
  it('세 부분이 모두 비슷해야 같다고 보고, 이어진다고 다른 것까지 묶지 않는다(연쇄 금지), 이미지 없는 것은 혼자', () => {
    const a = f(0.3)
    const a2 = f(0.3, 0.01)
    const b = f(0.9)
    expect(looksSame(a, a2)).toBe(true)
    expect(looksSame(a, b)).toBe(false)
    // 닉네임 그림만 같고 초상화가 다르면 다른 상대
    expect(looksSame(a, { ...a, portrait: b.portrait })).toBe(false)
    const groups = groupSimilar(['1', '2', '3', '4'], new Map([['1', a], ['2', b], ['3', a2], ['4', null]]))
    expect(groups).toEqual([['1', '3'], ['2'], ['4']])
  })
})

describe('상대가 나를 공격한 판 (공덱)', () => {
  const opp = (id: string): Opponent => ({ id, seasonId: 's', name: id, note: '', createdAt: '' })
  it('내 방어 기록은 상대의 공덱 이력으로 따로 세고, 상대 방덱 이력(카운터·추천)에는 섞지 않는다', () => {
    const X = ['81', '82', '83', '84', '85', '86']
    const Y = ['91', '92', '93', '94', '95', '96']
    // 내가 공격: 상대 방덱 T
    const atk = battle(team('attack', 'win', X), team('defense', 'lose', T), '2026-10-01T10:00:00.000Z')
    // 상대가 나를 공격: 상대 공덱 X → Y로 바꿈, 내 방덱은 T
    const d1 = battle(team('defense', 'win', T), team('attack', 'lose', X), '2026-10-01T11:00:00.000Z')
    const d2 = battle(team('defense', 'lose', T), team('attack', 'win', Y), '2026-10-01T12:00:00.000Z')
    const a = opp('a')
    const [s] = summarizeOpponents([a], [atk, d1, d2], new Map([atk, d1, d2].map((b) => [b.id, a])))
    expect(s.games).toBe(3)
    expect(s.attack.observations.map((o) => o.theirKey)).toEqual([key(T)])
    expect(s.defense.observations.map((o) => [o.theirKey, o.myKey, o.win])).toEqual([
      [key(Y), key(T), false],
      [key(X), key(T), true],
    ])
    expect(s.defense).toMatchObject({ games: 2, wins: 1, changes: 1 })
    // 방어 관측의 defenseKey는 내 방덱, attackKey는 상대 공덱
    expect(s.defense.observations[0]).toMatchObject({ defenseKey: key(T), attackKey: key(Y), myRole: 'defense' })
    // 덱 추천은 상대 방덱(내 공격 관측)만 본다
    expect(opponentDeckWeights(s.attack.observations).map((d) => d.defenseKey)).toEqual([key(T)])
  })
})

describe('매치업 찾기 (양방향, 내 편·상대 편 모두)', () => {
  const D = ['1', '2', '3', '4', '5', '6'] // 대상 방덱
  const A = ['11', '12', '13', '14', '15', '16'] // 공덱 A
  const B = ['21', '22', '23', '24', '25', '26'] // 공덱 B

  it('방덱 → 뚫은 공덱: 내가 공격한 판과 상대가 내 방덱을 공격한 판을 모두 센다', () => {
    const battles = [
      battle(team('attack', 'win', A), team('defense', 'lose', D)), // 내 A가 상대 D를 뚫음
      battle(team('attack', 'lose', A), team('defense', 'win', D)),
      battle(team('defense', 'lose', D), team('attack', 'win', B)), // 상대 B가 내 D를 뚫음
    ]
    const r = findMatchups(battles, key(D), 'beatDefense')
    const a = r.exact.find((x) => x.key === key(A))!
    const b = r.exact.find((x) => x.key === key(B))!
    expect([a.games, a.wins, a.mine, a.theirs]).toEqual([2, 1, 2, 0])
    expect([b.games, b.wins, b.mine, b.theirs]).toEqual([1, 1, 0, 1])
    // 내 공격 판만 보는 카운터 찾기는 이 함수의 한 경우
    expect(findCounters(battles, key(D)).exact.map((x) => [x.key, x.games, x.wins])).toEqual([[key(A), 2, 1]])
  })

  it('공덱 → 막은 방덱: 승률은 방어 쪽(막은 비율)', () => {
    const battles = [
      battle(team('defense', 'win', D), team('attack', 'lose', A)), // 내 D가 상대 A를 막음
      battle(team('attack', 'lose', A), team('defense', 'win', D)), // 내 A가 상대 D에 막힘
      battle(team('attack', 'win', A), team('defense', 'lose', B)), // 내 A가 상대 B를 뚫음
    ]
    const r = findMatchups(battles, key(A), 'stopAttack')
    const d = r.exact.find((x) => x.key === key(D))!
    const b = r.exact.find((x) => x.key === key(B))!
    expect([d.games, d.wins, d.mine, d.theirs]).toEqual([2, 2, 1, 1])
    expect([b.games, b.wins]).toEqual([1, 0])
    // Wilson 하한 순: 2전 2승인 D가 위
    expect(r.exact[0].key).toBe(key(D))
  })

  it('만난 덱: 그 역할로 나온 편성을 내 편·상대 편 모두에서 센다', () => {
    const battles = [
      battle(team('attack', 'win', A), team('defense', 'lose', D)),
      battle(team('defense', 'win', D), team('attack', 'lose', B)),
      battle(team('defense', 'lose', D), team('attack', 'win', A)),
    ]
    const atk = seenDecks(battles, 'attack')
    expect(atk.map((x) => [x.key, x.games, x.wins, x.mine, x.theirs])).toEqual([
      [key(A), 2, 2, 1, 1],
      [key(B), 1, 0, 0, 1],
    ])
    expect(seenDecks(battles, 'defense').map((x) => [x.key, x.games, x.mine, x.theirs])).toEqual([[key(D), 3, 2, 1]])
  })

  it('배치만 다른 대상·비슷한 대상은 다른 구간으로, 두 편의 역할이 같은 이상한 기록은 뺀다', () => {
    const swapped = ['2', '1', '3', '4', '5', '6']
    const battles = [
      battle(team('attack', 'win', A), team('defense', 'lose', swapped)),
      battle(team('attack', 'win', A), team('defense', 'lose', ['1', '2', '3', '4', '9', '8'])),
      battle(team('attack', 'win', A), team('attack', 'lose', D)),
    ]
    const r = findMatchups(battles, key(D), 'beatDefense')
    expect(r.exact).toEqual([])
    expect(r.sameMembers.map((x) => x.games)).toEqual([1])
    expect(r.similar.map((x) => [x.games, x.commonMin])).toEqual([[1, 4]])
  })
})
