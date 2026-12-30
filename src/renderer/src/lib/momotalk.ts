// 모모톡 창 (사용자가 고른 시안: mockups/시즌 결산·모모톡 (10-29)/모모톡 C 작은 모모톡 창)의 상태.
// 여러 판을 한꺼번에 저장하면 승리 카드 대신 당번이 저장 결과를 모모톡으로 알린다(lib/victory.ts momoToast). 한 번에 하나만, 닫을 때까지.

import { useSyncExternalStore } from 'react'

export interface Momo {
  /** 아이콘을 쓸 학생 */
  key: string
  name: string
  icon: string
  /** 앱이 쓴 문장 (학생마다 같은 존댓말, shared/recap.ts momoSummary) */
  lines: string[]
  /** 진 판 수 ("진 판 보기") */
  losses: number
  /** 저장한 시즌 (진 판 보기·학생 리포트를 그 시즌으로 연다) */
  seasonId: string
  /** 학생 리포트에서 고를 학생 (가장 많이 때린 학생) */
  focus: string | null
  /** 띄울 때마다 오른다 (같은 내용이 다시 와도 새 창으로) */
  seq: number
}

let current: Momo | null = null
let seq = 0
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function showMomo(m: Omit<Momo, 'seq'>) {
  current = { ...m, seq: ++seq }
  emit()
}

export function closeMomo() {
  current = null
  emit()
}

export const useMomo = (): Momo | null => useSyncExternalStore(subscribe, () => current)
