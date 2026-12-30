// theme.css의 모든 모드×프리셋 조합에서 글자 대비가 기준(4.5:1)을 넘는지 검사한다.
// CSS를 그대로 읽어 브라우저와 같은 순서(라이트 기본 → 다크 기본 → 라이트 프리셋 → 다크 프리셋)로 겹친다.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { THEME_PRESETS } from '../src/shared/theme'

const css = readFileSync('src/renderer/src/styles/theme.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const blocks = new Map<string, Record<string, string>>()
for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
  const vars: Record<string, string> = {}
  for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[d[1]] = d[2].trim()
  blocks.set(m[1].trim().replace(/"/g, "'"), vars)
}

function tokens(mode: 'light' | 'dark', preset: string): Record<string, string> {
  return {
    ...blocks.get(':root'),
    ...(mode === 'dark' ? blocks.get(":root[data-theme='dark']") : {}),
    ...blocks.get(`:root[data-preset='${preset}']`),
    ...(mode === 'dark' ? blocks.get(`:root[data-theme='dark'][data-preset='${preset}']`) : {}),
  }
}

type RGBA = [number, number, number, number]
function parse(v: string): RGBA {
  const hex = /^#([0-9a-f]{6})$/i.exec(v)
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1) as RGBA
  const rgba = /^rgba?\(([^)]+)\)$/.exec(v)
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((s) => s.trim())
    return [Number(r), Number(g), Number(b), Number(a)]
  }
  throw new Error(`색을 읽을 수 없어요: ${v}`)
}
const over = (top: RGBA, under: RGBA): RGBA => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as RGBA
const lum = (c: RGBA) => {
  const [r, g, b] = c.slice(0, 3).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: RGBA, b: RGBA) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** [글자, 바탕, 바탕 아래에 깔리는 면(반투명 바탕일 때)] */
const TEXT_PAIRS: Array<[string, string, string?]> = [
  ['--color-foreground', '--color-background'],
  // 인연 랭크 (학생 리포트)
  ['--color-bond', '--color-card'],
  ['--color-bond', '--bond-bg', '--color-card'],
  ['--color-foreground', '--color-card'],
  ['--color-foreground', '--color-surface-sunken'],
  ['--color-foreground', '--color-muted'],
  ['--color-foreground', '--color-primary-subtle', '--color-card'],
  ['--color-foreground', '--attention-bg', '--color-card'],
  ['--color-muted-foreground', '--color-background'],
  ['--color-muted-foreground', '--color-card'],
  ['--color-muted-foreground', '--color-surface-sunken'],
  ['--color-muted-foreground', '--color-muted'],
  ['--color-primary-text', '--color-card'],
  ['--color-primary-text', '--color-background'],
  ['--color-primary-text', '--color-primary-soft', '--color-card'],
  ['--color-primary-text', '--color-primary-subtle', '--color-card'],
  ['--color-on-primary', '--color-primary'],
  ['--color-on-primary', '--color-primary-hover'],
  ['--color-on-primary', '--chip-on-primary-bg', '--color-primary'],
  ['--color-on-destructive', '--color-destructive'],
  ['--color-win', '--badge-win-bg', '--color-card'],
  ['--color-lose', '--badge-lose-bg', '--color-card'],
  ['--color-attack', '--badge-attack-bg', '--color-card'],
  ['--color-defense', '--badge-defense-bg', '--color-card'],
  ['--color-warning', '--badge-warning-bg', '--color-card'],
  ['--color-win', '--color-card'],
  ['--color-lose', '--color-card'],
  ['--color-attack', '--color-card'],
  ['--color-defense', '--color-card'],
  ['--color-striker-text', '--color-card'],
  ['--color-striker-text', '--attention-bg', '--color-card'],
  ['--color-special', '--color-card'],
  ['--color-warning', '--attention-bg', '--color-card'],
  ['--notice-info-fg', '--notice-info-bg', '--color-background'],
  ['--notice-warn-fg', '--notice-warn-bg', '--color-background'],
  ['--toast-fg', '--toast-bg'],
  ['--color-foreground', '--type-red-soft', '--color-card'],
  ['--color-foreground', '--type-yellow-soft', '--color-card'],
  ['--color-foreground', '--type-blue-soft', '--color-card'],
  ['--color-foreground', '--type-purple-soft', '--color-card'],
  ['--color-foreground', '--type-green-soft', '--color-card'],
  ['--color-foreground', '--type-none-soft', '--color-card'],
  ['--color-muted-foreground', '--type-red-soft', '--color-card'],
  ['--color-muted-foreground', '--type-yellow-soft', '--color-card'],
  ['--color-muted-foreground', '--type-blue-soft', '--color-card'],
  ['--color-muted-foreground', '--type-purple-soft', '--color-card'],
  ['--color-muted-foreground', '--type-green-soft', '--color-card'],
  ['--color-muted-foreground', '--type-none-soft', '--color-card'],
  ['--skill-icon-fg', '--skill-icon-red'],
  ['--skill-icon-fg', '--skill-icon-yellow'],
  ['--skill-icon-fg', '--skill-icon-blue'],
  ['--skill-icon-fg', '--skill-icon-purple'],
  ['--skill-icon-fg', '--skill-icon-green'],
  ['--skill-icon-fg', '--skill-icon-none'],
]

describe.each(['light', 'dark'] as const)('%s 모드', (mode) => {
  it.each(THEME_PRESETS.map((p) => p.id))('%s 프리셋: 모든 글자 대비 4.5:1 이상', (preset) => {
    const t = tokens(mode, preset)
    const failures: string[] = []
    for (const [fg, bg, base] of TEXT_PAIRS) {
      for (const name of [fg, bg, base].filter(Boolean) as string[]) expect(t[name], `${name} 없음`).toBeDefined()
      const under = base ? parse(t[base]) : [255, 255, 255, 1] as RGBA
      const back = over(parse(t[bg]), under)
      const r = ratio(over(parse(t[fg]), back), back)
      if (r < 4.5) failures.push(`${fg} on ${bg}: ${r.toFixed(2)}`)
    }
    expect(failures).toEqual([])
  })
})

it('CSS에 정의된 프리셋과 앱의 프리셋 목록이 같다', () => {
  const inCss = [...blocks.keys()].map((s) => /^:root\[data-preset='(\w+)'\]$/.exec(s)?.[1]).filter(Boolean)
  // 파랑은 기본값(:root)이라 따로 블록이 없다
  expect(['blue', ...inCss].sort()).toEqual(THEME_PRESETS.map((p) => p.id).sort())
})
