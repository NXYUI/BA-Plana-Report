// 가져오기 화면이 확인을 기다리는 스크린샷 수를 알린다 (휴대폰 화면 메뉴의 "확인 n" 배지). 화면 밖에서는 읽기만 한다.

import { useSyncExternalStore } from 'react'

let pending = 0
const listeners = new Set<() => void>()

export function setImportPending(n: number): void {
  if (n === pending) return
  pending = n
  for (const l of listeners) l()
}

export function useImportPending(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => pending,
  )
}
