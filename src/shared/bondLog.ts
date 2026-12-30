// 인연 랭크의 전투 밖 출처 (사용자 결정 2026-10-29·30): 당번 근무 +2, 말 걸기 +1(학생마다 하루 한 번),
// 선물 +3(하루 무료 1개 + 이긴 판 하나에 1개, 한 번에 몇 개든), 생일 축하 +10(생일 당일, 해마다 한 번).
// 사실만 남기고 점수는 전투처럼 매번 계산한다. 날짜는 이 기기 날짜(오전 12시에 바뀜).
// - 날짜 기록(BondDay): 그날 당번을 선 학생·말 건 학생·생일을 축하한 학생. 두 기기가 같은 날 고치면 합집합으로 합친다.
// - 선물(BondGift): 줄 때마다 한 건, 바뀌지 않는다(두 기기에서 줘도 둘 다 남는다).
// 이 파일(bond.json)은 백업·계정 동기화에 들어간다 (src/core/service.ts, src/core/sync/model.ts).

import type { BattleRecord } from './types'

export const BOND_POINTS = { duty: 2, talk: 1, gift: 3, birthday: 10 } as const

export interface BondDay {
  /** 이 기기 날짜 YYYY-MM-DD */
  date: string
  /** 그날 당번을 선 학생 키 */
  duty: string[]
  /** 그날 말을 건 학생 키 */
  talk: string[]
  /** 그날 생일을 축하한 학생 키 */
  birthday: string[]
}

export interface BondGift {
  id: string
  date: string
  key: string
  count: number
}

export interface BondLog {
  schema: 1
  days: BondDay[]
  gifts: BondGift[]
}

/**
 * 형식 검사의 상한. 한 날의 목록은 학생 수(명부)를 넘을 수 없어 넉넉히 두고, 두 기기 것을 합쳐도 걸리지 않게 목록마다 잰다.
 * 날짜·선물 건수는 서버의 사용자당 행 수 한도(SYNC_LIMITS.rows)와 같다: 서버가 받은 기록을 앱이 거절해 동기화가 막히지 않게
 */
export const BOND_LIMITS = { keysPerList: 1000, giftCount: 999, days: 20_000, gifts: 20_000 } as const

const DATE = /^\d{4}-\d{2}-\d{2}$/
const KEY = /^\d{1,7}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const emptyBondLog = (): BondLog => ({ schema: 1, days: [], gifts: [] })

