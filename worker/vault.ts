// 상대 기록 금고와 기기 (docs/opponent-vault.md). 서버는 암호문과 감싼 열쇠만 갖고, 속을 보지 않는다.
// - 기기: 세션을 기기에 한 번만 묶는다. 기기 비밀(secret)의 해시로 같은 기기임을 확인한다. 기기 수 제한과 묶기는 한 트랜잭션의 조건으로
// - 금고 쓰기: 레코드마다 기준 버전이 맞을 때만(낙관적 동시성), 순번 예약·조건부 쓰기·결과 읽기를 한 트랜잭션으로 (d1Repo.ts와 같은 방식)
// - 메인 전용 작업: 세션의 기기가 메인이고, 보낸 증명의 SHA-256이 verifier와 같을 때만. 먼저 읽어 알기 쉬운 오류를 내고,
//   실제로 바꾸는 SQL에도 금고·세대·verifier·메인을 조건으로 다시 넣는다 (확인한 뒤 그사이 열쇠가 바뀌었으면 아무것도 바꾸지 않는다)
// - 열쇠 새로 만들기: staging 세대에 따로 올리고, 마칠 때 지금 세대의 마지막 순번이 기기가 따라잡은 순번과 같을 때만 한 번에 바꾼다
// - 하루 쓰기 예산(vault_budget)은 금고·계정과 따로, Discord ID 키 해시로 센다: 끄고 다시 켜거나 계정을 지웠다 다시 만들어도 그날 쓴 양이 남는다.
//   지우기는 세지 않는다 (지울 수 있는 행은 이미 예산을 쓰고 넣은 행이다. 예산이 바닥나도 끄기·기기 빼기·열쇠 바꾸기 마치기를 막지 않게)

import {
  VAULT_LIMITS,
  cleanDeviceName,
  isCipher,
  isHex64,
  isItemId,
  isVaultId,
  normalizeVaultKeys,
  type DeviceInfo,
  type VaultPullResponse,
  type VaultPushResult,
  type VaultState,
} from '../src/core/vault/model'
import type { D1Like, D1Statement } from './d1Repo'
import { randomToken, safeEqual, sha256 } from './crypto'
import { GLOBAL_BUDGET_MESSAGE, budgetHit, charge as chargeBudget } from './budget'

export class VaultError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const iso = (ms: number) => new Date(ms).toISOString()

const BUDGET_MESSAGE = '오늘 상대 기록을 올리고 바꿀 수 있는 양을 넘었어요. 내일(UTC 자정 뒤) 이어서 해 주세요.'

/** 금고 하루 쓰기 예산(사용자: Discord 키 해시로, 사이트 전체)에서 n만큼 뺀다 (배치에 펼쳐 넣는다) */
const charge = (db: D1Like, userId: string, n: number, now: number) => chargeBudget(db, 'vault_budget', userId, n, now)

/** 예산을 넘어 트랜잭션이 취소됐으면 알기 쉬운 오류로 */
async function batch(db: D1Like, statements: D1Statement[]) {
  try {
    return await db.batch(statements)
  } catch (e) {
    const hit = budgetHit(e)
    if (hit === 'global') throw new VaultError(503, 'global_budget', GLOBAL_BUDGET_MESSAGE)
    if (hit === 'user') throw new VaultError(429, 'vault_budget', BUDGET_MESSAGE)
    throw e
  }
}

// ── 기기 ───────────────────────────────────────────────

interface DeviceRow {
  id: string
  name: string
  created_at: number
  last_seen: number
}

/**
 * 이 세션을 기기에 묶는다. 이미 묶였으면 그 기기, 기기 id·비밀이 맞으면 그 기기(다시 로그인한 같은 브라우저), 아니면 새 기기.
 * 새 기기의 비밀은 이때 한 번만 돌려준다. 같은 세션이 동시에 여러 번 불러도 기기는 하나만 생긴다 (묶이지 않은 세션일 때만 넣는다)
 */
