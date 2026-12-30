// 화면 폭에 따른 배치. app.css의 .split 적층 규칙(@media max-width: 1200px)과 같은 값을 쓴다.

import { useSyncExternalStore } from 'react'

/** 상세 창이 표 오른쪽이 아니라 아래로 내려가는 폭 */
export const STACKED_QUERY = '(max-width: 1200px)'

/** 상세가 표 아래에 있으면, 행을 고른 뒤 상세로 내려간다 (고른 결과가 화면 밖에 생기지 않게) */
export function revealDetail(): void {
  if (!window.matchMedia(STACKED_QUERY).matches) return
  requestAnimationFrame(() => document.querySelector('.split.with-detail > .detail')?.scrollIntoView({ block: 'start' }))
}

/** 미디어 쿼리가 맞는지 (창 크기를 바꾸면 다시 그린다). 배치에 따라 DOM 순서를 바꿔 키보드 순서를 보이는 순서와 맞출 때 쓴다 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query)
      mq.addEventListener('change', onChange)
      return () => mq.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
  )
}
