// 인연 랭크 (2026-10-29 사용자 결정: 기준 2): 모든 시즌의 내 편(왼쪽)에 함께 출전한 판 1점, 이기면 1점 더.
// 딜량은 보지 않는다 (딜러만 오르지 않게). 랭크 r까지 누적 r×(r−1)점: 처음엔 빨리 오르고 갈수록 천천히, 최대 100.
// 전투 밖 출처(당번 근무·말 걸기·선물·생일 축하, src/shared/bondLog.ts)의 점수도 더한다 (extras).
// 점수가 없는 학생은 0 (하트 없음).

import type { BattleRecord } from './types'

export const MAX_BOND_RANK = 100

export interface BondTally {
  games: number
  wins: number
  points: number
}

/** 학생 키 → 함께한 판·승·점수 (한 판에 같은 학생이 둘이어도 한 번). extras는 전투 밖에서 얻은 점수 */
export function bondTallies(battles: Iterable<BattleRecord>, extras: ReadonlyMap<string, number> = new Map()): Map<string, BondTally> {
  const out = new Map<string, BondTally>()
  for (const b of battles) {
    const keys = new Set(b.left.slots.flatMap((s) => (s.studentKey ? [s.studentKey] : [])))
    const win = b.left.outcome === 'win'
    for (const k of keys) {
      const t = out.get(k) ?? { games: 0, wins: 0, points: 0 }
      t.games++
      if (win) t.wins++
      t.points = t.games + t.wins
      out.set(k, t)
    }
  }
  for (const [k, n] of extras) {
    const t = out.get(k) ?? { games: 0, wins: 0, points: 0 }
    t.points += n
    out.set(k, t)
  }
  return out
}

/** 이 학생의 인연 랭크 (전투 + 전투 밖 점수) */
export const bondRankOf = (tallies: ReadonlyMap<string, BondTally>, key: string): number => bondRank(tallies.get(key)?.points ?? 0)

/** 이 랭크에 이르는 누적 점수 */
export const pointsForRank = (rank: number): number => rank * (rank - 1)

export function bondRank(points: number): number {
  if (!(points > 0)) return 0
  return Math.min(MAX_BOND_RANK, Math.floor((1 + Math.sqrt(1 + 4 * points)) / 2))
}

/** 랭크와 다음 랭크까지 (최대면 next = null). progress는 이번 랭크 안에서 0~1 */
export function bondRankInfo(points: number): { rank: number; next: number | null; progress: number } {
  const rank = bondRank(points)
  if (rank >= MAX_BOND_RANK) return { rank, next: null, progress: 1 }
  if (rank === 0) return { rank, next: 1, progress: 0 }
  const from = pointsForRank(rank)
  const to = pointsForRank(rank + 1)
  return { rank, next: to - points, progress: (points - from) / (to - from) }
}

/** 랭크가 오를 때 쓸 인연 대사 (학생마다 넷): 1~19, 20~39, 40~69, 70~100 */
export const bondLineTier = (rank: number): number => (rank < 20 ? 0 : rank < 40 ? 1 : rank < 70 ? 2 : 3)

/**
 * 새로 저장한 전투로 랭크가 오른 학생 중 가장 많이 오른 학생 (같으면 rand로). 처음 나온 학생(0 → 1 이상)은 세지 않는다:
 * 기록을 처음 넣을 때마다 모든 학생이 오른 것으로 보이지 않게
 */
export function bondRankUp(
  before: Map<string, BondTally>,
  after: Map<string, BondTally>,
  keys: Iterable<string>,
  rand: () => number = Math.random,
): { key: string; from: number; to: number } | null {
  const ups: Array<{ key: string; from: number; to: number }> = []
  for (const key of new Set(keys)) {
    const from = bondRank(before.get(key)?.points ?? 0)
    const to = bondRank(after.get(key)?.points ?? 0)
    if (from >= 1 && to > from) ups.push({ key, from, to })
  }
  if (!ups.length) return null
  const most = Math.max(...ups.map((u) => u.to - u.from))
  const top = ups.filter((u) => u.to - u.from === most)
  return top[Math.min(top.length - 1, Math.floor(rand() * top.length))]
}
