import { describe, expect, it } from 'vitest'
import { compositionKey, compositionStats, contentKey, expectedGap, expectedLevel, studentDetail, studentStats, winRate } from '../src/shared/stats'
import { buildRoster, splitVariant } from '../src/shared/roster'
import { nameSimilarity } from '../src/shared/fuzzy'
import type { BattleRecord, BattleSide } from '../src/shared/types'

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: i * 100 })),
})
const battle = (id: string, left: BattleSide, right: BattleSide): BattleRecord => ({
  id,
  seasonId: 's',
  createdAt: `2026-10-14T00:00:0${id}Z`,
  fileHash: id,
  panelHash: '',
  contentKey: '',
  left,
  right,
  image: null,
})

describe('조합 키', () => {
  it('스트라이커는 순서를 구분하고 스페셜은 순서를 무시한다', () => {
    const a = side('attack', 'win', ['1', '2', '3', '4', 'x', 'y'])
    const b = side('attack', 'win', ['1', '2', '3', '4', 'y', 'x'])
    const c = side('attack', 'win', ['2', '1', '3', '4', 'x', 'y'])
    expect(compositionKey(a)).toBe(compositionKey(b))
    expect(compositionKey(a)).not.toBe(compositionKey(c))
  })
})

describe('조합 통계', () => {
  it('한 전투에서 공격 조합과 방어 조합이 각각 집계된다', () => {
    const A = ['1', '2', '3', '4', 'x', 'y']
    const D = ['5', '6', '7', '8', 'z', 'w']
    const stats = compositionStats([
      battle('1', side('attack', 'win', A), side('defense', 'lose', D)),
      battle('2', side('defense', 'win', A), side('attack', 'lose', D)),
      battle('3', side('attack', 'lose', A), side('defense', 'win', D)),
    ])
    const a = stats.find((s) => s.strikers[0] === '1')!
    expect(a.attack).toEqual({ games: 2, wins: 1 })
    expect(a.defense).toEqual({ games: 1, wins: 1 })
    expect(a.total).toEqual({ games: 3, wins: 2 })
    const d = stats.find((s) => s.strikers[0] === '5')!
    expect(d.defense).toEqual({ games: 2, wins: 1 })
    expect(d.attack).toEqual({ games: 1, wins: 0 })
  })

  it('학생 통계는 딜량 평균과 함께 쓴 학생을 센다', () => {
    const s = studentStats([
      battle('1', side('attack', 'win', ['1', '2', '3', '4', 'x', 'y']), side('defense', 'lose', ['5', '6', '7', '8', 'z', 'w'])),
    ])
    const one = s.find((x) => x.key === '1')!
    expect(one.attack).toEqual({ games: 1, wins: 1 })
    expect(one.slotCounts[0]).toBe(1)
    expect(one.partners['2']).toBe(1)
    expect(one.partners['5']).toBeUndefined()
  })

  it('내용 키는 딜량까지 같아야 같은 전투로 본다', () => {
    const l = side('attack', 'win', ['1', '2', '3', '4', 'x', 'y'])
    const r = side('defense', 'lose', ['5', '6', '7', '8', 'z', 'w'])
    const r2 = { ...r, slots: r.slots.map((s, i) => (i === 0 ? { ...s, damage: 1 } : s)) }
    expect(contentKey({ left: l, right: r })).not.toBe(contentKey({ left: l, right: r2 }))
  })
})

