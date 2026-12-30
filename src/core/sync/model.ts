// 서버 동기화의 공통 모델: 무엇을 어떤 모양으로 주고받는지, 그리고 서버·브라우저가 똑같이 쓰는 정규화·해시·검사.
// 서버에는 텍스트만 올린다(시즌, 전투 기록, 별칭, 설정, 내 부대, 인연 기록). 이미지(아이콘, 기준 이미지, 리포트 원본)는 각 기기에만 둔다.
// 정규화 결과를 서버가 그대로 저장하므로, 같은 내용이면 어느 쪽에서 계산해도 해시가 같다.

import { isUtcIso, type BattleRecord, type BattleSide, type PlayedAtSource, type Season, type ServerRegion, type Settings } from '../../shared/types'
import { THEME_PRESETS, type ThemeMode, type ThemePresetId } from '../../shared/theme'
import { assertSides, isUuid, okFavorites, okKeyTotal, okOwned } from '../validate'
import { normalizeSquad, type SquadPreset } from '../../shared/squads'
import { normalizeBondDay, normalizeBondGift, type BondDay, type BondGift } from '../../shared/bondLog'

export type SyncKind = 'season' | 'battle' | 'alias' | 'settings' | 'squad' | 'bondDay' | 'gift'
export const SYNC_KINDS: readonly SyncKind[] = ['season', 'battle', 'alias', 'settings', 'squad', 'bondDay', 'gift']
export const SETTINGS_ID = 'main'

export interface SeasonDto {
  name: string
  createdAt: string
}
export interface BattleDto {
  seasonId: string
  createdAt: string
  /** 있을 때만 (없는 옛 기록의 해시가 바뀌지 않게) */
  playedAt?: string
  playedAtSource?: PlayedAtSource
  fileHash: string
  panelHash: string
  left: BattleSide
  right: BattleSide
}
export interface AliasDto {
  aliases: string[]
}
export type SettingsDto = Settings
/** 내 부대 하나 (id는 레코드 id) */
export type SquadDto = Omit<SquadPreset, 'id'>
/** 인연 날짜 기록 (id는 날짜). 두 기기가 같은 날 고치면 합집합으로 합친다 (engine.ts, service.ts applySyncPatch) */
export type BondDayDto = Omit<BondDay, 'date'>
/** 선물 한 건 (id는 무작위, 바뀌지 않는다) */
export type GiftDto = Omit<BondGift, 'id'>
export type SyncDto = SeasonDto | BattleDto | AliasDto | SettingsDto | SquadDto | BondDayDto | GiftDto

/** 서버에 있는 레코드 한 건 (삭제된 것은 data 없이 deleted) */
export interface RemoteRecord {
  kind: SyncKind
  id: string
  /** 레코드마다 바뀔 때마다 1씩 오른다. 보낼 때의 기준 버전(baseVersion)과 비교한다 */
  version: number
  /** 사용자별로 계속 오르는 변경 순번. 받기(pull)의 커서 */
  seq: number
  deleted: boolean
  data: SyncDto | null
}

export interface PushChange {
  kind: SyncKind
  id: string
  /** 마지막으로 서버에서 확인한 버전. 새 레코드는 0 */
  baseVersion: number
  op: 'upsert' | 'delete'
  data?: SyncDto
}

/**
 * ok: 반영됨(또는 이미 같은 내용) / conflict: 그 사이 서버가 바뀜 → 다시 받고 재시도
 * gone: 서버에서 이미 삭제됨(삭제가 우선) / invalid: 모양이 틀림 / limit: 저장 한도 초과
 */
export type PushStatus = 'ok' | 'conflict' | 'gone' | 'invalid' | 'limit'
export interface PushResult {
  kind: SyncKind
  id: string
  status: PushStatus
  version?: number
  error?: string
}

export interface PullResponse {
  changes: RemoteRecord[]
  /** 이번 받기의 끝 순번. 다음 페이지도 이 값까지만 받는다 */
  upto: number
  more: boolean
}

export const SYNC_LIMITS = {
  /** 한 번에 보내는 변경 수와 크기 (무료 플랜 요청당 CPU 10ms 안에 검사하도록 작게) */
  batch: 100,
  batchBytes: 256 * 1024,
  pullPage: 500,
  battles: 5000,
  seasons: 100,
  aliases: 3000,
  /** 레코드 한 건과 사용자 전체 텍스트 크기 (UTF-8 바이트) */
  recordBytes: 8 * 1024,
  userBytes: 5 * 1024 * 1024,
  /** 삭제 표시까지 포함한 사용자당 행 수 (만들고 지우기를 반복해 행만 쌓이지 않게) */
  rows: 20_000,
  /** 사용자당 하루(UTC)에 쓸 수 있는 레코드 수. 무료 플랜의 공유 쓰기 한도(하루 10만 행)를 한 사람이 다 쓰지 않게 */
  dailyWrites: 3000,
} as const

const utf8 = new TextEncoder()
/** 저장량은 글자 수가 아니라 UTF-8 바이트로 센다 (한글은 한 글자에 3바이트) */
export const byteLength = (s: string | null | undefined): number => (s ? utf8.encode(s).length : 0)

