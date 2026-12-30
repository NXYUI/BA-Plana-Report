// 시즌 결산 숫자와 모모톡 문장 (src/shared/recap.ts): 내 편(왼쪽)만 본다

import { describe, expect, it } from 'vitest'
import { josa, momoSummary, numRo, seasonRecap, winRate } from '../src/shared/recap'
import type { BattleRecord, BattleSide } from '../src/shared/types'

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[], damage: number[] = []): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k || null, damage: damage[i] ?? null })),
})
const local = (d: number, h = 12) => new Date(2026, 9, d, h, 0).toISOString()
let n = 0
const battle = (role: 'attack' | 'defense', win: boolean, mine: string[], day: number, damage: number[] = [], theirs = ['90', '91']): BattleRecord => ({
  id: `b${++n}`,
  seasonId: 's',
  createdAt: local(day),
  playedAt: local(day),
  fileHash: `f${n}`,
  panelHash: '',
  contentKey: '',
  left: side(role, win ? 'win' : 'lose', mine, damage),
  right: side(role === 'attack' ? 'defense' : 'attack', win ? 'lose' : 'win', theirs, [9_999_999]),
  image: null,
})
const names: Record<string, string> = { '1': '아루', '2': '히나', '3': '시로코', '4': '호시노', '5': '무츠키', '6': '이즈미', '7': '아루(새해)' }
const name = (k: string) => names[k] ?? k

describe('시즌 결산', () => {
  const team = ['1', '2', '3', '4', '', '', '5', '6']
  const battles = [
    battle('attack', true, team, 17, [100, 3_412_860]),
    battle('attack', true, team, 17),
    battle('attack', false, ['1', '3'], 17),
    battle('defense', true, ['2', '4'], 18),
    battle('defense', false, team, 18),
  ]
  const r = seasonRecap(battles)

  it('판·승패·공격·방어·학생 수', () => {
    expect([r.games, r.wins, r.losses]).toEqual([5, 3, 2])
    expect(r.attack).toEqual({ wins: 2, losses: 1 })
    expect(r.defense).toEqual({ wins: 1, losses: 1 })
    expect(r.students).toBe(6)
    expect(winRate(r)).toBe('60.0%')
    expect(winRate({ wins: 0, losses: 0 })).toBe('–')
  })

  it('가장 바빴던 날, 가장 큰 딜량은 내 편에서만 (상대 딜량은 보지 않는다)', () => {
    expect(r.busiest).toEqual({ date: '2026-10-17', games: 3 })
    expect(r.topDamage).toEqual({ key: '2', damage: 3_412_860, date: '2026-10-17' })
  })

  it('함께한 학생은 판 수(같으면 승) 순으로 다섯, 가장 많이 이긴 편성', () => {
    // 1~4는 모두 4판: 3승인 2·4가 앞, 2승인 1·3이 뒤
    expect(r.top.map((s) => s.key)).toEqual(['2', '4', '1', '3', '5'])
    expect(r.top[0]).toEqual({ key: '2', games: 4, wins: 3, losses: 1 })
    expect(r.bestTeam).toMatchObject({ wins: 2, losses: 1 })
    expect(r.bestTeam?.key).toContain('1>2>3>4')
  })

  it('기록이 없으면 빈 결산', () => {
    const e = seasonRecap([])
    expect([e.games, e.students, e.busiest, e.topDamage, e.bestTeam]).toEqual([0, 0, null, null, null])
  })
})

describe('조사', () => {
  it('받침에 맞는 이/가, 과/와 (괄호 속 마지막 한글을 본다)', () => {
    expect(josa('시로코', '이', '가')).toBe('시로코가')
    expect(josa('아루(새해)', '이', '가')).toBe('아루(새해)가')
    expect(josa('히나(드레스)', '과', '와')).toBe('히나(드레스)와')
    expect(josa('마린', '이', '가')).toBe('마린이')
  })
  it('숫자 뒤 으로/로', () => {
    expect(numRo(2_987_340)).toBe('2,987,340으로')
    expect(numRo(5)).toBe('5로')
    expect(numRo(3)).toBe('3으로')
    expect(numRo(11)).toBe('11로')
    expect(numRo(6)).toBe('6으로')
  })
})

describe('모모톡', () => {
  it('정리한 판, 승패와 모두 이긴 쪽, 가장 많이 때린 학생, 진 판', () => {
    const saved = [
      battle('attack', true, ['1', '2'], 20, [10, 2_987_340]),
      battle('attack', true, ['1'], 20),
      battle('attack', true, ['1'], 20),
      battle('defense', true, ['3'], 20),
      battle('defense', false, ['3'], 20),
    ]
    const m = momoSummary(saved, name)
    expect(m.lines).toEqual([
      '선생님, 방금 가져온 5판을 정리했어요.',
      '4승 1패예요. 공격 3판은 모두 이겼어요.',
      '히나가 2,987,340으로 가장 많이 때렸어요.',
      '진 판은 방어 1판이에요. 기록에서 다시 볼 수 있어요.',
    ])
    expect(m.losses).toBe(1)
  })
  it('모두 이기거나 모두 졌을 때, 인연 랭크가 오른 학생', () => {
    const wins = momoSummary([battle('attack', true, ['7'], 1), battle('defense', true, ['7'], 1)], name, { key: '7', from: 4, to: 5 })
    expect(wins.lines).toEqual(['선생님, 방금 가져온 2판을 정리했어요.', '2판 모두 이겼어요!', '아루(새해)와의 인연 랭크가 4에서 5로 올랐어요.'])
    const lost = momoSummary([battle('attack', false, ['1'], 1), battle('attack', false, ['1'], 1)], name)
    expect(lost.lines[1]).toBe('2판 모두 졌어요. 다음엔 이길 수 있을 거예요.')
    expect(lost.lines.some((l) => l.startsWith('진 판은'))).toBe(false)
  })
})
