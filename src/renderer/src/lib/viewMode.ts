// 화면마다 고른 보기(표·카드 등)를 이 기기에 기억한다. 저장소를 못 쓰거나 모르는 값이면 첫 보기로 연다.

import { useState } from 'react'

const KEY = 'ba.view.'

export function useViewMode<T extends string>(screen: string, options: readonly T[]): [T, (v: T) => void] {
  const [view, setView] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(KEY + screen)
      return saved && (options as readonly string[]).includes(saved) ? (saved as T) : options[0]
    } catch {
      return options[0]
    }
  })
  const choose = (next: T) => {
    setView(next)
    try {
      localStorage.setItem(KEY + screen, next)
    } catch {
      // 저장소를 못 쓰면 이번 실행 동안만 기억한다
    }
  }
  return [view, choose]
}
