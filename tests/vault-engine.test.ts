// 상대 기록 금고: 암호 도구와 기기 쪽 동기화 규칙. 두 기기(각자 저장소)와 메모리 서버(worker/vault.ts와 같은 쓰기 규칙)로
// 정상 흐름과 어려운 경우(연결 풀었다 다시 연결, 아직 없는 전투를 가리키는 연결, 동시 수정, 응답 유실, 열쇠를 바꾼 뒤 다른 기기의 편집)를 재현한다.

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AppService, type NewBattle } from '../src/core/service'
import { isDataPath, type Storage } from '../src/core/storage'
import { freshMeta, runSync, type SyncMeta } from '../src/core/sync/engine'
import { MemoryRepo } from '../src/core/sync/memoryRepo'
import { handlePull, handlePush } from '../src/core/sync/server'
import {
  buildKeys,
  deriveKeyset,
  itemAad,
  itemIdOf,
  newMaster,
  newRecoveryCode,
  open,
  parseRecoveryCode,
  passwordProblem,
  seal,
  unlockWithPassword,
  unlockWithRecovery,
} from '../src/core/vault/crypto'
import { freshVaultMeta, runVaultSync, uploadVaultEpoch, type VaultCipher, type VaultMetaStore, type VaultShadowEntry, type VaultSyncMeta, type VaultTransport } from '../src/core/vault/engine'
import type { VaultPushChange, VaultPushResult } from '../src/core/vault/model'
import { normalizeVaultPatch } from '../src/core/vault/items'
import { EXCLUDED } from '../src/shared/opponents'
import type { BattleSide, Roster } from '../src/shared/types'

class MemStorage implements Storage {
  files = new Map<string, Uint8Array>()
  async readJson<T>(rel: string, fallback: T): Promise<T> {
    const f = this.files.get(rel)
    return f ? (JSON.parse(new TextDecoder().decode(f)) as T) : fallback
  }
  async writeJson(rel: string, value: unknown) {
    await this.writeFile(rel, JSON.stringify(value))
  }
  async readFile(rel: string) {
    return this.files.get(rel) ?? null
  }
  async writeFile(rel: string, data: string | Uint8Array) {
    if (!isDataPath(rel)) throw new Error(rel)
    this.files.set(rel, typeof data === 'string' ? new TextEncoder().encode(data) : data)
  }
  async removeFile(rel: string) {
    this.files.delete(rel)
  }
  async fileExists(rel: string) {
    return this.files.has(rel)
  }
  async listFiles() {
    return [...this.files.keys()]
  }
  async replaceAll(files: Map<string, Uint8Array>) {
    this.files = new Map(files)
    return null
  }
}

/** 메모리 금고 서버: worker/vault.ts pushVault와 같은 규칙 (기준 버전, 같은 암호문 ok, 지운 항목 gone, 세대 확인) */
class MemVault {
  epoch = 1
  seq = 0
  rows = new Map<string, { epoch: number; id: string; version: number; seq: number; deleted: boolean; data: string | null }>()
  pull(epoch: number, since: number, upto: number | null) {
    if (epoch !== this.epoch) throw Object.assign(new Error('세대'), { code: 'vault_epoch' })
    const end = upto ?? this.seq
    const items = [...this.rows.values()]
      .filter((r) => r.epoch === epoch && r.seq > since && r.seq <= end)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, 3)
    return { items: items.map(({ id, version, seq, deleted, data }) => ({ id, version, seq, deleted, data })), upto: end, more: items.length === 3 }
  }
  push(epoch: number, changes: VaultPushChange[]): VaultPushResult[] {
    if (epoch !== this.epoch) throw Object.assign(new Error('세대'), { code: 'vault_epoch' })
    return changes.map((c) => {
      const k = `${epoch}|${c.id}`
      const r = this.rows.get(k)
      const version = r?.version ?? 0
      if (c.op === 'delete') {
        if (!r || r.deleted) return { id: c.id, status: 'ok', version }
        if (version !== c.baseVersion) return { id: c.id, status: 'conflict', version }
        this.rows.set(k, { ...r, version: version + 1, seq: ++this.seq, deleted: true, data: null })
        return { id: c.id, status: 'ok', version: version + 1 }
      }
      if (r?.deleted) return { id: c.id, status: 'gone', version }
      if (r && r.data === c.data) return { id: c.id, status: 'ok', version }
      if (version !== c.baseVersion) return { id: c.id, status: 'conflict', version }
      this.rows.set(k, { epoch, id: c.id, version: version + 1, seq: ++this.seq, deleted: false, data: c.data! })
      return { id: c.id, status: 'ok', version: version + 1 }
    })
  }
  /** 열쇠 새로 만들기를 흉내: 새 세대로 바꾸고 옛 행을 지운다 */
  switchTo(epoch: number) {
    this.epoch = epoch
    for (const [k, r] of this.rows) if (r.epoch !== epoch) this.rows.delete(k)
  }
  count(epoch = this.epoch) {
    return [...this.rows.values()].filter((r) => r.epoch === epoch).length
  }
}

