// 화면 상태 기억: 화면을 오가도 검색·필터·정렬·선택·쪽 번호가 남도록 (사용자 요청, 2026-10-20).
// 화면(페이지)은 전환하면 언마운트되므로, 상태를 이 모듈의 Map에 둔다. 앱을 다시 열거나 새로고침하면 처음부터다.
// 메모리에만 두고 저장하거나 주소에 남기지 않는다 (상대 이름 같은 검색어가 들어갈 수 있다). 계정을 바꾸거나 데이터를 통째로
// 바꿀 때(로그아웃, 계정 기록으로 바꾸기, 서버 기록으로 덮어쓰기, 백업 복원)는 clearPageState로 비운다 — 떠 있는 화면의 상태도.
// 시즌마다 다른 것(고른 상대, 기간, 쪽 번호)은 키에 시즌을 넣는다: 시즌 탭을 바꾸면 그 시즌에서 하던 것이 그대로 보인다.

import { useCallback, useEffect, useState } from 'react'

const store = new Map<string, unknown>()
const scrolls = new Map<string, number>()
const clearListeners = new Set<() => void>()
/** 키마다 떠 있는 화면 (presetPageState가 지금 화면에도 바로 닿게) */
const presetListeners = new Map<string, Set<(v: unknown) => void>>()

const initial = <T,>(init: T | (() => T)): T => (typeof init === 'function' ? (init as () => T)() : init)
const read = <T,>(key: string | null, init: T | (() => T)): T => (key && store.has(key) ? (store.get(key) as T) : initial(init))

/** 화면 상태를 비울 때 함께 비울 것 (떠 있는 화면들, 늘 떠 있는 가져오기 화면의 대기열·미리보기) */
export function onPageStateClear(listener: () => void): () => void {
  clearListeners.add(listener)
  return () => clearListeners.delete(listener)
}

/** useState와 같지만 key가 있으면 화면을 떠났다 돌아와도 값을 이어 쓴다. key가 바뀌면(시즌 탭) 그 키의 값으로 바꿔 보여 준다 */
export function usePageState<T>(key: string | null, init: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const [state, setState] = useState(() => ({ key, value: read(key, init) }))
  let current = state
  if (state.key !== key) {
    current = { key, value: read(key, init) }
    setState(current)
  }
  // 비우면 떠 있는 화면도 처음 값으로 (기억한 값만 지우면 지금 화면에 이전 검색·선택이 남는다)
  useEffect(
    () => onPageStateClear(() => setState({ key, value: initial(init) })),
    // init은 처음 값을 정할 때만 쓴다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  useEffect(() => {
    if (!key) return
    const on = (v: unknown) => setState({ key, value: v as T })
    const set = presetListeners.get(key) ?? new Set()
    set.add(on)
    presetListeners.set(key, set)
    return () => {
      set.delete(on)
      if (!set.size) presetListeners.delete(key)
    }
  }, [key])
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setState((prev) => {
        const base = prev.key === key ? prev.value : read(key, init)
        const v = typeof next === 'function' ? (next as (p: T) => T)(base) : next
        if (key) store.set(key, v)
        return { key, value: v }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  return [current.value, set]
}

/** 다른 곳에서 화면 상태를 정한다 (모모톡의 "진 판 보기"가 대전 분석의 승패 조건을 진 판으로). 그 화면이 떠 있으면 바로 바뀐다 */
export function presetPageState<T>(key: string, value: T): void {
  store.set(key, value)
  presetListeners.get(key)?.forEach((l) => l(value))
}

/**
 * 스크롤 위치를 되돌린다. 내용이 늦게 차면(받는 중인 통계 등) 그 높이가 될 때까지 몇 번 더 해 본다. 0도 그대로 되돌린다
 * (같은 창이 다른 시즌의 위치를 물려받지 않게)
 */
export function restoreScroll(el: HTMLElement, top: number, tries = 20): void {
  const step = (left: number) => {
    el.scrollTop = top
    if (left > 0 && Math.abs(el.scrollTop - top) > 1) requestAnimationFrame(() => step(left - 1))
  }
  requestAnimationFrame(() => step(tries))
}

/**
 * 화면 안에서 따로 스크롤하는 창(대전 분석의 상대 목록·기록 창)의 위치 기억: ref로 붙이면 돌아왔을 때 그 위치에서 시작한다.
 * 화면 전체 스크롤은 App이 화면마다 기억한다
 */
export function useScrollMemory(key: string | null) {
  return useCallback(
    (el: HTMLElement | null) => {
      if (!el || !key) return
      restoreScroll(el, scrolls.get(key) ?? 0)
      const onScroll = () => scrolls.set(key, el.scrollTop)
      el.addEventListener('scroll', onScroll, { passive: true })
      return () => el.removeEventListener('scroll', onScroll)
    },
    [key],
  )
}

/** 데이터가 통째로 바뀌면 기억한 화면 상태를 버린다 (떠 있는 화면은 처음 값으로) */
export function clearPageState(): void {
  store.clear()
  scrolls.clear()
  for (const l of clearListeners) l()
}