export const recordKey = (kind: SyncKind, id: string) => `${kind}:${id}`

/** 키 순서를 정렬한 JSON. 정규화한 DTO를 이것으로 저장·비교한다 */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`
}

/** 내용 비교용 해시 (FNV-1a 64비트를 32비트 두 개로). 보안용이 아니다 */
export function hashDto(v: unknown): string {
  const s = stableStringify(v)
  let h1 = 0x811c9dc5
  let h2 = 0xcbf29ce4
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x01000193 + i) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

// ── 정규화 + 검사 ─────────────────────────────────────
// 허용한 필드만 새 객체로 만든다. 틀리면 예외(메시지는 어느 필드인지).

function fail(what: string): never {
  throw new Error(`잘못된 동기화 데이터: ${what}`)
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown, max: number, what: string, min = 0): string => {
  if (typeof v !== 'string' || v.length > max || v.trim().length < min) fail(what)
  return v
}
const HEX = /^[0-9a-f]*$/
const STUDENT_KEY = /^\d{1,7}$/

function side(s: BattleSide): BattleSide {
  return { role: s.role, outcome: s.outcome, slots: s.slots.map((x) => ({ studentKey: x.studentKey, damage: x.damage })) }
}

export function normalizeSeason(v: unknown): SeasonDto {
  if (!isObj(v)) fail('season')
  return { name: text(v.name, 40, 'season.name', 1).trim(), createdAt: text(v.createdAt, 40, 'season.createdAt') }
}

export function normalizeBattle(v: unknown): BattleDto {
  if (!isObj(v)) fail('battle')
  if (!isUuid(v.seasonId)) fail('battle.seasonId')
  const fileHash = text(v.fileHash, 64, 'battle.fileHash')
  if (fileHash.length !== 64 || !HEX.test(fileHash)) fail('battle.fileHash')
  const panelHash = text(v.panelHash, 128, 'battle.panelHash')
  if (!HEX.test(panelHash)) fail('battle.panelHash')
  try {
    assertSides(v as { left: unknown; right: unknown })
  } catch {
    fail('battle.sides')
  }
  const playedAt = v.playedAt === undefined || v.playedAt === null ? null : isUtcIso(v.playedAt) ? v.playedAt : fail('battle.playedAt')
  const source = v.playedAtSource === 'file' || v.playedAtSource === 'manual' ? v.playedAtSource : null
  if (v.playedAtSource !== undefined && v.playedAtSource !== null && (!source || !playedAt)) fail('battle.playedAtSource')
  return {
    seasonId: v.seasonId,
    createdAt: text(v.createdAt, 40, 'battle.createdAt'),
    ...(playedAt !== null ? { playedAt, ...(source ? { playedAtSource: source } : {}) } : {}),
    fileHash,
    panelHash,
    left: side(v.left as BattleSide),
    right: side(v.right as BattleSide),
  }
}

export function normalizeAlias(v: unknown): AliasDto {
  if (!isObj(v) || !Array.isArray(v.aliases) || v.aliases.length > 20) fail('alias')
  const aliases = [...new Set(v.aliases.map((a) => text(a, 30, 'alias.aliases', 1).trim()))]
  return { aliases }
}

const MODES: readonly ThemeMode[] = ['system', 'light', 'dark']
export function normalizeSettings(v: unknown): SettingsDto {
  if (!isObj(v)) fail('settings')
  if (v.server !== 'global' && v.server !== 'jp') fail('settings.server')
  if (!Number.isInteger(v.minGames) || (v.minGames as number) < 1 || (v.minGames as number) > 999) fail('settings.minGames')
  const t = v.theme
  if (!isObj(t) || !MODES.includes(t.mode as ThemeMode) || !THEME_PRESETS.some((p) => p.id === t.preset)) fail('settings.theme')
  if (!okOwned(v.owned)) fail('settings.owned')
  if (!okFavorites(v.favorites)) fail('settings.favorites')
  if (!okKeyTotal(v.owned, v.favorites)) fail('settings.owned+favorites')
  return {
    server: v.server as ServerRegion,
    minGames: v.minGames as number,
    theme: { mode: t.mode as ThemeMode, preset: t.preset as ThemePresetId },
    // 정했을 때만 (정하지 않은 사람의 설정 해시가 바뀌지 않게)
    ...(Array.isArray(v.owned) ? { owned: [...(v.owned as string[])].sort() } : {}),
    ...(Array.isArray(v.favorites) ? { favorites: [...(v.favorites as string[])].sort() } : {}),
  }
}

/** 내 부대: 허용한 필드만 (shared/squads.ts normalizeSquad의 규칙 그대로) */
export function normalizeSquadDto(v: unknown): SquadDto {
  if (!isObj(v)) fail('squad')
  try {
    // id는 레코드 id로 따로 검사한다: 형식 검사를 위해 자리만 채운다
    const { id: _id, ...dto } = normalizeSquad({ ...v, id: '00000000-0000-4000-8000-000000000000' })
    return dto
  } catch {
    return fail('squad')
  }
}

export const bondDayDto = ({ date: _date, ...dto }: BondDay): BondDayDto => dto
export const giftDto = ({ id: _id, ...dto }: BondGift): GiftDto => dto

/** 종류·ID까지 포함한 검사 + 정규화 */
export function normalizeRecord(kind: SyncKind, id: string, data: unknown): SyncDto {
  switch (kind) {
    case 'season':
      if (!isUuid(id)) fail('season.id')
      return normalizeSeason(data)
    case 'battle':
      if (!isUuid(id)) fail('battle.id')
      return normalizeBattle(data)
    case 'alias':
      if (typeof id !== 'string' || !STUDENT_KEY.test(id)) fail('alias.id')
      return normalizeAlias(data)
    case 'settings':
      if (id !== SETTINGS_ID) fail('settings.id')
      return normalizeSettings(data)
    case 'squad':
      if (!isUuid(id)) fail('squad.id')
      return normalizeSquadDto(data)
    case 'bondDay':
      return bondDayDto(normalizeBondDay(data, id))
    case 'gift':
      return giftDto(normalizeBondGift(data, id))
    default:
      return fail('kind')
  }
}

// ── 공식 시즌 (서버 하나, 관리자만 관리) ──────────────────
export type SeasonRegion = 'global' | 'jp'

export interface OfficialSeason {
  id: string
  region: SeasonRegion
  name: string
  /** 게임 서버 시간(UTC+9) 기준 YYYY-MM-DD. 시작일·종료일 모두 포함. null이면 미정(일정이 정해지기 전) */
  startsOn: string | null
  endsOn: string | null
  /** 보관: 자동 선택에서만 빠진다. 기록은 계속 이 시즌을 가리킨다 */
  archived: boolean
}

export interface OfficialSeasonList {
  /** 목록이 바뀔 때마다 오르는 판 번호 */
  version: number
  seasons: OfficialSeason[]
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const isRealDate = (s: string) => DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s)

/** 비어 있으면(null·빈 글자) 미정 */
function optionalDate(v: unknown, what: string): string | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string' || !isRealDate(v)) fail(what)
  return v
}

/** 관리자가 보낸 시즌 내용 검사 (ID·보관 여부 제외). 기간은 비워 둘 수 있다 */
export function normalizeSeasonInput(v: unknown): Omit<OfficialSeason, 'id' | 'archived'> {
  if (!isObj(v)) fail('season')
  if (v.region !== 'global' && v.region !== 'jp') fail('season.region')
  const name = text(v.name, 40, 'season.name', 1).trim()
  const startsOn = optionalDate(v.startsOn, 'season.startsOn')
  const endsOn = optionalDate(v.endsOn, 'season.endsOn')
  if (startsOn && endsOn && startsOn > endsOn) fail('시작일이 종료일보다 늦어요')
  return { region: v.region, name, startsOn, endsOn }
}

/** 그날이 시즌 기간 안인가. 비어 있는 쪽은 열려 있다고 본다 (시작일만 있으면 그날부터 계속, 둘 다 없으면 언제나) */
export const seasonCovers = (s: Pick<OfficialSeason, 'startsOn' | 'endsOn'>, day: string): boolean =>
  (!s.startsOn || s.startsOn <= day) && (!s.endsOn || day <= s.endsOn)

/** 시작일 늦은 순. 시작일이 미정이면 뒤로 */
const byStartDesc = (a: OfficialSeason, b: OfficialSeason) => (b.startsOn ?? '').localeCompare(a.startsOn ?? '')

/** 공개 목록 검사 (앱이 서버 응답이나 백업에서 읽을 때) */
export function normalizeOfficialList(v: unknown): OfficialSeasonList {
  if (!isObj(v) || !Number.isSafeInteger(v.version) || !Array.isArray(v.seasons) || v.seasons.length > 1000) fail('seasons')
  const seasons = v.seasons.map((s) => {
    if (!isObj(s) || !isUuid(s.id)) fail('seasons.id')
    return { id: s.id, archived: s.archived === true, ...normalizeSeasonInput(s) }
  })
  return { version: v.version as number, seasons }
}

// ── 공유 통계 (GET /api/stats/:seasonId, worker/stats.ts) ──

export interface SharedComposition {
  role: 'attack' | 'defense'
  /** src/shared/stats.ts compositionKey 형식 */
  team: string
  /** 상한을 적용한 가중 판수·승수 (소수 한 자리) */
  games: number
  wins: number
  /** 승률 (반올림 전 가중 승수/판수로 계산) */
  rate: number
  /** 이 편성을 기록한 서로 다른 사람 수 (ownerOnly면 운영자 수) */
  people: number
  /** 최소 인원보다 적어 운영자(사이트 주인) 기록만으로 보여 주는 줄. 다른 사람 기록은 섞지 않는다 */
  ownerOnly: boolean
}
export interface SharedStudent {
  role: 'attack' | 'defense'
  /** 명부 키 */
  key: string
  /** 상한을 적용한 가중 판수·승수 */
  games: number
  wins: number
  rate: number
  people: number
  /** 자리(0~5)별 가중 횟수 */
  slots: number[]
  /** SharedComposition.ownerOnly와 같다 (등장률 분모는 stats.ownerTeams) */
  ownerOnly: boolean
}

export interface SharedStats {
  seasonId: string
  /** none: 아무도 공유하지 않음, pending: 첫 계산 전, ready: 계산됨 */
  status: 'none' | 'pending' | 'ready'
  /** 더 새 기록이 있어 다음 집계 때 반영된다 (기록이 많은 시즌은 집계 간격이 길다) */
  stale: boolean
  /** 공유를 끄거나 공유한 전투를 지워서 다시 계산하는 중: 그동안 결과를 가린다(status는 pending) */
  recomputing: boolean
  /** 시즌이 끝나 통계를 고정했다 (새 기록으로는 다시 계산하지 않는다) */
  frozen: boolean
  builtAt: string | null
  rules: { perTeamCap: number; perPersonCap: number; minPeople: number; maxCompositions: number }
  /** battles·people·teams는 공유한 사람이 최소 인원보다 적으면 null (공개하지 않음). 그때 운영자 기록이 있으면 운영자 몫만 보여 주고 ownerOnly */
  stats: {
    battles: number | null
    people: number | null
    /** battles·people·teams가 운영자 기록만의 값이다 */
    ownerOnly: boolean
    compositions: SharedComposition[]
    /** 역할별 전체 편성 수(가중치 적용, 학생 등장률의 분모) */
    teams: { attack: number | null; defense: number | null }
    /** 운영자 기록만의 역할별 편성 수 (ownerOnly 학생 줄의 등장률 분모) */
    ownerTeams: { attack: number | null; defense: number | null }
    students: SharedStudent[]
  }
}

const TEAM_KEY = /^(?:\d{1,7}|-)(?:>(?:\d{1,7}|-)){3}\|(?:\d{1,7}|-)\+(?:\d{1,7}|-)$/
const count = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9) fail(what)
  return v
}

/** 서버에서 받은 공유 통계를 검사해 필요한 필드만 남긴다 */
export function normalizeSharedStats(v: unknown): SharedStats {
  if (!isObj(v) || !isUuid(v.seasonId) || !['none', 'pending', 'ready'].includes(v.status as string)) fail('stats')
  const r = v.rules
  const s = v.stats
  if (!isObj(r) || !isObj(s) || !Array.isArray(s.compositions) || s.compositions.length > 2000) fail('stats.body')
  // 학생·역할별 편성 수는 나중에 더한 필드라 예전 응답에는 없다
  const students = Array.isArray(s.students) ? s.students : []
  if (students.length > 3000) fail('stats.students')
  const teams = isObj(s.teams) ? s.teams : {}
  // 운영자 몫은 나중에 더한 필드라 예전 응답에는 없다
  const ownerTeams = isObj(s.ownerTeams) ? s.ownerTeams : {}
  const teamCount = (v: unknown) => (v === null || v === undefined ? null : count(v, 'stats.teams'))
  return {
    seasonId: v.seasonId,
    status: v.status as SharedStats['status'],
    stale: v.stale === true,
    recomputing: v.reason === 'recomputing',
    frozen: v.frozen === true,
    builtAt: typeof v.builtAt === 'string' && !Number.isNaN(Date.parse(v.builtAt)) ? v.builtAt : null,
    rules: {
      perTeamCap: count(r.perTeamCap, 'rules'),
      perPersonCap: count(r.perPersonCap, 'rules'),
      minPeople: count(r.minPeople, 'rules'),
      maxCompositions: count(r.maxCompositions, 'rules'),
    },
    stats: {
      battles: s.battles === null ? null : count(s.battles, 'stats.battles'),
      people: s.people === null ? null : count(s.people, 'stats.people'),
      ownerOnly: s.ownerOnly === true || s.ownerOnly === 1,
      compositions: s.compositions.map((c) => {
        if (!isObj(c) || (c.role !== 'attack' && c.role !== 'defense') || typeof c.team !== 'string' || !TEAM_KEY.test(c.team)) fail('stats.composition')
        const games = count(c.games, 'games')
        const wins = Math.min(count(c.wins, 'wins'), games)
        // 예전 응답에는 rate가 없다
        const rate = typeof c.rate === 'number' && c.rate >= 0 && c.rate <= 1 ? c.rate : games ? wins / games : 0
        return { role: c.role, team: c.team, games, wins, rate, people: count(c.people, 'people'), ownerOnly: c.ownerOnly === true || c.ownerOnly === 1 }
      }),
      teams: { attack: teamCount(teams.attack), defense: teamCount(teams.defense) },
      ownerTeams: { attack: teamCount(ownerTeams.attack), defense: teamCount(ownerTeams.defense) },
      students: students.map((x) => {
        if (!isObj(x) || (x.role !== 'attack' && x.role !== 'defense') || typeof x.key !== 'string' || !STUDENT_KEY.test(x.key)) fail('stats.student')
        if (!Array.isArray(x.slots) || x.slots.length !== 6) fail('stats.student.slots')
        const games = count(x.games, 'games')
        const wins = Math.min(count(x.wins, 'wins'), games)
        const rate = typeof x.rate === 'number' && x.rate >= 0 && x.rate <= 1 ? x.rate : games ? wins / games : 0
        return {
          role: x.role,
          key: x.key,
          games,
          wins,
          rate,
          people: count(x.people, 'people'),
          slots: x.slots.map((v) => count(v, 'slots')),
          ownerOnly: x.ownerOnly === true || x.ownerOnly === 1,
        }
      }),
    },
  }
}

/** 오늘(게임 서버 시간 UTC+9) 날짜 YYYY-MM-DD */
export function gameDate(now = Date.now()): string {
  return new Date(now + 9 * 3_600_000).toISOString().slice(0, 10)
}

/** 관리 화면: 오늘 쓴 공유 통계 재계산 예산과 시즌마다의 상태 (worker/stats.ts statsBudgetReport) */
export interface StatsBudgetReport {
  day: string
  cap: number
  spent: number
  /** 다음 날(UTC 0시)로 넘어가 예산이 다시 차는 시각 */
  resetsAt: string
  /** 오늘 사이트 전체 쓰기(동기화·공유 동의·금고)와 그 상한 (migrations/0013_write_budgets.sql). 예전 서버 응답에는 없다 */
  writes: { spent: number; cap: number } | null
  seasons: Array<{
    id: string
    name: string | null
    region: string | null
    /** frozen: 고정됨, held: 오늘 예산이 모자라 내일로 미룸, recomputing: 빼야 할 변화가 있어 결과를 가린 채 대기,
     *  waiting: 새 기록이 있어 간격이 지나기를 기다림, idle: 최신 */
    state: 'frozen' | 'held' | 'recomputing' | 'waiting' | 'idle'
    battles: number | null
    lastRows: number | null
    builtAt: string | null
    /** 다음에 다시 계산할 수 있는 가장 이른 시각 (고정·최신이면 null) */
    nextAt: string | null
    intervalMinutes: number
  }>
}

const BUDGET_STATES = ['frozen', 'held', 'recomputing', 'waiting', 'idle'] as const
const isoOrNull = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fail('budget.time'))
const countOrNull = (v: unknown) => (v === null || v === undefined ? null : count(v, 'budget.count'))

/** 관리 화면이 받은 예산 보고를 검사한다 */
export function normalizeStatsBudget(v: unknown): StatsBudgetReport {
  if (!isObj(v) || typeof v.day !== 'string' || !DATE.test(v.day) || !Array.isArray(v.seasons) || v.seasons.length > 1000) fail('budget')
  return {
    day: v.day,
    cap: count(v.cap, 'budget.cap'),
    spent: count(v.spent, 'budget.spent'),
    resetsAt: isoOrNull(v.resetsAt) ?? fail('budget.resetsAt'),
    writes: isObj(v.writes) ? { spent: count(v.writes.spent, 'budget.writes'), cap: count(v.writes.cap, 'budget.writes') } : null,
    seasons: v.seasons.map((s) => {
      if (!isObj(s) || !isUuid(s.id) || !BUDGET_STATES.includes(s.state as never)) fail('budget.season')
      return {
        id: s.id,
        name: typeof s.name === 'string' ? s.name.slice(0, 100) : null,
        region: typeof s.region === 'string' ? s.region.slice(0, 20) : null,
        state: s.state as StatsBudgetReport['seasons'][number]['state'],
        battles: countOrNull(s.battles),
        lastRows: countOrNull(s.lastRows),
        builtAt: isoOrNull(s.builtAt),
        nextAt: isoOrNull(s.nextAt),
        intervalMinutes: count(s.intervalMinutes, 'budget.interval'),
      }
    }),
  }
}

/** 관리 화면 "공유 상한": 지금 공유 중인 한 사람의 반영 상한 (worker/shareLimits.ts) */
export interface ShareLimitPerson {
  /** 서버 사용자 ID (조치에 쓴다) */
  id: string
  /** 가명 코드 (서버 사용자 번호에서 만든 값. 관리자에게 이름·Discord ID는 보이지 않는다) */
  code: string
  /** 전술분석가 (권한 목록). 그러면 지정이 없는 상한은 무제한 */
  analyst: boolean
  /** 관리자 지정. null = 따르기(역할이면 무제한, 아니면 기본), 0 = 무제한, 양수 = 그 숫자 */
  teamCap: number | null
  battleCap: number | null
  updatedAt: string | null
  /** 지금 공유 중인 시즌 수 */
  seasons: number
  /** 공유 통계에서 이 사람의 기록을 모두 뺀다 */
  excludeAll: boolean
  /** 이 시각 이후에 서버에 올라오거나 고친 기록을 공유 통계에서 뺀다 */
  excludeAfter: string | null
  /** 골라서 뺀 기록 수 */
  excludedRecords: number
}

/** 관리 화면: 한 사람의 공유 기록 한 줄 (편성·승패·시각만) */
export interface ShareRecordRow {
  id: string
  seasonId: string
  seasonName: string | null
  /** 서버가 마지막으로 받아들인 시각 (이 기능 전에 올라와 고치지 않은 기록은 null) */
  writtenAt: string | null
  left: { role: 'attack' | 'defense'; outcome: 'win' | 'lose'; team: Array<string | null> }
  right: { role: 'attack' | 'defense'; outcome: 'win' | 'lose'; team: Array<string | null> }
  /** 골라서 뺐다 */
  picked: boolean
  /** 공유 통계에서 빠진 까닭 (모두 빼기 / 이 시각 이후 / 골라서). 반영 중이면 null */
  excluded: 'all' | 'after' | 'record' | null
}

export interface ShareRecordsPage {
  rows: ShareRecordRow[]
  /** 다음 쪽을 받을 때 넘기는 값 (없으면 끝) */
  next: number | null
  /** 첫 쪽에서만: 공유 중인 시즌의 전투 수 */
  total: number | null
}

export interface ShareLimitsReport {
  /** 기본 상한: 같은 조합 판수, 시즌 전체 전투 수 */
  defaults: { teamCap: number; battleCap: number }
  /** 지정할 수 있는 가장 큰 값 */
  max: number
  people: ShareLimitPerson[]
}

/** 기여자 보기의 튀는 값: 한 사람이 절반 이상 / 승률이 사람들 승률의 가운데 값과 30%p 넘게 다름 / 마지막으로 올린 시각 전 한 시간 안에 10판 넘게 / 만든 지 30일 안 된 Discord 계정 */
export type ContributorFlag = 'dominant' | 'rate' | 'burst' | 'new'

/** 관리 화면 "기여자 보기": 고른 조합·학생을 보탠 한 사람 (worker/contributors.ts) */
export interface ContributorRow {
  userId: string
  /** 가명 코드 (공유 상한의 코드와 같다) */
  code: string
  /** 올린 기록 그대로의 판수·승수 (상한·중복 제거·관리자 빼기 전) */
  games: number
  wins: number
  /** 이 조합·학생 전체 판수에서 차지하는 비율 */
  share: number
  /** 서버에 처음·마지막으로 올라온 시각 (이 기능 전 기록만 있으면 null) */
  firstAt: string | null
  lastAt: string | null
  analyst: boolean
  excludeAll: boolean
  excludeAfter: string | null
  excludedRecords: number
  /** 관리자가 상한을 따로 정했다 */
  custom: boolean
  flags: ContributorFlag[]
}

export interface ContributorsReport {
  seasonId: string
  role: 'attack' | 'defense'
  team: string | null
  student: string | null
  total: number
  rows: ContributorRow[]
}

const CONTRIBUTOR_FLAGS: readonly ContributorFlag[] = ['dominant', 'rate', 'burst', 'new']

/** 관리 화면이 받은 기여자 목록을 검사한다 */
export function normalizeContributors(v: unknown): ContributorsReport {
  if (!isObj(v) || !isUuid(v.seasonId) || (v.role !== 'attack' && v.role !== 'defense') || !Array.isArray(v.rows) || v.rows.length > 500) fail('contributors')
  return {
    seasonId: v.seasonId,
    role: v.role,
    team: typeof v.team === 'string' ? v.team : null,
    student: typeof v.student === 'string' ? v.student : null,
    total: count(v.total, 'contributors.total'),
    rows: v.rows.map((r) => {
      if (!isObj(r) || typeof r.userId !== 'string' || typeof r.code !== 'string') fail('contributors.row')
      const games = count(r.games, 'contributors.games')
      return {
        userId: r.userId,
        code: r.code.slice(0, 16),
        games,
        wins: Math.min(count(r.wins, 'contributors.wins'), games),
        share: typeof r.share === 'number' && r.share >= 0 && r.share <= 1 ? r.share : 0,
        firstAt: isoOrNull(r.firstAt),
        lastAt: isoOrNull(r.lastAt),
        analyst: r.analyst === true,
        excludeAll: r.excludeAll === true,
        excludeAfter: isoOrNull(r.excludeAfter),
        excludedRecords: count(r.excludedRecords ?? 0, 'contributors.excluded'),
        custom: r.custom === true,
        flags: Array.isArray(r.flags) ? r.flags.filter((f): f is ContributorFlag => CONTRIBUTOR_FLAGS.includes(f as ContributorFlag)) : [],
      }
    }),
  }
}

/** 관리 화면 "권한": 관리자·전술분석가 목록의 한 사람 (worker/staff.ts) */
export interface StaffEntry {
  /** 고치고 뺄 때 쓰는 참조값 (Discord ID의 키 해시, 되돌릴 수 없다) */
  ref: string
  /** 목록에서 알아보는 코드 (공유 화면의 코드와 다른 값) */
  code: string
  /** 운영진이 적은 역할·메모 */
  memo: string | null
  /** 설정에 고정된 주인 (언제나 관리자, 화면에서 뺄 수 없다) */
  owner: boolean
  admin: boolean
  analyst: boolean
  updatedAt: string | null
}

export interface StaffReport {
  /** 지금 사용자가 관리자를 넣고 뺄 수 있는가 (주인만) */
  canManageAdmins: boolean
  people: StaffEntry[]
}

const capOrNull = (v: unknown) => (v === null || v === undefined ? null : count(v, 'share.cap'))

/** 관리 화면이 받은 한 사람의 상한을 검사한다 */
export function normalizeShareLimitPerson(v: unknown): ShareLimitPerson {
  if (!isObj(v) || typeof v.id !== 'string' || v.id.length > 64 || typeof v.code !== 'string') fail('share.person')
  return {
    id: v.id,
    code: v.code.slice(0, 16),
    analyst: v.analyst === true,
    teamCap: capOrNull(v.teamCap),
    battleCap: capOrNull(v.battleCap),
    updatedAt: isoOrNull(v.updatedAt),
    seasons: count(v.seasons, 'share.seasons'),
    excludeAll: v.excludeAll === true,
    excludeAfter: isoOrNull(v.excludeAfter),
    excludedRecords: count(v.excludedRecords ?? 0, 'share.excluded'),
  }
}

const STUDENT_OR_EMPTY = (v: unknown) => (v === null ? null : typeof v === 'string' && STUDENT_KEY.test(v) ? v : fail('share.record.team'))
const recordSide = (v: unknown): ShareRecordRow['left'] => {
  if (!isObj(v) || (v.role !== 'attack' && v.role !== 'defense') || (v.outcome !== 'win' && v.outcome !== 'lose') || !Array.isArray(v.team) || v.team.length > 6) {
    fail('share.record.side')
  }
  return { role: v.role as 'attack' | 'defense', outcome: v.outcome as 'win' | 'lose', team: v.team.map(STUDENT_OR_EMPTY) }
}

/** 관리 화면이 받은 한 사람의 공유 기록 한 쪽을 검사한다 */
export function normalizeShareRecords(v: unknown): ShareRecordsPage {
  if (!isObj(v) || !Array.isArray(v.rows) || v.rows.length > 1000) fail('share.records')
  return {
    rows: v.rows.map((r) => {
      if (!isObj(r) || typeof r.id !== 'string' || typeof r.seasonId !== 'string') fail('share.record')
      return {
        id: r.id,
        seasonId: r.seasonId,
        seasonName: typeof r.seasonName === 'string' ? r.seasonName.slice(0, 100) : null,
        writtenAt: isoOrNull(r.writtenAt),
        left: recordSide(r.left),
        right: recordSide(r.right),
        picked: r.picked === true,
        excluded: r.excluded === 'all' || r.excluded === 'after' || r.excluded === 'record' ? r.excluded : null,
      }
    }),
    next: v.next === null || v.next === undefined ? null : count(v.next, 'share.next'),
    total: v.total === null || v.total === undefined ? null : count(v.total, 'share.total'),
  }
}

/** 관리 화면이 받은 공유 상한 보고를 검사한다 */
export function normalizeShareLimits(v: unknown): ShareLimitsReport {
  if (!isObj(v) || !isObj(v.defaults) || !Array.isArray(v.people) || v.people.length > 5000) fail('share')
  return {
    defaults: { teamCap: count(v.defaults.teamCap, 'share.defaults'), battleCap: count(v.defaults.battleCap, 'share.defaults') },
    max: count(v.max, 'share.max'),
    people: v.people.map(normalizeShareLimitPerson),
  }
}

/** 관리 화면이 받은 권한 목록을 검사한다 */
export function normalizeStaff(v: unknown): StaffReport {
  if (!isObj(v) || !Array.isArray(v.people) || v.people.length > 1000) fail('staff')
  return {
    canManageAdmins: v.canManageAdmins === true,
    people: v.people.map((p) => {
      if (!isObj(p) || typeof p.ref !== 'string' || !p.ref || p.ref.length > 64 || typeof p.code !== 'string') fail('staff.person')
      return {
        ref: p.ref,
        code: p.code.slice(0, 16),
        memo: typeof p.memo === 'string' ? p.memo.slice(0, 60) : null,
        owner: p.owner === true,
        admin: p.admin === true,
        analyst: p.analyst === true,
        updatedAt: isoOrNull(p.updatedAt),
      }
    }),
  }
}

/** 시즌이 끝나고 이만큼 지나면 공유 통계를 고정한다 (늦게 넣는 스크린샷을 받아 주는 여유) */
export const STATS_FREEZE_GRACE_DAYS = 3

/** 공유 통계를 고정하는 날(게임 날짜, 이날 0시부터). 종료일이 미정이면 null */
export function statsFreezeDate(endsOn: string | null): string | null {
  if (!endsOn) return null
  const d = new Date(`${endsOn}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + STATS_FREEZE_GRACE_DAYS + 1)
  return d.toISOString().slice(0, 10)
}