const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

function vaultTransport(server: MemVault, faults: { losePushResponse?: boolean } = {}): VaultTransport {
  return {
    async pull(epoch, since, upto) {
      return wire(server.pull(epoch, since, upto))
    },
    async push(epoch, changes) {
      const res = wire(server.push(epoch, wire(changes)))
      if (faults.losePushResponse) {
        faults.losePushResponse = false
        throw new Error('응답 유실')
      }
      return res
    },
  }
}

async function cipherOf(master: Uint8Array, userId: string, vaultId: string, epoch: number): Promise<VaultCipher> {
  const keys = await deriveKeyset(master, vaultId)
  return {
    itemId: (key) => itemIdOf(keys, key),
    seal: (id, text) => seal(keys.enc, itemAad(userId, vaultId, epoch, id), text),
    open: (id, data) => open(keys.enc, itemAad(userId, vaultId, epoch, id), data),
  }
}

class MemVaultMeta implements VaultMetaStore {
  constructor(public meta: VaultSyncMeta) {}
  async load() {
    return structuredClone(this.meta)
  }
  async save(m: VaultSyncMeta) {
    this.meta = structuredClone(m)
  }
}

const ROSTER: Roster = {
  syncedAt: null,
  students: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'].map((key, i) => ({
    key,
    ids: [Number(key)],
    name: `학생${key}`,
    baseName: `학생${key}`,
    variant: null,
    squad: i % 6 < 4 ? ('striker' as const) : ('special' as const),
    released: { jp: true, global: true },
    aliases: [],
    order: i,
    icons: [],
    refs: [],
  })),
}

const USER = 'u1'
const VAULT = '11111111-2222-4333-8444-555555555555'

/** 기기 하나: 기본 동기화(전투)와 금고 동기화(상대 기록) */
async function device(repo: MemoryRepo, server: MemVault, master: Uint8Array) {
  const storage = new MemStorage()
  await storage.writeJson('roster.json', ROSTER)
  const service = new AppService(storage)
  let syncMeta: SyncMeta = freshMeta(USER)
  const mainLocal = { snapshot: () => service.syncSnapshot(), apply: (items: Parameters<AppService['applySyncPatch']>[0], o: { reset?: boolean }) => service.applySyncPatch(items, o) }
  const mainTransport = {
    pull: async (since: number, upto: number | null) => wire(await handlePull(repo, USER, since, upto, 3)),
    push: async (changes: Parameters<typeof handlePush>[2]) => wire(await handlePush(repo, USER, wire(changes))),
  }
  const meta = new MemVaultMeta(freshVaultMeta(USER, VAULT, server.epoch))
  const faults: { losePushResponse?: boolean } = {}
  let cipher = await cipherOf(master, USER, VAULT, server.epoch)
  const vaultLocal = {
    snapshot: () => service.vaultSnapshot(),
    // 데스크톱 앱은 IPC 너머에서 다시 검사한다: 엔진이 만든 목록은 그대로 통과해야 한다
    apply: (items: Parameters<AppService['applyVaultPatch']>[0], o: { reset?: boolean }) => {
      const wire = JSON.parse(JSON.stringify(items)) as unknown
      const checked = normalizeVaultPatch(wire)
      expect(checked).toEqual(wire)
      return service.applyVaultPatch(checked, o)
    },
  }
  return {
    service,
    meta,
    faults,
    async syncBattles() {
      await runSync(mainLocal, mainTransport, { load: async () => structuredClone(syncMeta), save: async (m) => void (syncMeta = structuredClone(m)) })
    },
    syncVault: () => runVaultSync(vaultLocal, vaultTransport(server, faults), cipher, meta),
    /** 다른 기기: 새 비밀번호로 잠금을 풀고 새 세대를 해시로 다시 맞춘다 */
    async rekeyTo(nextMaster: Uint8Array, epoch: number) {
      cipher = await cipherOf(nextMaster, USER, VAULT, epoch)
      meta.meta = { ...meta.meta, epoch, mode: 'rebase', cursor: 0, outbox: null }
    },
    /** 메인: 새 세대에 올리고(서버가 세대를 바꾸기 전), 바뀐 뒤 그 상태로 이어 간다 */
    async uploadEpoch(nextMaster: Uint8Array, epoch: number) {
      const next = await cipherOf(nextMaster, USER, VAULT, epoch)
      let progress: Record<string, VaultShadowEntry> = {}
      const res = await uploadVaultEpoch(vaultLocal, vaultTransport(server, faults), next, epoch, meta.meta, progress, async (p) => void (progress = p))
      return {
        res,
        finish() {
          cipher = next
          meta.meta = { ...meta.meta, epoch, shadow: progress, cursor: server.seq, mode: 'normal', outbox: null }
        },
      }
    },
    async opponents() {
      return service.getOpponents()
    },
  }
}

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', damage: number): BattleSide => ({
  role,
  outcome,
  slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 1), damage: damage + i })),
})
const newBattle = (seasonId: string, label: string, damage = 100): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(label).digest('hex'),
  panelHash: 'ab',
  left: side('attack', 'win', damage),
  right: side('defense', 'lose', damage),
})

