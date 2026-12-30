// 렌더러(또는 백업 파일)에서 들어온 값의 모양 검사. Electron에서는 IPC 경계, 웹에서는 저장 직전에 쓴다.
// 렌더러가 장악되거나 백업 파일이 조작돼도 데이터 폴더 밖이나 다른 학생의 파일을 건드리지 못하게 한다.

import { isUtcIso, type BattleRecord, type BattleSide, type Settings } from '../shared/types'
import type { NewBattle, RefSource } from './service'
import { isDataPath } from './storage'
import { FAVORITES_MAX, OWNED_MAX } from '../shared/constants'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STUDENT_KEY = /^\d{1,7}$/
const HEX = /^[0-9a-f]*$/

export const MAX_PNG_BYTES = 512 * 1024
export const MAX_JPEG_BYTES = 5 * 1024 * 1024

function fail(what: string): never {
  throw new Error(`잘못된 입력이에요: ${what}`)
}

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

export function assertSide(s: unknown, name: string): asserts s is BattleSide {
  const x = s as BattleSide
  if (!x || (x.role !== 'attack' && x.role !== 'defense')) fail(`${name}.role`)
  if (x.outcome !== 'win' && x.outcome !== 'lose') fail(`${name}.outcome`)
  if (!Array.isArray(x.slots) || x.slots.length !== 6) fail(`${name}.slots`)
  x.slots.forEach((slot, i) => {
    if (!slot || (slot.studentKey !== null && !(typeof slot.studentKey === 'string' && STUDENT_KEY.test(slot.studentKey)))) fail(`${name}.slots[${i}].studentKey`)
    if (slot.damage !== null && !(Number.isInteger(slot.damage) && slot.damage >= 0 && slot.damage < 1e10)) fail(`${name}.slots[${i}].damage`)
  })
}

/** 양쪽 편성: 각 쪽 모양이 맞고, 역할·승패가 서로 반대인지 */
export function assertSides(b: { left: unknown; right: unknown }) {
  assertSide(b.left, 'left')
  assertSide(b.right, 'right')
  const l = b.left as BattleSide
  const r = b.right as BattleSide
  if (l.role === r.role || l.outcome === r.outcome) fail('양쪽 역할·승패가 서로 반대여야 해요')
}

/** 전투 시각: 없거나 UTC 정규형. 출처는 시각이 있을 때만 file·manual */
const okTime = (v: unknown) => v === undefined || v === null || isUtcIso(v)
const okTimeSource = (b: { playedAt?: unknown; playedAtSource?: unknown }) =>
  b.playedAtSource === undefined || b.playedAtSource === null || (!!b.playedAt && (b.playedAtSource === 'file' || b.playedAtSource === 'manual'))

export function assertNewBattle(b: unknown): asserts b is NewBattle {
  const x = b as NewBattle
  if (!x || typeof x.seasonId !== 'string' || x.seasonId.length > 64) fail('seasonId')
  if (!okTime(x.playedAt) || !okTimeSource(x)) fail('playedAt')
  if (typeof x.fileHash !== 'string' || x.fileHash.length !== 64 || !HEX.test(x.fileHash)) fail('fileHash')
  if (typeof x.panelHash !== 'string' || x.panelHash.length > 128 || !HEX.test(x.panelHash)) fail('panelHash')
  assertSides(x)
}

export function assertRecordEdit(b: unknown): asserts b is BattleRecord {
  const x = b as BattleRecord
  if (!x || !isUuid(x.id)) fail('id')
  if (typeof x.seasonId !== 'string' || x.seasonId.length > 64) fail('seasonId')
  if (!okTime(x.playedAt) || !okTimeSource(x)) fail('playedAt')
  assertSides(x)
}

export function assertRefSource(s: unknown): asserts s is RefSource {
  const x = s as RefSource
  if (!x || !isUuid(x.battleId)) fail('battleId')
  if (x.side !== 'left' && x.side !== 'right') fail('side')
  if (!Number.isInteger(x.slot) || x.slot < 0 || x.slot > 5) fail('slot')
}

export function assertStudentKey(k: unknown): asserts k is string {
  if (typeof k !== 'string' || !STUDENT_KEY.test(k)) fail('학생 키')
}

export function assertBytes(v: unknown, max: number, name: string): asserts v is Uint8Array {
  if (!(v instanceof Uint8Array) || v.length === 0 || v.length > max) fail(name)
}

export function assertText(v: unknown, max: number, name: string): asserts v is string {
  if (typeof v !== 'string' || v.length > max) fail(name)
}

/** 보유 학생·즐겨찾기: 없음(null·undefined) 또는 겹치지 않는 학생 키 목록 */
const okKeys = (v: unknown, max: number) =>
  v === undefined ||
  v === null ||
  (Array.isArray(v) && v.length <= max && v.every((k) => typeof k === 'string' && STUDENT_KEY.test(k)) && new Set(v).size === v.length)
