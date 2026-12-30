// 방덱 분석 (내 기록만, 기기 안에서 계산):
// - 상대별 방덱: 상대에 연결한 내 공격 기록의 오른쪽(그때 상대 방덱)을 시간순으로
// - 카운터: 대상 방덱과 싸운 내 공격 기록을 완전 일치 / 같은 학생·스트라이커 배치만 다름 / 4~5명 같음(참고)으로 나눠 모은다
// - 내 방덱을 뚫은 덱: 내 방어 기록을 내 방덱별로, 만난 공격덱마다 만난 판수 대비 그쪽이 이긴 판수
// 표본이 작을수록 과장되지 않게 정렬은 Wilson 하한(95%)으로 하고, 화면에는 실제 승·판을 함께 보여 준다.

import { STRIKER_COUNT } from './constants'
import type { Opponent } from './opponents'
import { battleTime, compositionKey, parseCompositionKey } from './stats'
import type { BattleRecord, BattleSide } from './types'

/** 승률의 Wilson 하한: 판수가 적으면 낮게 잡는다 (1승 1판 < 60승 100판) */
export function wilsonLower(wins: number, games: number, z = 1.96): number {
  if (games <= 0) return 0
  const p = wins / games
  const z2 = z * z
  return (p + z2 / (2 * games) - z * Math.sqrt((p * (1 - p)) / games + z2 / (4 * games * games))) / (1 + z2 / games)
}

/** 편성 키에서 학생(빈 칸 제외, 서로 다른) */
export function teamMembers(key: string): string[] {
  const { strikers, specials } = parseCompositionKey(key)
  return [...new Set([...strikers, ...specials].filter((k) => k !== '-'))]
}

export type MatchTier = 'exact' | 'sameMembers' | 'similar'

/**
 * 대상 방덱과 다른 방덱의 관계 (서로 겹치지 않게 하나로만): 완전 일치 → 같은 학생(스트라이커·스페셜 각각)인데
 * 스트라이커 순서만 다름 → 서로 다른 학생 4명 이상 같음(참고용). 그 밖에는 null
 */
export function matchTier(targetKey: string, otherKey: string): { tier: MatchTier; common: number } | null {
  const a = teamMembers(targetKey)
  const b = new Set(teamMembers(otherKey))
  const common = a.filter((k) => b.has(k)).length
  if (targetKey === otherKey) return { tier: 'exact', common }
  const t = parseCompositionKey(targetKey)
  const o = parseCompositionKey(otherKey)
  const sameSet = (x: string[], y: string[]) => [...x].sort().join(',') === [...y].sort().join(',')
  if (sameSet(t.strikers, o.strikers) && sameSet(t.specials, o.specials)) return { tier: 'sameMembers', common }
  if (common >= 4) return { tier: 'similar', common }
  return null
}

export interface TeamTally {
  key: string
  games: number
  wins: number
  /** 정렬에 쓰는 Wilson 하한 */
  score: number
  lastSeen: string
}

const tally = (map: Map<string, TeamTally>, key: string, win: boolean, time: string) => {
  const t = map.get(key) ?? { key, games: 0, wins: 0, score: 0, lastSeen: time }
  t.games++
  if (win) t.wins++
  if (time > t.lastSeen) t.lastSeen = time
  map.set(key, t)
}
const ranked = (map: Map<string, TeamTally>) =>
  [...map.values()].map((t) => ({ ...t, score: wilsonLower(t.wins, t.games) })).sort((a, b) => b.score - a.score || b.games - a.games)

/** 내가 공격하며 만난 방덱 (카운터를 찾을 대상 후보): 만난 횟수 많은 순 */
export function facedDefenses(battles: BattleRecord[]): TeamTally[] {
  const map = new Map<string, TeamTally>()
  for (const b of battles) if (b.left.role === 'attack') tally(map, compositionKey(b.right), b.left.outcome === 'win', battleTime(b))
  return [...map.values()].sort((a, b) => b.games - a.games || b.lastSeen.localeCompare(a.lastSeen))
}

