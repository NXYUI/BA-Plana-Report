// 전투 기록 거르기 (대전 분석 상대·기록의 기록 창): 학생(어느 편이든, 이름·별칭), 승패(내 입장), 기간.
// 기간은 표에 보이는 시각과 같은 이 기기의 날짜로 본다 (표는 이 기기 시간대로 보여 준다. 한국·일본은 게임 서버 시간과 같다).
// 순수 함수라 화면과 따로 테스트한다 (tests/battle-filter.test.ts).

import type { BattleRecord, RosterStudent } from '../../../shared/types'
import { battleTime } from '../../../shared/stats'
import { normalizeName } from '../../../shared/fuzzy'

export interface BattleFilter {
  /** 학생 이름·별칭 (비우면 거르지 않는다) */
  query: string
  /** 내가 이긴 판 / 진 판 */
  outcome: 'all' | 'win' | 'lose'
  /** 이 기기 날짜(YYYY-MM-DD), 비우면 끝없음. 시작·끝 날짜를 모두 포함한다 */
  from: string
  to: string
}

export const EMPTY_BATTLE_FILTER: BattleFilter = { query: '', outcome: 'all', from: '', to: '' }

export const battleFilterActive = (f: BattleFilter) => !!f.query.trim() || f.outcome !== 'all' || !!f.from || !!f.to

/** 전투의 이 기기 날짜 (표에 보이는 시각의 날짜) */
export function battleLocalDate(b: Pick<BattleRecord, 'playedAt' | 'createdAt'>): string {
  const d = new Date(battleTime(b))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function filterBattles(battles: BattleRecord[], f: BattleFilter, studentsByKey: Map<string, RosterStudent>): BattleRecord[] {
  if (!battleFilterActive(f)) return battles
  const q = normalizeName(f.query.trim())
  // 이름·별칭이 검색어를 담은 학생들 (명부에 없는 학생은 키로만 찾지 않는다)
  const keys = q
    ? new Set([...studentsByKey.values()].filter((s) => [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))).map((s) => s.key))
    : null
  // 날짜가 거꾸로 들어오면 바꿔서 본다
  const [from, to] = f.from && f.to && f.from > f.to ? [f.to, f.from] : [f.from, f.to]
  return battles.filter((b) => {
    if (f.outcome !== 'all' && b.left.outcome !== f.outcome) return false
    if (from || to) {
      const d = battleLocalDate(b)
      if ((from && d < from) || (to && d > to)) return false
    }
    if (keys && ![...b.left.slots, ...b.right.slots].some((s) => s.studentKey && keys.has(s.studentKey))) return false
    return true
  })
}