function bad(what: string): never {
  throw new Error(`인연 기록이 잘못됐어요: ${what}`)
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const keyList = (v: unknown, what: string): string[] => {
  if (v === undefined) return []
  if (!Array.isArray(v) || !v.every((k) => typeof k === 'string' && KEY.test(k))) bad(what)
  return [...new Set(v as string[])].sort()
}

/** 날짜 기록 한 건 (동기화 레코드 내용은 date를 뺀 것: id가 날짜) */
export function normalizeBondDay(v: unknown, date?: string): BondDay {
  if (!isObj(v)) bad('day')
  const d = (date ?? v.date) as unknown
  if (typeof d !== 'string' || !DATE.test(d)) bad('day.date')
  const day = { date: d as string, duty: keyList(v.duty, 'day.duty'), talk: keyList(v.talk, 'day.talk'), birthday: keyList(v.birthday, 'day.birthday') }
  if (Math.max(day.duty.length, day.talk.length, day.birthday.length) > BOND_LIMITS.keysPerList) bad('day.size')
  return day
}

export function normalizeBondGift(v: unknown, id?: string): BondGift {
  if (!isObj(v)) bad('gift')
  const gid = (id ?? v.id) as unknown
  if (typeof gid !== 'string' || !UUID.test(gid)) bad('gift.id')
  if (typeof v.date !== 'string' || !DATE.test(v.date)) bad('gift.date')
  if (typeof v.key !== 'string' || !KEY.test(v.key)) bad('gift.key')
  if (!Number.isInteger(v.count) || (v.count as number) < 1 || (v.count as number) > BOND_LIMITS.giftCount) bad('gift.count')
  return { id: gid as string, date: v.date as string, key: v.key as string, count: v.count as number }
}

/** 두 날짜 기록을 합친다 (같은 날, 합집합) */
export function mergeBondDay(a: BondDay, b: BondDay): BondDay {
  const u = (x: string[], y: string[]) => [...new Set([...x, ...y])].sort()
  return { date: a.date, duty: u(a.duty, b.duty), talk: u(a.talk, b.talk), birthday: u(a.birthday, b.birthday) }
}

/** bond.json을 검사한다. 같은 날짜는 합치고, 같은 선물은 하나로 */
export function normalizeBondLog(v: unknown): BondLog {
  if (!isObj(v) || !Array.isArray(v.days) || !Array.isArray(v.gifts)) bad('파일 형식')
  if (v.days.length > BOND_LIMITS.days || v.gifts.length > BOND_LIMITS.gifts) bad('항목 수')
  const days = new Map<string, BondDay>()
  for (const raw of v.days as unknown[]) {
    const d = normalizeBondDay(raw)
    const cur = days.get(d.date)
    days.set(d.date, cur ? mergeBondDay(cur, d) : d)
  }
  const gifts = new Map<string, BondGift>()
  for (const raw of v.gifts as unknown[]) {
    const g = normalizeBondGift(raw)
    gifts.set(g.id, g)
  }
  return {
    schema: 1,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    gifts: [...gifts.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
  }
}

/** 학생 키 → 전투 밖에서 얻은 인연 점수 */
export function bondExtras(log: BondLog): Map<string, number> {
  const out = new Map<string, number>()
  const add = (k: string, n: number) => out.set(k, (out.get(k) ?? 0) + n)
  for (const d of log.days) {
    for (const k of d.duty) add(k, BOND_POINTS.duty)
    for (const k of d.talk) add(k, BOND_POINTS.talk)
    for (const k of d.birthday) add(k, BOND_POINTS.birthday)
  }
  for (const g of log.gifts) add(g.key, BOND_POINTS.gift * g.count)
  return out
}

export interface GiftState {
  /** 이겨서 받은 선물 (내 편이 이긴 판 수, 지금까지 모두) */
  earned: number
  /** 쌓인 선물에서 쓴 수 (날마다 첫 선물은 그날 무료 몫) */
  spent: number
  /** 쌓인 선물 (0 미만이면 두 기기에서 함께 써서 모자란 것: 다음 승리로 채운다) */
  stock: number
  /** 오늘 무료 선물을 아직 안 썼는가 */
  freeToday: boolean
  /** 지금 줄 수 있는 수 */
  available: number
}

export const winsOf = (battles: Iterable<BattleRecord>): number => {
  let n = 0
  for (const b of battles) if (b.left.outcome === 'win') n++
  return n
}

export function giftState(log: BondLog, wins: number, today: string): GiftState {
  const perDay = new Map<string, number>()
  for (const g of log.gifts) perDay.set(g.date, (perDay.get(g.date) ?? 0) + g.count)
  let spent = 0
  for (const n of perDay.values()) spent += Math.max(0, n - 1)
  const stock = wins - spent
  const freeToday = !perDay.get(today)
  return { earned: wins, spent, stock, freeToday, available: Math.max(0, stock) + (freeToday ? 1 : 0) }
}

export type BondGrant =
  | { type: 'duty' | 'talk' | 'birthday'; key: string; date: string }
  | { type: 'gift'; key: string; date: string; count: number; id: string }

/** 기록에 더한다. 이미 받은 것(같은 날 같은 학생의 당번·말 걸기·생일, 같은 선물)이면 null */
export function applyGrant(log: BondLog, g: BondGrant): BondLog | null {
  if (g.type === 'gift') {
    if (log.gifts.some((x) => x.id === g.id)) return null
    const gift = normalizeBondGift({ id: g.id, date: g.date, key: g.key, count: g.count })
    return { ...log, gifts: [...log.gifts, gift].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) }
  }
  const cur = log.days.find((d) => d.date === g.date) ?? normalizeBondDay({}, g.date)
  if (cur[g.type].includes(g.key)) return null
  const next = normalizeBondDay({ ...cur, [g.type]: [...cur[g.type], g.key] })
  return { ...log, days: [...log.days.filter((d) => d.date !== g.date), next].sort((a, b) => a.date.localeCompare(b.date)) }
}