export interface CounterRow extends TeamTally {
  /** 비슷한 방덱 구간: 대상과 같은 학생 수의 범위 */
  commonMin: number
  commonMax: number
  /** 이 성적의 근거가 된 내 공격 기록 (최신이 먼저): 실제로 만난 방덱을 확인할 수 있게 */
  battles: BattleRecord[]
}

/** 대상 방덱에 대한 내 공격 기록: 구간마다 내 공격덱별 승·판 (매치업 찾기를 내 공격 판으로 좁힌 것) */
export function findCounters(battles: BattleRecord[], targetKey: string): Record<MatchTier, CounterRow[]> {
  return findMatchups(
    battles.filter((b) => b.left.role === 'attack'),
    targetKey,
    'beatDefense',
  )
}

/**
 * 기록에 나온 편성 (매치업 찾기의 "만난 덱에서 고르기"): 그 역할로 나온 편성을 내 편·상대 편 모두에서 모아
 * 나온 횟수 많은 순. 승은 그 편성 쪽이 이긴 판
 */
export function seenDecks(battles: BattleRecord[], role: 'attack' | 'defense'): Array<TeamTally & { mine: number; theirs: number }> {
  const map = new Map<string, TeamTally & { mine: number; theirs: number }>()
  for (const b of battles) {
    for (const side of [b.left, b.right]) {
      if (side.role !== role) continue
      const key = compositionKey(side)
      const time = battleTime(b)
      let t = map.get(key)
      if (!t) map.set(key, (t = { key, games: 0, wins: 0, score: 0, lastSeen: time, mine: 0, theirs: 0 }))
      t.games++
      if (side.outcome === 'win') t.wins++
      if (time > t.lastSeen) t.lastSeen = time
      if (side === b.left) t.mine++
      else t.theirs++
    }
  }
  return [...map.values()].sort((a, b) => b.games - a.games || b.lastSeen.localeCompare(a.lastSeen))
}

/**
 * 매치업 찾기의 방향.
 * - beatDefense: 대상은 방덱. 그 방덱(같은 학생·비슷한 덱 포함)과 맞붙은 공격 편성을 모아 공격 쪽 승률로 본다
 * - stopAttack: 대상은 공덱. 그 공덱과 맞붙은 방어 편성을 모아 방어 쪽 승률(막은 비율)로 본다
 */
export type MatchupDir = 'beatDefense' | 'stopAttack'

export interface MatchupRow extends CounterRow {
  /** 결과 편성이 내 편이었던 판 / 상대 편이었던 판 (근거가 어디서 왔는지) */
  mine: number
  theirs: number
}

/**
 * 대상 편성과 맞붙은 반대편 편성들: 구간(완전 일치 / 배치만 다름 / 4~5명 같음)마다 편성별 승·판.
 * 내 편·상대 편 판을 모두 쓴다(한 전투 = 공격 편 대 방어 편 한 번). findCounters는 내 공격 판만 보는 이 함수의 한 경우다
 */
