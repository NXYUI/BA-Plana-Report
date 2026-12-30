// 아이콘(120x120)이 패널 좌표(1844x798 기준)에서 어디에 어떤 크기로 놓이는지 찾는다.
import { loadImage } from './load-image'
import { resample, type RgbaImage } from '../src/engine/image'
const SP = process.argv[2]
const panelName = process.argv[3]
const pairs = process.argv.slice(4).map((s) => s.split(':')) // slotCenterX:iconId
const panel = await loadImage(`${SP}/${panelName}.panel.png`)
const N = 40
const gray = (img: RgbaImage) => { const g = new Float64Array(img.width * img.height); for (let i = 0; i < g.length; i++) g[i] = 0.299 * img.data[i * 4] + 0.587 * img.data[i * 4 + 1] + 0.114 * img.data[i * 4 + 2]; return g }
for (const [cxs, id] of pairs) {
  const cx = Number(cxs)
  const icon = await loadImage(`tests/.cache/icons/${id}.webp`)
  const ic = resample(icon, { x: 0, y: 0, w: icon.width, h: icon.height }, N, N)
  const ig = gray(ic)
  const alpha = new Float64Array(N * N); for (let i = 0; i < alpha.length; i++) alpha[i] = ic.data[i * 4 + 3] / 255
  let best = { s: -2, size: 0, dx: 0, dy: 0 }
  for (let size = 60; size <= 72; size += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      for (let dy = -4; dy <= 4; dy += 1) {
        const R = { x: cx + dx - size / 2, y: 691.5 + dy - size / 2, w: size, h: size }
        // 안전 영역(평행사변형 안쪽 직사각형) 안의 픽셀만 비교
        const pg = gray(resample(panel, R, N, N))
        let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, n = 0
        for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
          const x = R.x + (i + 0.5) * size / N, y = R.y + (j + 0.5) * size / N
          if (x < cx - 26 || x > cx + 28 || y < 661 || y > 722) continue
          const k = j * N + i
          if (alpha[k] < 0.9) continue
          const a = ig[k], b = pg[k]
          sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b; n++
        }
        if (n < 200) continue
        const cov = sab / n - (sa / n) * (sb / n)
        const va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2
        const s = cov / Math.sqrt(va * vb + 1e-9)
        if (s > best.s) best = { s, size, dx, dy }
      }
    }
  }
  console.log(`icon ${id} @cx=${cx}: ncc=${best.s.toFixed(3)} size=${best.size} dx=${best.dx} dy=${best.dy}`)
}
