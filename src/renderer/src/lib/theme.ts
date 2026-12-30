// <html data-theme data-preset>를 설정에 맞춘다. 색 값은 styles/theme.css.

import { type ThemeSettings, DEFAULT_THEME, normalizeTheme, resolveTheme } from '../../../shared/theme'

const CACHE_KEY = 'ba.theme'
const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)')

export function applyTheme(t: ThemeSettings): void {
  const root = document.documentElement
  const theme = resolveTheme(t.mode, darkQuery().matches)
  // 테마·색상 톤이 바뀌는 순간에는 색 전환 효과를 끈다 (모든 칸이 150ms 동안 두 테마 사이 색으로 번져 보이지 않게)
  if (root.dataset.theme !== theme || root.dataset.preset !== t.preset) {
    root.dataset.themeSwitching = ''
    requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset.themeSwitching))
  }
  root.dataset.theme = theme
  root.dataset.preset = t.preset
  // 다음 실행 때 설정을 읽기 전에도 같은 테마로 첫 화면을 그리기 위한 기억 (없어도 동작에는 지장 없음)
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(t))
  } catch {
    /* 저장 못 해도 괜찮다 */
  }
}

/** 앱이 뜨자마자(설정을 받기 전) 지난번 테마를 적용 */
export function applyCachedTheme(): void {
  let cached: unknown = null
  try {
    cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null')
  } catch {
    cached = null
  }
  applyTheme(cached ? normalizeTheme(cached) : DEFAULT_THEME)
}

/** "시스템 설정 따라가기"일 때 Windows 테마가 바뀌면 다시 적용 */
export function watchSystemTheme(get: () => ThemeSettings): () => void {
  const q = darkQuery()
  const onChange = () => {
    if (get().mode === 'system') applyTheme(get())
  }
  q.addEventListener('change', onChange)
  return () => q.removeEventListener('change', onChange)
}