/** 공유 통계가 고정된 시즌인가: 보관했거나, 종료일 뒤 여유 기간이 지났다. 고정되면 새로 공유할 수 없다 */
export function isStatsFrozen(s: Pick<OfficialSeason, 'archived' | 'endsOn'>, now = Date.now()): boolean {
  if (s.archived) return true
  const day = statsFreezeDate(s.endsOn)
  return day !== null && gameDate(now) >= day
}

/**
 * 가져오기 기본 시즌(진행 중으로 표시): 그 서버에서 오늘이 기간 안에 드는 시즌.
 * 여럿이면 시작일이 정해진 것 중 늦게 시작한 것이 먼저이고, 기간 미정 시즌은 기간이 맞는 시즌이 없을 때만.
 * 그것도 없으면 이미 시작한 시즌 중 가장 최근 것. 보관한 시즌은 고르지 않는다
 */
export function currentOfficialSeason(seasons: OfficialSeason[], region: SeasonRegion, now = Date.now()): OfficialSeason | null {
  const today = gameDate(now)
  const mine = seasons.filter((s) => s.region === region && !s.archived)
  return (
    mine.filter((s) => seasonCovers(s, today)).sort(byStartDesc)[0] ??
    mine.filter((s) => s.startsOn && s.startsOn <= today).sort(byStartDesc)[0] ??
    null
  )
}

