// 선물하기 (components/GiftDialog.tsx)를 여는 요청, 지금 줄 수 있는 선물, 생일 축하. 프로필 카드(인연 상자)·당번·창이 함께 쓴다.

import { useMemo, useSyncExternalStore } from 'react'
import { useApp } from './store'
import { useToday } from './duty'
import { grantBond } from './bond'
import { giftState, winsOf } from '../../../shared/bondLog'
import type { RosterStudent } from '../../../shared/types'

// ── 여는 요청 (어느 화면에서든) ──
let request: { open: boolean; key: string | null; seq: number } = { open: false, key: null, seq: 0 }
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
/** 선물하기 창을 연다 (key가 있으면 그 학생을 고른 채로) */
export function openGift(key: string | null = null) {
  request = { open: true, key, seq: request.seq + 1 }
  listeners.forEach((l) => l())
}
export const closeGift = () => {
  request = { ...request, open: false }
  listeners.forEach((l) => l())
}

/** 지금 줄 수 있는 선물 (오늘 무료 + 이겨서 쌓인 것) */
export function useGifts() {
  const { battles, bondLog } = useApp()
  const today = useToday()
  return useMemo(() => giftState(bondLog, winsOf(battles), today), [battles, bondLog, today])
}

export const useGiftRequest = () => useSyncExternalStore(subscribe, () => request)

/** 생일 축하 (+10). 랭크가 안 오르면 짧은 알림 */
export async function celebrate(student: RosterStudent, date: string, notify: (t: string, k: 'success' | 'error') => void) {
  try {
    const r = await grantBond({ type: 'birthday', key: student.key, date })
    if (!r.rankUp) notify(`${student.name}의 생일을 축하했어요.`, 'success')
  } catch (e) {
    notify((e as Error).message, 'error')
  }
}

