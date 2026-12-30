// 당번: 사이드바 아래에 서서 대사를 하는 학생. 고르는 규칙과 duty.json(이 기기에만, 백업·동기화 안 함) 형식.
// 백업에 넣지 않는 이유: 옛 앱은 모르는 파일이 든 백업을 열지 못한다(backup.ts). 복원하면 기본값(열 때마다 바뀜)으로 돌아간다.

import type { RosterStudent, Settings } from './types'

/** 열 때마다 바뀜 / 직접 고름 / 보이지 않음 */
export type DutyMode = 'random' | 'fixed' | 'off'
/** 열 때마다 바뀔 때 고르는 범위: 보유 학생(정했으면) / 모든 학생. 즐겨찾기한 학생이 있으면 범위와 상관없이 그중에서 */
export type DutyPool = 'owned' | 'all'

export interface DutyFile {
  schema: 1
  mode: DutyMode
  pool: DutyPool
  /** 직접 고른 학생 키 */
  key: string | null
  /** 지난번 당번과 그 날짜: 다음에 열 때 같은 학생을 피하고, 생일 학생은 그날 처음 열 때만 먼저 세운다 ("당번 바꾸기"도 여기에 남는다) */
  last: { date: string; key: string } | null
}

const MODES: readonly DutyMode[] = ['random', 'fixed', 'off']
const POOLS: readonly DutyPool[] = ['owned', 'all']
const STUDENT_KEY = /^\d{1,7}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function defaultDuty(): DutyFile {
  return { schema: 1, mode: 'random', pool: 'owned', key: null, last: null }
}

/** 읽은 duty.json을 검사한다. 잘못된 칸은 기본값으로 */
export function normalizeDuty(v: unknown): DutyFile {
  const x = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  const d = defaultDuty()
  const t = x.last as { date?: unknown; key?: unknown } | null | undefined
  return {
    ...d,
    mode: MODES.includes(x.mode as DutyMode) ? (x.mode as DutyMode) : d.mode,
    pool: POOLS.includes(x.pool as DutyPool) ? (x.pool as DutyPool) : d.pool,
    key: typeof x.key === 'string' && STUDENT_KEY.test(x.key) ? x.key : null,
    last: t && typeof t.date === 'string' && DATE.test(t.date) && typeof t.key === 'string' && STUDENT_KEY.test(t.key) ? { date: t.date, key: t.key } : null,
  }
}

/** 화면에서 바꿀 수 있는 칸 (지난번 당번은 앱이 남긴다) */
export type DutyPatch = Partial<Pick<DutyFile, 'mode' | 'pool' | 'key'>> & { last?: { date: string; key: string } | null }

/** 기기 시간 기준 날짜 "2026-10-29" */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const releasedOrAll = (students: RosterStudent[], server: Settings['server']) => {
  const released = students.filter((s) => s.released[server])
  return released.length ? released : students
}

/** 당번이 설 수 있는 즐겨찾기 학생: 내 서버에 나온 학생만 (명부 순서) */
export function dutyFavorites(students: RosterStudent[], settings: Pick<Settings, 'server' | 'favorites'>): RosterStudent[] {
  if (!settings.favorites?.length) return []
  const favorites = new Set(settings.favorites)
  return releasedOrAll(students, settings.server).filter((s) => favorites.has(s.key))
}

/**
 * 당번 후보: 내 서버에 나온 학생 중 즐겨찾기한 학생. 없으면 범위(보유 학생)에 든 학생, 보유 학생을 정하지 않았거나 겹치는 학생이 없으면 모든 학생.
 * 명부 순서를 지킨다
 */
export function dutyCandidates(students: RosterStudent[], settings: Pick<Settings, 'server' | 'owned' | 'favorites'>, pool: DutyPool): RosterStudent[] {
  const all = releasedOrAll(students, settings.server)
  const favorites = dutyFavorites(students, settings)
  if (favorites.length) return favorites
  if (pool !== 'owned' || !settings.owned?.length) return all
  const owned = new Set(settings.owned)
  const mine = all.filter((s) => owned.has(s.key))
  return mine.length ? mine : all
}

/**
 * 이번에 열었을 때의 당번. 끄면 null.
 * - 직접 고름: 그 학생 (명부에 없으면 열 때마다 바뀜처럼)
 * - 열 때마다 바뀜: 이번에 이미 고른 학생(current)이 후보에 있으면 그대로(새로고침 전까지 같은 학생).
 *   없으면 후보 중 무작위로, 지난번 당번은 피한다. 그날 처음 열 때 오늘이 생일인 후보가 있으면 그 학생
 * save가 있으면 duty.json에 지난번 당번으로 남겨야 한다
 */
export function pickDuty(
  duty: DutyFile,
  students: RosterStudent[],
  candidates: RosterStudent[],
  date: string,
  isBirthday: (s: RosterStudent) => boolean,
  current: string | null = null,
  rand: () => number = Math.random,
): { student: RosterStudent; save: { date: string; key: string } | null } | null {
  if (duty.mode === 'off' || !students.length) return null
  const byKey = new Map(students.map((s) => [s.key, s]))
  if (duty.mode === 'fixed' && duty.key && byKey.has(duty.key)) return { student: byKey.get(duty.key)!, save: null }
  const pool = candidates.length ? candidates : students
  const kept = current ? pool.find((s) => s.key === current) : undefined
  if (kept) return { student: kept, save: null }
  // 후보가 둘 이상이면 지난번 당번은 생일이어도 빼고 고른다 (열 때마다 다른 학생)
  const fresh = (list: RosterStudent[]) => (pool.length > 1 ? list.filter((s) => s.key !== duty.last?.key) : list)
  const birthday = duty.last?.date !== date ? fresh(pool.filter(isBirthday)) : []
  const list = birthday.length ? birthday : fresh(pool)
  const student = list[Math.min(list.length - 1, Math.floor(rand() * list.length))]
  return { student, save: { date, key: student.key } }
}

/** "당번 바꾸기": 지금 당번이 아닌 후보 하나를 무작위로 */
export function shuffleDuty(candidates: RosterStudent[], currentKey: string | null, rand: () => number = Math.random): RosterStudent | null {
  const pool = candidates.filter((s) => s.key !== currentKey)
  return pool.length ? pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))] : null
}