/** 두 기기, 같은 시즌의 전투 두 판을 기본 동기화로 나눠 가진 상태 */
async function pair() {
  const repo = new MemoryRepo()
  const server = new MemVault()
  const master = newMaster()
  const a = await device(repo, server, master)
  const b = await device(repo, server, master)
  const season = (await a.service.createSeason('시즌 A')).id
  const b1 = (await a.service.saveBattle(newBattle(season, 'b1'), null)).record!.id
  const b2 = (await a.service.saveBattle(newBattle(season, 'b2', 300), null)).record!.id
  await a.syncBattles()
  await b.syncBattles()
  return { repo, server, master, a, b, season, b1, b2 }
}

describe('금고 암호 도구', () => {
  it('비밀번호·복구 코드로 감싼 마스터를 풀고, 틀리면 null', async () => {
    const master = newMaster()
    const code = newRecoveryCode()
    expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{1,4}){6}$/)
    const keys = await buildKeys({ master, vaultId: VAULT, epoch: 1, password: '파란 하늘 아래 전술대항전', recovery: code, iterations: 1000 })
    expect([...(await unlockWithPassword(keys, VAULT, 1, '파란 하늘 아래 전술대항전'))!]).toEqual([...master])
    expect(await unlockWithPassword(keys, VAULT, 1, '파란 하늘 아래 전술대항전!')).toBeNull()
    // 다른 세대·금고로 옮겨 붙인 열쇠는 풀리지 않는다
    expect(await unlockWithPassword(keys, VAULT, 2, '파란 하늘 아래 전술대항전')).toBeNull()
    // 복구 코드는 소문자·띄어쓰기·헷갈리는 글자를 받아 준다
    const typed = code.toLowerCase().replace(/-/g, ' ').replace(/1/g, 'l').replace(/0/g, 'o')
    expect([...(await unlockWithRecovery(keys, VAULT, 1, typed))!]).toEqual([...master])
    expect(await unlockWithRecovery(keys, VAULT, 1, newRecoveryCode())).toBeNull()
    expect(parseRecoveryCode('ABCD')).toBeNull()
    // 비밀번호만 바꾸면 복구 코드 쪽은 그대로
    const changed = await buildKeys({ master, vaultId: VAULT, epoch: 1, password: '새로 정한 긴 비밀번호입니다', current: keys, iterations: 1000 })
    expect(changed.rc).toBe(keys.rc)
    expect(changed.pw).not.toBe(keys.pw)
  })

  it('항목 암호문: 같은 평문도 매번 다르고(무작위 IV), 다른 자리(AAD)로 옮기면 풀리지 않는다', async () => {
    const ks = await deriveKeyset(newMaster(), VAULT)
    const id = await itemIdOf(ks, 'o:x')
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(await itemIdOf(ks, 'o:x')).toBe(id)
    const aad = itemAad(USER, VAULT, 1, id)
    const c1 = await seal(ks.enc, aad, '{"a":1}')
    const c2 = await seal(ks.enc, aad, '{"a":1}')
    expect(c1).not.toBe(c2)
    expect(await open(ks.enc, aad, c1)).toBe('{"a":1}')
    expect(await open(ks.enc, itemAad(USER, VAULT, 1, await itemIdOf(ks, 'o:y')), c1)).toBeNull()
    expect(await open(ks.enc, itemAad('u2', VAULT, 1, id), c1)).toBeNull()
    expect(await open((await deriveKeyset(newMaster(), VAULT)).enc, aad, c1)).toBeNull()
    expect(ks.verifier).not.toBe(ks.proof)
  })

  it('비밀번호 규칙: 12자 이상, 같은 글자 반복·흔한 비밀번호는 막는다', () => {
    expect(passwordProblem('짧은비번')).toMatch(/12자/)
    expect(passwordProblem('aaaaaaaaaaaaaa')).toMatch(/반복/)
    expect(passwordProblem('password1234')).toMatch(/흔한/)
    expect(passwordProblem('1234567890123')).toMatch(/흔한/)
    expect(passwordProblem('나만 아는 전술대항전 문장')).toBeNull()
  })
})

