// 지표 화면의 표를 CSV로 내보낸다: 화면에서 거르고 정렬한 행 그대로, 학생은 공식 이름으로.
// 상대 이름·메모·별칭처럼 이 기기에만 있는 정보는 넣지 않는다. 공유 통계는 서버가 공개한 집계만 쓴다.

import type { RosterStudent } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { type CompositionStats, type ExpectedWL, type StudentStats, expectedGap, mainSlot, parseCompositionKey } from '../../../shared/stats'
import { type CsvCell, fileSafe, pctCell, rateCell, toCsv } from '../../../shared/csv'
import { downloadBytes, fileStamp } from './format'

type Students = Map<string, RosterStudent>

const nameOf = (students: Students, key: string | null | undefined) => (key ? (students.get(key)?.name ?? key) : '')
const slotName = (i: number) => (i < 0 ? '' : i < STRIKER_COUNT ? `STRIKER ${i + 1}` : `SPECIAL ${i - STRIKER_COUNT + 1}`)
const pad = (n: number) => String(n).padStart(2, '0')
/** 스프레드시트가 날짜로 읽는 로컬 시각 */
export function localDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 스트라이커 4칸 + 스페셜 2칸 이름 (스페셜은 순서 없는 묶음이라 정렬된 순서) */
function teamCells(students: Students, strikers: string[], specials: string[]): CsvCell[] {
  return [0, 1, 2, 3].map((i) => nameOf(students, strikers[i])).concat([0, 1].map((i) => nameOf(students, specials[i])))
}
const TEAM_HEADER = ['STRIKER 1', 'STRIKER 2', 'STRIKER 3', 'STRIKER 4', 'SPECIAL 1', 'SPECIAL 2']
const wl = (w: { wins: number; games: number }): CsvCell[] => [w.games, w.wins, pctCell(w.wins, w.games)]

/** 기대 승률을 셀 수 있었던 판수, 그중 근거가 충분한 판수(상대를 다른 판에서 EXPECT_SOLID번 이상 만난 판), 기대 승률, 실제와의 차이(%p) */
const expectedCells = (e: ExpectedWL): CsvCell[] => [e.games, e.solid, e.games ? rateCell(e.expected / e.games) : null, rateCell(expectedGap(e))]
const expectedHeader = (role: string) => [`${role} 기대 판수`, `${role} 기대 근거 판수`, `${role} 기대 승률(%)`, `${role} 기대 대비(%p)`]

export function myCompositionsTable(rows: CompositionStats[], students: Students): [string[], CsvCell[][]] {
  // 기대 승률 열은 뒤에 붙인다 (예전 CSV와 앞쪽 열 위치가 같게)
  const header = [
    ...TEAM_HEADER,
    ...['공격 판수', '공격 승', '공격 승률(%)', '방어 판수', '방어 승', '방어 승률(%)', '전체 판수', '전체 승', '전체 승률(%)', '최근 전투'],
    ...expectedHeader('공격'),
    ...expectedHeader('방어'),
    ...expectedHeader('전체'),
  ]
  const body = rows.map((c) => [
    ...teamCells(students, c.strikers, c.specials),
    ...wl(c.attack),
    ...wl(c.defense),
    ...wl(c.total),
    localDateTime(c.lastSeen),
    ...expectedCells(c.expected.attack),
    ...expectedCells(c.expected.defense),
    ...expectedCells(c.expected.total),
  ])
  return [header, body]
}
export const exportMyCompositions = (rows: CompositionStats[], students: Students, seasonName: string) =>
  save(toCsv(...myCompositionsTable(rows, students)), `조합통계-${seasonName}`)

export function myStudentsTable(rows: StudentStats[], students: Students): [string[], CsvCell[][]] {
  const header = ['학생', '구분', '공격 판수', '공격 승', '공격 승률(%)', '방어 판수', '방어 승', '방어 승률(%)', '전체 판수', '전체 승', '전체 승률(%)', '평균 딜량', '딜량 표본', '주 위치', ...[1, 2, 3, 4].map((i) => `STRIKER ${i} 등장`), 'SPECIAL 1 등장', 'SPECIAL 2 등장']
  const body = rows.map((s) => {
    const st = students.get(s.key)
    return [
      nameOf(students, s.key),
      st ? st.squad.toUpperCase() : '',
      ...wl(s.attack),
      ...wl(s.defense),
      ...wl(s.total),
      s.damageCount ? Math.round(s.damageSum / s.damageCount) : null,
      s.damageCount,
      slotName(mainSlot(s.slotCounts)),
      ...s.slotCounts,
    ]
  })
  return [header, body]
}
export const exportMyStudents = (rows: StudentStats[], students: Students, seasonName: string) =>
  save(toCsv(...myStudentsTable(rows, students)), `학생리포트-${seasonName}`)

export interface SharedCompositionRow {
  role: string
  team: string
  games: number
  wins: number
  rate: number
  people: number
  /** 운영자 기록만으로 보여 주는 줄 (기록한 사람 칸에 '운영자') */
  ownerOnly?: boolean
}
export function sharedCompositionsTable(rows: SharedCompositionRow[], students: Students, builtAt: string | null): [string[], CsvCell[][]] {
  const header = ['역할', ...TEAM_HEADER, '판수(가중)', '승(가중)', '승률(%)', '기록한 사람', '집계 시각']
  const body = rows.map((c) => {
    const { strikers, specials } = parseCompositionKey(c.team)
    return [c.role === 'attack' ? '공격' : '방어', ...teamCells(students, strikers, specials), c.games, c.wins, rateCell(c.rate), c.ownerOnly ? '운영자' : c.people, localDateTime(builtAt)]
  })
  return [header, body]
}
export const exportSharedCompositions = (rows: SharedCompositionRow[], students: Students, seasonName: string, builtAt: string | null) =>
  save(toCsv(...sharedCompositionsTable(rows, students, builtAt)), `공유조합-${seasonName}`)

export interface SharedStudentRow {
  role: string
  key: string
  games: number
  wins: number
  rate: number
  people: number
  usage: number | null
  slots: number[]
  ownerOnly?: boolean
}
export function sharedStudentsTable(rows: SharedStudentRow[], students: Students, builtAt: string | null): [string[], CsvCell[][]] {
  const header = ['역할', '학생', '판수(가중)', '승(가중)', '승률(%)', '등장률(%)', '기록한 사람', ...[1, 2, 3, 4].map((i) => `STRIKER ${i}(가중)`), 'SPECIAL 1(가중)', 'SPECIAL 2(가중)', '집계 시각']
  const body = rows.map((s) => [
    s.role === 'attack' ? '공격' : '방어',
    nameOf(students, s.key),
    s.games,
    s.wins,
    rateCell(s.rate),
    rateCell(s.usage),
    s.ownerOnly ? '운영자' : s.people,
    ...s.slots,
    localDateTime(builtAt),
  ])
  return [header, body]
}
export const exportSharedStudents = (rows: SharedStudentRow[], students: Students, seasonName: string, builtAt: string | null) =>
  save(toCsv(...sharedStudentsTable(rows, students, builtAt)), `공유학생-${seasonName}`)

function save(bytes: Uint8Array, what: string): void {
  downloadBytes(bytes, `BA-Plana-Report-${fileSafe(what)}-${fileStamp()}.csv`, 'text/csv;charset=utf-8')
}