describe('명부', () => {
  it('이름이 같은 항목(호시노(무장) 탱커형/딜러형)은 한 학생으로 합친다', () => {
    const roster = buildRoster([
      { Id: 10099, Name: '호시노(무장)', SquadType: 'Main', IsReleased: [true, true, false] },
      { Id: 10098, Name: '호시노(무장)', SquadType: 'Main', IsReleased: [true, true, true] },
      { Id: 10005, Name: '호시노', SquadType: 'Main', IsReleased: [true, true, true] },
    ])
    const armed = roster.find((s) => s.name === '호시노(무장)')!
    expect(armed.key).toBe('10098')
    expect(armed.ids).toEqual([10098, 10099])
    expect(armed.baseName).toBe('호시노')
    expect(armed.variant).toBe('무장')
    expect(roster).toHaveLength(2)
  })

  it('동기화해도 별칭과 기준 이미지는 유지한다', () => {
    const prev = buildRoster([{ Id: 1, Name: '에이미', SquadType: 'Main', IsReleased: [true, true, true] }])
    prev[0].aliases = ['에미']
    prev[0].refs = ['refs/1/a.png']
    const next = buildRoster([{ Id: 1, Name: '에이미', SquadType: 'Main', IsReleased: [true, true, true] }], prev)
    expect(next[0].aliases).toEqual(['에미'])
    expect(next[0].refs).toEqual(['refs/1/a.png'])
  })

  it('이격 이름을 나눈다', () => {
    expect(splitVariant('에이미(수영복)')).toEqual({ baseName: '에이미', variant: '수영복' })
    expect(splitVariant('시로코*테러')).toEqual({ baseName: '시로코', variant: '테러' })
    expect(splitVariant('슌')).toEqual({ baseName: '슌', variant: null })
  })
})

describe('이름 비교', () => {
  it('OCR이 한 글자를 틀려도 가장 가까운 이름을 고른다', () => {
    expect(nameSimilarity('호시노(무장)', '호시노 무장')).toBe(1)
    expect(nameSimilarity('시로코*테러', '시로코테리')).toBeGreaterThan(0.8)
    expect(nameSimilarity('에이미(수영복)', '에이미')).toBeLessThan(0.7)
  })
})

describe('편 필터 (양쪽 / 내 편 / 상대 편)', () => {
  const A = ['1', '2', '3', '4', 'x', 'y']
  const D = ['5', '6', '7', '8', 'z', 'w']
  // 1: 내가 A로 공격해 이김, 2: 내가 A로 방어해 짐(상대 D가 공격해 이김), 3: 상대가 A로 방어했는데 내가 D로 공격해 이김
  const battles = [
    battle('1', side('attack', 'win', A), side('defense', 'lose', D)),
    battle('2', side('defense', 'lose', A), side('attack', 'win', D)),
    battle('3', side('attack', 'win', D), side('defense', 'lose', A)),
  ]
  const keyA = compositionKey(side('attack', 'win', A))
  it('조합: 양쪽은 두 편 모두, 내 편·상대 편은 그 편만 센다', () => {
    const of = (f: 'both' | 'mine' | 'theirs') => compositionStats(battles, f).find((c) => c.key === keyA)!
    expect(of('both').total).toEqual({ games: 3, wins: 1 })
    expect(of('mine')).toMatchObject({ attack: { games: 1, wins: 1 }, defense: { games: 1, wins: 0 }, total: { games: 2, wins: 1 } })
    expect(of('theirs')).toMatchObject({ attack: { games: 0, wins: 0 }, defense: { games: 1, wins: 0 }, total: { games: 1, wins: 0 } })
  })
  it('학생: 승률·위치·상세도 고른 편만 (상세의 내 승률은 그 편에 있을 때만)', () => {
    expect(studentStats(battles, 'mine').find((s) => s.key === '1')!.total).toEqual({ games: 2, wins: 1 })
    expect(studentStats(battles, 'theirs').find((s) => s.key === '1')!.total).toEqual({ games: 1, wins: 0 })
    const mine = studentDetail(battles, '1', 8, 'mine')
    expect(mine.mine).toEqual({ games: 2, wins: 1 })
    expect(mine.against).toEqual({ games: 0, wins: 0 })
    const theirs = studentDetail(battles, '1', 8, 'theirs')
    // 상대 편에서 만난 판: 그 편은 졌고(0/1) 나는 이겼다(내 승률 1/1)
    expect(theirs.bySlot[0]).toEqual({ games: 1, wins: 0 })
    expect(theirs.against).toEqual({ games: 1, wins: 1 })
    expect(studentDetail(battles, '1').mine.games + studentDetail(battles, '1').against.games).toBe(3)
  })
})