export function findMatchups(battles: BattleRecord[], targetKey: string, dir: MatchupDir): Record<MatchTier, MatchupRow[]> {
  const maps: Record<MatchTier, Map<string, TeamTally>> = { exact: new Map(), sameMembers: new Map(), similar: new Map() }
  const extra = new Map<string, { commons: number[]; sources: BattleRecord[]; mine: number; theirs: number }>()
  for (const b of battles) {
    const atk = b.left.role === 'attack' ? b.left : b.right
    const def = atk === b.left ? b.right : b.left
    if (atk.role === def.role) continue
    const [target, result] = dir === 'beatDefense' ? [def, atk] : [atk, def]
    const m = matchTier(targetKey, compositionKey(target))
    if (!m) continue
    const key = compositionKey(result)
    tally(maps[m.tier], key, result.outcome === 'win', battleTime(b))
    const ck = `${m.tier}:${key}`
    let x = extra.get(ck)
    if (!x) extra.set(ck, (x = { commons: [], sources: [], mine: 0, theirs: 0 }))
    x.commons.push(m.common)
    x.sources.push(b)
    if (result === b.left) x.mine++
    else x.theirs++
  }
  const rows = (tier: MatchTier): MatchupRow[] =>
    ranked(maps[tier]).map((t) => {
      const x = extra.get(`${tier}:${t.key}`)!
      const list = [...x.sources].sort((p, q) => battleTime(q).localeCompare(battleTime(p)))
      return { ...t, commonMin: Math.min(...x.commons), commonMax: Math.max(...x.commons), battles: list, mine: x.mine, theirs: x.theirs }
    })
  return { exact: rows('exact'), sameMembers: rows('sameMembers'), similar: rows('similar') }
}

/** 보유 학생으로 짤 수 있는가: 빠진 학생 (보유를 정하지 않았으면 따지지 않는다) */
export const missingStudents = (key: string, owned: Set<string> | null): string[] => (owned ? teamMembers(key).filter((k) => !owned.has(k)) : [])

/** 이 전투에서 내 역할. attack: 내가 공격해 상대의 방덱을 봤다, defense: 상대가 나를 공격해 상대의 공덱을 봤다 */
export type MyRole = 'attack' | 'defense'

export interface Observation {
  battle: BattleRecord
  time: string
  /** 시각이 확실한가 (사용자가 정했거나 파일 시각). 아니면 가져온 시각이라 순서가 실제와 다를 수 있다 */
  timeKnown: boolean
  myRole: MyRole
  /** 상대가 쓴 편성 (내가 공격이면 상대의 방덱, 내가 방어면 상대의 공덱) */
  theirKey: string
  /** 내가 쓴 편성 */
  myKey: string
  /** 방어한 쪽 편성 (내가 공격이면 상대의 방덱) */
  defenseKey: string
  /** 공격한 쪽 편성 */
  attackKey: string
  /** 내가 이겼다 */
  win: boolean
}

/** 한 역할로 만난 이력: 내가 공격한 판(상대 방덱) 또는 상대가 나를 공격한 판(상대 공덱) */
export interface RoleHistory {
  /** 최신이 먼저 */
  observations: Observation[]
  games: number
  /** 내가 이긴 판 */
  wins: number
  /** 시간순으로 이어진 관측에서 상대 편성이 바뀐 횟수 (관측상, 실제 변경 횟수가 아니다) */
  changes: number
  /** 시각을 모르는 기록이 있거나 시각이 겹쳐 순서가 추정이다 */
  orderUncertain: boolean
}

export interface OpponentSummary {
  opponent: Opponent
  /** 공격·방어를 합친 관측, 최신이 먼저 */
  observations: Observation[]
  games: number
  wins: number
  orderUncertain: boolean
  lastSeen: string | null
  /** 내가 공격한 판: 상대의 방덱 이력 (카운터·덱 추천은 이것만 쓴다) */
  attack: RoleHistory
  /** 상대가 나를 공격한 판: 상대의 공덱 이력 */
  defense: RoleHistory
}

function observe(b: BattleRecord): Observation {
  const myRole: MyRole = b.left.role === 'defense' ? 'defense' : 'attack'
  const myKey = compositionKey(b.left)
  const theirKey = compositionKey(b.right)
  return {
    battle: b,
    time: battleTime(b),
    timeKnown: !!b.playedAt,
    myRole,
    theirKey,
    myKey,
    defenseKey: myRole === 'attack' ? theirKey : myKey,
    attackKey: myRole === 'attack' ? myKey : theirKey,
    win: b.left.outcome === 'win',
  }
}