export const okOwned = (v: unknown) => okKeys(v, OWNED_MAX)
export const okFavorites = (v: unknown) => okKeys(v, FAVORITES_MAX)
/** 둘은 같은 설정 레코드(동기화 8KB)에 들어가므로 합쳐서 OWNED_MAX명까지 (학생 키가 일곱 자리여도 한도 안) */
export const okKeyTotal = (owned: unknown, favorites: unknown) =>
  (Array.isArray(owned) ? owned.length : 0) + (Array.isArray(favorites) ? favorites.length : 0) <= OWNED_MAX

/** 보유 학생·즐겨찾기 켜고 끄기 (updateStudentKeys) */
export function assertKeyToggle(field: unknown, on: unknown, off: unknown): asserts field is 'owned' | 'favorites' {
  if (field !== 'owned' && field !== 'favorites') fail('field')
  for (const list of [on, off]) if (!Array.isArray(list) || list.length > OWNED_MAX || !list.every((k) => typeof k === 'string' && STUDENT_KEY.test(k))) fail('학생 키')
}

export function assertSettings(s: unknown): asserts s is Settings {
  const x = s as Settings
  if (!x || (x.server !== 'global' && x.server !== 'jp')) fail('server')
  if (!Number.isInteger(x.minGames) || x.minGames < 1 || x.minGames > 999) fail('minGames')
  if (!okOwned(x.owned)) fail('owned')
  if (!okFavorites(x.favorites)) fail('favorites')
  if (!okKeyTotal(x.owned, x.favorites)) fail('owned+favorites')
}

// ── 백업 파일 내용 검사 ─────────────────────────────────
// 백업 ZIP의 해시는 "만든 그대로인지"만 보장한다. 조작된 백업도 해시는 맞을 수 있으므로,
// 데이터를 바꾸기 전에 앱이 그대로 읽어도 되는 모양인지 전부 확인한다.

const BATTLE_IMAGE = /^battles\/[0-9a-f-]{36}\.jpg$/
const ICON_PATH = /^icons\/\d{1,7}\.webp$/
const MAX_SEASONS = 1000
const MAX_BATTLES = 200_000
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const shortText = (v: unknown, max: number) => typeof v === 'string' && v.length <= max

/** data.json: 시즌·기록 전부. 전투는 data.json의 (예전) 시즌이나 공식 시즌(officialIds)을 가리켜야 한다 */
export function assertDataFile(d: unknown, officialIds: ReadonlySet<string> = new Set()): asserts d is { seasons: unknown[]; battles: BattleRecord[] } {
  if (!isPlainObject(d) || !Array.isArray(d.seasons) || !Array.isArray(d.battles)) fail('data.json 형식')
  if (d.seasons.length > MAX_SEASONS || d.battles.length > MAX_BATTLES) fail('data.json 항목 수')
  const seasonIds = new Set<string>()
  d.seasons.forEach((s, i) => {
    if (!isPlainObject(s) || !shortText(s.id, 64) || !s.id || !shortText(s.name, 40) || !shortText(s.createdAt, 40)) fail(`seasons[${i}]`)
    if (seasonIds.has(s.id as string)) fail(`seasons[${i}] 중복 ID`)
    seasonIds.add(s.id as string)
  })
  const battleIds = new Set<string>()
  d.battles.forEach((b, i) => {
    const at = `battles[${i}]`
    if (!isPlainObject(b) || !isUuid(b.id)) fail(`${at}.id`)
    if (battleIds.has(b.id)) fail(`${at} 중복 ID`)
    battleIds.add(b.id)
    // 예전 시즌이거나 공식 시즌. 공식 시즌은 받아 둔 목록이 오래돼 아직 모를 수 있으므로 ID 형식(UUID)만 맞으면 받는다
    if (typeof b.seasonId !== 'string' || !(seasonIds.has(b.seasonId) || officialIds.has(b.seasonId) || isUuid(b.seasonId))) fail(`${at}.seasonId`)
    if (!shortText(b.createdAt, 40)) fail(`${at}.createdAt`)
    if (!okTime(b.playedAt) || !okTimeSource(b)) fail(`${at}.playedAt`)
    if (typeof b.fileHash !== 'string' || b.fileHash.length !== 64 || !HEX.test(b.fileHash)) fail(`${at}.fileHash`)
    if (typeof b.panelHash !== 'string' || b.panelHash.length > 128 || !HEX.test(b.panelHash)) fail(`${at}.panelHash`)
    if (!shortText(b.contentKey, 4000)) fail(`${at}.contentKey`)
    if (b.image !== null && !(typeof b.image === 'string' && BATTLE_IMAGE.test(b.image))) fail(`${at}.image`)
    assertSides(b as { left: unknown; right: unknown })
  })
}

