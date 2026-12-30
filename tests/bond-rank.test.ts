// 인연 랭크 (기준 2): 내 편 출전 1점 + 이기면 1점, 랭크 r까지 누적 r×(r−1)점, 최대 100. 처음 나온 학생은 랭크 업으로 세지 않는다.

import { describe, expect, it } from 'vitest'
import { bondLineTier, bondRank, bondRankInfo, bondRankUp, bondTallies, pointsForRank } from '../src/shared/bondRank'
import type { BattleRecord } from '../src/shared/types'

const battle = (id: string, mine: string[], outcome: 'win' | 'lose', theirs: string[] = []): BattleRecord =>
  ({
    id,
    seasonId: 's',
    createdAt: '2026-10-29T00:00:00.000Z',
    fileHash: id,
    panelHash: '',
    contentKey: id,
    left: { role: 'attack', outcome, slots: mine.map((studentKey) => ({ studentKey, damage: null })) },
    right: { role: 'defense', outcome: outcome === 'win' ? 'lose' : 'win', slots: theirs.map((studentKey) => ({ studentKey, damage: null })) },
    image: null,
  }) as BattleRecord

describe('인연 점수', () => {
  it('내 편만, 출전 1점 + 이기면 1점, 한 판에 같은 학생은 한 번', () => {
    const t = bondTallies([battle('a', ['1', '2', '1'], 'win', ['9']), battle('b', ['1'], 'lose')])
    expect(t.get('1')).toEqual({ games: 2, wins: 1, points: 3 })
    expect(t.get('2')).toEqual({ games: 1, wins: 1, points: 2 })
    expect(t.has('9')).toBe(false)
  })
})

describe('인연 랭크', () => {
  it('누적 r×(r−1)점, 0점이면 0, 최대 100', () => {
    expect([0, 1, 2, 5, 6, 11, 12, 20, 89, 90].map(bondRank)).toEqual([0, 1, 2, 2, 3, 3, 4, 5, 9, 10])
    expect(bondRank(pointsForRank(100))).toBe(100)
    expect(bondRank(1e9)).toBe(100)
  })

  it('다음 랭크까지 남은 점수와 진행', () => {
    expect(bondRankInfo(77)).toEqual({ rank: 9, next: 13, progress: (77 - 72) / (90 - 72) })
    expect(bondRankInfo(0)).toEqual({ rank: 0, next: 1, progress: 0 })
    expect(bondRankInfo(pointsForRank(100)).next).toBeNull()
  })

  it('인연 대사 구간', () => {
    expect([1, 19, 20, 39, 40, 69, 70, 100].map(bondLineTier)).toEqual([0, 0, 1, 1, 2, 2, 3, 3])
  })
})

describe('랭크 업', () => {
  it('가장 많이 오른 학생, 처음 나온 학생은 빼고', () => {
    const before = bondTallies([battle('a', ['1', '2'], 'lose')]) // 1: 1점(랭크 1), 2: 1점
    const after = bondTallies([battle('a', ['1', '2'], 'lose'), battle('b', ['1', '2', '3'], 'win'), battle('c', ['1'], 'win')])
    // 1: 1+2+2 = 5점(랭크 2), 2: 3점(랭크 2), 3: 처음(빼고)
    const up = bondRankUp(before, after, ['1', '2', '3'], () => 0)
    expect(up).toEqual({ key: '1', from: 1, to: 2 })
    expect(bondRankUp(after, after, ['1'])).toBeNull()
    expect(bondRankUp(new Map(), after, ['1', '2', '3'])).toBeNull()
  })
})
