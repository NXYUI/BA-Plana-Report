import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { locatePanel } from '../src/engine/panel'
import { resample } from '../src/engine/image'
import { loadImage, saveImage } from './load-image'

const dir = 'tests/fixtures'
const out = process.argv[2]
for (const f of readdirSync(dir).filter((n) => /\.(png|webp|jpe?g)$/.test(n))) {
  const img = await loadImage(join(dir, f))
  const t = performance.now()
  const r = locatePanel(img)
  const ms = (performance.now() - t).toFixed(1)
  console.log(f, `${img.width}x${img.height}`, r.kind, r.rect, r.rect ? (r.rect.w / r.rect.h).toFixed(3) : '', `${ms}ms`, r.reason ?? '')
  if (out && r.rect && r.kind === 'report') await saveImage(resample(img, r.rect, 1844, 798), join(out, f.replace(/\.\w+$/, '.panel.png')))
}