export async function registerDevice(
  db: D1Like,
  session: { tokenHash: string; userId: string; deviceId: string | null },
  body: unknown,
  now = Date.now(),
): Promise<{ deviceId: string; secret: string | null }> {
  if (session.deviceId) return { deviceId: session.deviceId, secret: null }
  const b = isObj(body) ? body : {}
  const name = cleanDeviceName(b.name) ?? '이름 없는 기기'
  const bound = async (statements: D1Statement[]) => {
    const res = await batch(db, [...statements, db.prepare('SELECT device_id FROM sessions WHERE token_hash = ?1').bind(session.tokenHash)])
    return ((res[res.length - 1].results ?? []) as Array<{ device_id: string | null }>)[0]?.device_id ?? null
  }
  if (typeof b.deviceId === 'string' && typeof b.secret === 'string' && b.secret.length <= 100) {
    const row = await db.prepare('SELECT secret_hash FROM devices WHERE id = ?1 AND user_id = ?2').bind(b.deviceId, session.userId).first<{ secret_hash: string }>()
    if (row && safeEqual(row.secret_hash, await sha256(b.secret))) {
      const id = await bound([
        ...charge(db, session.userId, 2, now),
        db.prepare('UPDATE sessions SET device_id = ?1 WHERE token_hash = ?2 AND device_id IS NULL').bind(b.deviceId, session.tokenHash),
        db.prepare('UPDATE devices SET last_seen = ?1 WHERE id = ?2').bind(now, b.deviceId),
      ])
      if (id) return { deviceId: id, secret: null }
    }
    // 지운 기기이거나 비밀이 맞지 않으면 새 기기로 등록한다
  }
  const id = crypto.randomUUID()
  const secret = randomToken(32)
  const got = await bound([
    ...charge(db, session.userId, 2, now),
    // 기기 수 제한과 "아직 묶이지 않은 세션"을 넣을 때 함께 확인한다 (동시에 여러 번 불러도 한 번만 넣는다)
    db
      .prepare(
        `INSERT INTO devices (id, user_id, secret_hash, name, created_at, last_seen)
         SELECT ?1, ?2, ?3, ?4, ?5, ?5
         WHERE (SELECT count(*) FROM devices WHERE user_id = ?2) < ?6 AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?7 AND device_id IS NULL)`,
      )
      .bind(id, session.userId, await sha256(secret), name, now, VAULT_LIMITS.devices, session.tokenHash),
    db.prepare('UPDATE sessions SET device_id = ?1 WHERE token_hash = ?2 AND device_id IS NULL AND EXISTS (SELECT 1 FROM devices WHERE id = ?1)').bind(id, session.tokenHash),
  ])
  if (got === id) return { deviceId: id, secret }
  if (got) return { deviceId: got, secret: null }
  throw new VaultError(409, 'devices_full', `기기는 ${VAULT_LIMITS.devices}대까지예요. 설정의 기기 목록에서 안 쓰는 기기를 빼 주세요.`)
}

/** 마지막 접속 시각 (/api/me 때, 여섯 시간에 한 번만 쓴다) */
export async function touchDevice(db: D1Like, deviceId: string, now = Date.now()): Promise<void> {
  await db.prepare('UPDATE devices SET last_seen = ?1 WHERE id = ?2 AND last_seen < ?3').bind(now, deviceId, now - 6 * 3_600_000).run()
}

export async function listDevices(db: D1Like, userId: string, currentDevice: string | null): Promise<DeviceInfo[]> {
  const [{ results }, meta] = await Promise.all([
    db.prepare('SELECT id, name, created_at, last_seen FROM devices WHERE user_id = ?1 ORDER BY last_seen DESC').bind(userId).all<DeviceRow>(),
    db.prepare('SELECT main_device FROM vault_meta WHERE user_id = ?1').bind(userId).first<{ main_device: string | null }>(),
  ])
  return results.map((d) => ({ id: d.id, name: d.name, createdAt: iso(d.created_at), lastSeen: iso(d.last_seen), current: d.id === currentDevice, main: d.id === meta?.main_device }))
}

