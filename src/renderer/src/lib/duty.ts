// 당번 상태: duty.json(이 기기에만) + 이번에 연 당번 + 그 학생의 프로필·대사·전신 일러스트.
// 사이드바(DutyCorner), 전체 화면(DutyPoster), 설정이 함께 쓴다. 고르는 규칙은 src/shared/duty.ts.
// 당번은 앱(웹은 페이지)을 열 때 한 번 고르고 새로고침 전까지 그대로: 여러 곳이 동시에 써도 한 학생, 저장도 한 번만 한다.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useApp } from './store'
import { type DutyFile, type DutyPatch, dutyCandidates, localDate, pickDuty } from '../../../shared/duty'
import type { StudentBond } from '../../../shared/bond'
import type { RosterStudent } from '../../../shared/types'
import { currentDataVersion } from '../../../preload/api'
import { creditBond } from './bond'

let file: DutyFile | null = null
/** 읽은 duty.json의 데이터 판 (백업을 복원하면 duty.json이 사라지므로 다시 읽는다) */
let loadedVersion = -1
let loading: Promise<void> | null = null
let birthdays: Record<string, [number, number]> | null = null
/** 생일을 받은 명부 동기화 시각 (명부를 다시 동기화하면, 또는 지난번에 받지 못했으면 다시 받는다) */
let birthdaysFor: string | null | undefined = undefined
let birthdaysLoading = false
let today = localDate(new Date())
let clock: number | undefined
/** 이번에 열고 고른 당번 (새로고침하면 다시 고른다. 범위를 바꿔 후보에서 빠지면 다시 고른다) */
let session: string | null = null
/** 새로 고른 당번: duty.json에 지난번 당번으로 한 번 남긴다 */
let unsaved: { date: string; key: string } | null = null

const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  // 오늘 날짜: 한 시계로 1분마다 (보는 곳이 없으면 멈춘다)
  clock ??= window.setInterval(() => {
    const d = localDate(new Date())
    if (d !== today) {
      today = d
      emit()
    }
  }, 60_000)
  return () => {
    listeners.delete(l)
    if (!listeners.size && clock !== undefined) {
      window.clearInterval(clock)
      clock = undefined
    }
  }
}

function loadDuty() {
  const version = currentDataVersion()
  if (loadedVersion !== version) {
    loadedVersion = version
    file = null
    loading = null
  }
  loading ??= window.api
    .getDuty()
    .then((f) => {
      if (loadedVersion !== version) return
      file = f
      // 백업을 복원하면 duty.json이 처음 상태라 지난번 당번이 없다: 이번 당번을 다시 남긴다 (다음에 열 때 피하게)
      if (session && f.mode === 'random' && f.last?.key !== session) unsaved = { date: today, key: session }
      emit()
    })
    .catch(() => {
      loading = null
    })
}

function loadBirthdays(syncedAt: string | null) {
  if (birthdaysLoading || birthdaysFor === syncedAt) return
  birthdaysLoading = true
  window.api
    .getStudentBirthdays()
    .catch(() => ({}))
    .then((b) => {
      birthdaysLoading = false
      birthdays = b
      // 하나도 받지 못했으면 다음에 다시 (그동안은 생일 없이 고른다)
      birthdaysFor = Object.keys(b).length ? syncedAt : undefined
      emit()
    })
}

/** 지금 당번의 학생 키 (끄거나 아직 고르지 않았으면 null). 모모톡처럼 화면 밖에서 당번이 말할 때. 직접 골랐으면 그 학생 */
export const currentDutyKey = (): string | null => (!file || file.mode === 'off' ? null : file.mode === 'fixed' && file.key ? file.key : session)

/** 당번 설정 바꾸기 (설정 화면) */
export async function updateDuty(patch: DutyPatch): Promise<DutyFile> {
  file = await window.api.saveDuty(patch)
  emit()
  return file
}

/** "당번 바꾸기": 이번 당번을 그 학생으로 (새로고침 전까지), 지난번 당번으로 남긴다 */
export function switchDuty(key: string, date: string) {
  session = key
  // 저장을 기다리지 않고 바로 다시 고르게 (설정 객체를 새로 만들어 알린다)
  if (file) file = { ...file }
  emit()
  void updateDuty({ last: { date, key } }).catch(() => undefined)
}

/** 오늘 날짜 (기기 시간). 자정이 지나면 바뀐다 */
export function useToday(): string {
  return useSyncExternalStore(subscribe, () => today)
}