/**
 * 동기화 레코드 모양의 판. 레코드의 뜻이 바뀌면 올려서, 배포 전에 열어 둔 옛 탭이 새 뜻을 모른 채 서버 기록을
 * 지우거나(쓰기), 새 필드를 버린 채 받아 두지(받기) 못하게 한다. 앱은 받기·보내기 모두 X-BA-Client 헤더로 보낸다.
 * 2: 빈 별칭 레코드 = "별칭 프리셋을 쓰지 않고 내 목록(비어 있음)을 씀"
 * 3: 전투에 playedAt(전투 시각), 설정에 owned(보유 학생). 옛 탭이 이 필드를 모르고 덮어써 지우지 못하게
 * 4: 내 부대(squad) 종류. 옛 탭은 모르는 종류를 버리고 커서만 넘기므로, 올라간 앱은 처음부터 다시 받는다(engine.ts)
 * 5: 설정에 favorites(즐겨찾기 학생). 옛 탭이 이 필드를 모르고 덮어써 지우지 못하게
 * 6: 인연 기록(bondDay 날짜 기록, gift 선물) 종류. 옛 탭은 모르는 종류를 버리므로, 올라간 앱은 처음부터 다시 받는다
 */
export const SYNC_CLIENT_VERSION = 6

/**
 * 서버가 이 앱 판과 동기화할 수 있는지: 판이 정수로 서버와 같아야 한다.
 * 'old'면 옛 탭(새로고침 필요), 'new'면 서버가 앱보다 옛 판(배포 중이거나 되돌린 서버. 새 필드를 지우지 않게 막는다)
 */
