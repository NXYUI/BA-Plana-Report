import { existsSync, readFileSync } from 'node:fs'
import { loadImage } from '../scripts/load-image'
import { iconFeature } from '../src/engine/portrait'
import type { MatchCandidate } from '../src/engine/recognize'
import { buildRoster } from '../src/shared/roster'

/** 초상화 매칭 테스트는 SchaleDB 데이터가 필요하다: npm run test:prepare */
export const hasSchaleCache = existsSync('tests/.cache/students.kr.json')

export async function loadCandidates(): Promise<{ candidates: MatchCandidate[]; nameOf: Map<string, string>; keyOf: Map<string, string> }> {
  const roster = buildRoster(JSON.parse(readFileSync('tests/.cache/students.kr.json', 'utf8'))).filter((s) => s.released.global)
  const candidates = await Promise.all(
    roster.map(async (s) => ({
      key: s.key,
      name: s.name,
      baseName: s.baseName,
      squad: s.squad,
      icons: await Promise.all(s.ids.map(async (id) => iconFeature(await loadImage(`tests/.cache/icons/${id}.webp`)))),
      refs: [],
    })),
  )
  return {
    candidates,
    nameOf: new Map(roster.map((s) => [s.key, s.name])),
    keyOf: new Map(roster.map((s) => [s.name, s.key])),
  }
}
