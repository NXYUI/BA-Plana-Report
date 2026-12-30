// 긴 목록 나눠 보기 (사용자 요청, 2026-10-20): 기록이 쌓여도 화면이 끝없이 길어지지 않게 한 쪽씩.
// - 쪽 크기: 표 50줄, 카드 48개, 휴대폰 목록 20개 (MASTER.md "Pagination")
// - resetKey(검색·필터·정렬·편·시즌 등)가 바뀌면 1쪽으로. 데이터만 바뀌면(기록을 고치거나 지움) 쪽은 그대로 두고 범위만 맞춘다
// - stateKey가 있으면 화면을 오가도 쪽을 기억한다 (lib/pageState.ts)

import { useEffect } from 'react'
import { usePageState } from './pageState'

export const TABLE_PAGE = 50
export const CARD_PAGE = 48
/** 휴대폰 목록: 줄 하나가 두세 줄 높이라 한 쪽을 짧게 */
export const PHONE_PAGE = 20

export interface Paged<T> {
  /** 이번 쪽의 줄 */
  rows: T[]
  /** 0부터 */
  page: number
  pages: number
  total: number
  size: number
  setPage: (page: number) => void
}

/** 기억한 쪽(조건과 함께)을 지금 줄 수에 맞춘다. 조건이 바뀌었으면 1쪽, 줄이 줄었으면 마지막 쪽 (기억한 값은 고치지 않는다) */
export function pageWindow(total: number, size: number, stored: { key: string; page: number }, resetKey: string): { page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(stored.key === resetKey ? Math.max(0, stored.page) : 0, pages - 1)
  return { page, pages, from: page * size, to: Math.min(total, (page + 1) * size) }
}

/**
 * ready: 줄이 다 준비됐나 (서버에서 받는 통계는 받는 동안 비어 있으므로, 그때 보정한 쪽을 기억하지 않는다).
 * 준비된 뒤에는 보정한 쪽(조건이 바뀌면 1쪽, 줄면 마지막 쪽)을 기억한다: 조건을 되돌리거나 다시 늘어도 옛 쪽이 되살아나지 않게
 */
export function usePagination<T>(rows: T[], size: number, resetKey: string, stateKey: string | null = null, ready = true): Paged<T> {
  const [state, setState] = usePageState<{ key: string; page: number }>(stateKey, { key: resetKey, page: 0 })
  const w = pageWindow(rows.length, size, state, resetKey)
  useEffect(() => {
    if (ready && (state.key !== resetKey || state.page !== w.page)) setState({ key: resetKey, page: w.page })
  }, [ready, resetKey, state.key, state.page, w.page, setState])
  return {
    rows: w.pages > 1 ? rows.slice(w.from, w.to) : rows,
    page: w.page,
    pages: w.pages,
    total: rows.length,
    size,
    setPage: (p: number) => setState({ key: resetKey, page: Math.max(0, Math.min(p, w.pages - 1)) }),
  }
}

/** 이 줄이 몇 번째 쪽에 있는지 (고른 항목이 다른 쪽에 있을 때 그 쪽으로 옮기려고) */
export const pageOf = (index: number, size: number) => (index < 0 ? -1 : Math.floor(index / size))
