// 앱 데이터 조작 (Electron·웹 공통). 저장소(Storage)만 플랫폼마다 다르다.
// 모든 변경은 한 줄로 세워 차례로 처리하고(중복 검사~저장 사이에 다른 저장이 끼어들지 않게),
// 복사본을 고쳐 저장한 뒤에야 메모리 상태를 바꾼다(쓰기 실패 시 메모리와 저장소가 어긋나지 않게).

import type { BattleRecord, Role, Roster, RosterStudent, Season, Settings } from '../shared/types'
import { MIN_STUDENTS, STUDENT_DATA_SOURCES, buildRoster, hasProfileAttributes, iconPath, ownsAliases, studentIconUrls } from '../shared/roster'
import { contentKey } from '../shared/stats'
import {
  SKILL_DATA_SOURCES,
  buildSkills,
  hasSkillIcons,
  isSkillIconName,
  isSkillsCache,
  skillIconPath,
  skillIconUrls,
  toTerms,
  type SkillsCache,
  type StudentSkills,
} from '../shared/skills'
import { DEFAULT_THEME, normalizeTheme } from '../shared/theme'
import {
  ANONYMOUS_LINK_MESSAGE,
  ANONYMOUS_NAME_MESSAGE,
  EXCLUDED,
  OPPONENT_LIMITS,
  OPPONENTS_SCHEMA,
  emptyOpponents,
  isAnonymousName,
  normalizeOpponents,
  targetOf,
  type LinkChange,
  type Opponent,
  type OpponentsFile,
  type OpponentTarget,
} from '../shared/opponents'
import { hashItem, isLinkKey, opponentItem, type VaultLink, type VaultOpponent, type VaultPatchItem } from './vault/items'
import { type Storage, isBackupPath, isDataShape } from './storage'
import { SQUAD_LIMITS, type SquadsFile, emptySquads, normalizeSquad, normalizeSquads } from '../shared/squads'
import { OWNED_MAX, SCRATCH_SEASON_NAME } from '../shared/constants'
import { fetchBytesFirst, fetchJson, isWebp } from './net'
import { BOND_DATA_SOURCES, type BondCache, type StudentBond, buildBondFromMirror, buildBondFromSchale, normalizeBondCache, portraitPath, portraitUrls } from '../shared/bond'
import { type BondGrant, type BondLog, applyGrant, bondExtras, emptyBondLog, giftState, mergeBondDay, normalizeBondDay, normalizeBondGift, normalizeBondLog, winsOf } from '../shared/bondLog'
import { bondRankOf, bondTallies } from '../shared/bondRank'
import { type DutyFile, type DutyPatch, normalizeDuty } from '../shared/duty'
import { buildBackup, readBackup } from './backup'
import {
  type BattleDto,
  type OfficialSeasonList,
  type SeasonDto,
  type SharedStats,
  type SettingsDto,
  type SyncDto,
  type SyncKind,
  type SyncPatchInput,
  SETTINGS_ID,
  battleDto,
  bondDayDto,
  giftDto,
  hashDto,
  type AliasPresets,
  normalizeAlias,
  normalizeAliasPresets,
  normalizeOfficialList,
  normalizeSettings,
  normalizeSharedStats,
  recordKey,
  seasonDto,
  squadDto,
  type SquadDto,
} from './sync/model'
import {
  MAX_JPEG_BYTES,
  MAX_PNG_BYTES,
  assertBytes,
  assertKeyToggle,
  assertNewBattle,
  assertRecordEdit,
  assertRefSource,
  assertSettings,
  assertStudentKey,
  assertText,
} from './validate'

interface DataFile {
  version: 1
  /** 데이터 묶음 식별자. 미러와 기본 폴더가 같은 데이터인지 가릴 때 쓴다 */
  dataId: string
  /** 저장할 때마다 1씩 오른다. 어느 쪽이 최신인지 가릴 때 쓴다 */
  revision: number
  seasons: Season[]
  battles: BattleRecord[]
}

const DATA = 'data.json'
const ROSTER = 'roster.json'
const SETTINGS = 'settings.json'
const OFFICIAL = 'official-seasons.json'
const SKILLS = 'student-skills.json'
const ALIAS_PRESETS = 'alias-presets.json'
const OPPONENTS = 'opponents.json'
const SQUADS = 'squads.json'
const BOND_LOG = 'bond-log.json'
const BOND = 'student-bond.json'
const DUTY = 'duty.json'
/** 전신 일러스트 한 장 상한 (2026-10 기준 85~175KB) */
const PORTRAIT_MAX_BYTES = 1024 * 1024

/** 관리자 별칭 프리셋을 받아 둔 것 */
export interface AliasPresetsCache extends AliasPresets {
  fetchedAt: string | null
}

/** 서버의 공식 시즌 목록을 받아 둔 것 */
export interface OfficialSeasonCache extends OfficialSeasonList {
  fetchedAt: string | null
}
const REFS_PER_STUDENT = 8

export const DEFAULT_SETTINGS: Settings = { server: 'global', minGames: 3, theme: DEFAULT_THEME }

/** 한쪽 편성에 나온 학생 키 */
const sideKeys = (side: BattleRecord['left']): string[] => side.slots.map((s) => s.studentKey).filter((k): k is string => !!k)

export type NewBattle = Omit<BattleRecord, 'id' | 'createdAt' | 'contentKey' | 'image'>

export interface SaveResult {
  record: BattleRecord | null
  /** file: 같은 파일, content: 같은 내용(딜량까지)의 전투가 이미 있음 */
  duplicate: 'file' | 'content' | null
  existing: BattleRecord | null
}

export interface RefSource {
  battleId: string
  side: 'left' | 'right'
  slot: number
}

export interface ImportResult {
  battles: number
  /** 바꾸기 전 데이터를 보관한 곳 (보관할 수 있는 플랫폼만) */
  previousSavedTo: string | null
}

/** 동기화용으로 꺼낸 지금 상태 (텍스트만) */
export interface SyncSnapshot {
  records: Array<{ kind: SyncKind; id: string; data: SyncDto }>
  /** 명부에 있는 학생 키 (별칭을 붙일 수 있는 학생) */
  studentKeys: string[]
  /** 이 기기가 아는 시즌 ID 전부 (예전 시즌 + 공식 시즌). 전투가 가리킬 수 있는 시즌 */
  seasonIds: string[]
}

/** 원격 변경 하나. expect는 계획을 세울 때의 로컬 해시(없으면 null) — 그 사이 사용자가 고쳤으면 건너뛴다 */
export type SyncPatchItem = SyncPatchInput

export interface SyncPatchResult {
  /** 그 사이 로컬에서 바뀌어 적용하지 않은 키 */
  skipped: string[]
  /** 명부에 없는 학생의 별칭 (명부를 동기화한 뒤 다시 적용) */
  unknownAliases: string[]
}

const PATCH_ORDER: Record<string, number> = {
  'season:upsert': 0,
  'battle:upsert': 1,
  'alias:upsert': 2,
  'alias:delete': 2,
  'settings:upsert': 3,
  'squad:upsert': 3,
  'squad:delete': 3,
  'bondDay:upsert': 3,
  'bondDay:delete': 3,
  'gift:upsert': 3,
  'gift:delete': 3,
  'battle:delete': 4,
  'season:delete': 5,
}

/** 인연을 더한 결과: 기록, 그리고 인연 랭크가 올랐으면 그 학생과 랭크 (화면이 그 자리에서 카드를 띄운다) */
export interface BondGrantResult {
  log: BondLog
  rankUp: { key: string; from: number; to: number } | null
}

export interface ServiceOptions {
  /** 학생 목록 한 곳에서 받는 제한 (시간, 크기) */
  listTimeoutMs?: number
  listMaxBytes?: number
  /** 아이콘 한 개 제한 */
  iconTimeoutMs?: number
  iconMaxBytes?: number
  /** 아이콘 받기 전체 제한: 넘으면 남은 것은 다음 동기화로 미룬다 */
  iconBudgetMs?: number
  /** 공식 시즌 목록 주소 (웹: 같은 사이트의 /api/seasons, 데스크톱: 배포 사이트). 없으면 받지 않는다 */
  seasonsUrl?: string
}

/** 기준 이미지 파일 이름에 출처(전투·칸)를 담아, 기록을 고치거나 지우면 함께 철회한다 */
const refPath = (key: string, src: RefSource) => `refs/${key}/${src.battleId}-${src.side}-${src.slot}.png`
function parseRef(rel: string): RefSource | null {
  const m = /\/([0-9a-f-]{36})-(left|right)-(\d)\.png$/.exec(rel)
  return m ? { battleId: m[1], side: m[2] as RefSource['side'], slot: Number(m[3]) } : null
}

/** 딜량을 모두 읽은 기록만 내용 중복을 판정한다. 딜량이 비면 서로 다른 전투가 같은 키를 가질 수 있다 */
const hasFullDamage = (b: Pick<BattleRecord, 'left' | 'right'>) =>
  [...b.left.slots, ...b.right.slots].every((s) => !s.studentKey || s.damage !== null)

export class AppService {
  private store: Storage
  private opts: Required<ServiceOptions>
  private data: DataFile | null = null
  /** data.json에 지금 dataId가 저장돼 있음을 확인했다 (dataId()) */
  private dataIdSaved = false
  private roster: Roster | null = null
  private official: OfficialSeasonCache | null | undefined = undefined
  /** 스킬 데이터를 받는 중이면 그 작업 (여러 프로필을 한꺼번에 열어도 한 번만 받는다) */
  private skillsFetch: Promise<SkillsCache> | null = null
  /** 받는 중인 스킬 아이콘 (같은 아이콘을 두 번 받지 않게) */
  private skillIconFetches = new Map<string, Promise<boolean>>()
  /** 학생 프로필·대사를 받는 중이면 그 작업 */
  private bondFetch: Promise<BondCache> | null = null
  /** 받는 중인 전신 일러스트 */
  private portraitFetches = new Map<number, Promise<boolean>>()
  /** 받아 둔 별칭 프리셋 (undefined = 아직 안 읽음) */
  private presets: AliasPresetsCache | null | undefined = undefined
  private presetsRefresh: Promise<void> = Promise.resolve()
  /** 공식 시즌 목록 받기를 한 번에 하나씩 하도록 잇는 줄 */
  private officialRefresh: Promise<void> = Promise.resolve()
  private lock: Promise<unknown> = Promise.resolve()
  private refsPruned = false
  /** 상대 기록 (undefined = 아직 안 읽음) */
  private opponents: OpponentsFile | undefined = undefined
  private squads: SquadsFile | undefined = undefined
  /** 인연 기록 (undefined = 아직 안 읽음) */
  private bondLog: BondLog | undefined = undefined