/** roster.json: 학생 목록. 아이콘·기준 이미지 경로는 그 학생 것만 가리켜야 한다 */
export function assertRosterFile(r: unknown): asserts r is { students: unknown[] } {
  if (!isPlainObject(r) || !Array.isArray(r.students) || r.students.length > 3000) fail('roster.json 형식')
  if (r.syncedAt !== null && r.syncedAt !== undefined && !shortText(r.syncedAt, 40)) fail('roster.syncedAt')
  const keys = new Set<string>()
  r.students.forEach((s, i) => {
    const at = `students[${i}]`
    if (!isPlainObject(s) || typeof s.key !== 'string' || !STUDENT_KEY.test(s.key)) fail(`${at}.key`)
    if (keys.has(s.key)) fail(`${at} 중복 키`)
    keys.add(s.key)
    if (!Array.isArray(s.ids) || !s.ids.length || s.ids.length > 20 || !s.ids.every((id) => Number.isInteger(id) && id > 0 && id < 1e7)) fail(`${at}.ids`)
    if (!shortText(s.name, 64) || !s.name || !shortText(s.baseName, 64) || !(s.variant === null || shortText(s.variant, 64))) fail(`${at}.name`)
    if (s.squad !== 'striker' && s.squad !== 'special') fail(`${at}.squad`)
    const rel = s.released as { jp?: unknown; global?: unknown } | null
    if (!isPlainObject(rel) || typeof rel.jp !== 'boolean' || typeof rel.global !== 'boolean') fail(`${at}.released`)
    if (!Array.isArray(s.aliases) || s.aliases.length > 20 || !s.aliases.every((a) => shortText(a, 30))) fail(`${at}.aliases`)
    if (typeof s.order !== 'number' || !Number.isFinite(s.order)) fail(`${at}.order`)
    if (!Array.isArray(s.icons) || s.icons.length > 20 || !s.icons.every((p) => typeof p === 'string' && ICON_PATH.test(p))) fail(`${at}.icons`)
    const refPrefix = `refs/${s.key}/`
    if (!Array.isArray(s.refs) || s.refs.length > 50 || !s.refs.every((p) => typeof p === 'string' && p.startsWith(refPrefix) && isDataPath(p))) {
      fail(`${at}.refs`)
    }
    if (s.forms !== undefined) assertForms(s.forms, s.ids as number[], at)
    if (s.aliasesOwn !== undefined && typeof s.aliasesOwn !== 'boolean') fail(`${at}.aliasesOwn`)
  })
}

const WORD = /^[A-Za-z]{1,32}$/
const wordOrNull = (v: unknown) => v === null || (typeof v === 'string' && WORD.test(v))
const level = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5

/** 학생 형태별 속성: ids와 같은 순서, 짧은 영문 식별자·작은 숫자만 */
function assertForms(forms: unknown, ids: number[], at: string): void {
  if (!Array.isArray(forms) || forms.length !== ids.length) fail(`${at}.forms`)
  forms.forEach((f, i) => {
    const w = `${at}.forms[${i}]`
    if (!isPlainObject(f) || f.id !== ids[i]) fail(w)
    for (const k of ['bullet', 'armor', 'weapon', 'position', 'role', 'school']) if (!wordOrNull(f[k])) fail(`${w}.${k}`)
    if (!(f.cover === null || typeof f.cover === 'boolean')) fail(`${w}.cover`)
    if (!(f.range === null || (Number.isInteger(f.range) && (f.range as number) > 0 && (f.range as number) < 10_000))) fail(`${w}.range`)
    const t = f.terrain as Record<string, unknown> | null
    if (!(t === null || (isPlainObject(t) && level(t.street) && level(t.outdoor) && level(t.indoor)))) fail(`${w}.terrain`)
  })
}

/** settings.json: 앱이 기본값과 합쳐 읽으므로 객체이기만 하면 되고, 들어 있는 값은 범위 안이어야 한다 */
export function assertSettingsFile(s: unknown): void {
  if (!isPlainObject(s)) fail('settings.json 형식')
  if (s.server !== undefined && s.server !== 'global' && s.server !== 'jp') fail('settings.server')
  if (s.minGames !== undefined && !(Number.isInteger(s.minGames) && (s.minGames as number) >= 1 && (s.minGames as number) <= 999)) fail('settings.minGames')
  if (s.theme !== undefined && !isPlainObject(s.theme)) fail('settings.theme')
  if (!okOwned(s.owned)) fail('settings.owned')
  if (!okFavorites(s.favorites)) fail('settings.favorites')
  if (!okKeyTotal(s.owned, s.favorites)) fail('settings.owned+favorites')
}
