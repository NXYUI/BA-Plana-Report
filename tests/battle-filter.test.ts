import { describe, expect, it } from 'vitest'
import { EMPTY_BATTLE_FILTER, battleFilterActive, battleLocalDate, filterBattles } from '../src/renderer/src/lib/battleFilter'
import type { BattleRecord, BattleSide, RosterStudent } from '../src/shared/types'

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: i })),
})
const battle = (id: string, playedAt: string, win: boolean, mine: string[], theirs: string[]): BattleRecord => ({
  id,
  seasonId: 's',
  createdAt: '2026-10-01T00:00:00Z',
  playedAt,
  fileHash: id,
  panelHash: '',
  contentKey: '',
  left: side('attack', win ? 'win' : 'lose', mine),
  right: side('defense', win ? 'lose' : 'win', theirs),
  image: null,
})
const students = new Map<string, RosterStudent>([
  ['1', { key: '1', name: '호시노', aliases: ['아저씨'], squad: 'striker' } as unknown as RosterStudent],
  ['2', { key: '2', name: '시로코', aliases: [], squad: 'striker' } as unknown as RosterStudent],
])
// 이 기기 시간대 기준: 10/1 23:59와 10/2 00:00은 다른 날 (테스트가 어느 시간대에서 돌아도 같게 로컬 시각으로 만든다)
const local = (d: number, h: number, m: number) => new Date(2026, 9, d, h, m).toISOString()
const battles = [
  battle('a', local(1, 23, 59), true, ['1'], ['2']),
  battle('b', local(2, 0, 0), false, ['2'], ['2']),
  battle('c', local(3, 12, 0), true, ['2'], ['1']),
]
const ids = (f: Partial<typeof EMPTY_BATTLE_FILTER>) => filterBattles(battles, { ...EMPTY_BATTLE_FILTER, ...f }, students).map((b) => b.id)

describe('전투 기록 거르기', () => {
  it('조건이 없으면 그대로', () => {
    expect(battleFilterActive(EMPTY_BATTLE_FILTER)).toBe(false)
    expect(filterBattles(battles, EMPTY_BATTLE_FILTER, students)).toBe(battles)
  })
  it('학생은 어느 편이든 이름·별칭으로', () => {
    expect(ids({ query: '호시' })).toEqual(['a', 'c'])
    expect(ids({ query: '아저씨' })).toEqual(['a', 'c'])
    expect(ids({ query: '없는학생' })).toEqual([])
  })
  it('승패는 내 입장', () => {
    expect(ids({ outcome: 'win' })).toEqual(['a', 'c'])
    expect(ids({ outcome: 'lose' })).toEqual(['b'])
  })
  it('기간은 표에 보이는 이 기기 날짜, 양 끝 포함, 거꾸로 넣어도', () => {
    expect(battleLocalDate(battles[0])).toBe('2026-10-01')
    expect(battleLocalDate(battles[1])).toBe('2026-10-02')
    expect(ids({ from: '2026-10-02' })).toEqual(['b', 'c'])
    expect(ids({ to: '2026-10-01' })).toEqual(['a'])
    expect(ids({ from: '2026-10-02', to: '2026-10-02' })).toEqual(['b'])
    expect(ids({ from: '2026-10-03', to: '2026-10-01' })).toEqual(['a', 'b', 'c'])
  })
  it('조건은 모두 만족해야', () => {
    expect(ids({ query: '시로코', outcome: 'win', from: '2026-10-02' })).toEqual(['c'])
  })
})