export async function renameDevice(db: D1Like, userId: string, deviceId: string, body: unknown, now = Date.now()): Promise<void> {
  const name = cleanDeviceName(isObj(body) ? body.name : null)
  if (!name) throw new VaultError(400, 'device_name', `기기 이름은 1~${VAULT_LIMITS.deviceName}자예요.`)
  await batch(db, [...charge(db, userId, 1, now), db.prepare('UPDATE devices SET name = ?1 WHERE id = ?2 AND user_id = ?3').bind(name, deviceId, userId)])
}

/** 기기 빼기: 그 기기의 세션을 모두 끝낸다. 메인이었으면 메인이 비고, 다른 기기가 넘겨받을 수 있다. 이 기기는 로그아웃으로 */
export async function removeDevice(db: D1Like, userId: string, deviceId: string, currentDevice: string | null): Promise<void> {
  if (deviceId === currentDevice) throw new VaultError(400, 'device_current', '지금 이 기기는 로그아웃으로 빼 주세요.')
  // 지우기만 하므로 예산을 쓰지 않는다 (탈취된 기기가 예산을 다 써도 그 기기의 세션을 끊을 수 있게)
  await batch(db, [
    db.prepare('DELETE FROM sessions WHERE device_id = ?1 AND user_id = ?2').bind(deviceId, userId),
    db.prepare('DELETE FROM devices WHERE id = ?1 AND user_id = ?2').bind(deviceId, userId),
    db.prepare('UPDATE vault_meta SET main_device = NULL WHERE user_id = ?1 AND main_device = ?2').bind(userId, deviceId),
  ])
}

// ── 금고 ───────────────────────────────────────────────

interface MetaRow {
  vault_id: string
  epoch: number
  keys: string
  verifier: string
  main_device: string | null
  staging_epoch: number | null
  staging_keys: string | null
  staging_verifier: string | null
  seq: number
  base_seq: number
  items: number
  bytes: number
}

const META_COLS = 'vault_id, epoch, keys, verifier, main_device, staging_epoch, staging_keys, staging_verifier, seq, base_seq, items, bytes'

async function readMeta(db: D1Like, userId: string): Promise<MetaRow | null> {
  return db.prepare(`SELECT ${META_COLS} FROM vault_meta WHERE user_id = ?1`).bind(userId).first<MetaRow>()
}

function stateOf(m: MetaRow | null): VaultState {
  if (!m) return { on: false }
  return {
    on: true,
    vaultId: m.vault_id,
    epoch: m.epoch,
    keys: JSON.parse(m.keys),
    mainDevice: m.main_device,
    staging: m.staging_epoch !== null && m.staging_keys ? { epoch: m.staging_epoch, keys: JSON.parse(m.staging_keys) } : null,
    baseSeq: m.base_seq,
  }
}

export async function vaultState(db: D1Like, userId: string): Promise<VaultState> {
  return stateOf(await readMeta(db, userId))
}

const needMeta = async (db: D1Like, userId: string): Promise<MetaRow> => {
  const m = await readMeta(db, userId)
  if (!m) throw new VaultError(409, 'vault_off', '상대 기록 동기화가 꺼져 있어요.')
  return m
}
const keysOf = (v: unknown) => {
  try {
    return JSON.stringify(normalizeVaultKeys(v))
  } catch {
    throw new VaultError(400, 'vault_keys', '열쇠 형식이 틀렸어요.')
  }
}
const needDevice = (deviceId: string | null): string => {
  if (!deviceId) throw new VaultError(409, 'device_unbound', '이 기기를 먼저 등록해야 해요. 새로고침해 주세요.')
  return deviceId
}

