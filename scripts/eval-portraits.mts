import { readFileSync } from 'node:fs'
import { loadImage } from './load-image'
import { locatePanel } from '../src/engine/panel'
import { PanelView, SIDES, STRIKER_SLOTS } from '../src/engine/layout'
import { iconFeature, slotFeature, similarity, isEmptySlot, type PortraitFeature } from '../src/engine/portrait'
import { buildRoster } from '../src/shared/roster'
import { EXPECTED_REPORTS } from '../tests/expected'

const roster = buildRoster(JSON.parse(readFileSync('tests/.cache/students.kr.json', 'utf8'))).filter((s) => s.released.global)
const feats = new Map<string, PortraitFeature[]>()
for (const s of roster) feats.set(s.key, await Promise.all(s.ids.map(async (id) => iconFeature(await loadImage(`tests/.cache/icons/${id}.webp`)))))
let correct = 0, total = 0, minMargin = 9, minTrue = 9
for (const exp of EXPECTED_REPORTS) {
  const img = await loadImage(`tests/fixtures/${exp.file}`)
  const view = new PanelView(img, locatePanel(img).rect!)
  for (const side of SIDES) exp[side].students.forEach((want, slot) => {
    const q = slotFeature(view, side, slot)
    const squad = slot < STRIKER_SLOTS ? 'striker' : 'special'
    const scored = roster.filter((s) => s.squad === squad).map((s) => ({ s, score: Math.max(...feats.get(s.key)!.map((f) => similarity(q, f))) })).sort((a, b) => b.score - a.score)
    const rank = scored.findIndex((x) => x.s.name === want)
    const trueScore = scored[rank].score
    const wrong = scored.find((x) => x.s.name !== want)!
    const margin = trueScore - wrong.score
    total++; if (rank === 0) correct++
    minMargin = Math.min(minMargin, margin); minTrue = Math.min(minTrue, trueScore)
    console.log(`${exp.file.padEnd(30)} ${side[0]}${slot} ${want.padEnd(10)} rank=${rank} true=${trueScore.toFixed(3)} next=${wrong.s.name}(${wrong.score.toFixed(3)}) margin=${margin.toFixed(3)} empty=${isEmptySlot(view, side, slot)}`)
  })
}
console.log(`correct ${correct}/${total} minMargin=${minMargin.toFixed(3)} minTrue=${minTrue.toFixed(3)}`)
