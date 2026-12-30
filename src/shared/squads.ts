// 내 부대: 사용자가 이름을 붙여 저장해 둔 공덱·방덱 (매치업 찾기에서 불러온다).
// 원본은 편성 6칸(STRIKER 1~4 순서대로, SPECIAL 1·2 넣은 순서대로)이고, 비교에 쓰는 조합 키는 여기서 만든다
// (조합 키는 SPECIAL 순서를 정렬하므로 원본으로 쓰지 않는다).
// 이 기기에 저장하고(백업에도 넣는다), 웹에서 로그인하면 계정과 동기화한다(편성·이름·역할만, 다른 사람에게 보이지 않는다).

import { SLOT_COUNT, STRIKER_COUNT } from './constants'
import type { Role } from './types'

export interface SquadPreset {
  id: string
  /** 사용자가 붙인 이름 */
  name: string
  role: Role
  /** 6칸 학생 키. 빈칸은 null (전부 빈 부대는 없다) */
  slots: Array<string | null>
  updatedAt: string
}

/** 파일 형식 판 (필드를 더하면 올린다: 모르는 옛 앱이 조용히 지우지 않고 멈추게) */
export const SQUADS_SCHEMA = 1

export interface SquadsFile {
  schema: typeof SQUADS_SCHEMA
  squads: SquadPreset[]
}

/**
 * create: 이 기기에서 새로 만들 수 있는 수. 동기화로 다른 기기의 부대와 합쳐지면 넘을 수 있고, 그때 자르지 않는다.
 * file: 파일·백업에서 받아들이는 최대 수 (합쳐진 경우의 여유)
 */
export const SQUAD_LIMITS = { create: 50, file: 500, name: 30 } as const

export const emptySquads = (): SquadsFile => ({ schema: SQUADS_SCHEMA, squads: [] })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STUDENT_KEY = /^\d{1,7}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 부대 하나 검사: 형식이 틀리면 던진다. 허용한 필드만 다시 만든다 (동기화·백업에 다른 값이 섞이지 않게) */
export function normalizeSquad(v: unknown, where = '부대'): SquadPreset {
  const fail = (what: string): never => {
    throw new Error(`${where} 형식이 틀렸어요: ${what}`)
  }
  if (!isObj(v)) fail('값')
  const x = v as Record<string, unknown>
  if (typeof x.id !== 'string' || !UUID.test(x.id)) fail('id')
  if (typeof x.name !== 'string' || !x.name.trim() || x.name.trim().length > SQUAD_LIMITS.name) fail('이름')
  if (x.role !== 'attack' && x.role !== 'defense') fail('역할')
  if (!Array.isArray(x.slots) || x.slots.length !== SLOT_COUNT) fail('편성')
  const slots = (x.slots as unknown[]).map((k): string | null => {
    if (k === null) return null
    if (typeof k !== 'string' || !STUDENT_KEY.test(k)) fail('편성의 학생')
    return k as string
  })
  const filled = slots.filter((k): k is string => k !== null)
  if (!filled.length) fail('빈 부대')
  if (new Set(filled).size !== filled.length) fail('같은 학생이 둘')
  if (typeof x.updatedAt !== 'string' || x.updatedAt.length > 40 || Number.isNaN(Date.parse(x.updatedAt))) fail('고친 시각')
  return { id: x.id as string, name: (x.name as string).trim(), role: x.role as Role, slots, updatedAt: x.updatedAt as string }
}

/** 저장 파일·백업 검사 */
export function normalizeSquads(v: unknown): SquadsFile {
  if (isObj(v) && typeof v.schema === 'number' && v.schema > SQUADS_SCHEMA) throw new Error('내 부대 형식이 틀렸어요: 더 새 버전의 앱에서 만든 파일')
  if (!isObj(v) || v.schema !== SQUADS_SCHEMA || !Array.isArray(v.squads)) throw new Error('내 부대 형식이 틀렸어요: 파일')
  if (v.squads.length > SQUAD_LIMITS.file) throw new Error('내 부대 형식이 틀렸어요: 부대 수')
  const ids = new Set<string>()
  const squads = (v.squads as unknown[]).map((s, i) => {
    const n = normalizeSquad(s, `squads[${i}]`)
    if (ids.has(n.id)) throw new Error(`내 부대 형식이 틀렸어요: squads[${i}].id 겹침`)
    ids.add(n.id)
    return n
  })
  return { schema: SQUADS_SCHEMA, squads }
}

/** 편성 6칸 → 조합 키 (stats.ts compositionKey와 같은 모양: 스트라이커는 순서대로, 스페셜은 정렬, 빈칸은 '-') */
export function slotsKey(slots: ReadonlyArray<string | null>): string {
  const strikers = slots.slice(0, STRIKER_COUNT).map((k) => k ?? '-')
  const specials = slots
    .slice(STRIKER_COUNT, SLOT_COUNT)
    .map((k) => k ?? '-')
    .sort()
  return `${strikers.join('>')}|${specials.join('+')}`
}

/** 비교에 넣은 학생 수 (빈칸은 '아무 학생'이 아니라 비교에서 빠진다) */
export const filledCount = (slots: ReadonlyArray<string | null>): number => slots.filter((k) => k !== null).length