/** 증명: HKDF(마스터, "verifier")의 hex. 서버에는 그 SHA-256만 있다 */
async function proofHash(proof: unknown): Promise<string> {
  if (!isHex64(proof)) throw new VaultError(400, 'vault_proof', '확인 값이 틀렸어요.')
  const bytes = new Uint8Array(32)
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(proof.slice(i * 2, i * 2 + 2), 16)
  const d = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('')
}
async function checkProof(meta: MetaRow, proof: unknown): Promise<void> {
  if (!safeEqual(meta.verifier, await proofHash(proof))) throw new VaultError(403, 'vault_proof', '열쇠가 맞지 않아요. 비밀번호나 복구 코드로 다시 잠금을 풀어 주세요.')
}
/** 메인 전용: 세션의 기기가 메인이고 증명이 맞아야 한다 */
async function needMain(meta: MetaRow, deviceId: string | null, proof: unknown): Promise<void> {
  if (!deviceId || meta.main_device !== deviceId) throw new VaultError(403, 'vault_not_main', '메인 기기에서만 할 수 있어요.')
  await checkProof(meta, proof)
}
const verifierOf = (v: unknown): string => {
  if (!isHex64(v)) throw new VaultError(400, 'vault_verifier', '확인 값이 틀렸어요.')
  return v
}
const CHANGED = () => new VaultError(409, 'vault_changed', '그사이 다른 기기에서 금고가 바뀌었어요. 다시 해 주세요.')

/** 메인 작업이 확인한 상태 그대로일 때만 (?1 사용자, ?2 금고, ?3 세대, ?4 verifier, ?5 메인 기기) */
const MAIN_COND = 'user_id = ?1 AND vault_id = ?2 AND epoch = ?3 AND verifier = ?4 AND main_device = ?5'
const mainBinds = (userId: string, m: MetaRow) => [userId, m.vault_id, m.epoch, m.verifier, m.main_device] as const
/** 확인한 상태 그대로일 때만 준비 중인 세대를 지운다 */
const cancelStagingIf = (db: D1Like, cond: string, binds: readonly unknown[]) => [
  db.prepare(`DELETE FROM vault_items WHERE user_id = ?1 AND epoch = (SELECT staging_epoch FROM vault_meta WHERE ${cond})`).bind(...binds),
  db.prepare(`UPDATE vault_meta SET staging_epoch = NULL, staging_keys = NULL, staging_verifier = NULL WHERE ${cond}`).bind(...binds),
]

