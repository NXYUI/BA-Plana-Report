// 상대 기록 (이 기기에만): 사용자가 직접 붙인 상대 이름·메모와, 내가 공격한 전투가 어느 상대였는지의 연결.
// 이름은 사용자가 정한다(상대 정리에서 OCR로 읽은 닉네임은 맞춰 보는 데만 쓰고 저장하지 않는다). 공유 통계에는 넣지 않고 로컬 백업(ZIP)에 들어간다.
// 웹에서 "상대 기록 동기화"를 켜면 기기 안에서 잠가 금고로 동기화한다 (src/core/vault, docs/opponent-vault.md. 서버는 평문을 받지 않는다).
// 연결은 전투 ID로만 가리킨다 (편성을 복사하지 않아 전투를 고치거나 지우면 그대로 따라간다).
// 익명 상대는 한 상대로 묶지 않는다: 익명은 여러 사람이 섞이고 켰다 껐다 할 수 있어서, 누구인지 알면 그 상대에 연결하고
// 모르면 "익명이라 뺀 공격"으로 상대 분석에서만 뺀다 (방덱·승패는 카운터·통계에 그대로 쓴다).

import type { BattleRecord } from './types'

export interface Opponent {
  id: string
  /** 상대는 시즌(그룹)마다 따로 */
  seasonId: string
  /** 사용자가 붙인 이름 */
  name: string
  note: string
  createdAt: string
}

/**
 * 파일 형식 판. 필드를 더하거나 뜻을 넓히면 올린다: 모르는 옛 앱이 읽고 다시 쓰며 조용히 지우거나 잘못 고치는 대신 "형식이 틀렸어요"로 멈추게.
 * 1: 상대·연결(내 공격만), 2: 익명이라 뺀 공격(excluded), 3: 내 방어 전투(상대가 나를 공격)도 연결·뺌
 */
export const OPPONENTS_SCHEMA = 3

export interface OpponentsFile {
  schema: typeof OPPONENTS_SCHEMA
  opponents: Opponent[]
  /** 전투 ID → 상대 ID */
  links: Record<string, string>
  /** 익명이라 상대 분석에서 뺀 내 공격 (전투 ID). 연결과 함께 있을 수 없다 */
  excluded: string[]
}

/** 상대 고르기·연결에서 "분석 제외"(익명이라 상대 분석에서만 뺌)를 뜻하는 값 (상대 ID는 UUID라 겹치지 않는다) */
export const EXCLUDED = 'excluded'
/** 전투의 상대 지정: 상대 ID, 익명이라 뺌, 정하지 않음 */
export type OpponentTarget = string | null

/** 전투 하나의 연결 바꾸기: expect는 바꾸기 직전이어야 하는 값 (다르면 그사이 바뀐 것이라 건너뛴다) */
export interface LinkChange {
  battleId: string
  target: OpponentTarget
  expect: OpponentTarget
}

/** 상대 이름으로 쓸 수 없는 이름: 익명은 여러 사람이 섞이므로 한 상대로 만들지 않는다 */
export const isAnonymousName = (name: string) => ['익명', 'anonymous'].includes(name.replace(/\s+/g, '').toLowerCase())

/** 이름 비교용: 호환 문자 정규화(NFKC), 공백 제거, 라틴 소문자 (찾기·닉네임 맞춰 보기에 쓴다) */
export const nameKey = (name: string): string => name.normalize('NFKC').replace(/\s+/g, '').toLowerCase()

export const ANONYMOUS_NAME_MESSAGE = '익명은 여러 사람이 섞일 수 있어 상대 이름으로 쓰지 않아요. 누구인지 알면 그 상대를, 모르면 "분석 제외"를 골라 주세요.'
export const ANONYMOUS_LINK_MESSAGE = '이름이 "익명"인 상대에는 더 연결하지 않아요. 누구인지 알면 그 상대의 이름을 바꾸고, 모르면 "분석 제외"를 골라 주세요.'

/** 고른 상대 지정이 이 시즌에 쓸 수 있는지: 익명 뺌은 어느 시즌이든, 상대는 그 시즌 것만 (아니면 null) */
export function targetForSeason(file: OpponentsFile, target: OpponentTarget, seasonId: string | null): OpponentTarget {
  if (target === null || target === EXCLUDED) return target
  return file.opponents.some((o) => o.id === target && o.seasonId === seasonId) ? target : null
}

/** 이 전투가 지금 어느 상대로 지정돼 있는지 (상대 ID / EXCLUDED / null) */
export function targetOf(file: OpponentsFile, battleId: string): OpponentTarget {
  return file.links[battleId] ?? (file.excluded.includes(battleId) ? EXCLUDED : null)
}

