// 조합·학생 통계. 한 전투에서 양쪽이 각각 한 건씩(공격 조합 1건, 방어 조합 1건) 기록된다.

import type { BattleRecord, BattleSide, Role } from './types'
import { STRIKER_COUNT } from './constants'

export interface WinLoss {
  games: number
  wins: number
}

const emptyWL = (): WinLoss => ({ games: 0, wins: 0 })
export const winRate = (wl: WinLoss): number | null => (wl.games ? wl.wins / wl.games : null)

/** 스트라이커 4명은 순서대로, 스페셜 2명은 순서 없이(정렬) 본다. 빈 슬롯은 '-' */
export function compositionKey(side: BattleSide): string {
  const strikers = side.slots.slice(0, STRIKER_COUNT).map((s) => s.studentKey ?? '-')
  const specials = side.slots
    .slice(STRIKER_COUNT)
    .map((s) => s.studentKey ?? '-')
    .sort()
  return `${strikers.join('>')}|${specials.join('+')}`
}

export function parseCompositionKey(key: string): { strikers: string[]; specials: string[] } {
  const [s, p] = key.split('|')
  return { strikers: s.split('>'), specials: p ? p.split('+') : [] }
}

/** 같은 전투를 다시 찍어도 같은 값이 나오는 키 (딜량까지 포함하므로 다른 전투와 겹칠 일이 사실상 없다) */
export function contentKey(b: Pick<BattleRecord, 'left' | 'right'>): string {
  const side = (s: BattleSide) => `${s.role}/${s.outcome}/${s.slots.map((x) => `${x.studentKey ?? '-'}@${x.damage ?? '?'}`).join(',')}`
  return `${side(b.left)}#${side(b.right)}`
}

export interface CompositionStats {
  key: string
  strikers: string[]
  specials: string[]
  attack: WinLoss
  defense: WinLoss
  total: WinLoss
  lastSeen: string
  /** 상대 강도를 반영한 기대 승률 (역할마다, expectationOf) */
  expected: { attack: ExpectedWL; defense: ExpectedWL; total: ExpectedWL }
}

/** 기대 승률을 셀 수 있었던 판만 모은 승패와 기대 승수 */
export interface ExpectedWL extends WinLoss {
  /** 그 판들의 기대 승수 합 */
  expected: number
  /** 그중 상대를 다른 판에서 EXPECT_SOLID번 이상 만난 판 (기대를 믿을 만한 판) */
  solid: number
}
const emptyExpected = (): ExpectedWL => ({ games: 0, wins: 0, expected: 0, solid: 0 })
/** 기대보다 판당 몇 승 더(덜) 이겼는지 (-1~1). 셀 수 있는 판이 없으면 null */
export const expectedGap = (e: ExpectedWL): number | null => (e.games ? (e.wins - e.expected) / e.games : null)
/** 상대를 다른 판에서 이만큼 만났으면 그 판의 기대를 믿을 만하다고 본다 */
export const EXPECT_SOLID = 3
/**
 * 기대 승률을 얼마나 믿을지: none(셀 수 없음) / weak(근거 적음: 믿을 만한 판이 최소 판수보다 적음) / solid.
 * 판수가 많아도 상대마다 다른 판의 기록이 한두 판뿐이면 같은 적은 근거를 되풀이해 쓴 것이라 weak다
 */
export function expectedLevel(e: ExpectedWL, minGames: number): 'none' | 'weak' | 'solid' {
  if (!e.games) return 'none'
  return e.solid >= minGames ? 'solid' : 'weak'
}

/** 다른 조합들의 성적을 평균 쪽으로 당기는 세기 (가상 판수). 한두 판뿐인 상대가 0%·100%로 튀지 않게 */
const EXPECT_PRIOR = 2
const complete = (side: BattleSide) => side.slots.length === STRIKER_COUNT + 2 && side.slots.every((s) => !!s.studentKey)

/** 한 판의 기대: 이 편이 이길 확률과, 그 확률을 센 다른 판의 수 */
export interface Expectation {
  p: number
  evidence: number
}