  constructor(store: Storage, options: ServiceOptions = {}) {
    this.store = store
    this.opts = {
      listTimeoutMs: 20_000,
      listMaxBytes: 20 * 1024 * 1024,
      iconTimeoutMs: 15_000,
      iconMaxBytes: 512 * 1024,
      iconBudgetMs: 180_000,
      seasonsUrl: '',
      ...options,
    }
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.lock.then(job, job)
    this.lock = run.catch(() => undefined)
    return run
  }

  private async loadData(): Promise<DataFile> {
    if (!this.data) {
      const d = await this.store.readJson<Partial<DataFile> | null>(DATA, null)
      // 형태가 깨진 파일을 빈 기록으로 읽어 들이면 다음 저장 때 기존 기록을 덮어 버린다. 아예 멈춘다
      if (d !== null && !isDataShape(d)) {
        throw new Error('기록(data.json) 형식이 올바르지 않아요. 백업에서 복구해 주세요.')
      }
      // 시즌은 서버의 공식 시즌을 쓰므로 기본 시즌을 따로 만들지 않는다. data.json의 seasons는 예전에 직접 만든 시즌만
      this.data = {
        version: 1,
        dataId: d?.dataId ?? crypto.randomUUID(),
        revision: d?.revision ?? 0,
        seasons: d?.seasons ?? [],
        battles: d?.battles ?? [],
      }
    }
    return this.data!
  }

  /** 복사본을 저장하고, 성공한 뒤에 메모리 상태로 삼는다 */
  private async commitData(next: DataFile): Promise<void> {
    next.revision = (this.data?.revision ?? next.revision) + 1
    await this.store.writeJson(DATA, next)
    this.data = next
  }

  private async draft(): Promise<DataFile> {
    return structuredClone(await this.loadData())
  }

  /** 지우기는 기록이 이미 저장된 뒤라, 파일 하나가 잠겨 있어도 나머지 정리를 막지 않는다 */
  private async removeQuietly(rel: string): Promise<void> {
    await this.store.removeFile(rel).catch(() => undefined)
  }

  // ── 공식 시즌 ─────────────────────────────────────────
  private async loadOfficial(): Promise<OfficialSeasonCache | null> {
    if (this.official === undefined) {
      const raw = await this.store.readJson<unknown>(OFFICIAL, null).catch(() => null)
      try {
        this.official = raw === null ? null : { ...normalizeOfficialList(raw), fetchedAt: (raw as { fetchedAt?: string }).fetchedAt ?? null }
      } catch {
        this.official = null
      }
    }
    return this.official
  }

  private async officialIds(): Promise<Set<string>> {
    return new Set((await this.loadOfficial())?.seasons.map((s) => s.id) ?? [])
  }

  /** 받아 둔 공식 시즌 목록 (없으면 null) */
  getOfficialSeasons(): Promise<OfficialSeasonCache | null> {
    return this.exclusive(() => this.loadOfficial())
  }