export const OPPONENT_LIMITS = { opponents: 2000, links: 20000, name: 30, note: 200 } as const

export const emptyOpponents = (): OpponentsFile => ({ schema: OPPONENTS_SCHEMA, opponents: [], links: {}, excluded: [] })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 저장 파일·백업 검사: 형식이 틀리면 던진다 */
export function normalizeOpponents(v: unknown): OpponentsFile {
  const fail = (what: string): never => {
    throw new Error(`상대 기록 형식이 틀렸어요: ${what}`)
  }
  // 옛 판(1)도 읽어 지금 판으로 올린다. 더 새 판은 모르는 필드를 지우지 않게 거절한다
  if (isObj(v) && typeof v.schema === 'number' && v.schema > OPPONENTS_SCHEMA) fail('더 새 버전의 앱에서 만든 파일')
  if (!isObj(v) || (v.schema !== 1 && v.schema !== 2 && v.schema !== OPPONENTS_SCHEMA) || !Array.isArray(v.opponents) || !isObj(v.links)) fail('파일')
  const raw = v as { opponents: unknown[]; links: Record<string, unknown> }
  if (raw.opponents.length > OPPONENT_LIMITS.opponents) fail('상대 수')
  const ids = new Set<string>()
  const opponents = raw.opponents.map((o, i): Opponent => {
    if (!isObj(o) || typeof o.id !== 'string' || !UUID.test(o.id) || ids.has(o.id)) fail(`opponents[${i}].id`)
    const x = o as Record<string, unknown> & { id: string }
    if (typeof x.seasonId !== 'string' || !UUID.test(x.seasonId)) fail(`opponents[${i}].seasonId`)
    if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > OPPONENT_LIMITS.name) fail(`opponents[${i}].name`)
    if (typeof x.note !== 'string' || x.note.length > OPPONENT_LIMITS.note) fail(`opponents[${i}].note`)
    if (typeof x.createdAt !== 'string' || x.createdAt.length > 40) fail(`opponents[${i}].createdAt`)
    ids.add(x.id)
    return { id: x.id, seasonId: x.seasonId as string, name: (x.name as string).trim(), note: x.note as string, createdAt: x.createdAt as string }
  })
  const entries = Object.entries(raw.links)
  if (entries.length > OPPONENT_LIMITS.links) fail('연결 수')
  const links: Record<string, string> = {}
  for (const [battleId, opponentId] of entries) {
    if (!UUID.test(battleId) || typeof opponentId !== 'string' || !ids.has(opponentId)) fail(`links.${battleId}`)
    links[battleId] = opponentId as string
  }
  // 익명이라 뺀 공격: 이 기능 전에 만든 파일에는 없다
  const rawExcluded = (v as { excluded?: unknown }).excluded ?? []
  if (!Array.isArray(rawExcluded) || rawExcluded.length > OPPONENT_LIMITS.links) fail('excluded')
  const excluded = new Set<string>()
  for (const id of rawExcluded as unknown[]) {
    if (typeof id !== 'string' || !UUID.test(id) || excluded.has(id) || links[id]) fail(`excluded.${String(id)}`)
    excluded.add(id as string)
  }
  return { schema: OPPONENTS_SCHEMA, opponents, links, excluded: [...excluded] }
}

export type PendingReason = 'season'

/**
 * 연결을 지금 기록에 맞춰 본다: 전투가 없으면 무시, 전투가 상대와 다른 시즌으로 옮겨졌으면 "확인 필요"(다시 연결하거나 해제)로
 * 따로 돌려준다. 공격·방어는 가리지 않는다 (형식 3부터 내 방어 전투도 연결한다)
 */
export function resolveLinks(
  file: OpponentsFile,
  battles: BattleRecord[],
): { byBattle: Map<string, Opponent>; pending: Array<{ battle: BattleRecord; opponent: Opponent; reason: PendingReason }> } {
  const opponents = new Map(file.opponents.map((o) => [o.id, o]))
  const byId = new Map(battles.map((b) => [b.id, b]))
  const byBattle = new Map<string, Opponent>()
  const pending: Array<{ battle: BattleRecord; opponent: Opponent; reason: PendingReason }> = []
  for (const [battleId, opponentId] of Object.entries(file.links)) {
    const battle = byId.get(battleId)
    const opponent = opponents.get(opponentId)
    if (!battle || !opponent) continue
    if (battle.seasonId !== opponent.seasonId) pending.push({ battle, opponent, reason: 'season' })
    else byBattle.set(battleId, opponent)
  }
  return { byBattle, pending }
}