/**
 * 기대 승률: 이 조합이 만난 상대를, 이 시즌 다른 조합들이 만났을 때 이긴 비율.
 * - 한 전투 = 공격 편성 대 방어 편성 한 번의 결과(양쪽을 두 번 세지 않는다). 상대 편성마다 그 편성과 싸운 다른 조합들의 성적을 모은다.
 * - 평가하는 조합 자신의 판은 뺀다: 상대별 성적에서도, 평균 쪽으로 당길 때 쓰는 시즌 평균에서도 (자기 승패가 기대에 섞이면 잘 이길수록 상대가 쉬워 보인다).
 * - 다른 조합과 싸운 기록이 없는 상대, 빈 칸이 있는 편성과의 판, 두 편의 역할이 같은 이상한 기록은 셀 수 없다(평균으로 채우지 않는다).
 * 순위 없이 승패만으로 "같은 상대를 만난 다른 조합들보다 잘 싸웠는지"를 보는 1단계 지표다. 다른 조합들의 강함 차이까지 맞추지는 않는다.
 * 돌려주는 함수: (평가할 편, 그 판의 상대 편) → 이 편이 이길 기대, 셀 수 없으면 null
 */
export function expectationOf(battles: BattleRecord[]): (side: BattleSide, other: BattleSide) => Expectation | null {
  interface Tally extends WinLoss {
    /** 상대 조합별 몫 (평가하는 조합 자신의 판을 빼려고) */
    by: Map<string, WinLoss>
  }
  // 방덱 → 그 방덱을 친 공격들, 공덱 → 그 공덱이 친 방어들. 승은 늘 공격 쪽 승
  const vsDefense = new Map<string, Tally>()
  const vsAttack = new Map<string, Tally>()
  // 조합이 공격으로 / 방어로 나온 판 (시즌 평균에서 자기 판을 빼려고, 승은 공격 쪽 승)
  const asAttack = new Map<string, WinLoss>()
  const asDefense = new Map<string, WinLoss>()
  const bump = (wl: WinLoss, attackWin: boolean) => {
    wl.games++
    if (attackWin) wl.wins++
  }
  const add = (m: Map<string, Tally>, key: string, other: string, attackWin: boolean) => {
    let t = m.get(key)
    if (!t) m.set(key, (t = { games: 0, wins: 0, by: new Map() }))
    let o = t.by.get(other)
    if (!o) t.by.set(other, (o = emptyWL()))
    bump(t, attackWin)
    bump(o, attackWin)
  }
  const total = (m: Map<string, WinLoss>, key: string) => {
    let wl = m.get(key)
    if (!wl) m.set(key, (wl = emptyWL()))
    return wl
  }
  const base = emptyWL()
  for (const b of battles) {
    const atk = b.left.role === 'attack' ? b.left : b.right
    const def = atk === b.left ? b.right : b.left
    if (atk.role === def.role || !complete(atk) || !complete(def)) continue
    const a = compositionKey(atk)
    const d = compositionKey(def)
    const win = atk.outcome === 'win'
    add(vsDefense, d, a, win)
    add(vsAttack, a, d, win)
    bump(total(asAttack, a), win)
    bump(total(asDefense, d), win)
    bump(base, win)
  }
  /** 상대 조합 opp를 만난 다른 조합들(me 제외)의 공격 승률, 시즌 평균(me의 판 제외) 쪽으로 당겨서 */
  const othersAttackWin = (m: Map<string, Tally>, opp: string, me: string, mine: WinLoss | undefined): Expectation | null => {
    const t = m.get(opp)
    if (!t) return null
    const own = t.by.get(me)
    const games = t.games - (own?.games ?? 0)
    if (games <= 0) return null
    const baseGames = base.games - (mine?.games ?? 0)
    const baseRate = baseGames > 0 ? (base.wins - (mine?.wins ?? 0)) / baseGames : 0.5
    return { p: (t.wins - (own?.wins ?? 0) + EXPECT_PRIOR * baseRate) / (games + EXPECT_PRIOR), evidence: games }
  }
  return (side, other) => {
    if (side.role === other.role || !complete(side) || !complete(other)) return null
    const me = compositionKey(side)
    const opp = compositionKey(other)
    if (side.role === 'attack') return othersAttackWin(vsDefense, opp, me, asAttack.get(me))
    const e = othersAttackWin(vsAttack, opp, me, asDefense.get(me))
    return e && { p: 1 - e.p, evidence: e.evidence }
  }
}

