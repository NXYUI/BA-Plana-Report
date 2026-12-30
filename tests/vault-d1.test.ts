// 상대 기록 금고 서버(worker/vault.ts)를 로컬 D1(실제 SQLite, 마이그레이션 그대로)로 확인한다:
// 기기 묶기, 켜기, 낙관적 동시성(충돌·지운 항목·같은 암호문), 세대 확인, 메인 전용 작업, 열쇠 새로 만들기(따라잡기 확인), 끄기, 사용량 트리거

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { D1Like } from '../worker/d1Repo'
import { startLocalD1 } from './local-d1'
import {
  VaultError,
  claimMain,
  deleteVault,
  finishRekey,
  listDevices,
  pullVault,
  pushVault,
  registerDevice,
  removeDevice,
  saveVaultKeys,
  setupVault,
  startRekey,
  vaultState,
} from '../worker/vault'
import type { VaultKeys } from '../src/core/vault/model'

let db: D1Like
let dispose: (() => Promise<void>) | undefined

beforeAll(async () => {
  ;({ db, dispose } = await startLocalD1('ba-vault-'))
}, 180_000)
afterAll(async () => {
  await dispose?.()
})

let n = 0
async function user(): Promise<string> {
  const id = `u-${Date.now()}-${n++}`
  await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, `d-${id}`, 'tester', Date.now()).run()
  return id
}
/** 세션 하나 (기기에 아직 묶이지 않음) */
async function session(userId: string): Promise<{ tokenHash: string; userId: string; deviceId: string | null }> {
  const tokenHash = `t-${n++}-${Math.random()}`
  await db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)').bind(tokenHash, userId, 'c', Date.now(), Date.now() + 1e9).run()
  return { tokenHash, userId, deviceId: null }
}
async function device(userId: string) {
  const s = await session(userId)
  const r = await registerDevice(db, s, { name: '테스트 기기' })
  return { ...s, deviceId: r.deviceId, secret: r.secret }
}

const hex = (bytes: Uint8Array) => [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('')
/** 증명 하나와 그 verifier (서버는 SHA-256만 갖는다) */
async function proofPair(): Promise<{ proof: string; verifier: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(32))
  return { proof: hex(raw), verifier: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', raw))) }
}
const keys = (tag = 'a'): VaultKeys => ({ v: 1, kdf: { alg: 'PBKDF2-SHA256', iter: 600_000, salt: 'c2FsdHNhbHRzYWx0' }, pw: `pw${tag}`, rc: `rc${tag}` })
const id = (c: string) => c.repeat(64).slice(0, 64)
const status = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof VaultError ? `${e.status} ${e.code}` : String(e)
  }
}

describe('기기 (worker/vault.ts)', () => {
  it('세션을 한 번 묶고, 같은 기기는 id·비밀로 다시 묶고, 비밀이 틀리면 새 기기', async () => {
    const uid = await user()
    const a = await device(uid)
    expect(a.secret).toBeTruthy()
    // 이미 묶인 세션: 그 기기, 비밀은 다시 주지 않는다
    expect(await registerDevice(db, a, { name: 'x' })).toEqual({ deviceId: a.deviceId, secret: null })
    // 다시 로그인한 같은 브라우저
    const s2 = await session(uid)
    expect((await registerDevice(db, s2, { deviceId: a.deviceId, secret: a.secret })).deviceId).toBe(a.deviceId)
    // 비밀이 틀리면 다른 기기인 척할 수 없다
    const s3 = await session(uid)
    const other = await registerDevice(db, s3, { deviceId: a.deviceId, secret: 'wrong' })
    expect(other.deviceId).not.toBe(a.deviceId)
    expect(other.secret).toBeTruthy()
    // 다른 사용자의 기기 id로도 안 된다
    const s4 = await session(await user())
    expect((await registerDevice(db, s4, { deviceId: a.deviceId, secret: a.secret })).deviceId).not.toBe(a.deviceId)
    const list = await listDevices(db, uid, a.deviceId)
    expect(list).toHaveLength(2)
    expect(list.filter((d) => d.current).map((d) => d.id)).toEqual([a.deviceId])
  })

  it('같은 세션이 동시에 여러 번 등록해도 기기는 하나, 기기 수 제한은 넘지 않는다', async () => {
    const uid = await user()
    const s = await session(uid)
    const got = await Promise.all(Array.from({ length: 5 }, () => registerDevice(db, s, { name: '동시' })))
    expect(new Set(got.map((g) => g.deviceId)).size).toBe(1)
    expect(got.filter((g) => g.secret).length).toBe(1)
    const n = await db.prepare('SELECT count(*) AS n FROM devices WHERE user_id = ?').bind(uid).first<{ n: number }>()
    expect(n?.n).toBe(1)
    // 이미 20대면 새 기기를 만들지 않는다
    for (let i = 1; i < 20; i++) await db.prepare('INSERT INTO devices (id, user_id, secret_hash, name, created_at, last_seen) VALUES (?, ?, ?, ?, 0, 0)').bind(crypto.randomUUID(), uid, 'x', `d${i}`).run()
    expect(await status(registerDevice(db, await session(uid), { name: '넘침' }))).toBe('409 devices_full')
  })

  it('기기 빼기: 그 기기의 세션을 끝내고, 메인이었으면 메인이 빈다. 이 기기는 뺄 수 없다', async () => {
    const uid = await user()
    const a = await device(uid)
    const b = await device(uid)
    const { verifier } = await proofPair()
    await setupVault(db, uid, b.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier })
    expect(await status(removeDevice(db, uid, a.deviceId, a.deviceId))).toBe('400 device_current')
    await removeDevice(db, uid, b.deviceId, a.deviceId)
    const left = await db.prepare('SELECT count(*) AS n FROM sessions WHERE token_hash = ?').bind(b.tokenHash).first<{ n: number }>()
    expect(left?.n).toBe(0)
    expect((await vaultState(db, uid)) as { mainDevice: string | null }).toMatchObject({ mainDevice: null })
  })
})

