// 상대 기록 금고의 공통 모델 (docs/opponent-vault.md): 서버와 기기가 주고받는 모양, 한도, 검사.
// 서버는 암호문(data)·감싼 열쇠(keys)의 속을 모른다. 모양과 크기만 본다.

export const VAULT_LIMITS = {
  /** 한 번에 보내는 변경 수와 요청 크기 */
  batch: 100,
  batchBytes: 256 * 1024,
  pullPage: 500,
  /** 항목 하나의 암호문 길이 (base64url 글자 수) */
  itemChars: 8 * 1024,
  /** 사용자당 행 수(삭제 표시·열쇠를 바꾸는 동안의 두 세대 포함)와 암호문 바이트 (0012_vault.sql 트리거와 같아야 한다) */
  items: 15_000,
  bytes: 4 * 1024 * 1024,
  /** 사용자당 하루(UTC) 쓰기 */
  dailyWrites: 6000,
  /** 사용자당 기기 수 */
  devices: 20,
  deviceName: 40,
} as const

/** 비밀번호를 열쇠로 늘리는 횟수 (keys에 적어 두므로 나중에 올릴 수 있다) */
export const PBKDF2_ITERATIONS = 600_000
export const PASSWORD_MIN = 12

/** 감싼 열쇠 (서버에 그대로 둔다). 마스터 원문은 없다 */
export interface VaultKeys {
  v: 1
  kdf: { alg: 'PBKDF2-SHA256'; iter: number; salt: string }
  /** 비밀번호로 감싼 마스터 */
  pw: string
  /** 복구 코드로 감싼 마스터 */
  rc: string
}

export interface VaultInfo {
  vaultId: string
  epoch: number
  keys: VaultKeys
  mainDevice: string | null
  /** 열쇠 새로 만드는 중 */
  staging: { epoch: number; keys: VaultKeys } | null
  /** 지금 세대에 마지막으로 쓴 순번 */
  baseSeq: number
}

export type VaultState = { on: false } | ({ on: true } & VaultInfo)

export interface VaultRemoteItem {
  id: string
  version: number
  seq: number
  deleted: boolean
  data: string | null
}

export interface VaultPullResponse {
  items: VaultRemoteItem[]
  upto: number
  more: boolean
}

export interface VaultPushChange {
  id: string
  baseVersion: number
  op: 'upsert' | 'delete'
  data?: string
}

/** ok: 반영됨(또는 이미 같은 암호문) / conflict: 그 사이 바뀜 / gone: 이미 지워짐 / invalid: 모양이 틀림 / limit: 한도 */
export type VaultPushStatus = 'ok' | 'conflict' | 'gone' | 'invalid' | 'limit'
export interface VaultPushResult {
  id: string
  status: VaultPushStatus
  version?: number
  error?: string
}

export interface DeviceInfo {
  id: string
  name: string
  createdAt: string
  lastSeen: string
  /** 지금 이 기기 */
  current: boolean
  /** 금고의 메인 기기 */
  main: boolean
}

const B64URL = /^[A-Za-z0-9_-]+$/
const HEX64 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const isItemId = (v: unknown): v is string => typeof v === 'string' && HEX64.test(v)
export const isHex64 = isItemId
export const isVaultId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const isCipher = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= VAULT_LIMITS.itemChars && B64URL.test(v)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
function fail(what: string): never {
  throw new Error(`잘못된 금고 데이터: ${what}`)
}
const b64 = (v: unknown, max: number, what: string): string => (typeof v === 'string' && v.length > 0 && v.length <= max && B64URL.test(v) ? v : fail(what))

/** 감싼 열쇠 검사 (서버가 받을 때, 기기가 서버에서 받을 때) */
export function normalizeVaultKeys(v: unknown): VaultKeys {
  if (!isObj(v) || v.v !== 1 || !isObj(v.kdf)) fail('keys')
  const k = v.kdf
  if (k.alg !== 'PBKDF2-SHA256' || !Number.isSafeInteger(k.iter) || (k.iter as number) < 100_000 || (k.iter as number) > 10_000_000) fail('keys.kdf')
  return { v: 1, kdf: { alg: 'PBKDF2-SHA256', iter: k.iter as number, salt: b64(k.salt, 64, 'keys.salt') }, pw: b64(v.pw, 200, 'keys.pw'), rc: b64(v.rc, 200, 'keys.rc') }
}

/** 서버의 금고 정보 검사 (기기가 받을 때) */
export function normalizeVaultState(v: unknown): VaultState {
  if (!isObj(v)) fail('vault')
  if (v.on === false) return { on: false }
  if (v.on !== true || !isVaultId(v.vaultId) || !Number.isSafeInteger(v.epoch) || (v.epoch as number) < 1) fail('vault.info')
  const s = v.staging
  const staging = s === null || s === undefined ? null : isObj(s) && Number.isSafeInteger(s.epoch) ? { epoch: s.epoch as number, keys: normalizeVaultKeys(s.keys) } : fail('vault.staging')
  return {
    on: true,
    vaultId: v.vaultId,
    epoch: v.epoch as number,
    keys: normalizeVaultKeys(v.keys),
    mainDevice: typeof v.mainDevice === 'string' && UUID.test(v.mainDevice) ? v.mainDevice : null,
    staging,
    baseSeq: Number.isSafeInteger(v.baseSeq) ? (v.baseSeq as number) : 0,
  }
}

export function normalizeDevices(v: unknown): DeviceInfo[] {
  if (!Array.isArray(v) || v.length > 100) fail('devices')
  return v.map((d) => {
    if (!isObj(d) || typeof d.id !== 'string' || !UUID.test(d.id) || typeof d.name !== 'string') fail('devices.item')
    const time = (x: unknown) => (typeof x === 'string' && !Number.isNaN(Date.parse(x)) ? x : fail('devices.time'))
    return { id: d.id, name: d.name.slice(0, VAULT_LIMITS.deviceName), createdAt: time(d.createdAt), lastSeen: time(d.lastSeen), current: d.current === true, main: d.main === true }
  })
}

/** 기기 이름: 앞뒤 공백을 뺀 1~40자 (아니면 null) */
export function cleanDeviceName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = v.replace(/\s+/g, ' ').trim()
  return name.length >= 1 && name.length <= VAULT_LIMITS.deviceName ? name : null
}