/**
 * 어느 편 편성을 셀지. 한 전투에는 내 편(왼쪽, 늘 나)과 상대 편(오른쪽)이 있다.
 * both: 양쪽 모두(지금까지의 조합 통계·학생 리포트), mine: 내 편만, theirs: 상대 편만
 */
export type SideFilter = 'both' | 'mine' | 'theirs'
export const sidesOf = (b: Pick<BattleRecord, 'left' | 'right'>, f: SideFilter): BattleSide[] =>
  f === 'mine' ? [b.left] : f === 'theirs' ? [b.right] : [b.left, b.right]
/** 화면에 쓰는 이름 */
export const SIDE_LABEL: Record<SideFilter, string> = { both: '양쪽', mine: '내 편', theirs: '상대 편' }
/** 승률 머리글 설명: 누구 입장의 승률인지 */
export const SIDE_RATE_HINT: Record<SideFilter, string> = {
  both: '이 편성(학생)이 든 편이 이긴 비율이에요. 내 편과 상대 편을 모두 세요',
  mine: '내가 이 편성(학생)을 썼을 때 내가 이긴 비율이에요',
  theirs: '상대가 이 편성(학생)을 썼을 때 상대가 이긴 비율이에요',
}

/** 전투 시각: 사용자가 정했거나 스크린샷 파일 시각, 모르면 가져온 시각 */
export const battleTime = (b: Pick<BattleRecord, 'playedAt' | 'createdAt'>): string => b.playedAt ?? b.createdAt

/** battles는 그 시즌 전투 전부: 기대 승률은 편과 상관없이 모든 판으로 세고, 편(sides)은 어느 판을 더할지만 정한다 */
export function compositionStats(battles: BattleRecord[], sides: SideFilter = 'both'): CompositionStats[] {
  const map = new Map<string, CompositionStats>()
  const expect = expectationOf(battles)
  for (const b of battles) {
    for (const side of sidesOf(b, sides)) {
      const key = compositionKey(side)
      let c = map.get(key)
      if (!c) {
        const parsed = parseCompositionKey(key)
        c = {
          key,
          ...parsed,
          attack: emptyWL(),
          defense: emptyWL(),
          total: emptyWL(),
          lastSeen: battleTime(b),
          expected: { attack: emptyExpected(), defense: emptyExpected(), total: emptyExpected() },
        }
        map.set(key, c)
      }
      const win = side.outcome === 'win' ? 1 : 0
      c[side.role].games++
      c[side.role].wins += win
      c.total.games++
      c.total.wins += win
      if (battleTime(b) > c.lastSeen) c.lastSeen = battleTime(b)
      const e = expect(side, side === b.left ? b.right : b.left)
      if (e !== null) {
        for (const x of [c.expected[side.role], c.expected.total]) {
          x.games++
          x.wins += win
          x.expected += e.p
          if (e.evidence >= EXPECT_SOLID) x.solid++
        }
      }
    }
  }
  return [...map.values()]
}

export interface StudentStats {
  key: string
  attack: WinLoss
  defense: WinLoss
  total: WinLoss
  /** 슬롯(0~5)별 등장 횟수 */
  slotCounts: number[]
  damageSum: number
  damageCount: number
  /** 같은 편에 함께 나온 학생별 횟수 */
  partners: Record<string, number>
}