describe('금고 (worker/vault.ts)', () => {
  it('켜기·보내기·받기: 충돌, 같은 암호문 다시 보내기, 지운 항목은 되살리지 않음, 다른 세대는 거절', async () => {
    const uid = await user()
    const a = await device(uid)
    const { verifier } = await proofPair()
    const vaultId = crypto.randomUUID()
    const s = await setupVault(db, uid, a.deviceId, { vaultId, keys: keys(), verifier })
    expect(s).toMatchObject({ on: true, vaultId, epoch: 1, mainDevice: a.deviceId })
    // 다른 기기가 다른 금고로 켜려 하면 거절 (먼저 켠 금고를 쓴다)
    const b = await device(uid)
    expect(await status(setupVault(db, uid, b.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier }))).toBe('409 vault_exists')

    const r1 = await pushVault(db, uid, b.deviceId, {
      epoch: 1,
      changes: [
        { id: id('a'), baseVersion: 0, op: 'upsert', data: 'AAAA' },
        { id: id('b'), baseVersion: 0, op: 'upsert', data: 'BBBB' },
      ],
    })
    expect(r1.map((r) => r.status)).toEqual(['ok', 'ok'])
    // 같은 암호문 다시 보내기(응답 유실) = ok, 옛 기준 버전으로 다른 내용 = 충돌
    const r2 = await pushVault(db, uid, a.deviceId, {
      epoch: 1,
      changes: [
        { id: id('a'), baseVersion: 0, op: 'upsert', data: 'AAAA' },
        { id: id('b'), baseVersion: 0, op: 'upsert', data: 'CCCC' },
      ],
    })
    expect(r2.map((r) => r.status)).toEqual(['ok', 'conflict'])
    // 지우고 나면 되살리지 않는다
    expect((await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('b'), baseVersion: 1, op: 'delete' }] }))[0].status).toBe('ok')
    expect((await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('b'), baseVersion: 2, op: 'upsert', data: 'DDDD' }] }))[0].status).toBe('gone')

    const pulled = await pullVault(db, uid, { epoch: 1, since: 0, upto: null })
    expect(pulled.items.map((i) => [i.id[0], i.deleted])).toEqual([
      ['a', false],
      ['b', true],
    ])
    // 받은 끝 순번부터는 새것이 없다
    expect((await pullVault(db, uid, { epoch: 1, since: pulled.upto, upto: null })).items).toEqual([])
    expect(await status(pullVault(db, uid, { epoch: 2, since: 0, upto: null }))).toBe('409 vault_epoch')
    expect(await status(pushVault(db, uid, a.deviceId, { epoch: 2, changes: [] }))).toBe('409 vault_epoch')
    // 형식이 틀린 항목은 그 항목만 거절
    const bad = await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: 'nothex', baseVersion: 0, op: 'upsert', data: 'A' }, { id: id('c'), baseVersion: 0, op: 'upsert', data: 'not base64!' }] })
    expect(bad.map((r) => r.status)).toEqual(['invalid', 'invalid'])
    // 사용량: 행 2개 (삭제 표시 포함)
    const usage = await db.prepare('SELECT items, bytes FROM vault_meta WHERE user_id = ?').bind(uid).first<{ items: number; bytes: number }>()
    expect(usage).toEqual({ items: 2, bytes: 4 })
  })

  it('메인 전용 작업은 메인 기기 + 맞는 증명, 메인 넘겨받기는 증명으로', async () => {
    const uid = await user()
    const a = await device(uid)
    const b = await device(uid)
    const { proof, verifier } = await proofPair()
    const wrong = (await proofPair()).proof
    await setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier })
    expect(await status(saveVaultKeys(db, uid, b.deviceId, { proof, epoch: 1, keys: keys('b') }))).toBe('403 vault_not_main')
    expect(await status(saveVaultKeys(db, uid, a.deviceId, { proof: wrong, epoch: 1, keys: keys('b') }))).toBe('403 vault_proof')
    expect(await saveVaultKeys(db, uid, a.deviceId, { proof, epoch: 1, keys: keys('b') })).toMatchObject({ keys: { pw: 'pwb' } })
    expect(await status(claimMain(db, uid, b.deviceId, { proof: wrong }))).toBe('403 vault_proof')
    expect(await claimMain(db, uid, b.deviceId, { proof })).toMatchObject({ mainDevice: b.deviceId })
    expect(await status(deleteVault(db, uid, a.deviceId, { proof }))).toBe('403 vault_not_main')
    await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('e'), baseVersion: 0, op: 'upsert', data: 'EEEE' }] })
    await deleteVault(db, uid, b.deviceId, { proof })
    expect(await vaultState(db, uid)).toEqual({ on: false })
    const rows = await db.prepare('SELECT count(*) AS n FROM vault_items WHERE user_id = ?').bind(uid).first<{ n: number }>()
    expect(rows?.n).toBe(0)
  })

  it('열쇠 새로 만들기: 새 세대에 올리고, 그사이 옛 세대가 바뀌었으면 마치기를 거절, 따라잡은 뒤에는 한 번에 바꾸고 옛 행을 지운다', async () => {
    const uid = await user()
    const a = await device(uid)
    const b = await device(uid)
    const old = await proofPair()
    const next = await proofPair()
    await setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier: old.verifier })
    await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('1'), baseVersion: 0, op: 'upsert', data: 'b2xk' }] })
    const caught = (await vaultState(db, uid)) as { baseSeq: number }

    expect(await startRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, keys: keys('n'), verifier: next.verifier })).toMatchObject({ epoch: 1, staging: { epoch: 2 } })
    // 준비 중인 세대에는 메인만 쓴다
    expect(await status(pushVault(db, uid, b.deviceId, { epoch: 2, changes: [] }))).toBe('403 vault_not_main')
    await pushVault(db, uid, a.deviceId, { epoch: 2, changes: [{ id: id('2'), baseVersion: 0, op: 'upsert', data: 'bmV3' }] })
    // 그사이 다른 기기가 옛 세대에 썼다
    await pushVault(db, uid, b.deviceId, { epoch: 1, changes: [{ id: id('3'), baseVersion: 0, op: 'upsert', data: 'bGF0ZQ' }] })
    expect(await status(finishRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, baseSeq: caught.baseSeq }))).toBe('409 vault_behind')
    // 따라잡았다(지금 세대의 마지막 순번)
    const now = (await vaultState(db, uid)) as { baseSeq: number }
    await pushVault(db, uid, a.deviceId, { epoch: 2, changes: [{ id: id('4'), baseVersion: 0, op: 'upsert', data: 'Y2F1Z2h0' }] })
    const done = await finishRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, baseSeq: now.baseSeq })
    expect(done).toMatchObject({ epoch: 2, staging: null, keys: { pw: 'pwn' } })
    // 응답을 못 받고 다시 불러도 성공
    expect(await finishRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, baseSeq: now.baseSeq })).toMatchObject({ epoch: 2 })
    const left = await db.prepare('SELECT epoch, count(*) AS n FROM vault_items WHERE user_id = ? GROUP BY epoch').bind(uid).all<{ epoch: number; n: number }>()
    expect(left.results).toEqual([{ epoch: 2, n: 2 }])
    // 옛 세대로는 더 쓰지 못하고, 이제 증명은 새 것
    expect(await status(pushVault(db, uid, b.deviceId, { epoch: 1, changes: [] }))).toBe('409 vault_epoch')
    expect(await status(saveVaultKeys(db, uid, a.deviceId, { proof: old.proof, epoch: 2, keys: keys() }))).toBe('403 vault_proof')
    const usage = await db.prepare('SELECT items FROM vault_meta WHERE user_id = ?').bind(uid).first<{ items: number }>()
    expect(usage?.items).toBe(2)
  })

  it('비밀번호를 바꾸거나 메인을 넘기면 준비 중인 열쇠 새로 만들기는 취소된다', async () => {
    const uid = await user()
    const a = await device(uid)
    const old = await proofPair()
    const next = await proofPair()
    await setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier: old.verifier })
    await startRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, keys: keys('n'), verifier: next.verifier })
    await pushVault(db, uid, a.deviceId, { epoch: 2, changes: [{ id: id('5'), baseVersion: 0, op: 'upsert', data: 'eA' }] })
    await saveVaultKeys(db, uid, a.deviceId, { proof: old.proof, epoch: 1, keys: keys('p') })
    expect(await vaultState(db, uid)).toMatchObject({ epoch: 1, staging: null })
    expect(await status(finishRekey(db, uid, a.deviceId, { proof: old.proof, epoch: 2, baseSeq: 0 }))).toBe('409 vault_epoch')
    const rows = await db.prepare('SELECT count(*) AS n FROM vault_items WHERE user_id = ?').bind(uid).first<{ n: number }>()
    expect(rows?.n).toBe(0)
  })

  it('하루 쓰기 예산은 금고·계정과 따로(Discord 키): 끄거나 계정을 지웠다 다시 만들어도 그날 쓴 양이 남고, 지우기는 세지 않는다', async () => {
    const uid = await user()
    const a = await device(uid)
    const { proof, verifier } = await proofPair()
    const budget = async () => (await db.prepare('SELECT writes FROM vault_budget WHERE key = ?').bind(`d-${uid}`).first<{ writes: number }>())?.writes
    await setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier })
    await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('a'), baseVersion: 0, op: 'upsert', data: 'YQ' }] })
    // 그날 거의 다 썼다: 6000건까지는 들어가고 그다음은 한도
    await db.prepare('UPDATE vault_budget SET writes = 5999 WHERE key = ?').bind(`d-${uid}`).run()
    expect((await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('b'), baseVersion: 0, op: 'upsert', data: 'Yg' }] }))[0].status).toBe('ok')
    expect((await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('c'), baseVersion: 0, op: 'upsert', data: 'Yw' }] }))[0]).toMatchObject({ status: 'limit' })
    // 예산이 바닥나도 끄기(지우기)는 된다
    await deleteVault(db, uid, a.deviceId, { proof })
    expect(await vaultState(db, uid)).toEqual({ on: false })
    // 끄고 다시 켜도 그날 쓴 양이 남는다
    expect(await status(setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier }))).toBe('429 vault_budget')
    // 계정을 지웠다 같은 Discord로 다시 만들어도 남는다
    await db.prepare('DELETE FROM users WHERE id = ?').bind(uid).run()
    const again = `${uid}-again`
    await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(again, `d-${uid}`, 'tester', Date.now()).run()
    // (기기 등록도 예산을 쓴다: 그날은 새 기기도 묶지 못한다)
    expect(await status(registerDevice(db, await session(again), { name: '다시' }))).toBe('429 vault_budget')
    expect(await status(setupVault(db, again, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier }))).toBe('429 vault_budget')
    expect(await budget()).toBe(6000)
  })

  it('계정을 지우면 기기·금고도 함께 지워진다', async () => {
    const uid = await user()
    const a = await device(uid)
    const { verifier } = await proofPair()
    await setupVault(db, uid, a.deviceId, { vaultId: crypto.randomUUID(), keys: keys(), verifier })
    await pushVault(db, uid, a.deviceId, { epoch: 1, changes: [{ id: id('9'), baseVersion: 0, op: 'upsert', data: 'eQ' }] })
    await db.prepare('DELETE FROM users WHERE id = ?').bind(uid).run()
    for (const t of ['devices', 'vault_meta', 'vault_items']) {
      const r = await db.prepare(`SELECT count(*) AS n FROM ${t} WHERE user_id = ?`).bind(uid).first<{ n: number }>()
      expect(r?.n, t).toBe(0)
    }
  })
})
