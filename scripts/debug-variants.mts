// 변형 입력에서 패널 찾기와 기준점 값을 본다 (기준값을 정할 때)
import sharp, { type Sharp } from 'sharp'
import { locatePanel } from '../src/engine/panel'
import { PanelView } from '../src/engine/layout'
import { reportAnchors } from '../src/engine/recognize'
import type { RgbaImage } from '../src/engine/image'

async function variant(file: string, fn: (s: Sharp) => Sharp): Promise<RgbaImage> {
  const buf = await fn(sharp(`tests/fixtures/${file}`)).toBuffer()
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) }
}
const cases: Array<[string, (s: Sharp) => Sharp]> = [
  ['orig', (s) => s],
  ['half', (s) => s.resize(960, 540)],
  ['third', (s) => s.resize(640, 360)],
  ['dark', (s) => s.modulate({ brightness: 0.8 })],
  ['desat', (s) => s.modulate({ saturation: 0.6 })],
  ['jpeg30', (s) => s.jpeg({ quality: 30 })],
  ['gamma', (s) => s.gamma(3.0)],
]
for (const file of ['report-16x9-attack-win.webp', 'report-4x3-attack-win.png', 'history-list-4x3.webp']) {
  for (const [name, fn] of cases) {
    const img = await variant(file, fn)
    const p = locatePanel(img)
    const a = p.rect && p.kind === 'report' ? reportAnchors(new PanelView(img, p.rect)) : null
    console.log(file.slice(0, 22).padEnd(22), name.padEnd(7), p.kind.padEnd(8), a ? `vs=${a.vs.toFixed(3)} L=${a.lineL.toFixed(3)} R=${a.lineR.toFixed(3)}` : '')
  }
}