describe('금고 동기화', () => {
  it('한 기기에서 만든 상대·연결·익명 뺌이 다른 기기로 오고, 서버에는 평문이 없다', async () => {
    const { server, a, b, season, b1, b2 } = await pair()
    const { id: opp } = await a.service.saveOpponent({ seasonId: season, name: '몰루몰루', note: '주말 밤 방덱 자주 바꿈' })
    await a.service.linkBattle(b1, opp)
    await a.service.linkBattle(b2, EXCLUDED)
    await a.syncVault()
    expect(server.count()).toBe(3)
    const raw = JSON.stringify([...server.rows.values()])
    expect(raw).not.toContain('몰루')
    expect(raw).not.toContain(b1)
    await b.syncVault()
    const got = await b.opponents()
    expect(got.opponents.map((o) => [o.name, o.note])).toEqual([['몰루몰루', '주말 밤 방덱 자주 바꿈']])
    expect(got.links).toEqual({ [b1]: opp })
    expect(got.excluded).toEqual([b2])
  })

  it('연결을 풀면 없음 상태로 남아, 같은 전투를 다시 연결할 수 있다', async () => {
    const { a, b, season, b1 } = await pair()
    const { id: opp } = await a.service.saveOpponent({ seasonId: season, name: '아로나', note: '' })
    await a.service.linkBattle(b1, opp)
    await a.syncVault()
    await b.syncVault()
    await b.service.linkBattle(b1, null)
    await b.syncVault()
    await a.syncVault()
    expect((await a.opponents()).links).toEqual({})
    await a.service.linkBattle(b1, opp)
    await a.syncVault()
    await b.syncVault()
    expect((await b.opponents()).links).toEqual({ [b1]: opp })
  })

  it('아직 이 기기에 없는 전투를 가리키는 연결은 맡아 두었다가, 전투가 오면 적용한다', async () => {
    const { a, b, season } = await pair()
    const late = (await a.service.saveBattle(newBattle(season, 'late', 500), null)).record!.id
    const { id: opp } = await a.service.saveOpponent({ seasonId: season, name: '프라나', note: '' })
    await a.service.linkBattle(late, opp)
    await a.syncBattles()
    await a.syncVault()
    // B는 전투를 받기 전에 금고부터
    const r1 = await b.syncVault()
    expect(r1.parked).toBe(1)
    expect((await b.opponents()).links).toEqual({})
    // 맡아 둔 연결을 지운 것으로 보고 서버에 "없음"을 올리지 않는다
    await a.syncVault()
    expect((await a.opponents()).links).toEqual({ [late]: opp })
    await b.syncBattles()
    await b.syncVault()
    expect((await b.opponents()).links).toEqual({ [late]: opp })
    expect(b.meta.meta.parked).toEqual({})
  })

  it('두 기기가 같은 상대를 고치면 나중에 올린 쪽이 남고, 지운 상대는 다른 기기에서도 지워진다', async () => {
    const { a, b, season, b1 } = await pair()
    const { id: opp } = await a.service.saveOpponent({ seasonId: season, name: '시로코', note: '처음' })
    await a.service.linkBattle(b1, opp)
    await a.syncVault()
    await b.syncVault()
    await a.service.saveOpponent({ id: opp, seasonId: season, name: '시로코', note: 'A가 고침' })
    await b.service.saveOpponent({ id: opp, seasonId: season, name: '시로코', note: 'B가 고침' })
    await a.syncVault()
    await b.syncVault()
    await a.syncVault()
    expect((await a.opponents()).opponents[0].note).toBe('B가 고침')
    expect((await b.opponents()).opponents[0].note).toBe('B가 고침')
    await b.service.deleteOpponent(opp)
    await b.syncVault()
    await a.syncVault()
    expect((await a.opponents()).opponents).toEqual([])
    expect((await a.opponents()).links).toEqual({})
  })

  it('보내기 응답을 잃어도 같은 암호문을 다시 보내 충돌 없이 끝난다', async () => {
    const { server, a, b, season } = await pair()
    await a.service.saveOpponent({ seasonId: season, name: '호시노', note: '' })
    a.faults.losePushResponse = true
    await expect(a.syncVault()).rejects.toThrow('응답 유실')
    const outbox = a.meta.meta.outbox!
    expect(Object.keys(outbox)).toHaveLength(1)
    const report = await a.syncVault()
    expect(report.unresolved).toBe(false)
    expect(server.count()).toBe(1)
    await b.syncVault()
    expect((await b.opponents()).opponents.map((o) => o.name)).toEqual(['호시노'])
  })

  it('열쇠를 새로 만든 뒤: 다른 기기가 오프라인으로 고친 것은 남고, 그사이 지운 상대는 지워진다', async () => {
    const { server, a, b, season, b1 } = await pair()
    const { id: keep } = await a.service.saveOpponent({ seasonId: season, name: '유우카', note: '' })
    const { id: drop } = await a.service.saveOpponent({ seasonId: season, name: '노아', note: '' })
    await a.service.linkBattle(b1, keep)
    await a.syncVault()
    await b.syncVault()
    // B가 오프라인으로 메모를 고친다
    await b.service.saveOpponent({ id: keep, seasonId: season, name: '유우카', note: 'B의 오프라인 메모' })
    // A가 상대 하나를 지우고 열쇠를 새로 만든다 (새 세대에 살아 있는 것만 올림)
    await a.service.deleteOpponent(drop)
    await a.syncVault()
    const next = newMaster()
    // 준비 세대에 올린다 (메모리 서버는 준비 세대를 따로 두지 않으므로 세대를 먼저 바꾼다)
    server.epoch = 2
    const up = await a.uploadEpoch(next, 2)
    expect(up.res).toEqual({ limited: 0, conflict: false })
    server.switchTo(2)
    up.finish()
    expect(server.count(2)).toBe(2)
    // B는 새 비밀번호로 잠금을 풀고 해시로 다시 맞춘다
    await b.rekeyTo(next, 2)
    await b.syncVault()
    const got = await b.opponents()
    expect(got.opponents.map((o) => [o.name, o.note])).toEqual([['유우카', 'B의 오프라인 메모']])
    expect(got.links).toEqual({ [b1]: keep })
    await a.syncVault()
    expect((await a.opponents()).opponents.map((o) => o.note)).toEqual(['B의 오프라인 메모'])
  })

  it('새 세대가 통째로 비어 있으면 해시로 다시 맞출 때 이 기기 기록을 지우지 않는다', async () => {
    const { server, a, season } = await pair()
    await a.service.saveOpponent({ seasonId: season, name: '아루', note: '' })
    await a.syncVault()
    server.epoch = 3
    await a.rekeyTo(newMaster(), 3)
    await a.syncVault()
    expect((await a.opponents()).opponents.map((o) => o.name)).toEqual(['아루'])
  })

  it('이 기기에만 있던 상대는 첫 잠금 해제(병합) 때 올리고, 같은 상대는 서버 값을 따른다', async () => {
    const { a, b, season } = await pair()
    const { id: shared } = await a.service.saveOpponent({ seasonId: season, name: '히나', note: '서버' })
    await a.syncVault()
    // B는 금고를 쓰기 전에 혼자 상대를 만들어 두었다 (같은 ID의 상대는 백업 복원으로 생긴 경우)
    await b.service.saveOpponent({ seasonId: season, name: '이오리', note: '' })
    await b.service.applyVaultPatch([{ key: `o:${shared}`, op: 'upsert', data: { t: 'o', id: shared, seasonId: season, name: '히나', note: 'B의 옛 메모', createdAt: '2026-10-01T00:00:00Z' }, expect: null }])
    await b.syncVault()
    const got = (await b.opponents()).opponents.map((o) => [o.name, o.note]).sort()
    expect(got).toEqual([
      ['이오리', ''],
      ['히나', '서버'],
    ])
    await a.syncVault()
    expect((await a.opponents()).opponents.map((o) => o.name).sort()).toEqual(['이오리', '히나'])
  })
})