/** 시간순 관측에서 이력 요약 (최신이 먼저로 돌려준다) */
function history(list: Observation[]): RoleHistory {
  const asc = [...list].sort((a, b) => a.time.localeCompare(b.time))
  let changes = 0
  for (let i = 1; i < asc.length; i++) if (asc[i].theirKey !== asc[i - 1].theirKey) changes++
  const times = asc.map((x) => x.time)
  return {
    observations: asc.reverse(),
    games: asc.length,
    wins: asc.filter((x) => x.win).length,
    changes,
    orderUncertain: asc.some((x) => !x.timeKnown) || new Set(times).size !== times.length,
  }
}

/** 상대마다: 연결한 내 전투로 본 이력. 내가 공격한 판(상대 방덱)과 상대가 나를 공격한 판(상대 공덱)을 나눠 센다 */
export function summarizeOpponents(opponents: Opponent[], battles: BattleRecord[], byBattle: Map<string, Opponent>): OpponentSummary[] {
  const groups = new Map<string, Observation[]>()
  for (const b of battles) {
    const o = byBattle.get(b.id)
    if (!o) continue
    groups.set(o.id, [...(groups.get(o.id) ?? []), observe(b)])
  }
  return opponents.map((opponent) => {
    const all = history(groups.get(opponent.id) ?? [])
    return {
      opponent,
      observations: all.observations,
      games: all.games,
      wins: all.wins,
      orderUncertain: all.orderUncertain,
      lastSeen: all.observations[0]?.time ?? null,
      attack: history(all.observations.filter((x) => x.myRole === 'attack')),
      defense: history(all.observations.filter((x) => x.myRole === 'defense')),
    }
  })
}

export interface DefenseDeck extends TeamTally {
  /** 이 방덱으로 막을 때 만난 공격덱: games = 만난 판, wins = 그쪽이 이긴 판(내가 진 판). score는 그쪽 기준 */
  attackers: TeamTally[]
}

/** 내 방어 기록: 내 방덱별 방어 승률과, 그 방덱을 뚫은(이긴) 공격덱 */
export function defenseDecks(battles: BattleRecord[]): DefenseDeck[] {
  const decks = new Map<string, TeamTally>()
  const attackers = new Map<string, Map<string, TeamTally>>()
  for (const b of battles) {
    if (b.left.role !== 'defense') continue
    const mine = compositionKey(b.left)
    const time = battleTime(b)
    tally(decks, mine, b.left.outcome === 'win', time)
    const m = attackers.get(mine) ?? new Map<string, TeamTally>()
    tally(m, compositionKey(b.right), b.right.outcome === 'win', time)
    attackers.set(mine, m)
  }
  return [...decks.values()]
    .map((d) => ({ ...d, score: wilsonLower(d.wins, d.games), attackers: ranked(attackers.get(d.key) ?? new Map()) }))
    .sort((a, b) => b.games - a.games)
}

/** 편성 키 → TeamStrip에 넘길 모양 */
export function teamOf(key: string): { strikers: (string | null)[]; specials: (string | null)[] } {
  const { strikers, specials } = parseCompositionKey(key)
  const fix = (x: string) => (x === '-' ? null : x)
  return { strikers: strikers.slice(0, STRIKER_COUNT).map(fix), specials: specials.map(fix) }
}

/** 한쪽 편성 → 편성 키 (화면에서 대상 방덱을 고를 때) */
export const sideKey = (side: BattleSide) => compositionKey(side)

export interface DeckWeight {
  defenseKey: string
  /** 이 상대가 이 방덱을 쓸 것으로 보는 비중 (합 1). 최근 관측일수록 크다 */
  weight: number
}

