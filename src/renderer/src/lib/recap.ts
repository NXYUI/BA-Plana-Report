// 시즌 결산 창을 여는 요청과, 공식 시즌이 끝난 뒤 처음 열 때 한 번 뜨는 알림 (시안 mockups/시즌 결산·모모톡 (10-29)/결산 D 들어가는 길).
// 창은 App에 하나(components/SeasonRecap.tsx)이고, 시즌 줄의 "결산"과 알림의 "결산 보기"가 여기로 연다.
// 알림을 띄운 시즌은 이 기기 저장소에 남긴다 (다시 뜨지 않게, 저장소를 못 쓰면 이번 실행 동안만).

import { useSyncExternalStore } from 'react'

export interface RecapNoticeData {
  seasonId: string
  season: string
  /** 가장 많이 함께한 학생 */
  name: string
  /** 그림을 쓸 SchaleDB Id */
  id: number
  /** 전신 일러스트를 받아 뒀는가 (없으면 학생 아이콘) */
  portrait: boolean
  icon: string
  text: string
  sub: string
}

let openId: string | null = null
let notice: RecapNoticeData | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function openRecap(seasonId: string) {
  openId = seasonId
  emit()
}
export function closeRecap() {
  openId = null
  emit()
}
/** 결산 창으로 연 시즌 (닫혀 있으면 null) */
export const useRecapOpen = (): string | null => useSyncExternalStore(subscribe, () => openId)

export function showRecapNotice(n: RecapNoticeData) {
  notice = n
  emit()
}
export function dismissRecapNotice() {
  notice = null
  emit()
}
export const useRecapNotice = (): RecapNoticeData | null => useSyncExternalStore(subscribe, () => notice)

const SEEN_KEY = 'ba.recapSeen'
/** 저장소를 못 쓸 때 이번 실행 동안 기억 */
const seenNow = new Set<string>()

export function recapSeen(): Set<string> {
  const out = new Set(seenNow)
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]')
    if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.add(x)
  } catch {
    // 저장소를 못 쓰면 이번 실행 동안만
  }
  return out
}

export function markRecapSeen(ids: string[]) {
  for (const id of ids) seenNow.add(id)
  try {
    // 오래된 것부터 버린다 (시즌은 한 달에 하나 남짓)
    localStorage.setItem(SEEN_KEY, JSON.stringify([...recapSeen()].slice(-60)))
  } catch {
    // 저장소를 못 쓰면 이번 실행 동안만
  }
}
