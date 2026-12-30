// 저장된 기록 이미지(정규화 패널)에서 특정 칸이 기준 이미지 유무에 따라 어떻게 판정되는지 본다.
// 사용: npx tsx scripts/check-user-slot.mts <BA-DATA 경로> <학생 key>
// 데이터 폴더는 읽기만 한다.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadImage } from './load-image'
import { iconFeature, refFeature } from '../src/engine/portrait'
import { recognize, type MatchCandidate } from '../src/engine/recognize'
import type { Roster } from '../src/shared/types'

const [dataDir, key] = process.argv.slice(2)
const roster: Roster = JSON.parse(readFileSync(join(dataDir, 'roster.json'), 'utf8'))
const released = roster.students.filter((s) => s.released.global)
const base: MatchCandidate[] = await Promise.all(
  released.map(async (s) => ({
    key: s.key,
    name: s.name,
    baseName: s.baseName,
    squad: s.squad,
    icons: await Promise.all(s.icons.map(async (p) => iconFeature(await loadImage(join(dataDir, p))))),
    refs: [],
  })),
)
const nameOf = new Map(released.map((s) => [s.key, s.name]))
const refFiles = readdirSync(join(dataDir, 'refs', key))
const refFeats = await Promise.all(refFiles.map(async (f) => refFeature(await loadImage(join(dataDir, 'refs', key, f)))))

for (const f of refFiles) {
  const m = /^(.{36})-(left|right)-(\d)\.png$/.exec(f)!
  const [, battleId, side, slot] = m
  const img = await loadImage(join(dataDir, 'battles', `${battleId}.jpg`))
  const describe = (cands: MatchCandidate[]) => {
    const s = recognize(img, cands)[side as 'left' | 'right']?.slots[Number(slot)]
    if (!s) return 'no report'
    return `${s.status}${s.refConflict ? '(conflict)' : ''} → ${s.candidates.slice(0, 3).map((c) => `${nameOf.get(c.key)}:${c.score.toFixed(3)}`).join(', ')}`
  }
  // 이 칸에서 나온 기준 이미지는 빼고(자기 자신과 비교하면 당연히 맞으므로) 나머지 기준 이미지만 쓴다
  const others = refFeats.filter((_, i) => refFiles[i] !== f)
  const withRefs = base.map((c) => (c.key === key ? { ...c, refs: others } : c))
  console.log(`${battleId.slice(0, 8)} ${side}${slot}\n  아이콘만: ${describe(base)}\n  기준 이미지(다른 ${others.length}장) 포함: ${describe(withRefs)}`)
}