  /**
   * 서버에서 공식 시즌 목록을 받는다. 실패하면 받아 둔 목록을 그대로 쓰고 이유를 함께 돌려준다.
   * 네트워크를 기다리는 동안은 다른 작업을 막지 않는다. 받기는 한 번에 하나씩: 겹쳐 부르면 앞의 것이 끝난 뒤 받으므로
   * 늦게 온 옛 응답이 새 목록을 덮지 않는다.
   * fresh: 방금 시즌을 고친 관리자·직접 새로고침처럼 HTTP 캐시(최대 60초)를 건너뛰어야 할 때
   */
  refreshOfficialSeasons(fresh = false): Promise<{ list: OfficialSeasonCache | null; error: string | null }> {
    const run = this.officialRefresh.then(() => this.fetchOfficialSeasons(fresh))
    this.officialRefresh = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private async fetchOfficialSeasons(fresh: boolean): Promise<{ list: OfficialSeasonCache | null; error: string | null }> {
    if (!this.opts.seasonsUrl) return { list: await this.getOfficialSeasons(), error: null }
    try {
      const url = new URL(this.opts.seasonsUrl)
      if (fresh) url.searchParams.set('fresh', String(Date.now()))
      const list = normalizeOfficialList(await fetchJson(url.href, { timeoutMs: 15_000, maxBytes: 512 * 1024 }))
      return await this.exclusive(async () => {
        const cur = await this.loadOfficial()
        if (cur && cur.version === list.version && cur.seasons.length === list.seasons.length) return { list: cur, error: null }
        const next: OfficialSeasonCache = { ...list, fetchedAt: new Date().toISOString() }
        await this.store.writeJson(OFFICIAL, next)
        this.official = next
        return { list: next, error: null }
      })
    } catch (e) {
      return { list: await this.getOfficialSeasons(), error: `시즌 목록을 받지 못했어요: ${(e as Error).message}` }
    }
  }

  /**
   * 공유 통계(누구나 보는 집계)를 받는다. 저장하지 않는다. 시즌 목록과 같은 서버의 /api/stats/:id
   * fresh: 직접 새로고침 (HTTP 캐시를 건너뜀)
   */
  async fetchSharedStats(seasonId: string, fresh = false): Promise<SharedStats> {
    assertText(seasonId, 64, '시즌')
    if (!this.opts.seasonsUrl) throw new Error('공유 통계를 받을 서버가 없어요.')
    const url = new URL(`stats/${encodeURIComponent(seasonId)}`, new URL('./', this.opts.seasonsUrl))
    if (fresh) url.searchParams.set('fresh', String(Date.now()))
    return normalizeSharedStats(await fetchJson(url.href, { timeoutMs: 15_000, maxBytes: 1024 * 1024 }))
  }

  /**
   * 학생 스킬 (SchaleDB Id별). 받아 둔 파일이 없거나 명부를 그 뒤에 다시 동기화했으면(새 학생) 다시 받는다.
   * 찾는 학생이 없을 때는 받은 지 한 시간이 지났을 때만 다시 받는다. 받지 못하면 받아 둔 것과 이유를 돌려준다
   */
  async getStudentSkills(ids: number[]): Promise<{ skills: Record<string, StudentSkills>; error: string | null }> {
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => Number.isInteger(id) && id > 0 && id < 1e7)) throw new Error('잘못된 학생이에요.')
    const pick = (c: SkillsCache | null) =>
      Object.fromEntries(ids.flatMap((id) => (c?.students[String(id)] ? [[String(id), c.students[String(id)]]] : [])))
    const cached = await this.exclusive(async () => {
      const v = await this.store.readJson<unknown>(SKILLS, null)
      return isSkillsCache(v) ? v : null
    })
    const syncedAt = (await this.getRoster()).syncedAt
    const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity
    const stale =
      !cached || (syncedAt !== null && cached.fetchedAt < syncedAt) || (ids.some((id) => !cached.students[String(id)]) && age > 3_600_000)
    if (!stale) return { skills: pick(cached), error: null }
    try {
      this.skillsFetch ??= this.fetchSkills().finally(() => {
        this.skillsFetch = null
      })
      return { skills: pick(await this.skillsFetch), error: null }
    } catch (e) {
      return { skills: pick(cached), error: `스킬 정보를 받지 못했어요: ${(e as Error).message}` }
    }
  }

  /** 미러(작은 파일) → SchaleDB(학생 목록 + 용어 사전) 순서로 받아 저장한다 */
  private async fetchSkills(): Promise<SkillsCache> {
    const errors: string[] = []
    for (const src of SKILL_DATA_SOURCES) {
      try {
        let students: Record<string, StudentSkills>
        if (src.kind === 'mirror') {
          const v = (await fetchJson(src.url, { timeoutMs: this.opts.listTimeoutMs, maxBytes: 8 * 1024 * 1024 })) as { schema?: unknown; terms?: unknown; students?: unknown }
          if (v?.schema !== 1) throw new Error('형식이 달라요')
          students = buildSkills(v.students, toTerms(v.terms))
          if (!hasSkillIcons(students)) throw new Error('아이콘 정보가 없는 옛 형식이에요')
        } else {
          const [raw, loc] = await Promise.all([
            fetchJson(src.url, { timeoutMs: this.opts.listTimeoutMs, maxBytes: 32 * 1024 * 1024 }),
            fetchJson(src.terms!, { timeoutMs: this.opts.listTimeoutMs, maxBytes: 4 * 1024 * 1024 }),
          ])
          students = buildSkills(raw, toTerms((loc as { BuffName?: unknown } | null)?.BuffName))
        }
        const cache: SkillsCache = { schema: 2, fetchedAt: new Date().toISOString(), source: src.kind, students }
        await this.exclusive(() => this.store.writeJson(SKILLS, cache))
        return cache
      } catch (e) {
        errors.push(`${new URL(src.url).hostname}: ${(e as Error).message}`)
      }
    }
    throw new Error(errors.join(' / '))
  }

  /**
   * 스킬 아이콘: 받아 둔 것은 그대로 쓰고, 없는 것만 SchaleDB에서 받는다. 화면에 보여 줄 수 있는 이름만 돌려준다.
   * 받지 못한 아이콘은 화면이 대신 스킬 종류 글자를 보여 주므로 오류로 보지 않는다
   */
  async ensureSkillIcons(names: string[]): Promise<string[]> {
    if (!Array.isArray(names) || names.length > 12 || !names.every(isSkillIconName)) throw new Error('잘못된 스킬 아이콘이에요.')
    const skip = new Set<string>()
    const ok = await Promise.all(
      [...new Set(names)].map(async (name) => {
        if (await this.store.fileExists(skillIconPath(name))) return name
        let job = this.skillIconFetches.get(name)
        if (!job) {
          job = fetchBytesFirst(skillIconUrls(name), { timeoutMs: this.opts.iconTimeoutMs, maxBytes: this.opts.iconMaxBytes }, { skip, accept: isWebp })
            .then(async (bytes) => {
              await this.store.writeFile(skillIconPath(name), bytes)
              return true
            })
            .catch(() => false)
            .finally(() => this.skillIconFetches.delete(name))
          this.skillIconFetches.set(name, job)
        }
        return (await job) ? name : null
      }),
    )
    return ok.filter((n): n is string => n !== null)
  }

  /**
   * 학생 프로필·대사 (SchaleDB Id별, src/shared/bond.ts). 스킬과 같은 규칙으로 다시 받는다: 받아 둔 파일이 없거나 명부를 그 뒤에
   * 다시 동기화했거나, 찾는 학생이 없고 받은 지 한 시간이 지났을 때. 받지 못하면 받아 둔 것과 이유를 돌려준다
   */
  async getStudentBond(ids: number[]): Promise<{ bonds: Record<string, StudentBond>; error: string | null }> {
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => Number.isInteger(id) && id > 0 && id < 1e7)) throw new Error('잘못된 학생이에요.')
    const pick = (c: BondCache | null) => Object.fromEntries(ids.flatMap((id) => (c?.students[String(id)] ? [[String(id), c.students[String(id)]]] : [])))
    const cached = await this.exclusive(async () => normalizeBondCache(await this.store.readJson<unknown>(BOND, null)))
    const syncedAt = (await this.getRoster()).syncedAt
    const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity
    const stale =
      !cached || (syncedAt !== null && cached.fetchedAt < syncedAt) || (ids.some((id) => !cached.students[String(id)]) && age > 3_600_000)
    if (!stale) return { bonds: pick(cached), error: null }
    try {
      this.bondFetch ??= this.fetchBond().finally(() => {
        this.bondFetch = null
      })
      return { bonds: pick(await this.bondFetch), error: null }
    } catch (e) {
      return { bonds: pick(cached), error: `학생 프로필을 받지 못했어요: ${(e as Error).message}` }
    }
  }

  /**
   * 모든 학생의 생일 (SchaleDB Id → [월, 일]). 당번을 고를 때 오늘 생일인 학생을 먼저 고르려고.
   * 받아 둔 것이 없거나 명부를 그 뒤에 다시 동기화했으면 받는다. 받지 못하면 받아 둔 것(없으면 빈 목록)
   */
  async getStudentBirthdays(): Promise<Record<string, [number, number]>> {
    const cached = await this.exclusive(async () => normalizeBondCache(await this.store.readJson<unknown>(BOND, null)))
    const syncedAt = (await this.getRoster()).syncedAt
    let cache = cached
    if (!cached || (syncedAt !== null && cached.fetchedAt < syncedAt)) {
      try {
        this.bondFetch ??= this.fetchBond().finally(() => {
          this.bondFetch = null
        })
        cache = await this.bondFetch
      } catch {
        // 받아 둔 것으로
      }
    }
    return Object.fromEntries(Object.entries(cache?.students ?? {}).flatMap(([id, s]) => (s.profile.birthMonthDay ? [[id, s.profile.birthMonthDay]] : [])))
  }

  /** 미러(bond.json) → SchaleDB(학생 목록 + 대사 + 용어 사전) 순서로 받아 저장한다 */
  private async fetchBond(): Promise<BondCache> {
    const errors: string[] = []
    for (const src of BOND_DATA_SOURCES) {
      try {
        let students: Record<string, StudentBond>
        if (src.kind === 'mirror') {
          students = buildBondFromMirror(await fetchJson(src.url, { timeoutMs: this.opts.listTimeoutMs, maxBytes: 8 * 1024 * 1024 }))
        } else {
          const limits = { timeoutMs: this.opts.listTimeoutMs, maxBytes: 32 * 1024 * 1024 }
          const [raw, voice, terms] = await Promise.all([fetchJson(src.url, limits), fetchJson(src.voice, limits), fetchJson(src.terms, { ...limits, maxBytes: 4 * 1024 * 1024 })])
          students = buildBondFromSchale(raw, voice, terms)
        }
        if (Object.keys(students).length < 100) throw new Error('학생이 너무 적어요')
        const cache: BondCache = { schema: 1, fetchedAt: new Date().toISOString(), source: src.kind, students }
        await this.exclusive(() => this.store.writeJson(BOND, cache))
        return cache
      } catch (e) {
        errors.push(`${new URL(src.url).hostname}: ${(e as Error).message}`)
      }
    }
    throw new Error(errors.join(' / '))
  }

  /**
   * 학생 전신 일러스트: 받아 둔 것은 그대로 쓰고 없는 것만 받는다 (네 장씩). 화면에 보여 줄 수 있는 Id만 돌려준다.
   * 받지 못한 그림은 화면이 그 학생을 아이콘으로 대신하므로 오류로 보지 않는다
   */
  async ensurePortraits(ids: number[]): Promise<number[]> {
    if (!Array.isArray(ids) || ids.length > 400 || !ids.every((id) => Number.isInteger(id) && id > 0 && id < 1e7)) throw new Error('잘못된 학생이에요.')
    const skip = new Set<string>()
    const todo = [...new Set(ids)]
    const ok = new Set<number>()
    const one = async (id: number) => {
      if (await this.store.fileExists(portraitPath(id))) return true
      let job = this.portraitFetches.get(id)
      if (!job) {
        job = fetchBytesFirst(portraitUrls(id), { timeoutMs: this.opts.iconTimeoutMs, maxBytes: PORTRAIT_MAX_BYTES }, { skip, accept: isWebp })
          .then(async (bytes) => {
            await this.store.writeFile(portraitPath(id), bytes)
            return true
          })
          .catch(() => false)
          .finally(() => this.portraitFetches.delete(id))
        this.portraitFetches.set(id, job)
      }
      return job
    }
    let next = 0
    const worker = async () => {
      for (let i = next++; i < todo.length; i = next++) if (await one(todo[i])) ok.add(todo[i])
    }
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker))
    return ids.filter((id) => ok.has(id))
  }

  /** 당번 설정 (이 기기에만, src/shared/duty.ts). 처음이면 기본값(열 때마다 바뀜)을 만들어 둔다 */
  getDuty(): Promise<DutyFile> {
    return this.exclusive(async () => {
      const raw = await this.store.readJson<unknown>(DUTY, null)
      const duty = normalizeDuty(raw)
      if (raw === null) await this.store.writeJson(DUTY, duty)
      return duty
    })
  }

  /** 당번 설정 바꾸기 (지난번 당번은 고르는 방식·범위를 바꿔도 남긴다: 다음에 열 때 같은 학생을 피하려고) */
  saveDuty(patch: DutyPatch): Promise<DutyFile> {
    return this.exclusive(async () => {
      const cur = normalizeDuty(await this.store.readJson<unknown>(DUTY, null))
      const p = (typeof patch === 'object' && patch !== null ? patch : {}) as DutyPatch
      const next = normalizeDuty({
        ...cur,
        ...(p.mode !== undefined ? { mode: p.mode } : {}),
        ...(p.pool !== undefined ? { pool: p.pool } : {}),
        ...(p.key !== undefined ? { key: p.key } : {}),
        last: p.last !== undefined ? p.last : cur.last,
      })
      if (p.mode !== undefined && next.mode !== p.mode) throw new Error('잘못된 당번 설정이에요.')
      if (p.pool !== undefined && next.pool !== p.pool) throw new Error('잘못된 당번 설정이에요.')
      if (p.key !== undefined && p.key !== null && next.key !== p.key) throw new Error('잘못된 학생이에요.')
      if (p.last && (next.last?.key !== p.last.key || next.last.date !== p.last.date)) throw new Error('잘못된 당번 설정이에요.')
      await this.store.writeJson(DUTY, next)
      return next
    })
  }

  /** 공식 시즌을 받지 못했을 때 쓸 임시 시즌 (예전 방식 시즌, 나중에 공식 시즌으로 옮긴다) */
  ensureScratchSeason(): Promise<Season> {
    return this.exclusive(async () => {
      const d = await this.draft()
      const found = d.seasons.find((s) => s.name === SCRATCH_SEASON_NAME)
      if (found) return found
      const season = { id: crypto.randomUUID(), name: SCRATCH_SEASON_NAME, createdAt: new Date().toISOString() }
      d.seasons.push(season)
      await this.commitData(d)
      return season
    })
  }

  /**
   * 예전 시즌의 기록을 모두 공식 시즌으로 옮긴다 (전투 ID·이미지·기준 이미지는 그대로). 옮긴 수를 돌려준다.
   * 예전 시즌 자체는 지우지 않는다: 다른 기기가 아직 옛 상태일 때 시즌 삭제가 옮긴 기록을 지우지 않게
   */
  moveSeasonBattles(fromSeasonId: string, toSeasonId: string): Promise<number> {
    return this.exclusive(async () => {
      const d = await this.draft()
      if (!d.seasons.some((s) => s.id === fromSeasonId)) throw new Error('옮길 시즌을 찾지 못했어요.')
      if (!(await this.officialIds()).has(toSeasonId)) throw new Error('공식 시즌을 찾지 못했어요. 시즌 목록을 새로 받아 주세요.')
      let moved = 0
      for (const b of d.battles) {
        if (b.seasonId !== fromSeasonId) continue
        b.seasonId = toSeasonId
        moved++
      }
      if (moved) await this.commitData(d)
      return moved
    })
  }

  /** 전투를 넣을 수 있는 시즌인지: 예전 시즌이거나 공식 시즌 */
  private async seasonExists(d: DataFile, id: string): Promise<boolean> {
    return d.seasons.some((s) => s.id === id) || (await this.officialIds()).has(id)
  }

  getData(): Promise<{ seasons: Season[]; battles: BattleRecord[] }> {
    return this.exclusive(async () => {
      const d = await this.loadData()
      return { seasons: d.seasons, battles: d.battles }
    })
  }

  // ── 시즌 ─────────────────────────────────────────────
  createSeason(name: string): Promise<Season> {
    return this.exclusive(async () => {
      assertText(name, 40, '시즌 이름')
      const d = await this.draft()
      const season = { id: crypto.randomUUID(), name: name.trim() || `시즌 ${d.seasons.length + 1}`, createdAt: new Date().toISOString() }
      d.seasons.push(season)
      await this.commitData(d)
      return season
    })
  }

  renameSeason(id: string, name: string): Promise<void> {
    return this.exclusive(async () => {
      assertText(name, 40, '시즌 이름')
      const d = await this.draft()
      const s = d.seasons.find((x) => x.id === id)
      if (!s) throw new Error('시즌을 찾지 못했어요.')
      const trimmed = name.trim()
      if (!trimmed) throw new Error('시즌 이름을 입력해 주세요.')
      s.name = trimmed
      await this.commitData(d)
    })
  }

  /** 예전 시즌과 그 시즌의 기록을 함께 지운다 (공식 시즌은 관리자만 다룬다) */
  deleteSeason(id: string): Promise<void> {
    return this.exclusive(async () => {
      const d = await this.draft()
      if (!d.seasons.some((s) => s.id === id)) throw new Error('시즌을 찾지 못했어요.')
      const removed = d.battles.filter((b) => b.seasonId === id)
      d.seasons = d.seasons.filter((s) => s.id !== id)
      d.battles = d.battles.filter((b) => b.seasonId !== id)
      await this.commitData(d)
      await this.pruneRefs()
      await this.pruneOpponentRefs(d.battles, new Set([id]))
      for (const b of removed) if (b.image) await this.removeQuietly(b.image)
    })
  }

  // ── 내 부대 (매치업 찾기 프리셋) ─────────────────────────
  private async loadSquads(): Promise<SquadsFile> {
    if (this.squads === undefined) {
      const raw = await this.store.readJson<unknown>(SQUADS, null)
      try {
        this.squads = raw === null ? emptySquads() : normalizeSquads(raw)
      } catch (e) {
        throw new Error(`내 부대 파일을 읽지 못했어요. 백업에서 복원하거나 파일을 지워 주세요. (${(e as Error).message})`)
      }
    }
    return this.squads
  }

  private async commitSquads(next: SquadsFile): Promise<SquadsFile> {
    const clean = normalizeSquads(next)
    await this.store.writeJson(SQUADS, clean)
    this.squads = clean
    return clean
  }

  getSquads(): Promise<SquadsFile> {
    return this.exclusive(() => this.loadSquads())
  }

  /**
   * 부대 만들기(id 없음)·고치기. 새로 만드는 것만 SQUAD_LIMITS.create개까지 (동기화로 합쳐져 넘은 것은 그대로 둔다).
   * 같은 이름은 둘 수 없다 (불러오기 칩에서 헷갈리지 않게)
   */
  saveSquad(input: { id?: string; name: string; role: Role; slots: Array<string | null> }): Promise<{ file: SquadsFile; id: string }> {
    return this.exclusive(async () => {
      if (!input || typeof input.name !== 'string') throw new Error('잘못된 부대예요.')
      const f = await this.loadSquads()
      const cur = input.id ? f.squads.find((s) => s.id === input.id) : undefined
      if (input.id && !cur) throw new Error('부대를 찾지 못했어요.')
      if (!cur && f.squads.length >= SQUAD_LIMITS.create) throw new Error(`내 부대는 ${SQUAD_LIMITS.create}개까지 만들 수 있어요. 쓰지 않는 부대를 지워 주세요.`)
      const name = input.name.trim()
      if (!name) throw new Error('부대 이름을 적어 주세요.')
      if (name.length > SQUAD_LIMITS.name) throw new Error(`부대 이름은 ${SQUAD_LIMITS.name}자까지예요.`)
      const same = f.squads.find((s) => s.id !== cur?.id && s.name.toLowerCase() === name.toLowerCase())
      if (same) throw new Error(`"${same.name}" 부대가 이미 있어요. 다른 이름을 붙여 주세요.`)
      const id = cur?.id ?? crypto.randomUUID()
      // 형식 검사는 normalizeSquad가 한다 (6칸, 학생 키, 빈 부대·같은 학생 둘 금지)
      const next = normalizeSquad({ id, name, role: input.role, slots: input.slots, updatedAt: new Date().toISOString() })
      const file = await this.commitSquads({ ...f, squads: cur ? f.squads.map((s) => (s.id === id ? next : s)) : [...f.squads, next] })
      return { file, id }
    })
  }

  deleteSquad(id: string): Promise<SquadsFile> {
    return this.exclusive(async () => {
      const f = await this.loadSquads()
      if (!f.squads.some((s) => s.id === id)) return f
      return this.commitSquads({ ...f, squads: f.squads.filter((s) => s.id !== id) })
    })
  }

  // ── 인연 기록 (전투 밖 출처: 당번 근무·말 걸기·선물·생일 축하) ─────────────
  private async loadBondLog(): Promise<BondLog> {
    if (this.bondLog === undefined) {
      const raw = await this.store.readJson<unknown>(BOND_LOG, null)
      try {
        this.bondLog = raw === null ? emptyBondLog() : normalizeBondLog(raw)
      } catch (e) {
        throw new Error(`인연 기록 파일을 읽지 못했어요. 백업에서 복원하거나 파일을 지워 주세요. (${(e as Error).message})`)
      }
    }
    return this.bondLog
  }

  private async commitBondLog(next: BondLog): Promise<BondLog> {
    const clean = normalizeBondLog(next)
    await this.store.writeJson(BOND_LOG, clean)
    this.bondLog = clean
    return clean
  }

  getBondLog(): Promise<BondLog> {
    return this.exclusive(() => this.loadBondLog())
  }

  /**
   * 인연을 더한다 (당번 근무·말 걸기·생일 축하는 학생마다 하루 한 번, 선물은 줄 수 있는 만큼).
   * 더하기 전후의 인연 랭크를 한 번에 비교해 오른 랭크를 돌려준다 (화면이 그 자리에서 인연 랭크 업 카드를 띄운다)
   */
  grantBond(g: BondGrant): Promise<BondGrantResult> {
    return this.exclusive(async () => {
      if (!g || !['duty', 'talk', 'birthday', 'gift'].includes(g.type) || typeof g.key !== 'string' || typeof g.date !== 'string') throw new Error('잘못된 요청이에요.')
      const log = await this.loadBondLog()
      const roster = await this.loadRoster()
      const student = roster.students.find((s) => s.key === g.key)
      if (!student) throw new Error('학생 명부에 없는 학생이에요.')
      const battles = (await this.loadData()).battles
      // 같은 선물을 다시 보냈으면(응답을 못 받고 다시 누름) 이미 준 것으로 끝낸다 (선물 수 검사보다 먼저)
      if (g.type === 'gift' && log.gifts.some((x) => x.id === g.id)) return { log, rankUp: null }
      if (g.type === 'gift') {
        const available = giftState(log, winsOf(battles), g.date).available
        if (!Number.isInteger(g.count) || g.count < 1) throw new Error('선물 수가 잘못됐어요.')
        if (g.count > available) throw new Error(available ? `지금 줄 수 있는 선물은 ${available}개예요.` : '지금 줄 수 있는 선물이 없어요. 전투에서 이기거나 내일 무료 선물을 받아 주세요.')
      }
      if (g.type === 'birthday') {
        const bd = normalizeBondCache(await this.store.readJson<unknown>(BOND, null))
        const [, m, d] = g.date.split('-').map(Number)
        const today = student.ids.some((id) => {
          const md = bd?.students[String(id)]?.profile.birthMonthDay
          return !!md && md[0] === m && md[1] === d
        })
        if (!today) throw new Error('오늘은 이 학생의 생일이 아니에요.')
      }
      const next = applyGrant(log, g)
      if (!next) return { log, rankUp: null }
      const from = bondRankOf(bondTallies(battles, bondExtras(log)), g.key)
      const saved = await this.commitBondLog(next)
      const to = bondRankOf(bondTallies(battles, bondExtras(saved)), g.key)
      return { log: saved, rankUp: to > from ? { key: g.key, from, to } : null }
    })
  }

  // ── 상대 기록 (이 기기에만) ───────────────────────────────
  private async loadOpponents(): Promise<OpponentsFile> {
    if (this.opponents === undefined) {
      const raw = await this.store.readJson<unknown>(OPPONENTS, null)
      try {
        this.opponents = raw === null ? emptyOpponents() : normalizeOpponents(raw)
      } catch (e) {
        throw new Error(`상대 기록 파일을 읽지 못했어요. 백업에서 복원하거나 파일을 지워 주세요. (${(e as Error).message})`)
      }
      // 옛 판 파일은 읽자마자 지금 판으로 다시 쓴다 (백업은 파일을 그대로 담으므로, 옛 앱이 복원하며 새 필드를 버리지 않게)
      if (raw !== null && (raw as { schema?: unknown }).schema !== OPPONENTS_SCHEMA) await this.store.writeJson(OPPONENTS, this.opponents)
    }
    return this.opponents
  }

  /** 저장: 없어진 전투·상대를 가리키는 연결과, 없어진 전투의 "익명이라 뺌"은 버린다 */
  private async commitOpponents(next: OpponentsFile): Promise<OpponentsFile> {
    const battleIds = new Set((await this.loadData()).battles.map((b) => b.id))
    const opponentIds = new Set(next.opponents.map((o) => o.id))
    const links = Object.fromEntries(Object.entries(next.links).filter(([b, o]) => battleIds.has(b) && opponentIds.has(o)))
    const excluded = next.excluded.filter((b) => battleIds.has(b) && !links[b])
    const clean = normalizeOpponents({ schema: OPPONENTS_SCHEMA, opponents: next.opponents, links, excluded })
    await this.store.writeJson(OPPONENTS, clean)
    this.opponents = clean
    return clean
  }

  /**
   * 전투·시즌을 지운 뒤(이 기기에서든 동기화로든) 상대 기록을 정리한다: 없어진 전투를 가리키는 연결·뺌과, 지운 시즌의 상대.
   * 상대 기록을 못 읽으면 건너뛴다 (삭제·동기화는 이미 끝났고, 방덱 분석 화면에서 오류를 보여 준다)
   */
  private async pruneOpponentRefs(battles: BattleRecord[], removedSeasons: Set<string> = new Set()): Promise<void> {
    let o: OpponentsFile
    try {
      o = await this.loadOpponents()
    } catch {
      return
    }
    const ids = new Set(battles.map((b) => b.id))
    const staleRefs = o.excluded.some((id) => !ids.has(id)) || Object.keys(o.links).some((id) => !ids.has(id))
    const staleOpponents = o.opponents.some((x) => removedSeasons.has(x.seasonId))
    if (staleRefs || staleOpponents) await this.commitOpponents({ ...o, opponents: o.opponents.filter((x) => !removedSeasons.has(x.seasonId)) })
  }

  getOpponents(): Promise<OpponentsFile> {
    return this.exclusive(() => this.loadOpponents())
  }

  /** 상대 만들기·고치기 (id가 없으면 새로). 같은 시즌에 같은 이름은 둘 수 없다 */
  saveOpponent(input: { id?: string; seasonId: string; name: string; note?: string }): Promise<{ file: OpponentsFile; id: string }> {
    return this.exclusive(async () => {
      if (!input || typeof input.seasonId !== 'string') throw new Error('잘못된 상대예요.')
      assertText(input.name, OPPONENT_LIMITS.name, '상대 이름')
      assertText(input.note ?? '', OPPONENT_LIMITS.note, '메모')
      const name = input.name.trim()
      if (!name) throw new Error('상대 이름을 적어 주세요.')
      const o = await this.loadOpponents()
      const cur = input.id ? o.opponents.find((x) => x.id === input.id) : undefined
      if (input.id && !cur) throw new Error('상대를 찾지 못했어요.')
      // 이 규칙 전에 만든 "익명" 상대는 메모만 고칠 수 있게 (이름을 바꾸는 것은 된다)
      if (isAnonymousName(name) && name !== cur?.name) throw new Error(ANONYMOUS_NAME_MESSAGE)
      const seasonId = cur?.seasonId ?? input.seasonId
      if (!cur && !(await this.seasonExists(await this.loadData(), seasonId))) throw new Error('시즌을 찾지 못했어요.')
      const same = o.opponents.find((x) => x.seasonId === seasonId && x.id !== cur?.id && x.name.toLowerCase() === name.toLowerCase())
      if (same) throw new Error(`이 시즌에 "${same.name}" 상대가 이미 있어요. 같은 상대라면 합치기를 써 주세요.`)
      const id = cur?.id ?? crypto.randomUUID()
      const next: Opponent = { id, seasonId, name, note: input.note ?? cur?.note ?? '', createdAt: cur?.createdAt ?? new Date().toISOString() }
      const file = await this.commitOpponents({ ...o, opponents: cur ? o.opponents.map((x) => (x.id === id ? next : x)) : [...o.opponents, next] })
      return { file, id }
    })
  }

  /** 상대 지우기: 그 상대와의 연결도 함께 (전투 기록은 그대로) */
  deleteOpponent(id: string): Promise<OpponentsFile> {
    return this.exclusive(async () => {
      const o = await this.loadOpponents()
      if (!o.opponents.some((x) => x.id === id)) throw new Error('상대를 찾지 못했어요.')
      return this.commitOpponents({
        ...o,
        opponents: o.opponents.filter((x) => x.id !== id),
        links: Object.fromEntries(Object.entries(o.links).filter(([, v]) => v !== id)),
      })
    })
  }

  /** 같은 사람으로 확인한 두 상대를 합친다: from의 연결을 into로 옮기고 from은 지운다 */
  mergeOpponents(fromId: string, intoId: string): Promise<OpponentsFile> {
    return this.exclusive(async () => {
      const o = await this.loadOpponents()
      const from = o.opponents.find((x) => x.id === fromId)
      const into = o.opponents.find((x) => x.id === intoId)
      if (!from || !into || from.id === into.id) throw new Error('합칠 상대를 찾지 못했어요.')
      if (from.seasonId !== into.seasonId) throw new Error('같은 시즌의 상대끼리만 합칠 수 있어요.')
      if (isAnonymousName(into.name)) throw new Error(ANONYMOUS_LINK_MESSAGE)
      const note = [into.note, from.note].filter(Boolean).join(' / ').slice(0, OPPONENT_LIMITS.note)
      return this.commitOpponents({
        ...o,
        opponents: o.opponents.filter((x) => x.id !== fromId).map((x) => (x.id === intoId ? { ...x, note } : x)),
        links: Object.fromEntries(Object.entries(o.links).map(([b, v]) => [b, v === fromId ? intoId : v])),
      })
    })
  }

  /**
   * 내가 공격한 전투를 상대에 연결한다. EXCLUDED면 익명이라 상대 분석에서 빼고, null이면 연결과 뺌을 모두 푼다.
   * 상대에 연결할 때는 전투와 상대가 같은 시즌이어야 한다
   */
  linkBattle(battleId: string, target: OpponentTarget): Promise<OpponentsFile> {
    return this.linkBattles([battleId], target)
  }

  /**
   * 여러 전투를 한 번에 연결·뺌·해제: 모두 검사한 뒤 한 번만 저장한다 (하나라도 안 되면 아무것도 바꾸지 않는다).
   * 내가 공격한 판(상대의 방덱)과 상대가 나를 공격한 판(상대의 공덱) 모두 연결할 수 있다
   */
  linkBattles(battleIds: string[], target: OpponentTarget): Promise<OpponentsFile> {
    return this.exclusive(async () => {
      if (!Array.isArray(battleIds) || !battleIds.length || battleIds.length > OPPONENT_LIMITS.links) throw new Error('연결할 전투가 없어요.')
      if (target !== null && typeof target !== 'string') throw new Error('상대를 찾지 못했어요.')
      const all = new Map((await this.loadData()).battles.map((b) => [b.id, b]))
      const o = await this.loadOpponents()
      const opponent = target === null || target === EXCLUDED ? null : o.opponents.find((x) => x.id === target)
      if (target !== null && target !== EXCLUDED && !opponent) throw new Error('상대를 찾지 못했어요.')
      // 이 규칙 전에 만든 "익명" 상대에는 더 연결하지 않는다 (여러 사람이 더 섞이지 않게)
      if (opponent && isAnonymousName(opponent.name)) throw new Error(ANONYMOUS_LINK_MESSAGE)
      const links = { ...o.links }
      const excluded = new Set(o.excluded)
      for (const id of new Set(battleIds)) {
        const battle = all.get(id)
        if (!battle) throw new Error('전투 기록을 찾지 못했어요.')
        delete links[id]
        excluded.delete(id)
        if (target === null) continue
        if (!opponent) {
          excluded.add(id)
          continue
        }
        if (opponent.seasonId !== battle.seasonId) throw new Error('전투와 같은 시즌의 상대만 연결할 수 있어요.')
        links[id] = opponent.id
      }
      return this.commitOpponents({ ...o, links, excluded: [...excluded] })
    })
  }

  /**
   * 전투마다 다른 대상으로 한 번에 바꾼다 (상대 정리의 자동 분류와 그 되돌리기). 바꾸기 직전의 값이 expect와 다른 전투와
   * 그사이 지워진 전투는 건너뛴다. 나머지는 모두 검사한 뒤 한 번만 저장한다 (하나라도 안 되면 아무것도 바꾸지 않는다).
   * 실제로 바꾼 전투만 applied로 돌려준다 (되돌리기는 그것만 되돌린다)
   */
  applyLinks(changes: LinkChange[]): Promise<{ file: OpponentsFile; applied: string[]; skipped: number }> {
    return this.exclusive(async () => {
      if (!Array.isArray(changes) || !changes.length || changes.length > OPPONENT_LIMITS.links) throw new Error('바꿀 전투가 없어요.')
      const all = new Map((await this.loadData()).battles.map((b) => [b.id, b]))
      const o = await this.loadOpponents()
      const byId = new Map(o.opponents.map((x) => [x.id, x]))
      const links = { ...o.links }
      const excluded = new Set(o.excluded)
      const seen = new Set<string>()
      const applied: string[] = []
      let skipped = 0
      for (const c of changes) {
        if (!c || typeof c.battleId !== 'string' || seen.has(c.battleId)) throw new Error('바꿀 전투 목록이 잘못됐어요.')
        seen.add(c.battleId)
        for (const t of [c.target, c.expect]) if (t !== null && typeof t !== 'string') throw new Error('상대를 찾지 못했어요.')
        const battle = all.get(c.battleId)
        if (!battle || targetOf(o, c.battleId) !== c.expect) {
          skipped++
          continue
        }
        delete links[c.battleId]
        excluded.delete(c.battleId)
        applied.push(c.battleId)
        if (c.target === null) continue
        if (c.target === EXCLUDED) {
          excluded.add(c.battleId)
          continue
        }
        const opponent = byId.get(c.target)
        if (!opponent) throw new Error('상대를 찾지 못했어요.')
        if (isAnonymousName(opponent.name)) throw new Error(ANONYMOUS_LINK_MESSAGE)
        if (opponent.seasonId !== battle.seasonId) throw new Error('전투와 같은 시즌의 상대만 연결할 수 있어요.')
        links[c.battleId] = opponent.id
      }
      const file = applied.length ? await this.commitOpponents({ ...o, links, excluded: [...excluded] }) : o
      return { file, applied, skipped }
    })
  }

  // ── 상대 기록 금고 (웹 동기화, src/core/vault/engine.ts가 부른다. docs/opponent-vault.md) ──
  /** 금고 동기화용: 지금 상대 기록과 이 기기에 있는 전투 ID */
  vaultSnapshot(): Promise<{ file: OpponentsFile; battleIds: string[] }> {
    return this.exclusive(async () => ({ file: structuredClone(await this.loadOpponents()), battleIds: (await this.loadData()).battles.map((b) => b.id) }))
  }

  /**
   * 금고에서 받은 변경을 한 번에 적용한다 (상대 먼저, 그다음 연결). 계획한 뒤 이 기기에서 바뀐 항목은 건너뛴다(skipped).
   * 연결 없음(null)은 항목이 없는 것과 같게 본다. 아직 이 기기에 없는 전투·상대를 가리키는 연결은 적용하지 않고 parked로 돌려준다.
   * reset이면 상대 기록을 비우고 받은 것으로 채운다
   */
  applyVaultPatch(items: VaultPatchItem[], opts: { reset?: boolean } = {}): Promise<{ skipped: string[]; parked: string[] }> {
    return this.exclusive(async () => {
      const reset = opts.reset === true
      const cur = reset ? emptyOpponents() : await this.loadOpponents()
      const battles = new Set((await this.loadData()).battles.map((b) => b.id))
      const opponents = new Map(cur.opponents.map((o) => [o.id, o]))
      const links = { ...cur.links }
      const excluded = new Set(cur.excluded)
      const linkOf = (b: string): string | null => links[b] ?? (excluded.has(b) ? EXCLUDED : null)
      const hashNow = (key: string): string | null => {
        const id = key.slice(2)
        if (key.startsWith('o:')) {
          const o = opponents.get(id)
          return o ? hashItem(opponentItem(o)) : null
        }
        const to = linkOf(id)
        return to === null ? null : hashItem({ t: 'l', b: id, to })
      }
      const skipped: string[] = []
      const parked: string[] = []
      let changed = reset
      const ordered = [...items].sort((a, b) => Number(isLinkKey(a.key)) - Number(isLinkKey(b.key)))
      for (const it of ordered) {
        const id = it.key.slice(2)
        const link = isLinkKey(it.key)
        // 연결 없음의 해시는 항목이 없는 것(null)과 같다
        const expect = link && it.expect === hashItem({ t: 'l', b: id, to: null }) ? null : it.expect
        if (!reset && hashNow(it.key) !== expect) {
          skipped.push(it.key)
          continue
        }
        if (!link) {
          if (it.op === 'delete') {
            opponents.delete(id)
            for (const [b, v] of Object.entries(links)) if (v === id) delete links[b]
          } else {
            const d = it.data as VaultOpponent
            opponents.set(id, { id, seasonId: d.seasonId, name: d.name, note: d.note, createdAt: d.createdAt })
          }
          changed = true
          continue
        }
        const to = it.op === 'delete' ? null : (it.data as VaultLink).to
        if (to !== null && (!battles.has(id) || (to !== EXCLUDED && !opponents.has(to)))) {
          parked.push(it.key)
          continue
        }
        delete links[id]
        excluded.delete(id)
        if (to === EXCLUDED) excluded.add(id)
        else if (to) links[id] = to
        changed = true
      }
      if (changed) await this.commitOpponents({ schema: OPPONENTS_SCHEMA, opponents: [...opponents.values()], links, excluded: [...excluded] })
      return { skipped, parked }
    })
  }

  // ── 전투 기록 ─────────────────────────────────────────
  /** 같은 파일이 이미 저장돼 있으면 그 기록 (가져오기 단계에서 미리 거른다) */
  findFileDuplicate(fileHash: string): Promise<BattleRecord | null> {
    return this.exclusive(async () => (await this.loadData()).battles.find((b) => b.fileHash === fileHash) ?? null)
  }

  /**
   * 저장. 같은 파일은 항상 막고, 같은 내용(역할·승패·학생·딜량)은 force가 아니면 막고 기존 기록을 알려 준다.
   * 중복 검사부터 저장까지 한 덩어리로 처리해서 동시에 두 번 저장돼도 한 건만 들어간다.
   */
  saveBattle(input: NewBattle, imageJpeg: Uint8Array | null, force = false): Promise<SaveResult> {
    return this.exclusive(async () => {
      assertNewBattle(input)
      if (imageJpeg !== null) assertBytes(imageJpeg, MAX_JPEG_BYTES, '리포트 이미지')
      const d = await this.draft()
      if (!(await this.seasonExists(d, input.seasonId))) throw new Error('시즌을 찾지 못했어요. 시즌 목록을 새로 받아 주세요.')
      const sameFile = d.battles.find((b) => b.fileHash === input.fileHash)
      if (sameFile) return { record: null, duplicate: 'file', existing: sameFile }
      const key = contentKey(input)
      if (!force && hasFullDamage(input)) {
        const sameContent = d.battles.find((b) => b.contentKey === key)
        if (sameContent) return { record: null, duplicate: 'content', existing: sameContent }
      }
      const id = crypto.randomUUID()
      let image: string | null = null
      if (imageJpeg) {
        image = `battles/${id}.jpg`
        await this.store.writeFile(image, imageJpeg)
      }
      const record: BattleRecord = {
        seasonId: input.seasonId,
        fileHash: input.fileHash,
        panelHash: input.panelHash,
        left: input.left,
        right: input.right,
        id,
        createdAt: new Date().toISOString(),
        ...(input.playedAt ? { playedAt: input.playedAt, ...(input.playedAtSource ? { playedAtSource: input.playedAtSource } : {}) } : {}),
        contentKey: key,
        image,
      }
      d.battles.push(record)
      await this.commitData(d)
      await this.ownStudents(sideKeys(record.left))
      return { record, duplicate: null, existing: null }
    })
  }

  /**
   * 원본 이미지가 없는 기록(다른 기기에서 동기화로 받은 기록 등)에 같은 전투의 리포트 이미지를 붙인다.
   * 같은 파일(fileHash)이거나 같은 내용(contentKey)인 기록에만 붙이고, 이미 이미지가 있으면 바꾸지 않는다.
   * 이미지는 기기마다 따로라 서버로 보내지 않는다 (동기화하는 내용은 바뀌지 않는다)
   */
  attachBattleImage(battleId: string, match: { fileHash: string; contentKey: string }, imageJpeg: Uint8Array): Promise<BattleRecord> {
    return this.exclusive(async () => {
      if (typeof battleId !== 'string' || typeof match?.fileHash !== 'string' || typeof match.contentKey !== 'string' || match.contentKey.length > 4000) {
        throw new Error('형식이 틀렸어요.')
      }
      assertBytes(imageJpeg, MAX_JPEG_BYTES, '리포트 이미지')
      const d = await this.draft()
      const i = d.battles.findIndex((b) => b.id === battleId)
      if (i < 0) throw new Error('기록을 찾지 못했어요.')
      const b = d.battles[i]
      if (b.image) return b
      if (b.fileHash !== match.fileHash && b.contentKey !== match.contentKey) throw new Error('같은 전투의 스크린샷이 아니에요.')
      const image = `battles/${b.id}.jpg`
      await this.store.writeFile(image, imageJpeg)
      d.battles[i] = { ...b, image }
      await this.commitData(d)
      return d.battles[i]
    })
  }

  updateBattle(next: BattleRecord): Promise<BattleRecord> {
    return this.exclusive(async () => {
      assertRecordEdit(next)
      const d = await this.draft()
      const i = d.battles.findIndex((b) => b.id === next.id)
      if (i < 0) throw new Error('기록을 찾지 못했어요.')
      // 시즌을 바꿀 때만 확인한다 (받아 둔 목록에 아직 없는 시즌의 기록도 내용은 고칠 수 있게)
      if (next.seasonId !== d.battles[i].seasonId && !(await this.seasonExists(d, next.seasonId))) throw new Error('시즌을 찾지 못했어요.')
      const record: BattleRecord = { ...d.battles[i], seasonId: next.seasonId, left: next.left, right: next.right }
      // 전투 시각: 보낸 값으로 (null이면 지운다, 안 보냈으면 그대로)
      if (next.playedAt !== undefined) {
        delete record.playedAtSource
        if (next.playedAt) {
          record.playedAt = next.playedAt
          if (next.playedAtSource) record.playedAtSource = next.playedAtSource
        } else delete record.playedAt
      }
      record.contentKey = contentKey(record)
      d.battles[i] = record
      await this.commitData(d)
      await this.ownStudents(sideKeys(record.left))
      // 학생을 바꾼 칸에서 나온 기준 이미지는 잘못 확인된 것이므로 철회
      await this.pruneRefs()
      return record
    })
  }

  deleteBattle(id: string): Promise<void> {
    return this.exclusive(async () => {
      const d = await this.draft()
      const b = d.battles.find((x) => x.id === id)
      if (!b) return
      d.battles = d.battles.filter((x) => x.id !== id)
      await this.commitData(d)
      // 기준 이미지 철회를 먼저: 리포트 이미지 파일이 잠겨 지우지 못해도 학습 데이터는 정리된다
      await this.pruneRefs()
      await this.pruneOpponentRefs(d.battles)
      if (b.image) await this.removeQuietly(b.image)
    })
  }

  // ── 학생 명부 ─────────────────────────────────────────
  private async loadRoster(): Promise<Roster> {
    if (!this.roster) this.roster = await this.store.readJson<Roster>(ROSTER, { syncedAt: null, students: [] })
    return this.roster
  }

  private async commitRoster(next: Roster): Promise<void> {
    await this.store.writeJson(ROSTER, next)
    this.roster = next
  }

  getRoster(): Promise<Roster> {
    return this.exclusive(async () => {
      // 시작 후 처음 읽을 때 한 번: 지난 실행에서 철회하다 실패한 기준 이미지를 정리
      if (!this.refsPruned) {
        this.refsPruned = true
        await this.pruneRefs().catch(() => undefined)
      }
      return this.loadRoster()
    })
  }

  /**
   * 학생 목록(미러 → SchaleDB 순서)과 아이콘(SchaleDB)을 받아 명부를 갱신한다. 별칭과 기준 이미지는 유지한다.
   * 한 곳이 실패하거나 데이터가 이상하면(학생 수가 너무 적음) 다음 곳으로 넘어간다.
   * 받기마다 시간·크기 상한이 있어 공급처가 멈추거나 변조돼도 다른 작업을 오래 붙잡지 않는다.
   */
  syncRoster(onProgress: (done: number, total: number) => void): Promise<Roster> {
    return this.exclusive(async () => {
      const prev = await this.loadRoster()
      const sourceErrors: string[] = []
      let students: RosterStudent[] | null = null
      let source: Roster['source']
      // 프로필 속성이 없는 옛 형식(갱신 전 미러나 오래된 CDN 캐시)은 다음 곳을 먼저 시도하고, 모두 안 될 때만 쓴다
      let outdated: { students: RosterStudent[]; source: Roster['source'] } | null = null
      for (const src of STUDENT_DATA_SOURCES) {
        try {
          const raw = await fetchJson(src.url, { timeoutMs: this.opts.listTimeoutMs, maxBytes: this.opts.listMaxBytes })
          const built = buildRoster(raw, prev.students)
          if (built.length < MIN_STUDENTS) throw new Error(`학생이 ${built.length}명뿐이에요`)
          if (!hasProfileAttributes(raw)) {
            outdated ??= { students: built, source: src.kind }
            sourceErrors.push(`${new URL(src.url).host}: 학생 속성이 없는 옛 데이터`)
            continue
          }
          students = built
          source = src.kind
          break
        } catch (e) {
          sourceErrors.push(`${new URL(src.url).host}: ${(e as Error).message}`)
        }
      }
      if (!students && outdated) ({ students, source } = outdated)
      if (!students) throw new Error(`학생 목록을 받지 못했어요. 인터넷 연결을 확인해 주세요. (${sourceErrors.join(' / ')})`)

      const missing: number[] = []
      for (const s of students) for (const id of s.ids) if (!(await this.store.fileExists(iconPath(id)))) missing.push(id)
      let done = 0
      const total = missing.length
      onProgress(done, total)
      const failures: number[] = []
      const deadline = Date.now() + this.opts.iconBudgetMs
      // 막힌 곳(접속 불가·시간 초과)은 이번 동기화 동안 건너뛴다
      const skip = new Set<string>()
      const worker = async () => {
        for (let id = missing.shift(); id !== undefined; id = missing.shift()) {
          try {
            if (Date.now() > deadline) throw new Error('시간 초과')
            const bytes = await fetchBytesFirst(studentIconUrls(id), { timeoutMs: this.opts.iconTimeoutMs, maxBytes: this.opts.iconMaxBytes }, { skip, accept: isWebp })
            await this.store.writeFile(iconPath(id), bytes)
          } catch {
            failures.push(id)
          }
          onProgress(++done, total)
        }
      }
      await Promise.all(Array.from({ length: 4 }, worker))

      const next: Roster = { syncedAt: new Date().toISOString(), source, students }
      await this.commitRoster(next)
      if (failures.length) throw new Error(`아이콘 ${failures.length}개를 받지 못했어요. 다시 동기화하면 빠진 것만 받아요.`)
      return next
    })
  }

  private async editStudent(key: string, edit: (s: RosterStudent) => void): Promise<RosterStudent> {
    const next = structuredClone(await this.loadRoster())
    const s = next.students.find((x) => x.key === key)
    if (!s) throw new Error('학생을 찾지 못했어요.')
    edit(s)
    await this.commitRoster(next)
    return s
  }

  updateStudent(key: string, patch: Pick<RosterStudent, 'aliases'>): Promise<RosterStudent> {
    return this.exclusive(() => {
      assertStudentKey(key)
      if (!Array.isArray(patch?.aliases) || patch.aliases.length > 20) throw new Error('별칭은 20개까지 붙일 수 있어요.')
      for (const a of patch.aliases) assertText(a, 30, '별칭')
      return this.loadPresets().then((presets) =>
        this.editStudent(key, (s) => {
          const next = [...new Set(patch.aliases.map((a) => a.trim()).filter(Boolean))]
          const preset = presets?.presets[key] ?? []
          // 아직 프리셋을 따르는 학생인데 프리셋과 같은 목록을 저장하면(아무것도 안 바꿈) 계속 프리셋을 따른다
          if (!ownsAliases(s) && next.join('\n') === preset.join('\n')) return
          s.aliases = next
          s.aliasesOwn = true
        }),
      )
    })
  }

  /** 이 학생의 별칭을 관리자 프리셋으로 되돌린다 (내 목록을 지우고 다시 프리셋을 따른다) */
  resetStudentAliases(key: string): Promise<RosterStudent> {
    return this.exclusive(() => {
      assertStudentKey(key)
      return this.editStudent(key, (s) => {
        s.aliases = []
        s.aliasesOwn = false
      })
    })
  }

  /** 받아 둔 별칭 프리셋 */
  getAliasPresets(): Promise<AliasPresetsCache | null> {
    return this.exclusive(() => this.loadPresets())
  }

  private async loadPresets(): Promise<AliasPresetsCache | null> {
    if (this.presets !== undefined) return this.presets
    const raw = await this.store.readJson<unknown>(ALIAS_PRESETS, null)
    try {
      this.presets = raw ? { ...normalizeAliasPresets(raw), fetchedAt: typeof (raw as { fetchedAt?: unknown }).fetchedAt === 'string' ? (raw as { fetchedAt: string }).fetchedAt : null } : null
    } catch {
      this.presets = null
    }
    return this.presets
  }

  /** 서버에서 별칭 프리셋을 다시 받는다 (한 번에 하나씩). 실패하면 받아 둔 것과 이유. fresh면 HTTP 캐시를 건너뛴다 */
  refreshAliasPresets(fresh = false): Promise<{ presets: AliasPresetsCache | null; error: string | null }> {
    const run = this.presetsRefresh.then(async () => {
      if (!this.opts.seasonsUrl) return { presets: await this.getAliasPresets(), error: null }
      try {
        const url = new URL('aliases', new URL('./', this.opts.seasonsUrl))
        if (fresh) url.searchParams.set('fresh', String(Date.now()))
        const list = normalizeAliasPresets(await fetchJson(url.href, { timeoutMs: 15_000, maxBytes: 1024 * 1024 }))
        return await this.exclusive(async () => {
          const cur = await this.loadPresets()
          if (cur && cur.version === list.version) return { presets: cur, error: null }
          const next: AliasPresetsCache = { ...list, fetchedAt: new Date().toISOString() }
          await this.store.writeJson(ALIAS_PRESETS, next)
          this.presets = next
          return { presets: next, error: null }
        })
      } catch (e) {
        return { presets: await this.getAliasPresets(), error: `별칭 프리셋을 받지 못했어요: ${(e as Error).message}` }
      }
    })
    this.presetsRefresh = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * 사용자가 확인한 게임 화면 초상화를 그 학생의 기준 이미지로 추가 (학생당 최근 몇 장만).
   * 쓰기 전에 학생과 출처 기록(그 칸이 정말 그 학생인지)을 확인한다.
   */
  addStudentRef(key: string, png: Uint8Array, source: RefSource): Promise<RosterStudent> {
    return this.exclusive(async () => {
      assertStudentKey(key)
      assertBytes(png, MAX_PNG_BYTES, '초상화 이미지')
      assertRefSource(source)
      const roster = await this.loadRoster()
      if (!roster.students.some((s) => s.key === key)) throw new Error('학생을 찾지 못했어요.')
      const battle = (await this.loadData()).battles.find((b) => b.id === source.battleId)
      if (battle?.[source.side].slots[source.slot]?.studentKey !== key) throw new Error('기록의 그 칸이 이 학생이 아니에요.')
      const rel = refPath(key, source)
      await this.store.writeFile(rel, png)
      let dropped: string[] = []
      const s = await this.editStudent(key, (st) => {
        const next = [...st.refs.filter((r) => r !== rel), rel]
        dropped = next.slice(0, Math.max(0, next.length - REFS_PER_STUDENT))
        st.refs = next.slice(-REFS_PER_STUDENT)
      })
      for (const old of dropped) await this.removeQuietly(old)
      return s
    })
  }

  /** 그 학생의 기준 이미지 목록에 있는 것만 지운다 (다른 파일을 지우지 못하게) */
  removeStudentRef(key: string, rel: string): Promise<RosterStudent> {
    return this.exclusive(async () => {
      assertStudentKey(key)
      const roster = await this.loadRoster()
      const student = roster.students.find((s) => s.key === key)
      if (!student) throw new Error('학생을 찾지 못했어요.')
      if (!student.refs.includes(rel)) throw new Error('이 학생의 기준 이미지가 아니에요.')
      const s = await this.editStudent(key, (st) => {
        st.refs = st.refs.filter((r) => r !== rel)
      })
      await this.removeQuietly(rel)
      return s
    })
  }

  /**
   * 출처 기록과 맞지 않는 기준 이미지(기록이 지워졌거나 그 칸의 학생이 바뀜)를 지운다.
   * 지난 변경 내역이 아니라 현재 기록과 비교하므로, 철회 도중 실패해도 다음 정리 때 다시 맞춰진다. (exclusive 안에서만 부른다)
   */
  private async pruneRefs(): Promise<void> {
    const d = await this.loadData()
    const byId = new Map(d.battles.map((b) => [b.id, b]))
    const valid = (key: string, rel: string) => {
      const src = parseRef(rel)
      if (!src) return true // 출처가 없는 옛 형식은 그대로 둔다
      return byId.get(src.battleId)?.[src.side].slots[src.slot]?.studentKey === key
    }
    const roster = await this.loadRoster()
    const doomed = roster.students.flatMap((s) => s.refs.filter((r) => !valid(s.key, r)))
    if (!doomed.length) return
    const next = structuredClone(roster)
    for (const s of next.students) s.refs = s.refs.filter((r) => valid(s.key, r))
    await this.commitRoster(next)
    for (const rel of doomed) await this.removeQuietly(rel)
  }

  // ── 서버 동기화 ───────────────────────────────────────
  /**
   * 이 데이터 묶음의 ID (data.json). 데스크톱 앱은 동기화 상태를 데이터 폴더 경로와 이 ID에 묶는다:
   * 같은 자리에 다른 데이터를 넣어도 옛 상태로 "지운 기록"을 계산하지 않게. 아직 저장한 적이 없으면 지금 저장해 둔다
   */
  dataId(): Promise<string> {
    return this.exclusive(async () => {
      const d = await this.loadData()
      if (!this.dataIdSaved) {
        const raw = await this.store.readJson<{ dataId?: unknown } | null>(DATA, null)
        if (raw?.dataId !== d.dataId) await this.commitData(structuredClone(d))
        this.dataIdSaved = true
      }
      return d.dataId
    })
  }

  /** 로그아웃하며 이 기기 기록을 지운 뒤: 저장소에 남은 직전 판·복원 전 보관본도 지운다 */
  purgeLocalHistory(): Promise<void> {
    return this.exclusive(async () => {
      await this.store.purgeHistory?.()
    })
  }

  // 동기화 엔진(src/core/sync/engine.ts)이 부른다. 네트워크는 모르고, 로컬 상태를 꺼내 주고 받은 변경을 한 번에 저장한다.

  syncSnapshot(): Promise<SyncSnapshot> {
    return this.exclusive(async () => {
      const d = await this.loadData()
      const roster = await this.loadRoster()
      const records: SyncSnapshot['records'] = []
      for (const s of d.seasons) records.push({ kind: 'season', id: s.id, data: seasonDto(s) })
      for (const b of d.battles) {
        try {
          records.push({ kind: 'battle', id: b.id, data: battleDto(b) })
        } catch {
          /* 모양이 틀린 옛 기록은 올리지 않는다 */
        }
      }
      // 별칭 레코드가 있다 = 그 학생의 별칭을 고침(비어 있어도). 없으면 관리자 프리셋을 따른다
      for (const s of roster.students) if (ownsAliases(s)) records.push({ kind: 'alias', id: s.key, data: normalizeAlias({ aliases: s.aliases }) })
      records.push({ kind: 'settings', id: SETTINGS_ID, data: normalizeSettings(await this.getSettings()) })
      // 내 부대 파일을 못 읽으면 동기화를 멈춘다 (건너뛰면 서버의 부대를 지우는 것으로 보인다)
      for (const s of (await this.loadSquads()).squads) records.push({ kind: 'squad', id: s.id, data: squadDto(s) })
      // 인연 기록도 같다 (못 읽으면 멈춘다)
      const bond = await this.loadBondLog()
      for (const d of bond.days) records.push({ kind: 'bondDay', id: d.date, data: bondDayDto(d) })
      for (const g of bond.gifts) records.push({ kind: 'gift', id: g.id, data: giftDto(g) })
      return { records, studentKeys: roster.students.map((s) => s.key), seasonIds: [...d.seasons.map((s) => s.id), ...(await this.officialIds())] }
    })
  }

  /**
   * 원격 변경을 한 번에 적용한다 (기록은 한 번 저장). reset이면 이 기기의 기록·별칭을 비우고 받은 것으로 채운다(다른 계정으로 바꿀 때).
   * 시즌이 하나도 남지 않으면 기본 시즌을 만든다. 적용 뒤 기준 이미지를 정리하고, 지운 전투의 리포트 이미지를 지운다.
   */
  applySyncPatch(items: SyncPatchItem[], opts: { reset?: boolean } = {}): Promise<SyncPatchResult> {
    return this.exclusive(async () => {
      const d = await this.draft()
      const roster = structuredClone(await this.loadRoster())
      let settings = await this.getSettings()
      const removedImages: string[] = []
      /** 다른 기기에서 지운 시즌 (그 시즌의 상대 이름·메모도 정리한다) */
      const removedSeasons = new Set<string>()
      const reset = opts.reset === true
      let dataChanged = reset
      let rosterChanged = reset
      let settingsChanged = false
      // 계정을 바꾸거나 이 기기 기록을 지우면 내 부대도 비운다 (앞 계정의 부대가 새 계정으로 올라가지 않게)
      let squads = reset ? emptySquads() : structuredClone(await this.loadSquads())
      let squadsChanged = reset
      // 인연 기록도 계정 것이라 계정을 바꾸면 비운다
      let bond = reset ? emptyBondLog() : structuredClone(await this.loadBondLog())
      let bondChanged = reset
      if (reset) {
        for (const b of d.battles) if (b.image) removedImages.push(b.image)
        d.seasons = []
        d.battles = []
        // 상대 이름·메모는 이 기기 기록에 붙은 것이라 함께 비운다 (서버에는 원래 없다)
        this.opponents = emptyOpponents()
        await this.store.removeFile(OPPONENTS)
        // 보유 학생·즐겨찾기도 계정 것이라 비운다 (다음에 로그인한 계정으로 올라가지 않게, 받은 설정이 있으면 그것으로 채운다)
        settings = { ...settings, owned: null, favorites: null }
        settingsChanged = true
        // 계정을 바꾸면 별칭도 그 계정 것으로: 우선 모두 프리셋을 따르게 하고 받은 레코드로 채운다
        for (const s of roster.students) {
          s.aliases = []
          s.aliasesOwn = false
        }
      }

      const localHash = (kind: SyncKind, id: string): string | null => {
        if (kind === 'season') {
          const s = d.seasons.find((x) => x.id === id)
          return s ? hashDto(seasonDto(s)) : null
        }
        if (kind === 'battle') {
          const b = d.battles.find((x) => x.id === id)
          if (!b) return null
          try {
            return hashDto(battleDto(b))
          } catch {
            return 'invalid'
          }
        }
        if (kind === 'alias') {
          const s = roster.students.find((x) => x.key === id)
          return s && ownsAliases(s) ? hashDto(normalizeAlias({ aliases: s.aliases })) : null
        }
        if (kind === 'squad') {
          const s = squads.squads.find((x) => x.id === id)
          return s ? hashDto(squadDto(s)) : null
        }
        if (kind === 'bondDay') {
          const d = bond.days.find((x) => x.date === id)
          return d ? hashDto(bondDayDto(d)) : null
        }
        if (kind === 'gift') {
          const g = bond.gifts.find((x) => x.id === id)
          return g ? hashDto(giftDto(g)) : null
        }
        return hashDto(normalizeSettings(settings))
      }

      const skipped: string[] = []
      const unknownAliases: string[] = []
      const ordered = [...items].sort((a, b) => (PATCH_ORDER[`${a.kind}:${a.op}`] ?? 9) - (PATCH_ORDER[`${b.kind}:${b.op}`] ?? 9))
      for (const it of ordered) {
        const key = recordKey(it.kind, it.id)
        if (it.kind === 'alias' && !roster.students.some((s) => s.key === it.id)) {
          if (it.op === 'upsert') unknownAliases.push(it.id)
          continue
        }
        // 인연 날짜 기록은 그사이 이 기기에서 더했어도 건너뛰지 않고 합친다 (합집합이라 순서와 상관없이 같다)
        if (!reset && it.kind !== 'bondDay' && localHash(it.kind, it.id) !== it.expect) {
          skipped.push(key)
          continue
        }
        if (it.kind === 'season') {
          dataChanged = true
          if (it.op === 'delete') {
            removedSeasons.add(it.id)
            d.seasons = d.seasons.filter((s) => s.id !== it.id)
            for (const b of d.battles) if (b.seasonId === it.id && b.image) removedImages.push(b.image)
            d.battles = d.battles.filter((b) => b.seasonId !== it.id)
          } else {
            const dto = it.data as SeasonDto
            const s = d.seasons.find((x) => x.id === it.id)
            if (s) Object.assign(s, dto)
            else d.seasons.push({ id: it.id, ...dto })
          }
        } else if (it.kind === 'battle') {
          dataChanged = true
          const i = d.battles.findIndex((x) => x.id === it.id)
          if (it.op === 'delete') {
            if (i >= 0) {
              if (d.battles[i].image) removedImages.push(d.battles[i].image!)
              d.battles.splice(i, 1)
            }
          } else {
            const dto = it.data as BattleDto
            const record: BattleRecord = { id: it.id, ...dto, contentKey: contentKey(dto), image: i >= 0 ? d.battles[i].image : null }
            if (i >= 0) d.battles[i] = record
            else d.battles.push(record)
          }
        } else if (it.kind === 'alias') {
          rosterChanged = true
          const s = roster.students.find((x) => x.key === it.id)!
          // 레코드가 있으면(비어 있어도) 내 별칭, 지워지면 프리셋으로
          s.aliases = it.op === 'delete' ? [] : [...(it.data as { aliases: string[] }).aliases]
          s.aliasesOwn = it.op !== 'delete'
        } else if (it.kind === 'settings' && it.op === 'upsert') {
          settings = { ...(it.data as SettingsDto) }
          settingsChanged = true
        } else if (it.kind === 'squad') {
          squadsChanged = true
          const rest = squads.squads.filter((s) => s.id !== it.id)
          squads = { ...squads, squads: it.op === 'delete' ? rest : [...rest, { id: it.id, ...(it.data as SquadDto) }] }
        } else if (it.kind === 'bondDay') {
          bondChanged = true
          const rest = bond.days.filter((d) => d.date !== it.id)
          if (it.op === 'delete') bond = { ...bond, days: rest }
          else {
            const got = normalizeBondDay(it.data, it.id)
            const cur = bond.days.find((d) => d.date === it.id)
            bond = { ...bond, days: [...rest, cur ? mergeBondDay(cur, got) : got] }
          }
        } else if (it.kind === 'gift') {
          bondChanged = true
          const rest = bond.gifts.filter((g) => g.id !== it.id)
          bond = { ...bond, gifts: it.op === 'delete' ? rest : [...rest, normalizeBondGift(it.data, it.id)] }
        }
      }
      // 기기마다 시즌 탭 순서가 같도록 만든 순서로 둔다
      d.seasons.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      if (dataChanged) {
        await this.commitData(d)
        await this.pruneOpponentRefs(d.battles, removedSeasons)
      }
      if (rosterChanged) await this.commitRoster(roster)
      if (settingsChanged) await this.store.writeJson(SETTINGS, settings)
      if (squadsChanged) {
        // 이 기기에 있던 순서를 지키고, 새로 받은 부대는 뒤에 (받은 순서대로)
        await this.commitSquads(squads)
      }
      if (bondChanged) await this.commitBondLog(bond)
      await this.pruneRefs()
      for (const rel of removedImages) await this.removeQuietly(rel)
      return { skipped, unknownAliases }
    })
  }

  // ── 설정 ─────────────────────────────────────────────
  async getSettings(): Promise<Settings> {
    const stored = await this.store.readJson<Partial<Settings>>(SETTINGS, {})
    return { ...DEFAULT_SETTINGS, ...stored, theme: normalizeTheme(stored.theme) }
  }

  saveSettings(next: Settings): Promise<Settings> {
    return this.exclusive(async () => {
      assertSettings(next)
      const merged = { ...DEFAULT_SETTINGS, ...next, theme: normalizeTheme(next.theme) }
      await this.store.writeJson(SETTINGS, merged)
      return merged
    })
  }

  /**
   * 내 기록 전체에서 내 편(왼쪽)으로 쓴 학생을 보유 학생에 더한다 (이 기능 전의 기록, 다른 기기에서 받은 기록).
   * 바뀌었으면 새 설정, 그대로면 null
   */
  /**
   * 보유 학생·즐겨찾기를 켜고 끈다: 저장된 설정에 이 학생들만 더하고 뺀다.
   * 읽고 바꾸고 쓰기를 한 번에 해서, 다른 칸(보유·즐겨찾기)이나 그사이 복원·동기화로 바뀐 값을 덮지 않는다
   */
  updateStudentKeys(field: 'owned' | 'favorites', on: string[], off: string[]): Promise<Settings> {
    return this.exclusive(async () => {
      assertKeyToggle(field, on, off)
      const settings = await this.getSettings()
      const keys = new Set(settings[field] ?? [])
      for (const k of off) keys.delete(k)
      for (const k of on) keys.add(k)
      const next: Settings = { ...settings, [field]: [...keys].sort() }
      assertSettings(next)
      await this.store.writeJson(SETTINGS, next)
      return next
    })
  }

  ownUsedStudents(): Promise<Settings | null> {
    return this.exclusive(async () => {
      const d = await this.loadData()
      return this.ownStudents(d.battles.flatMap((b) => sideKeys(b.left)))
    })
  }

  /**
   * 전술대항전에는 가진 학생만 낼 수 있으므로, 내 편으로 나온 학생은 보유 학생으로 친다 (빼지는 않는다).
   * exclusive 안에서 부른다. 설정이 이상하면 전투 저장을 막지 않고 건너뛴다
   */
  private async ownStudents(keys: string[]): Promise<Settings | null> {
    const settings = await this.getSettings()
    const owned = new Set(settings.owned ?? [])
    const before = owned.size
    for (const k of keys) owned.add(k)
    if (owned.size === before || owned.size > OWNED_MAX) return null
    const next: Settings = { ...settings, owned: [...owned].sort() }
    try {
      assertSettings(next)
    } catch {
      return null
    }
    await this.store.writeJson(SETTINGS, next)
    return next
  }

  // ── 백업 ─────────────────────────────────────────────
  /** 기록·명부·설정·아이콘·기준 이미지·리포트 이미지를 ZIP 하나로 */
  exportBackup(appVersion: string): Promise<Uint8Array> {
    return this.exclusive(async () => {
      // 첫 실행이라도 백업에 data.json이 있도록
      const d = await this.loadData()
      if (!(await this.store.fileExists(DATA))) await this.commitData(structuredClone(d))
      // 상대 기록이 옛 판이면 지금 판으로 올린 뒤 담는다 (못 읽는 파일은 그대로 담는다)
      await this.loadOpponents().catch(() => undefined)
      const files = new Map<string, Uint8Array>()
      for (const rel of await this.store.listFiles()) {
        // 다시 받을 수 있는 캐시(스킬 데이터)는 넣지 않는다
        if (!isBackupPath(rel)) continue
        const data = await this.store.readFile(rel)
        if (data) files.set(rel, data)
      }
      return buildBackup(files, appVersion)
    })
  }

  /** 백업으로 지금 데이터를 통째로 바꾼다. 검증에 실패하면 아무것도 바꾸지 않는다 */
  importBackup(bytes: Uint8Array): Promise<ImportResult> {
    return this.exclusive(async () => {
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('백업 파일이 비어 있어요.')
      // 내용 검사까지 모두 통과한 뒤에만 지금 데이터를 바꾼다
      const { files, battles } = await readBackup(bytes)
      // 별칭 프리셋은 백업에 넣지 않는 캐시라 복원하면 사라진다: 오프라인에서도 기본 별칭이 남도록 다시 써 둔다
      const presets = await this.loadPresets()
      try {
        const previousSavedTo = await this.store.replaceAll(files)
        if (presets) await this.store.writeJson(ALIAS_PRESETS, presets).catch(() => undefined)
        return { battles, previousSavedTo }
      } finally {
        // 성공했든 되돌렸든 저장소에서 다시 읽게 한다 (캐시가 디스크와 어긋나지 않도록)
        this.data = null
        this.roster = null
        this.official = undefined
        this.opponents = undefined
        this.squads = undefined
        this.bondLog = undefined
        this.dataIdSaved = false
        this.refsPruned = false
      }
    })
  }
}