describe('기대 승률 (상대 강도)', () => {
  const team = (p: string) => [1, 2, 3, 4, 5, 6].map((i) => `${p}${i}`)
  let n = 0
  /** 내가 공격한 판: atk(내 공덱) 대 def(상대 방덱) */
  const attack = (atk: string, def: string, win: boolean) =>
    battle(String(++n), side('attack', win ? 'win' : 'lose', team(atk)), side('defense', win ? 'lose' : 'win', team(def)))
  /** 상대가 나를 공격한 판: def(내 방덱) 대 atk(상대 공덱) */
  const defend = (def: string, atk: string, held: boolean) =>
    battle(String(++n), side('defense', held ? 'win' : 'lose', team(def)), side('attack', held ? 'lose' : 'win', team(atk)))
  const repeat = <T,>(k: number, f: (i: number) => T) => Array.from({ length: k }, (_, i) => f(i))
  const keyOf = (p: string) => compositionKey(side('attack', 'win', team(p)))

  it('쉬운 방덱만 이긴 덱보다 어려운 방덱을 이긴 덱이 기대 대비가 높다', () => {
    // 다른 공덱 O로 X는 10번 중 9번, Y는 10번 중 2번 뚫었다 → X는 쉬운 방덱, Y는 어려운 방덱
    const battles = [
      ...repeat(10, (i) => attack('o', 'x', i < 9)),
      ...repeat(10, (i) => attack('o', 'y', i < 2)),
      ...repeat(5, () => attack('a', 'x', true)), // A: 쉬운 X만 5전 5승
      ...repeat(5, (i) => attack('b', 'y', i < 3)), // B: 어려운 Y에 5전 3승
    ]
    const stats = compositionStats(battles)
    const a = stats.find((c) => c.key === keyOf('a'))!
    const b = stats.find((c) => c.key === keyOf('b'))!
    expect(winRate(a.attack)).toBeGreaterThan(winRate(b.attack)!)
    expect(a.expected.attack.games).toBe(5)
    // 기대 승률: X는 높고 Y는 낮다
    expect(a.expected.attack.expected / 5).toBeGreaterThan(0.8)
    expect(b.expected.attack.expected / 5).toBeLessThan(0.3)
    expect(expectedGap(b.expected.attack)!).toBeGreaterThan(expectedGap(a.expected.attack)!)
  })

  it('자기 판은 기대에 넣지 않는다: 그 상대를 다른 조합이 만난 적이 없으면 셀 수 없다', () => {
    const battles = [...repeat(3, () => attack('a', 'x', true)), attack('b', 'y', false)]
    const a = compositionStats(battles).find((c) => c.key === keyOf('a'))!
    expect(a.attack.games).toBe(3)
    expect(a.expected.attack.games).toBe(0)
    expect(expectedGap(a.expected.attack)).toBeNull()
  })

  it('방어는 상대 공덱이 다른 방덱을 칠 때의 성적으로 기대를 센다', () => {
    // 상대 공덱 P는 내 방덱 E를 4번 모두 뚫은 강한 덱인데, 내 방덱 D는 P를 한 번 막았다
    const battles = [...repeat(4, () => defend('e', 'p', false)), defend('d', 'p', true)]
    const d = compositionStats(battles, 'mine').find((c) => c.key === keyOf('d'))!
    expect(d.expected.defense.games).toBe(1)
    expect(d.expected.defense.expected).toBeLessThan(0.3)
    expect(expectedGap(d.expected.defense)!).toBeGreaterThan(0.5)
  })

  it('빈 칸이 있는 편성과의 판은 기대를 세지 않는다', () => {
    const blank = side('defense', 'lose', team('x'))
    blank.slots[0] = { studentKey: null, damage: null }
    const battles = [attack('o', 'x', true), battle('z', side('attack', 'win', team('a')), blank), attack('a', 'x', true)]
    const a = compositionStats(battles).find((c) => c.key === keyOf('a'))!
    expect(a.attack.games).toBe(2)
    expect(a.expected.attack.games).toBe(1)
  })

  it('편 필터는 어느 판을 더할지만 바꾸고, 조합·역할마다 판수·승·기대의 합이 보존된다', () => {
    const battles = [
      ...repeat(4, (i) => attack('o', 'x', i < 3)),
      attack('a', 'x', true),
      defend('x', 'a', true),
      defend('x', 'o', false),
      defend('a', 'o', true),
      attack('x', 'a', false),
    ]
    const of = (f: 'both' | 'mine' | 'theirs') => new Map(compositionStats(battles, f).map((c) => [c.key, c]))
    const [both, mine, theirs] = [of('both'), of('mine'), of('theirs')]
    for (const [key, c] of both) {
      for (const r of ['attack', 'defense', 'total'] as const) {
        const m = mine.get(key)?.expected[r]
        const t = theirs.get(key)?.expected[r]
        expect(c.expected[r].games).toBe((m?.games ?? 0) + (t?.games ?? 0))
        expect(c.expected[r].wins).toBe((m?.wins ?? 0) + (t?.wins ?? 0))
        expect(c.expected[r].solid).toBe((m?.solid ?? 0) + (t?.solid ?? 0))
        expect(c.expected[r].expected).toBeCloseTo((m?.expected ?? 0) + (t?.expected ?? 0), 10)
      }
    }
  })

  it('자기 승패를 바꿔도 자기 기대는 그대로다 (상대별 성적에서도, 시즌 평균에서도 자기 판을 뺀다)', () => {
    const others = [...repeat(3, (i) => attack('o', 'x', i < 2)), ...repeat(2, (i) => attack('o', 'y', i < 1))]
    const expectOf = (win: boolean) =>
      compositionStats([...others, ...repeat(20, () => attack('a', 'x', win))]).find((c) => c.key === keyOf('a'))!.expected.attack
    const allWin = expectOf(true)
    const allLose = expectOf(false)
    expect(allWin.games).toBe(20)
    expect(allWin.expected).toBeCloseTo(allLose.expected, 10)
  })

  it('미러전(같은 조합끼리)도 그 상대를 다른 조합이 만났을 때만 센다', () => {
    const mirror = attack('a', 'a', true)
    const alone = compositionStats([mirror]).find((c) => c.key === keyOf('a'))!
    expect(alone.expected.attack.games).toBe(0)
    expect(alone.expected.defense.games).toBe(0)
    // 다른 공덱 O가 방덱 A를 쳤고(공격 쪽 근거), 방덱 Z가 공덱 A를 막은 적이 있으면(방어 쪽 근거) 미러전은 양쪽 다 센다.
    // O 대 A, A 대 Z 판은 O·Z를 다른 조합이 만난 적이 없어 세지 않는다
    const withOthers = compositionStats([mirror, attack('o', 'a', false), attack('a', 'z', false)]).find((c) => c.key === keyOf('a'))!
    expect(withOthers.attack.games).toBe(2)
    expect(withOthers.expected.attack.games).toBe(1)
    expect(withOthers.expected.defense.games).toBe(1)
  })

  it('두 편의 역할이 같은 이상한 기록은 기대에도, 다른 조합의 기대에도 섞이지 않는다', () => {
    const base = [...repeat(3, (i) => attack('o', 'x', i < 2)), attack('a', 'x', true)]
    const odd = battle('odd', side('attack', 'win', team('o')), side('attack', 'lose', team('x')))
    const before = compositionStats(base).find((c) => c.key === keyOf('a'))!.expected.attack
    const after = compositionStats([...base, odd])
    expect(after.find((c) => c.key === keyOf('a'))!.expected.attack).toEqual(before)
    expect(after.find((c) => c.key === keyOf('o'))!.expected.attack.games).toBe(3)
  })

  it('근거 단계: 상대를 다른 판에서 3번 이상 만난 판이 최소 판수보다 적으면 weak', () => {
    // A는 X를 4번 쳤지만 X를 다른 조합이 만난 판은 1판뿐 → 판수는 많아도 근거는 적다
    const thin = compositionStats([attack('o', 'x', true), ...repeat(4, () => attack('a', 'x', true))]).find((c) => c.key === keyOf('a'))!
    expect(thin.expected.attack.games).toBe(4)
    expect(thin.expected.attack.solid).toBe(0)
    expect(expectedLevel(thin.expected.attack, 3)).toBe('weak')
    const solid = compositionStats([...repeat(3, () => attack('o', 'x', true)), ...repeat(3, () => attack('a', 'x', true))]).find((c) => c.key === keyOf('a'))!
    expect(expectedLevel(solid.expected.attack, 3)).toBe('solid')
    expect(expectedLevel(solid.expected.defense, 3)).toBe('none')
  })
})