export function clientVersionStatus(header: string | null): 'ok' | 'old' | 'new' {
  const v = header !== null && /^\d{1,4}$/.test(header) ? Number(header) : 0
  return v === SYNC_CLIENT_VERSION ? 'ok' : v > SYNC_CLIENT_VERSION ? 'new' : 'old'
}

// ── 별칭 프리셋 (GET /api/aliases, worker/aliases.ts) ──

export interface AliasPresets {
  version: number
  /** 명부 키 → 기본 별칭 */
  presets: Record<string, string[]>
}

/** 서버에서 받은 별칭 프리셋을 검사한다 */
export function normalizeAliasPresets(v: unknown): AliasPresets {
  if (!isObj(v) || !Number.isSafeInteger(v.version) || !isObj(v.presets)) fail('aliasPresets')
  const entries = Object.entries(v.presets)
  if (entries.length > 5000) fail('aliasPresets.size')
  const presets: Record<string, string[]> = {}
  for (const [key, aliases] of entries) {
    if (!STUDENT_KEY.test(key)) fail('aliasPresets.key')
    const list = normalizeAlias({ aliases }).aliases
    if (list.length) presets[key] = list
  }
  return { version: v.version as number, presets }
}

export const isSyncKind = (v: unknown): v is SyncKind => SYNC_KINDS.includes(v as SyncKind)