/** 학생 프로필·대사 (받아 둔 것은 다시 묻지 않는다). undefined = 받는 중, null = 없음 */
const bondCache = new Map<number, StudentBond | null>()
export function useStudentBond(ids: number[] | null): StudentBond | null | undefined {
  const id = ids?.[0] ?? null
  // 어느 학생의 답인지 함께 둔다: 학생이 바뀐 첫 렌더에 앞 학생의 대사를 보여 주지 않게
  const [state, setState] = useState<{ id: number | null; bond: StudentBond | null | undefined }>(() => ({ id, bond: id === null ? null : bondCache.get(id) }))
  useEffect(() => {
    if (!ids || id === null) {
      setState({ id, bond: null })
      return
    }
    if (bondCache.has(id)) {
      setState({ id, bond: bondCache.get(id) })
      return
    }
    let alive = true
    setState({ id, bond: undefined })
    window.api
      .getStudentBond(ids)
      .then((r) => {
        const b = ids.map((x) => r.bonds[String(x)]).find(Boolean) ?? null
        // 받지 못했으면 기억하지 않는다 (다음에 다시)
        if (b || !r.error) bondCache.set(id, b)
        if (alive) setState({ id, bond: b })
      })
      .catch(() => alive && setState({ id, bond: null }))
    return () => {
      alive = false
    }
    // ids는 학생마다 같은 배열을 다시 만들 수 있어 첫 Id로만 본다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  if (id === null) return null
  return state.id === id ? state.bond : bondCache.get(id)
}

/**
 * 전신 일러스트가 준비됐는가 (받아 둔 것은 다시 묻지 않는다). undefined = 받는 중.
 * 백업을 복원하면(데이터 판이 바뀌면) 캐시 파일이 사라졌을 수 있어 다시 묻는다
 */
const portraitCache = new Map<string, boolean>()
export function usePortrait(id: number | null): boolean | undefined {
  const version = currentDataVersion()
  const key = `${version}:${id}`
  // 어느 학생·판의 답인지 함께 둔다: 학생이나 판이 바뀐 첫 렌더에 옛 답(준비됨)으로 없는 파일을 부르지 않게
  const [state, setState] = useState<{ key: string; ready: boolean | undefined }>(() => ({ key, ready: id === null ? false : portraitCache.get(key) }))
  useEffect(() => {
    if (id === null) {
      setState({ key, ready: false })
      return
    }
    if (portraitCache.has(key)) {
      setState({ key, ready: portraitCache.get(key) })
      return
    }
    let alive = true
    setState({ key, ready: undefined })
    window.api
      .ensurePortraits([id])
      .then((ok) => {
        const r = ok.includes(id)
        if (r) portraitCache.set(key, true)
        if (alive) setState({ key, ready: r })
      })
      .catch(() => alive && setState({ key, ready: false }))
    return () => {
      alive = false
    }
  }, [id, key])
  if (id === null) return false
  return state.key === key ? state.ready : portraitCache.get(key)
}

/** 여러 학생의 전신 일러스트를 한 번에 받아 두고, 준비된 Id들 (학생 앨범). 받는 동안에도 준비된 것부터 보인다 */
export function usePortraits(ids: number[]): Set<number> {
  const version = currentDataVersion()
  const key = `${version}:${ids.join(',')}`
  // 받아 둔 것 중 이 판에서 준비된 Id (판이 바뀐 첫 렌더에 옛 판의 준비됨으로 지워진 파일을 부르지 않게, usePortrait와 같다)
  const cached = useMemo(() => new Set(ids.filter((id) => portraitCache.get(`${version}:${id}`))), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const [state, setState] = useState<{ key: string; ready: Set<number> }>(() => ({ key, ready: cached }))
  useEffect(() => {
    let alive = true
    setState({ key, ready: cached })
    const todo = ids.filter((id) => !cached.has(id))
    if (!todo.length) return
    window.api
      .ensurePortraits(todo)
      .then((ok) => {
        for (const id of ok) portraitCache.set(`${version}:${id}`, true)
        if (alive) setState({ key, ready: new Set([...cached, ...ok]) })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state.ready : cached
}

export interface DutyView {
  /** 설정 (아직 읽는 중이면 null) */
  duty: DutyFile | null
  /** 이번 당번 (끄거나 명부가 비었으면 null) */
  student: RosterStudent | null
  /** 당번 후보 ("당번 바꾸기", 설정 화면) */
  candidates: RosterStudent[]
  date: string
}

/** 이번 당번: 열 때 한 번 고르고(지난번 당번은 피한다) duty.json에 남긴다 */
export function useDuty(): DutyView {
  const { roster, settings, bondLog } = useApp()
  const version = currentDataVersion()
  useEffect(loadDuty, [version])
  useEffect(() => loadBirthdays(roster.syncedAt), [roster.syncedAt])
  const duty = useSyncExternalStore(subscribe, () => file)
  const bd = useSyncExternalStore(subscribe, () => birthdays)
  const date = useToday()
  const candidates = useMemo(() => (duty ? dutyCandidates(roster.students, settings, duty.pool) : []), [duty, roster.students, settings])
  const picked = useMemo(() => {
    // 생일을 받는 중이면 기다린다 (고른 뒤에 생일 학생으로 바뀌지 않게)
    if (!duty || bd === null) return null
    const [, m, d] = date.split('-').map(Number)
    const isBirthday = (s: RosterStudent) => s.ids.some((id) => bd[String(id)]?.[0] === m && bd[String(id)]?.[1] === d)
    const r = pickDuty(duty, roster.students, candidates, date, isBirthday, session)
    // 새로 고르면 이번 당번으로 둔다 (다른 곳이 같은 렌더에서 불러도 같은 학생)
    if (r?.save) {
      session = r.save.key
      unsaved = r.save
    }
    return r
  }, [duty, bd, roster.students, candidates, date])
  useEffect(() => {
    if (!unsaved) return
    const last = unsaved
    unsaved = null
    // 저장하지 못하면 다음에 다시 (다음 렌더에서 당번이 바뀌지는 않는다)
    void updateDuty({ last }).catch(() => {
      unsaved ??= last
    })
  }, [picked])
  // 당번 근무: 그날 당번을 선 학생 +2 (학생마다 하루 한 번, lib/bond.ts). 기록에 아직 없으면 보낸다
  // (계정을 바꿔 기록이 바뀌어도 그 계정에 다시 남는다)
  const dutyKey = picked?.student.key ?? null
  const credited = !!dutyKey && !!bondLog.days.find((d) => d.date === date)?.duty.includes(dutyKey)
  useEffect(() => {
    if (dutyKey && !credited) creditBond('duty', dutyKey, date)
  }, [dutyKey, date, credited])
  return { duty, student: picked?.student ?? null, candidates, date }
}