/** 상대가 쓴 방덱의 비중: 최신 관측부터 0.7^순위를 방덱별로 더해 합이 1이 되게 (관측 순서가 추정이면 비중도 추정) */
export function opponentDeckWeights(observations: Observation[]): DeckWeight[] {
  const raw = new Map<string, number>()
  observations.forEach((o, rank) => raw.set(o.defenseKey, (raw.get(o.defenseKey) ?? 0) + 0.7 ** rank))
  const total = [...raw.values()].reduce((a, b) => a + b, 0) || 1
  return [...raw.entries()].map(([defenseKey, w]) => ({ defenseKey, weight: w / total })).sort((a, b) => b.weight - a.weight)
}

export interface OpponentPick {
  key: string
  /** 보수적 추천 지수: 방덱마다 실제 승·판으로 낸 Wilson 하한을 상대의 방덱 비중으로 더한 값 (기록 없는 방덱은 0) */
  index: number
  /** 이 덱으로 싸워 본 기록이 있는 방덱들의 비중 합 */
  coverage: number
  /** 근거가 된 서로 다른 전투 수 (완전 일치만) */
  battles: number
  wins: number
  perDeck: Array<{ defenseKey: string; weight: number; wins: number; games: number }>
  /** 참고: 같은 학생·스트라이커 배치만 다른 방덱과 싸운 기록 (지수에 넣지 않는다) */
  nearWins: number
  nearGames: number
}

/**
 * 이 상대에게 쓸 내 공격덱: 상대가 쓴 방덱마다 그 방덱과 완전히 같은 방덱을 상대로 한 내 공격 기록을 모아,
 * 방덱별 Wilson 하한을 상대의 방덱 비중으로 합친다. 많이 시험한 방덱이 상대의 실제 비중보다 크게 반영되지 않게
 * 판수를 합치지 않는다. 같은 학생·배치만 다른 방덱 기록은 따로 참고로만 센다
 */
export function picksForOpponent(observations: Observation[], battles: BattleRecord[]): OpponentPick[] {
  const decks = opponentDeckWeights(observations)
  const weightOf = new Map(decks.map((d) => [d.defenseKey, d.weight]))
  const per = new Map<string, Map<string, { wins: number; games: number }>>()
  const near = new Map<string, { wins: number; games: number }>()
  const used = new Map<string, Set<string>>()
  for (const b of battles) {
    if (b.left.role !== 'attack') continue
    const def = compositionKey(b.right)
    const mine = compositionKey(b.left)
    const win = b.left.outcome === 'win'
    if (weightOf.has(def)) {
      const m = per.get(mine) ?? new Map<string, { wins: number; games: number }>()
      const t = m.get(def) ?? { wins: 0, games: 0 }
      t.games++
      if (win) t.wins++
      m.set(def, t)
      per.set(mine, m)
      used.set(mine, (used.get(mine) ?? new Set()).add(b.id))
      continue
    }
    // 대상 방덱 중 하나와 같은 학생·배치만 다른 방덱
    if (decks.some((d) => matchTier(d.defenseKey, def)?.tier === 'sameMembers')) {
      const t = near.get(mine) ?? { wins: 0, games: 0 }
      t.games++
      if (win) t.wins++
      near.set(mine, t)
    }
  }
  const keys = new Set([...per.keys(), ...near.keys()])
  return [...keys]
    .map((key): OpponentPick => {
      const m = per.get(key) ?? new Map()
      const perDeck = decks.map((d) => ({ defenseKey: d.defenseKey, weight: d.weight, ...(m.get(d.defenseKey) ?? { wins: 0, games: 0 }) }))
      const tried = perDeck.filter((d) => d.games > 0)
      return {
        key,
        index: tried.reduce((s, d) => s + d.weight * wilsonLower(d.wins, d.games), 0),
        coverage: tried.reduce((s, d) => s + d.weight, 0),
        battles: used.get(key)?.size ?? 0,
        wins: tried.reduce((s, d) => s + d.wins, 0),
        perDeck,
        nearWins: near.get(key)?.wins ?? 0,
        nearGames: near.get(key)?.games ?? 0,
      }
    })
    .sort((a, b) => b.index - a.index || b.coverage - a.coverage || b.battles - a.battles)
}