/** 엔진이 이 기기에 적용하려는 변경 하나 (service.applySyncPatch) */
export interface SyncPatchInput {
  kind: SyncKind
  id: string
  op: 'upsert' | 'delete'
  data?: SyncDto
  expect: string | null
}

/**
 * 데스크톱 앱: 렌더러의 동기화 엔진이 IPC로 보낸 적용 목록을 메인에서 다시 검사한다.
 * 모양을 확인하고 레코드는 받을 때와 같은 정규화를 한 번 더 거친다 (화면이 장악돼도 데이터 파일에 이상한 값이 들어가지 않게)
 */
export function normalizeSyncPatch(v: unknown): SyncPatchInput[] {
  if (!Array.isArray(v) || v.length > 200_000) fail('patch')
  return v.map((it: unknown): SyncPatchInput => {
    if (!isObj(it)) fail('patch item')
    const { kind, id, op, data, expect } = it
    if (!isSyncKind(kind)) fail('patch.kind')
    if (typeof id !== 'string' || !id || id.length > 64) fail('patch.id')
    if (expect !== null && !(typeof expect === 'string' && expect.length <= 128)) fail('patch.expect')
    if (op === 'delete') return { kind, id, op, expect }
    if (op !== 'upsert') fail('patch.op')
    return { kind, id, op, data: normalizeRecord(kind, id, data), expect }
  })
}

// ── 로컬 데이터 → DTO ────────────────────────────────
export const seasonDto = (s: Season): SeasonDto => normalizeSeason({ name: s.name, createdAt: s.createdAt })
export const squadDto = (s: SquadPreset): SquadDto => normalizeSquadDto({ name: s.name, role: s.role, slots: s.slots, updatedAt: s.updatedAt })
export const battleDto = (b: BattleRecord): BattleDto =>
  normalizeBattle({ seasonId: b.seasonId, createdAt: b.createdAt, playedAt: b.playedAt, playedAtSource: b.playedAtSource, fileHash: b.fileHash, panelHash: b.panelHash, left: b.left, right: b.right })
