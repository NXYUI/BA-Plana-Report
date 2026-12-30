// 16:9 샘플의 알려진 딜량으로 숫자 템플릿을 만든다. 4:3 샘플은 검증용으로 남겨 둔다.
import { writeFileSync } from 'node:fs'
import { loadImage } from './load-image'
import { locatePanel } from '../src/engine/panel'
import { PanelView, barColumnRect, SIDES } from '../src/engine/layout'
import { extractGlyphs } from '../src/engine/damage'
import { GLYPH_W, GLYPH_H } from '../src/engine/digitTemplates'
import { EXPECTED_REPORTS } from '../tests/expected'

const sums: Record<string, Float64Array> = {}
const counts: Record<string, number> = {}
for (const exp of EXPECTED_REPORTS.filter((e) => e.file.includes('16x9'))) {
  const img = await loadImage(`tests/fixtures/${exp.file}`)
  const view = new PanelView(img, locatePanel(img).rect!)
  for (const side of SIDES) {
    exp[side].damage.forEach((value, slot) => {
      const r = barColumnRect(side, slot)
      const glyphs = extractGlyphs(view.region(r, Math.round(r.w * 2), Math.round(r.h * 2)))
      const text = String(value)
      if (!glyphs || glyphs.length !== text.length) {
        console.log(`skip ${exp.file} ${side}${slot} want ${text} got ${glyphs?.length ?? 'none'} glyphs`)
        return
      }
      glyphs.forEach((g, i) => {
        const d = text[i]
        sums[d] ??= new Float64Array(GLYPH_W * GLYPH_H)
        g.pixels.forEach((v, k) => (sums[d][k] += v))
        counts[d] = (counts[d] ?? 0) + 1
      })
    })
  }
}
const lines = Object.keys(sums).sort().map((d) => `  '${d}': [${Array.from(sums[d], (v) => (v / counts[d]).toFixed(3)).join(', ')}],`)
writeFileSync('src/engine/digitTemplates.ts', `// scripts/build-digit-templates.mts가 생성한다. 직접 고치지 않는다.\nexport const GLYPH_W = ${GLYPH_W}\nexport const GLYPH_H = ${GLYPH_H}\nexport const DIGIT_TEMPLATES: Record<string, number[]> = {\n${lines.join('\n')}\n}\n`)
console.log('counts', counts)
for (const d of Object.keys(sums).sort()) {
  const t = Array.from(sums[d], (v) => v / counts[d])
  let s = `digit ${d}\n`
  for (let y = 0; y < GLYPH_H; y++) { for (let x = 0; x < GLYPH_W; x++) s += t[y * GLYPH_W + x] > 0.5 ? '#' : t[y * GLYPH_W + x] > 0.2 ? '+' : '.'; s += '\n' }
  if (d === '1' || d === '8' || d === '0') console.log(s)
}
