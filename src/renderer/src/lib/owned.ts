// 보유 학생(owned)과 즐겨찾기(favorites): 설정에 두고 계정과 동기화한다. 내 기록에서 내 편으로 쓴 학생은 저장할 때 자동으로 보유 학생에 더해진다(core/service.ts).
// 화면에서는 누른 즉시 바뀐 것처럼 보여 주고, 잠깐 모아서 한 번에 저장한다.
// 저장은 "이 학생을 켬·끔"만 보낸다(updateStudentKeys): 저장된 설정에 그 학생들만 더하고 빼므로, 다른 칸이나 그사이 동기화·복원으로 바뀐 값을 덮지 않는다.
// 기다리는 켜고 끔은 모듈에 하나만 둔다: 명부의 별과 당번 크게 보기의 별처럼 여러 곳에서 눌러도 같은 값을 보고 이어서 바꾼다.

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { FAVORITES_MAX, OWNED_MAX } from '../../../shared/constants'
import type { BattleRecord } from '../../../shared/types'
import { currentDataVersion } from '../../../preload/api'
import { useApp } from './store'

type KeyField = 'owned' | 'favorites'
const WHAT: Record<KeyField, string> = { owned: '보유 학생', favorites: '즐겨찾기' }
const MAX: Record<KeyField, number> = { owned: OWNED_MAX, favorites: FAVORITES_MAX }

/** 저장을 기다리는 켜고 끔 (학생 키 → 켬). 설정 위에 얹어 보여 준다 */
const toggles: Record<KeyField, Map<string, boolean>> = { owned: new Map(), favorites: new Map() }
const timers: Record<KeyField, number | null> = { owned: null, favorites: null }
/** 누를 때마다 오른다 (화면이 다시 그릴 때의 값으로도 쓴다) */
const versions: Record<KeyField, number> = { owned: 0, favorites: 0 }
/** 저장을 마친 판: 설정을 다시 읽으면 기다리던 켜고 끔을 내려놓는다 */
const saved: Record<KeyField, number> = { owned: -1, favorites: -1 }
/** 처음 누른 때의 데이터 판: 그사이 백업을 복원하거나 기기 기록을 지웠으면 보내지 않고 버린다 */
const dataAt: Record<KeyField, number> = { owned: -1, favorites: -1 }
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
const drop = (field: KeyField) => {
  toggles[field].clear()
  versions[field]++
  emit()
}
const overlay = (list: string[] | null | undefined, t: Map<string, boolean>): Set<string> | null => {
  if (!list && !t.size) return null
  const keys = new Set(list ?? [])
  for (const [k, on] of t) {
    if (on) keys.add(k)
    else keys.delete(k)
  }
  return keys
}

function useStudentSet(field: KeyField) {
  const { settings, applyStudentKeys, notify } = useApp()
  const latest = useRef({ settings, applyStudentKeys, notify })
  latest.current = { settings, applyStudentKeys, notify }
  const version = useSyncExternalStore(subscribe, () => versions[field])
  const list = settings[field]
  /** null이면 아직 정하지 않음 */
  const keys = useMemo(() => overlay(list, toggles[field]), [list, version, field])

  // 저장을 마치고 설정이 새로 읽혔으면 화면은 설정을 따른다 (그 뒤 다른 기기에서 바꾼 것도 보이게)
  useEffect(() => {
    if (toggles[field].size && saved[field] === versions[field]) {
      toggles[field].clear()
      emit()
    }
  }, [list, field])

  const flush = async () => {
    timers[field] = null
    const mine = versions[field]
    const batch = [...toggles[field]]
    if (currentDataVersion() !== dataAt[field]) return drop(field)
    try {
      const s = await window.api.updateStudentKeys(
        field,
        batch.filter(([, on]) => on).map(([k]) => k),
        batch.filter(([, on]) => !on).map(([k]) => k),
      )
      if (currentDataVersion() !== dataAt[field]) return drop(field)
      latest.current.applyStudentKeys(s, field)
      if (versions[field] === mine) saved[field] = mine
    } catch (e) {
      latest.current.notify(`${WHAT[field]}를 저장하지 못했어요: ${(e as Error).message}`, 'error')
      // 저장하는 사이에 또 눌렀으면 그 값을 계속 보여 준다 (다음 저장에 함께 간다)
      if (versions[field] === mine) drop(field)
    }
  }

  return {
    keys,
    toggle: (key: string) => {
      // 앞서 누른 것을 모두 저장했으면 이미 설정에 들어 있다: 내려놓고 새로 모은다
      if (toggles[field].size && saved[field] === versions[field]) toggles[field].clear()
      const now = overlay(latest.current.settings[field], toggles[field]) ?? new Set<string>()
      const on = !now.has(key)
      if (on && now.size >= MAX[field]) {
        latest.current.notify(`${WHAT[field]}는 ${MAX[field]}명까지 표시할 수 있어요.`, 'error')
        return
      }
      if (!toggles[field].size) dataAt[field] = currentDataVersion()
      toggles[field].set(key, on)
      versions[field]++
      emit()
      const t = timers[field]
      if (t !== null) clearTimeout(t)
      timers[field] = window.setTimeout(() => void flush(), 400)
    },
  }
}

export function useOwned() {
  const { keys, toggle } = useStudentSet('owned')
  return { owned: keys, toggle }
}

/** 즐겨찾기한 학생: 있으면 '열 때마다 바뀜' 당번이 그중에서 선다 (shared/duty.ts) */
export function useFavorites() {
  const { keys, toggle } = useStudentSet('favorites')
  return { favorites: keys, toggle }
}

/** 내 기록(왼쪽 = 나)에서 쓴 학생: 자동으로 보유 학생이 된다 (core/service.ts ownStudents) */
export function usedByMe(battles: BattleRecord[]): string[] {
  const keys = new Set<string>()
  for (const b of battles) for (const s of b.left.slots) if (s.studentKey) keys.add(s.studentKey)
  return [...keys]
}
