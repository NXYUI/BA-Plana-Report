// 학생 이름·별칭 찾기 (편성 칸 자동 완성): 무엇으로 맞았는지(이름 / 어느 별칭)와 함께, 더 그럴듯한 것부터.
// 별칭은 호출하는 쪽이 넘긴 학생의 aliases(내 별칭 + 운영자 기본 별칭을 합친 것)를 쓴다.

import { normalizeName } from './fuzzy'
import type { RosterStudent, Squad } from './types'

export interface StudentMatch {
  student: RosterStudent
  /** 맞은 곳: 이름(이격 포함 이름·기본 이름) 또는 별칭 */
  via: 'name' | 'alias'
  /** 별칭으로 맞았으면 그 별칭 */
  alias?: string
}

export interface StudentSearchOptions {
  /** 이 구분(STRIKER·SPECIAL)만 */
  squad?: Squad
  /** 이 서버에 나온 학생만 */
  server?: 'global' | 'jp'
  /** 빼고 찾을 학생 (이미 넣은 학생) */
  exclude?: ReadonlySet<string>
  limit?: number
}

/**
 * 순서: 이름이 똑같음 → 이름이 그렇게 시작 → 별칭이 똑같음 → 별칭이 그렇게 시작 → 이름에 들어 있음 → 별칭에 들어 있음.
 * 같은 순위면 이름이 짧은 쪽(기본 형태가 먼저), 그다음 이름순
 */
export function searchStudents(students: readonly RosterStudent[], query: string, opts: StudentSearchOptions = {}): StudentMatch[] {
  const q = normalizeName(query.trim())
  if (!q) return []
  const scored: Array<StudentMatch & { rank: number }> = []
  for (const s of students) {
    if (opts.squad && s.squad !== opts.squad) continue
    if (opts.server && !s.released[opts.server]) continue
    if (opts.exclude?.has(s.key)) continue
    const names = [...new Set([s.name, s.baseName].map(normalizeName))]
    let best: (StudentMatch & { rank: number }) | null = null
    const consider = (rank: number, m: StudentMatch) => {
      if (!best || rank < best.rank) best = { ...m, rank }
    }
    for (const n of names) {
      if (n === q) consider(0, { student: s, via: 'name' })
      else if (n.startsWith(q)) consider(1, { student: s, via: 'name' })
      else if (n.includes(q)) consider(4, { student: s, via: 'name' })
    }
    for (const a of s.aliases) {
      const n = normalizeName(a)
      if (!n) continue
      if (n === q) consider(2, { student: s, via: 'alias', alias: a })
      else if (n.startsWith(q)) consider(3, { student: s, via: 'alias', alias: a })
      else if (n.includes(q)) consider(5, { student: s, via: 'alias', alias: a })
    }
    if (best) scored.push(best)
  }
  scored.sort((a, b) => a.rank - b.rank || a.student.name.length - b.student.name.length || a.student.name.localeCompare(b.student.name, 'ko'))
  return scored.slice(0, opts.limit ?? 8).map(({ rank: _rank, ...m }) => m)
}