/** 켜기: 꺼져 있을 때만. 이 기기가 메인이 된다 */
export async function setupVault(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultState> {
  const device = needDevice(deviceId)
  const b = isObj(body) ? body : {}
  if (!isVaultId(b.vaultId)) throw new VaultError(400, 'vault_id', '금고 형식이 틀렸어요.')
  const keys = keysOf(b.keys)
  const verifier = verifierOf(b.verifier)
  await batch(db, [
    ...charge(db, userId, 1, now),
    db
      .prepare(
        `INSERT INTO vault_meta (user_id, vault_id, epoch, keys, verifier, main_device, updated_at) VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6)
         ON CONFLICT (user_id) DO NOTHING`,
      )
      .bind(userId, b.vaultId, keys, verifier, device, now),
  ])
  const m = await needMeta(db, userId)
  // 이미 켜져 있었다 (다른 기기가 먼저 켬): 그 금고를 알려 준다
  if (m.vault_id !== b.vaultId) throw new VaultError(409, 'vault_exists', '다른 기기에서 이미 켰어요. 그 비밀번호로 잠금을 풀어 주세요.')
  return stateOf(m)
}

/** 끄기 (메인): 서버의 금고와 열쇠를 모두 지운다. 기기 안의 상대 기록은 그대로 */
export async function deleteVault(db: D1Like, userId: string, deviceId: string | null, body: unknown): Promise<void> {
  const m = await needMeta(db, userId)
  await needMain(m, deviceId, isObj(body) ? body.proof : null)
  const binds = mainBinds(userId, m)
  await batch(db, [
    // 지우기만 하므로 예산을 쓰지 않는다 (예산이 바닥나도 서버 사본을 지울 수 있게)
    db.prepare(`DELETE FROM vault_items WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM vault_meta WHERE ${MAIN_COND})`).bind(...binds),
    db.prepare(`DELETE FROM vault_meta WHERE ${MAIN_COND}`).bind(...binds),
  ])
  if (await readMeta(db, userId)) throw CHANGED()
}

/** 감싼 열쇠 바꾸기 (메인): 새 비밀번호, 복구 코드 새로 만들기. 마스터는 그대로. 열쇠를 새로 만드는 중이었으면 그만둔다 */
export async function saveVaultKeys(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultState> {
  const b = isObj(body) ? body : {}
  const m = await needMeta(db, userId)
  await needMain(m, deviceId, b.proof)
  if (b.epoch !== m.epoch) throw new VaultError(409, 'vault_epoch', '열쇠가 바뀌었어요. 다시 잠금을 풀어 주세요.')
  const keys = keysOf(b.keys)
  const binds = mainBinds(userId, m)
  await batch(db, [
    ...charge(db, userId, 1, now),
    ...cancelStagingIf(db, MAIN_COND, binds),
    db.prepare(`UPDATE vault_meta SET keys = ?6, updated_at = ?7 WHERE ${MAIN_COND}`).bind(...binds, keys, now),
  ])
  const after = await needMeta(db, userId)
  if (after.keys !== keys) throw CHANGED()
  return stateOf(after)
}

/** 메인 넘겨받기: 잠금을 푼 기기가 증명으로. 열쇠를 새로 만드는 중이었으면 그만둔다 */
export async function claimMain(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultState> {
  const device = needDevice(deviceId)
  const m = await needMeta(db, userId)
  await checkProof(m, isObj(body) ? body.proof : null)
  if (m.main_device === device) return stateOf(m)
  // 메인이 아닌 기기가 부르므로 메인 조건 대신 금고·세대·verifier로 확인한다
  const cond = 'user_id = ?1 AND vault_id = ?2 AND epoch = ?3 AND verifier = ?4'
  const binds = [userId, m.vault_id, m.epoch, m.verifier] as const
  await batch(db, [
    ...charge(db, userId, 1, now),
    ...cancelStagingIf(db, cond, binds),
    db.prepare(`UPDATE vault_meta SET main_device = ?5, updated_at = ?6 WHERE ${cond}`).bind(...binds, device, now),
  ])
  const after = await needMeta(db, userId)
  if (after.main_device !== device) throw CHANGED()
  return stateOf(after)
}

/** 열쇠 새로 만들기 시작 (메인): 다음 세대를 준비한다. 같은 열쇠로 다시 부르면 이어서 한다(올린 것을 그대로 둔다) */
export async function startRekey(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultState> {
  const b = isObj(body) ? body : {}
  const m = await needMeta(db, userId)
  await needMain(m, deviceId, b.proof)
  if (b.epoch !== m.epoch + 1) throw new VaultError(409, 'vault_epoch', '열쇠가 바뀌었어요. 다시 잠금을 풀어 주세요.')
  const keys = keysOf(b.keys)
  const verifier = verifierOf(b.verifier)
  if (m.staging_epoch === m.epoch + 1 && m.staging_keys === keys && m.staging_verifier === verifier) return stateOf(m)
  const binds = mainBinds(userId, m)
  await batch(db, [
    ...charge(db, userId, 1, now),
    ...cancelStagingIf(db, MAIN_COND, binds),
    db
      .prepare(`UPDATE vault_meta SET staging_epoch = ?6, staging_keys = ?7, staging_verifier = ?8, updated_at = ?9 WHERE ${MAIN_COND}`)
      .bind(...binds, m.epoch + 1, keys, verifier, now),
  ])
  const after = await needMeta(db, userId)
  if (after.staging_keys !== keys) throw CHANGED()
  return stateOf(after)
}

/**
 * 열쇠 새로 만들기 마치기 (메인): 지금 세대의 마지막 순번이 기기가 따라잡은 순번(baseSeq)과 같을 때만, 세대·열쇠·verifier를 한 번에 바꾸고
 * 옛 세대 행을 지운다. 다르면 409(behind): 기기가 지금 세대의 새 변경을 받아 새 세대에 다시 올린 뒤 다시 부른다. 이미 마쳤으면 그대로 성공
 */
export async function finishRekey(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultState> {
  const b = isObj(body) ? body : {}
  const m = await needMeta(db, userId)
  const epoch = b.epoch
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch)) throw new VaultError(400, 'vault_epoch', '세대 형식이 틀렸어요.')
  // 응답을 못 받고 다시 부른 경우: 이미 바뀌었다
  if (m.epoch === epoch && m.staging_epoch === null) return stateOf(m)
  await needMain(m, deviceId, b.proof)
  if (m.staging_epoch !== epoch) throw new VaultError(409, 'vault_epoch', '열쇠 새로 만들기가 취소됐어요. 다시 시작해 주세요.')
  const baseSeq = Number(b.baseSeq)
  if (!Number.isSafeInteger(baseSeq)) throw new VaultError(400, 'bad_request', '순번 형식이 틀렸어요.')
  const binds = mainBinds(userId, m)
  await batch(db, [
    // 옛 세대 행 지우기는 세지 않는다 (행이 많아도 예산 때문에 열쇠 교체를 마치지 못하는 일이 없게)
    ...charge(db, userId, 1, now),
    db
      .prepare(
        `UPDATE vault_meta SET epoch = staging_epoch, keys = staging_keys, verifier = staging_verifier,
           staging_epoch = NULL, staging_keys = NULL, staging_verifier = NULL, base_seq = seq, updated_at = ?8
         WHERE ${MAIN_COND} AND staging_epoch = ?6 AND base_seq = ?7`,
      )
      .bind(...binds, epoch, baseSeq, now),
    db.prepare('DELETE FROM vault_items WHERE user_id = ?1 AND epoch < (SELECT epoch FROM vault_meta WHERE user_id = ?1)').bind(userId),
  ])
  const after = await needMeta(db, userId)
  if (after.epoch !== epoch) throw new VaultError(409, 'vault_behind', '그사이 다른 기기에서 상대 기록이 바뀌었어요. 받아서 다시 올릴게요.')
  return stateOf(after)
}

/** 열쇠 새로 만들기 그만두기 (메인): 올린 새 세대를 지운다 */
export async function cancelRekey(db: D1Like, userId: string, deviceId: string | null, body: unknown): Promise<VaultState> {
  const m = await needMeta(db, userId)
  await needMain(m, deviceId, isObj(body) ? body.proof : null)
  // 지우기만 하므로 예산을 쓰지 않는다
  await batch(db, cancelStagingIf(db, MAIN_COND, mainBinds(userId, m)))
  return vaultState(db, userId)
}

interface ItemRow {
  id: string
  version: number
  seq: number
  deleted: number
  data: string | null
}

/** 받기: 그 세대(지금 또는 준비 중)의 since < seq ≤ upto 를 순번대로 */
export async function pullVault(db: D1Like, userId: string, q: { epoch: unknown; since: unknown; upto: unknown }): Promise<VaultPullResponse> {
  const m = await needMeta(db, userId)
  const epoch = Number(q.epoch)
  if (epoch !== m.epoch && epoch !== m.staging_epoch) throw new VaultError(409, 'vault_epoch', '열쇠가 바뀌었어요. 다시 잠금을 풀어 주세요.')
  const since = Number(q.since)
  const upto = q.upto === null || q.upto === undefined || q.upto === '' ? m.seq : Number(q.upto)
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(upto) || upto < since) throw new VaultError(400, 'bad_request', '잘못된 받기 범위예요.')
  const n = VAULT_LIMITS.pullPage
  const { results } = await db
    .prepare('SELECT id, version, seq, deleted, data FROM vault_items WHERE user_id = ?1 AND epoch = ?2 AND seq > ?3 AND seq <= ?4 ORDER BY seq LIMIT ?5')
    .bind(userId, epoch, since, upto, n + 1)
    .all<ItemRow>()
  return { items: results.slice(0, n).map((r) => ({ id: r.id, version: r.version, seq: r.seq, deleted: r.deleted === 1, data: r.data })), upto, more: results.length > n }
}

/**
 * 보내기: 지금 세대(누구나) 또는 준비 중인 세대(메인만). 지운 항목은 되살리지 않는다(gone), 같은 암호문을 다시 보내면 ok.
 * 세대·메인 확인을 쓰기와 같은 트랜잭션에 넣어, 열쇠를 바꾼 뒤 옛 세대로 쓰지 못하게 한다
 */
export async function pushVault(db: D1Like, userId: string, deviceId: string | null, body: unknown, now = Date.now()): Promise<VaultPushResult[]> {
  const b = isObj(body) ? body : {}
  const m = await needMeta(db, userId)
  const epoch = b.epoch
  if (epoch !== m.epoch && epoch !== m.staging_epoch) throw new VaultError(409, 'vault_epoch', '열쇠가 바뀌었어요. 다시 잠금을 풀어 주세요.')
  if (epoch === m.staging_epoch && (!deviceId || deviceId !== m.main_device)) throw new VaultError(403, 'vault_not_main', '메인 기기에서만 할 수 있어요.')
  const changes = b.changes
  if (!Array.isArray(changes) || changes.length > VAULT_LIMITS.batch) throw new VaultError(400, 'bad_request', `한 번에 ${VAULT_LIMITS.batch}건까지 보낼 수 있어요.`)

  const results: VaultPushResult[] = []
  const valid: Array<{ index: number; id: string; base: number; op: 'upsert' | 'delete'; data: string | null }> = []
  const seen = new Set<string>()
  changes.forEach((raw, index) => {
    const c = isObj(raw) ? raw : {}
    const id = isItemId(c.id) ? c.id : ''
    if (!id || seen.has(id)) return void (results[index] = { id, status: 'invalid', error: id ? '같은 항목이 두 번 있어요' : '형식' })
    seen.add(id)
    if (!Number.isSafeInteger(c.baseVersion) || (c.baseVersion as number) < 0) return void (results[index] = { id, status: 'invalid', error: 'baseVersion' })
    if (c.op === 'delete') return void valid.push({ index, id, base: c.baseVersion as number, op: 'delete', data: null })
    if (c.op !== 'upsert' || !isCipher(c.data)) return void (results[index] = { id, status: 'invalid', error: '암호문 형식' })
    valid.push({ index, id, base: c.baseVersion as number, op: 'upsert', data: c.data })
  })

  const { results: rows } = valid.length
    ? await db
        .prepare('SELECT id, version, seq, deleted, data FROM vault_items WHERE user_id = ?1 AND epoch = ?2 AND id IN (SELECT value FROM json_each(?3))')
        .bind(userId, epoch, JSON.stringify(valid.map((v) => v.id)))
        .all<ItemRow>()
    : { results: [] as ItemRow[] }
  const cur = new Map(rows.map((r) => [r.id, r]))
  const writes: Array<{ index: number; id: string; version: number; deleted: number; data: string | null }> = []
  let newRows = 0
  let addBytes = 0
  for (const v of valid) {
    const r = cur.get(v.id)
    const version = r?.version ?? 0
    const res = (status: VaultPushResult['status'], extra: Partial<VaultPushResult> = {}) => (results[v.index] = { id: v.id, status, ...extra })
    if (v.op === 'delete') {
      if (!r || r.deleted) res('ok', { version })
      else if (version !== v.base) res('conflict', { version })
      else writes.push({ index: v.index, id: v.id, version: version + 1, deleted: 1, data: null })
      continue
    }
    if (r?.deleted) res('gone', { version })
    else if (r && r.data === v.data) res('ok', { version })
    else if (version !== v.base) res('conflict', { version })
    else {
      if (!r) newRows++
      addBytes += v.data!.length - (r?.data?.length ?? 0)
      writes.push({ index: v.index, id: v.id, version: version + 1, deleted: 0, data: v.data })
    }
  }
  if (!writes.length) return results
  if (m.items + newRows > VAULT_LIMITS.items || (addBytes > 0 && m.bytes + addBytes > VAULT_LIMITS.bytes)) {
    for (const w of writes) results[w.index] = { id: w.id, status: 'limit', error: '서버 저장 한도를 넘었어요' }
    return results
  }

  const n = writes.length
  const payload = JSON.stringify(writes.map((w, i) => ({ i: i + 1, id: w.id, version: w.version, deleted: w.deleted, data: w.data })))
  // 지금 세대이거나, 준비 중인 세대면 메인 기기일 때만 (?2 세대, ?6 기기)
  const live = '(epoch = ?2 OR (staging_epoch = ?2 AND main_device = ?6))'
  try {
    const res = await db.batch([
      ...charge(db, userId, n, now),
      // 순번 예약 + 지금 세대면 마지막 순번 (SET의 식은 모두 바꾸기 전 값을 본다). 세대가 바뀌었으면 아무것도 하지 않는다
      db
        .prepare(`UPDATE vault_meta SET seq = seq + ?3, base_seq = CASE WHEN epoch = ?2 THEN seq + ?3 ELSE base_seq END, updated_at = ?4 WHERE user_id = ?1 AND ${live}`)
        .bind(userId, epoch, n, now, null, deviceId),
      db
        .prepare(
          `INSERT INTO vault_items (user_id, epoch, id, version, seq, deleted, data)
           SELECT ?1, ?2, json_extract(value, '$.id'), json_extract(value, '$.version'),
                  (SELECT seq FROM vault_meta WHERE user_id = ?1) - ?4 + json_extract(value, '$.i'),
                  json_extract(value, '$.deleted'), json_extract(value, '$.data')
           FROM json_each(?3) WHERE EXISTS (SELECT 1 FROM vault_meta WHERE user_id = ?1 AND ${live})
           ON CONFLICT (user_id, epoch, id) DO UPDATE SET version = excluded.version, seq = excluded.seq, deleted = excluded.deleted, data = excluded.data
           WHERE vault_items.version = excluded.version - 1`,
        )
        .bind(userId, epoch, payload, n, null, deviceId),
      db
        .prepare('SELECT id, version, seq, deleted, data FROM vault_items WHERE user_id = ?1 AND epoch = ?2 AND id IN (SELECT value FROM json_each(?3))')
        .bind(userId, epoch, JSON.stringify(writes.map((w) => w.id))),
    ])
    const got = new Map(((res[res.length - 1].results ?? []) as ItemRow[]).map((r) => [r.id, r]))
    for (const w of writes) {
      const r = got.get(w.id)
      const applied = r && r.version === w.version && (w.deleted ? r.deleted === 1 : r.data === w.data)
      results[w.index] = applied ? { id: w.id, status: 'ok', version: w.version } : { id: w.id, status: r?.deleted ? 'gone' : 'conflict', version: r?.version ?? 0 }
    }
    return results
  } catch (e) {
    const message = String((e as Error).message)
    const hit = budgetHit(e)
    if (hit) {
      for (const w of writes) results[w.index] = { id: w.id, status: 'limit', error: hit === 'global' ? GLOBAL_BUDGET_MESSAGE : BUDGET_MESSAGE }
      return results
    }
    if (message.includes('vault_usage')) {
      for (const w of writes) results[w.index] = { id: w.id, status: 'limit', error: '서버 저장 한도를 넘었어요' }
      return results
    }
    throw e
  }
}

/** 내 데이터 내려받기에 넣는 금고: 지금 세대의 암호문과 감싼 열쇠 (마스터·verifier는 없다) */
export async function exportVault(db: D1Like, userId: string): Promise<unknown> {
  const m = await readMeta(db, userId)
  if (!m) return null
  const { results } = await db
    .prepare('SELECT id, version, data FROM vault_items WHERE user_id = ?1 AND epoch = ?2 AND deleted = 0 ORDER BY seq')
    .bind(userId, m.epoch)
    .all<{ id: string; version: number; data: string }>()
  return { vaultId: m.vault_id, epoch: m.epoch, keys: JSON.parse(m.keys), items: results }
}