export function studentStats(battles: BattleRecord[], sides: SideFilter = 'both'): StudentStats[] {
  const map = new Map<string, StudentStats>()
  const get = (key: string) => {
    let s = map.get(key)
    if (!s) {
      s = {
        key,
        attack: emptyWL(),
        defense: emptyWL(),
        total: emptyWL(),
        slotCounts: [0, 0, 0, 0, 0, 0],
        damageSum: 0,
        damageCount: 0,
        partners: {},
      }
      map.set(key, s)
    }
    return s
  }
  for (const b of battles) {
    for (const side of sidesOf(b, sides)) {
      const present = side.slots.map((x) => x.studentKey).filter((k): k is string => !!k)
      side.slots.forEach((slot, i) => {
        if (!slot.studentKey) return
        const s = get(slot.studentKey)
        const win = side.outcome === 'win' ? 1 : 0
        s[side.role as Role].games++
        s[side.role as Role].wins += win
        s.total.games++
        s.total.wins += win
        s.slotCounts[i]++
        if (slot.damage !== null) {
          s.damageSum += slot.damage
          s.damageCount++
        }
        for (const p of present) if (p !== slot.studentKey) s.partners[p] = (s.partners[p] ?? 0) + 1
      })
    }
  }
  return [...map.values()]
}

export interface PartnerStats extends WinLoss {
  key: string
  /** 함께 나왔을 때 그 학생이 선 슬롯(0~5)별 횟수 */
  slotCounts: number[]
}

export interface StudentDetail {
  key: string
  /** 슬롯(0~5)별 판수·승수 (고른 편, 기본은 양쪽 편성 모두) */
  bySlot: WinLoss[]
  /** 같은 편으로 함께 나온 학생 (많이 나온 순) */
  partners: PartnerStats[]
  /** 이 학생이 들어간 편성 (많이 나온 순, compositionKey) */
  teams: Array<WinLoss & { key: string }>
  /** 내 편(왼쪽)에 넣었을 때 내 승패 */
  mine: WinLoss
  /** 상대 편(오른쪽)에서 만났을 때 내 승패 */
  against: WinLoss
}

/** 학생 한 명의 상세 지표 (학생 리포트에서 고른 학생만 계산) */
export function studentDetail(battles: BattleRecord[], key: string, limit = 8, sides: SideFilter = 'both'): StudentDetail {
  const bySlot = Array.from({ length: 6 }, emptyWL)
  const partners = new Map<string, PartnerStats>()
  const teams = new Map<string, WinLoss & { key: string }>()
  const mine = emptyWL()
  const against = emptyWL()
  for (const b of battles) {
    for (const [i, side] of [b.left, b.right].entries()) {
      if ((sides === 'mine' && i !== 0) || (sides === 'theirs' && i !== 1)) continue
      const at = side.slots.findIndex((s) => s.studentKey === key)
      if (at < 0) continue
      const win = side.outcome === 'win' ? 1 : 0
      bySlot[at].games++
      bySlot[at].wins += win
      // 왼쪽이 항상 나: 내 편이면 그 편의 결과, 상대 편이면 내 결과(왼쪽)
      const me = i === 0 ? mine : against
      me.games++
      me.wins += b.left.outcome === 'win' ? 1 : 0
      side.slots.forEach((s, j) => {
        if (!s.studentKey || s.studentKey === key) return
        let p = partners.get(s.studentKey)
        if (!p) partners.set(s.studentKey, (p = { key: s.studentKey, ...emptyWL(), slotCounts: [0, 0, 0, 0, 0, 0] }))
        p.games++
        p.wins += win
        p.slotCounts[j]++
      })
      const team = compositionKey(side)
      let t = teams.get(team)
      if (!t) teams.set(team, (t = { key: team, ...emptyWL() }))
      t.games++
      t.wins += win
    }
  }
  const byGames = <T extends WinLoss>(a: T, b: T) => b.games - a.games || b.wins - a.wins
  return {
    key,
    bySlot,
    partners: [...partners.values()].sort(byGames).slice(0, limit),
    teams: [...teams.values()].sort(byGames).slice(0, limit),
    mine,
    against,
  }
}

/** 가장 많이 선 슬롯 (없으면 -1) */
export function mainSlot(slotCounts: number[]): number {
  let best = -1
  slotCounts.forEach((n, i) => {
    if (n > 0 && (best < 0 || n > slotCounts[best])) best = i
  })
  return best
}
