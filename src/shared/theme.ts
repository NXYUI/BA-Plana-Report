// 화면 테마: 라이트/다크와 색상 톤 프리셋. 실제 색 값은 src/renderer/src/styles/theme.css에 있다.

export type ThemeMode = 'system' | 'light' | 'dark'
export type ThemePresetId = 'blue' | 'sky' | 'violet' | 'pink' | 'teal' | 'graphite'

export interface ThemePreset {
  id: ThemePresetId
  label: string
  /** 설정 화면 견본 색 (라이트, 다크) */
  swatch: [string, string]
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'blue', label: '파랑', swatch: ['#1e40af', '#93c5fd'] },
  { id: 'sky', label: '하늘', swatch: ['#0369a1', '#7dd3fc'] },
  { id: 'violet', label: '보라', swatch: ['#6d28d9', '#c4b5fd'] },
  { id: 'pink', label: '분홍', swatch: ['#be185d', '#f9a8d4'] },
  { id: 'teal', label: '청록', swatch: ['#0f766e', '#5eead4'] },
  { id: 'graphite', label: '먹색', swatch: ['#334155', '#cbd5e1'] },
]

export interface ThemeSettings {
  mode: ThemeMode
  preset: ThemePresetId
}

export const DEFAULT_THEME: ThemeSettings = { mode: 'system', preset: 'blue' }

export function resolveTheme(mode: ThemeMode, systemDark: boolean): 'light' | 'dark' {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode
}

/** 저장된 값이 깨졌거나 예전 형식이어도 쓸 수 있게 맞춘다 */
export function normalizeTheme(v: unknown): ThemeSettings {
  const t = (v ?? {}) as Partial<ThemeSettings>
  const mode: ThemeMode = t.mode === 'light' || t.mode === 'dark' || t.mode === 'system' ? t.mode : DEFAULT_THEME.mode
  const preset = THEME_PRESETS.some((p) => p.id === t.preset) ? (t.preset as ThemePresetId) : DEFAULT_THEME.preset
  return { mode, preset }
}
