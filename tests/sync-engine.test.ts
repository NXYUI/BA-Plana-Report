// 서버 동기화 규칙: 두 기기(각자 저장소)와 메모리 서버로, 정상 흐름과 실패 상황(응답 유실, 도중 종료, 동시 수정, 계정 전환)을 재현한다.

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AppService, type NewBattle } from '../src/core/service'
import { isDataPath, type Storage } from '../src/core/storage'
import { freshMeta, runSync, type SyncMeta, type SyncMetaStore, type SyncTransport } from '../src/core/sync/engine'
import { MemoryRepo } from '../src/core/sync/memoryRepo'
import { handlePull, handlePush } from '../src/core/sync/server'
import { SYNC_CLIENT_VERSION, clientVersionStatus, hashDto, normalizeRecord, normalizeSyncPatch, recordKey, type PushChange } from '../src/core/sync/model'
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

class MemMeta implements SyncMetaStore {
  meta: SyncMeta
  failNextSave = false
  constructor(owner: string | null = 'u1') {
    this.meta = freshMeta(owner)
  }
  async load() {
    return structuredClone(this.meta)
  }
  async save(m: SyncMeta) {
    if (this.failNextSave) {
      this.failNextSave = false
      throw new Error('꺼짐')
    }
    this.meta = structuredClone(m)
  }
}

/** 네트워크를 흉내: JSON으로 오가고, 필요하면 응답을 잃는다 */
function transport(repo: MemoryRepo, userId: string, faults: { losePushResponse?: boolean } = {}): SyncTransport {
  const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
  return {
    async pull(since, upto) {
      return wire(await handlePull(repo, userId, since, upto, 3))
    },
    async push(changes: PushChange[]) {
      const res = wire(await handlePush(repo, userId, wire(changes)))
      if (faults.losePushResponse) {
        faults.losePushResponse = false
        throw new Error('응답 유실')
      }
      return res
    },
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

async function device(repo: MemoryRepo, userId = 'u1', owner: string | null = userId) {
  const storage = new MemStorage()
  await storage.writeJson('roster.json', ROSTER)
  const service = new AppService(storage)
  const meta = new MemMeta(owner)
  const faults: { losePushResponse?: boolean } = {}
  const local = {
    snapshot: () => service.syncSnapshot(),
    // 데스크톱 앱은 적용 목록을 IPC로 넘겨 메인이 다시 검사한다: 엔진이 만든 목록은 그대로 통과해야 한다 (웹과 같은 결과)
    apply: (items: Parameters<AppService['applySyncPatch']>[0], o: { reset?: boolean }) => {
      const wire = JSON.parse(JSON.stringify(items)) as unknown
      const checked = normalizeSyncPatch(wire)
      expect(checked).toEqual(wire)
      return service.applySyncPatch(checked, o)
    },
  }
  return {
    service,
    storage,
    meta,
    faults,
    sync: () => runSync(local, transport(repo, userId, faults), meta),
    async seasonId() {
      const seasons = (await service.getData()).seasons
      return seasons[0]?.id ?? (await service.createSeason('시즌 1')).id
    },
    async battles() {
      return (await service.getData()).battles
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

describe('서버 동기화', () => {
  it('한 기기에서 올린 기록이 다른 기기로 온다 (첫 로그인은 병합)', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    await a.service.saveBattle(newBattle(sid, 'x1'), null)
    await a.service.saveBattle(newBattle(sid, 'x2', 200), null)
    await a.sync()
    expect(repo.live('u1', 'battle')).toHaveLength(2)

    const b = await device(repo)
    await b.sync()
    const seasons = (await b.service.getData()).seasons
    // B가 처음 열 때 만든 빈 기본 시즌은 올리지 않고 정리한다 (계정에 빈 "시즌 1"이 쌓이지 않게)
    expect(seasons.map((s) => s.id)).toEqual([sid])
    expect(repo.live('u1', 'season')).toHaveLength(1)
    expect((await b.battles()).map((x) => x.fileHash).sort()).toEqual((await a.battles()).map((x) => x.fileHash).sort())
    // 한 번 더 동기화해도 아무것도 다시 보내지 않는다
    const again = await b.sync()
    expect(again.pushed).toBe(0)
  })

  it('수정·삭제가 전달되고, 페이지를 나눠 받아도 빠짐이 없다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    for (let i = 0; i < 8; i++) await a.service.saveBattle(newBattle(sid, `p${i}`, i * 10), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    expect(await b.battles()).toHaveLength(8)

    const [first, second] = await a.battles()
    await a.service.updateBattle({ ...first, left: { ...first.left, slots: first.left.slots.map((s, i) => (i === 0 ? { ...s, damage: 999 } : s)) } })
    await a.service.deleteBattle(second.id)
    await a.sync()
    await b.sync()
    const bb = await b.battles()
    expect(bb).toHaveLength(7)
    expect(bb.find((x) => x.id === first.id)!.left.slots[0].damage).toBe(999)
  })

  it('같은 기록을 두 기기에서 고치면 나중에 올린 쪽이 남는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record } = await a.service.saveBattle(newBattle(sid, 'c1'), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()

    const edit = (dmg: number) => ({ ...record!, left: { ...record!.left, slots: record!.left.slots.map((s, i) => (i === 0 ? { ...s, damage: dmg } : s)) } })
    await a.service.updateBattle(edit(111))
    await b.service.updateBattle(edit(222))
    await a.sync()
    await b.sync() // B가 나중에 올림
    await a.sync()
    for (const d of [a, b]) expect((await d.battles()).find((x) => x.id === record!.id)!.left.slots[0].damage).toBe(222)
  })

  it('한쪽은 지우고 한쪽은 고치면 삭제가 남는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record } = await a.service.saveBattle(newBattle(sid, 'd1'), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    await a.service.deleteBattle(record!.id)
    await b.service.updateBattle({ ...record!, left: { ...record!.left, slots: record!.left.slots.map((s) => ({ ...s, damage: 5 })) } })
    await b.sync() // 고친 쪽이 먼저 올려도
    await a.sync()
    await b.sync()
    expect(await a.battles()).toHaveLength(0)
    expect(await b.battles()).toHaveLength(0)
  })

  it('보낸 뒤 응답을 못 받고 로컬에서 지운 기록은 되살아나지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record } = await a.service.saveBattle(newBattle(sid, 'l1'), null)
    a.faults.losePushResponse = true
    await expect(a.sync()).rejects.toThrow('응답 유실')
    expect(repo.live('u1', 'battle')).toHaveLength(1) // 서버에는 들어감
    await a.service.deleteBattle(record!.id)
    await a.sync()
    expect(await a.battles()).toHaveLength(0)
    expect(repo.live('u1', 'battle')).toHaveLength(0)
  })

  it('응답 유실 뒤 다른 기기가 고치고 이 기기에서 지워도 되살아나지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    await a.sync()
    const { record } = await a.service.saveBattle(newBattle(sid, 'lr1'), null)
    a.faults.losePushResponse = true
    await expect(a.sync()).rejects.toThrow('응답 유실')
    // 다른 기기가 받아서 고친다 (서버 내용이 A가 보낸 것과 달라짐)
    const b = await device(repo)
    await b.sync()
    const onB = (await b.battles()).find((x) => x.id === record!.id)!
    await b.service.updateBattle({ ...onB, left: { ...onB.left, slots: onB.left.slots.map((s) => ({ ...s, damage: 7 })) } })
    await b.sync()
    // A는 지운 뒤 다시 동기화
    await a.service.deleteBattle(record!.id)
    await a.sync()
    expect((await a.battles()).find((x) => x.id === record!.id)).toBeUndefined()
    expect(repo.live('u1', 'battle').find((r) => r.id === record!.id)).toBeUndefined()
  })

  it('받은 변경을 적용한 뒤 메타 저장 전에 꺼져도 다시 보내거나 어긋나지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    await a.service.saveBattle(newBattle(sid, 'k1'), null)
    await a.sync()
    const b = await device(repo)
    b.meta.failNextSave = true
    await expect(b.sync()).rejects.toThrow('꺼짐')
    expect(await b.battles()).toHaveLength(1) // 적용은 됨
    const r = await b.sync()
    // B의 기본 시즌·설정만 올라가고, 받은 전투를 다시 보내지는 않는다
    expect(repo.live('u1', 'battle')).toHaveLength(1)
    expect(r.limited).toEqual([])
    expect((await b.sync()).pushed).toBe(0)
  })

  it('시즌을 지우면 그 시즌 전투도 서버에서 지워지지만, 다른 기기에서 다른 시즌으로 옮긴 전투는 산다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const s1 = await a.seasonId()
    const s2 = (await a.service.createSeason('시즌 2')).id
    const { record: keep } = await a.service.saveBattle(newBattle(s1, 'm1'), null)
    await a.service.saveBattle(newBattle(s1, 'm2', 300), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    // B: m1을 시즌 2로 옮김 / A: 시즌 1 삭제 (A는 아직 옮긴 걸 모름)
    await b.service.updateBattle({ ...keep!, seasonId: s2 })
    await b.sync()
    await a.service.deleteSeason(s1)
    await a.sync()
    await b.sync()
    for (const d of [a, b]) {
      const bs = await d.battles()
      expect(bs.map((x) => x.id)).toEqual([keep!.id])
      expect(bs[0].seasonId).toBe(s2)
    }
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('백업 복원 뒤 병합: 서버에서 지운 기록은 되살리지 않고, 서버 기록도 지우지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record: old } = await a.service.saveBattle(newBattle(sid, 'z1'), null)
    await a.sync()
    const backup = await a.service.exportBackup('t')
    await a.service.deleteBattle(old!.id)
    await a.service.saveBattle(newBattle(sid, 'z2'), null)
    await a.sync()
    // 옛 백업으로 복원 → 병합 모드
    await a.service.importBackup(backup)
    a.meta.meta = { ...freshMeta('u1'), mode: 'merge' }
    await a.sync()
    const hashes = (await a.battles()).map((x) => x.fileHash)
    expect(hashes).toEqual([newBattle(sid, 'z2').fileHash])
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('다른 계정으로 바꾸면 이 기기 기록을 비우고 그 계정 기록으로 채운다', async () => {
    const repo = new MemoryRepo()
    const other = await device(repo, 'u2')
    await other.service.saveBattle(newBattle(await other.seasonId(), 'o1'), null)
    await other.sync()

    const a = await device(repo, 'u1')
    await a.service.saveBattle(newBattle(await a.seasonId(), 'mine'), null)
    await a.sync()
    // 같은 기기에서 u2로: 교체 모드 + u2 전송
    a.meta.meta = freshMeta('u2', 'replace')
    const r = await runSync(
      { snapshot: () => a.service.syncSnapshot(), apply: (i, o) => a.service.applySyncPatch(i, o) },
      transport(repo, 'u2'),
      a.meta,
    )
    expect(r.unresolved).toBe(false)
    expect((await a.battles()).map((x) => x.fileHash)).toEqual([newBattle('', 'o1').fileHash])
    // u1의 기록이 u2로 섞여 올라가지 않았다
    expect(repo.live('u2', 'battle')).toHaveLength(1)
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('별칭과 설정: 두 번째 기기의 첫 로그인은 서버 값을 따르고, 명부에 없는 학생 별칭은 맡아 뒀다 적용한다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    await a.service.updateStudent('3', { aliases: ['셋'] })
    await a.service.saveSettings({ server: 'jp', minGames: 7, theme: { mode: 'dark', preset: 'pink' } })
    await a.sync()

    const b = await device(repo)
    // B는 명부가 비어 있는 상태
    await b.storage.writeJson('roster.json', { syncedAt: null, students: [] })
    await b.sync()
    expect((await b.service.getSettings()).minGames).toBe(7)
    expect(b.meta.meta.parkedAliases).toEqual({ '3': ['셋'] })
    // 명부를 받은 뒤 다음 동기화 때 적용, 서버의 별칭은 지우지 않는다
    await b.storage.writeJson('roster.json', ROSTER)
    const fresh = new AppService(b.storage)
    await runSync({ snapshot: () => fresh.syncSnapshot(), apply: (i, o) => fresh.applySyncPatch(i, o) }, transport(repo, 'u1'), b.meta)
    expect((await fresh.getRoster()).students.find((s) => s.key === '3')!.aliases).toEqual(['셋'])
    expect(b.meta.meta.parkedAliases).toEqual({})
    expect(repo.live('u1', 'alias')).toHaveLength(1)
  })

  it('별칭을 모두 지웠다가 다시 붙여도 새 별칭이 남는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    await a.service.updateStudent('2', { aliases: ['둘'] })
    await a.sync()
    await a.service.updateStudent('2', { aliases: [] })
    await a.sync()
    await a.service.updateStudent('2', { aliases: ['둘째'] })
    await a.sync()
    expect((await a.service.getRoster()).students.find((s) => s.key === '2')!.aliases).toEqual(['둘째'])
    const b = await device(repo)
    await b.sync()
    expect((await b.service.getRoster()).students.find((s) => s.key === '2')!.aliases).toEqual(['둘째'])
  })

  it('첫 로그인 병합은 빈 기본 시즌만 정리하고, 이름을 붙인 빈 시즌은 올린다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    await a.seasonId()
    await a.sync()
    const b = await device(repo)
    const named = await b.service.createSeason('3월 시즌')
    await b.sync()
    const names = (await b.service.getData()).seasons.map((s) => s.name)
    expect(names).toContain('3월 시즌')
    expect(repo.live('u1', 'season').map((r) => JSON.parse(r.data!).name).sort()).toEqual(['3월 시즌', '시즌 1'])
    expect(names.filter((n) => n === '시즌 1')).toHaveLength(1)
    expect(named.id).toBeTruthy()
  })

  it('서버 저장 한도를 넘으면 그 기록은 로컬에 남고 한도로 알린다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    for (let i = 0; i < 3; i++) await a.service.saveBattle(newBattle(sid, `lim${i}`, i * 10), null)
    // 서버 사용량을 한도 바로 아래로
    const counters = await repo.counters('u1')
    ;(repo as unknown as { users: Map<string, { usage: typeof counters }> }).users.get('u1')!.usage.battles = 4999
    const r = await a.sync()
    expect(r.limited).toHaveLength(2)
    expect(await a.battles()).toHaveLength(3)
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('다른 기기에서 그 칸의 학생을 바꾸면 이 기기의 기준 이미지도 철회된다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record } = await a.service.saveBattle(newBattle(sid, 'r1'), null)
    await a.service.addStudentRef('1', new Uint8Array([1, 2]), { battleId: record!.id, side: 'left', slot: 0 })
    await a.sync()
    const b = await device(repo)
    await b.sync()
    const fixed = (await b.battles())[0]
    await b.service.updateBattle({ ...fixed, left: { ...fixed.left, slots: fixed.left.slots.map((s, i) => (i === 0 ? { ...s, studentKey: '7' } : s)) } })
    await b.sync()
    expect((await a.service.getRoster()).students.find((s) => s.key === '1')!.refs).toHaveLength(1)
    await a.sync()
    expect((await a.service.getRoster()).students.find((s) => s.key === '1')!.refs).toHaveLength(0)
    expect([...a.storage.files.keys()].some((k) => k.startsWith('refs/'))).toBe(false)
  })

  it('보내는 순간 다른 기기가 같은 기록을 바꿔 충돌이 나도 다시 받아 맞춘다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const { record } = await a.service.saveBattle(newBattle(sid, 'w1'), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    await a.service.updateBattle({ ...record!, left: { ...record!.left, slots: record!.left.slots.map((s) => ({ ...s, damage: 1 })) } })
    // A가 보내기 직전에 B의 수정이 먼저 서버에 들어간다
    let once = true
    repo.beforeCommit = async () => {
      if (!once) return
      once = false
      repo.beforeCommit = null
      await b.service.updateBattle({ ...record!, left: { ...record!.left, slots: record!.left.slots.map((s) => ({ ...s, damage: 2 })) } })
      await b.sync()
    }
    const r = await a.sync()
    expect(r.rounds).toBeGreaterThan(1)
    expect(r.unresolved).toBe(false)
    await b.sync()
    // 나중에 올린 A의 값으로 맞춰진다
    for (const d of [a, b]) expect((await d.battles())[0].left.slots[0].damage).toBe(1)
  })

  it('하루 쓰기 예산을 넘으면 그날은 한도로 알리고, 다음 날 이어서 올린다', async () => {
    const repo = new MemoryRepo()
    let now = Date.UTC(2026, 9, 15, 12)
    repo.now = () => now
    const a = await device(repo)
    const sid = await a.seasonId()
    await a.sync()
    const u = (repo as unknown as { users: Map<string, { writesToday: number; writeDay: number }> }).users.get('u1')!
    u.writesToday = 2999
    await a.service.saveBattle(newBattle(sid, 'bud1', 1), null)
    await a.service.saveBattle(newBattle(sid, 'bud2', 2), null)
    const r = await a.sync()
    // 전투 둘과, 저장할 때 내 편 학생이 더해진 설정
    expect(r.limited.filter((k) => k.startsWith('battle:'))).toHaveLength(2)
    expect(r.limited).toContain('settings:main')
    expect(repo.live('u1', 'battle')).toHaveLength(0)
    now += 86_400_000
    const next = await a.sync()
    expect(next.limited).toEqual([])
    expect(repo.live('u1', 'battle')).toHaveLength(2)
  })

  it('공식 시즌(서버 공통)을 가리키는 전투는 받아들이고, 없는 시즌은 거절한다', async () => {
    const repo = new MemoryRepo()
    const official = crypto.randomUUID()
    repo.official.add(official)
    const battle = (seasonId: string) => ({ ...newBattle(seasonId, `o-${seasonId}`), createdAt: '2026-10-01T00:00:00Z' })
    const res = await handlePush(repo, 'u1', [
      { kind: 'battle', id: crypto.randomUUID(), baseVersion: 0, op: 'upsert', data: battle(official) },
      { kind: 'battle', id: crypto.randomUUID(), baseVersion: 0, op: 'upsert', data: battle(crypto.randomUUID()) },
    ])
    expect(res.map((r) => r.status)).toEqual(['ok', 'invalid'])
  })

  it('서버는 다른 사람 데이터를 섞지 않고, 틀린 모양은 거절한다', async () => {
    const repo = new MemoryRepo()
    const bad = await handlePush(repo, 'u1', [
      { kind: 'battle', id: 'not-a-uuid', baseVersion: 0, op: 'upsert', data: {} },
      { kind: 'season', id: crypto.randomUUID(), baseVersion: 0, op: 'upsert', data: { name: '', createdAt: 'x' } },
      { kind: 'settings', id: 'main', baseVersion: 0, op: 'upsert', data: { server: 'kr', minGames: 3, theme: { mode: 'dark', preset: 'blue' } } },
      { kind: 'evil', id: '1', baseVersion: 0, op: 'upsert', data: {} },
    ])
    expect(bad.map((r) => r.status)).toEqual(['invalid', 'invalid', 'invalid', 'invalid'])
    const sid = crypto.randomUUID()
    await handlePush(repo, 'u1', [{ kind: 'season', id: sid, baseVersion: 0, op: 'upsert', data: { name: 'S', createdAt: '2026-01-01' } }])
    // 다른 사용자는 u1의 시즌에 기록을 넣을 수 없다
    const cross = await handlePush(repo, 'u2', [
      { kind: 'battle', id: crypto.randomUUID(), baseVersion: 0, op: 'upsert', data: { ...newBattle(sid, 'q'), createdAt: '2026-01-01' } },
    ])
    expect(cross[0].status).toBe('invalid')
    expect((await handlePull(repo, 'u2', 0, null)).changes).toEqual([])
  })

  it('옛 판이 새 필드를 버린 채 받아 둔 기록은 판이 바뀐 뒤 처음 동기화 때 서버 값으로 되살리고, 서버에서 지우지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const played = '2026-10-14T02:59:00.000Z'
    await a.service.saveBattle({ ...newBattle(sid, 'old-dto'), playedAt: played, playedAtSource: 'file' }, null)
    await a.service.saveSettings({ ...(await a.service.getSettings()), owned: ['1', '2'] })
    await a.sync()
    const b = await device(repo)
    await b.sync()
    // B를 옛 판처럼 만든다: 받은 기록에서 새 필드를 버렸고, shadow도 그 모양의 해시이며, 메타에 판이 없다
    const [rec] = await b.battles()
    await b.service.updateBattle({ ...rec, playedAt: null, playedAtSource: undefined })
    await b.service.saveSettings({ ...(await b.service.getSettings()), owned: undefined })
    for (const r of (await b.service.syncSnapshot()).records) b.meta.meta.shadow[recordKey(r.kind, r.id)].h = hashDto(r.data)
    delete b.meta.meta.dto
    const report = await b.sync()
    expect(report.pushed).toBe(0)
    expect((await b.battles())[0].playedAt).toBe(played)
    expect((await b.service.getSettings()).owned).toEqual(['1', '2'])
    expect(b.meta.meta.dto).toBe(SYNC_CLIENT_VERSION)
    expect(JSON.parse(repo.live('u1', 'battle')[0].data!).playedAt).toBe(played)
    // 이 기기에서 고친 기록은 다시 받는 동안에도 그대로 올린다 (안 올린 편집을 버리지 않는다)
    await b.service.updateBattle({ ...(await b.battles())[0], left: { ...rec.left, outcome: 'lose' }, right: { ...rec.right, outcome: 'win' } })
    delete b.meta.meta.dto
    await b.sync()
    expect(JSON.parse(repo.live('u1', 'battle')[0].data!).left.outcome).toBe('lose')
  })

  it('앱 판 헤더: 정수로 서버와 같아야 하고, 옛 판·잘못된 값은 old, 더 새 판은 new', () => {
    expect(clientVersionStatus(String(SYNC_CLIENT_VERSION))).toBe('ok')
    for (const h of [null, '', '2', 'abc', '3.0', ' 3', 'NaN']) expect(clientVersionStatus(h)).toBe('old')
    expect(clientVersionStatus(String(SYNC_CLIENT_VERSION + 1))).toBe('new')
  })

  it('옛 판에서 필드를 버린 채 받아 고친 기록도, 판이 바뀐 뒤 처음 동기화 때 버린 필드를 채워 편집과 함께 올린다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const sid = await a.seasonId()
    const played = '2026-10-14T02:59:00.000Z'
    await a.service.saveBattle({ ...newBattle(sid, 'old-edit'), playedAt: played, playedAtSource: 'file' }, null)
    await a.service.saveSettings({ ...(await a.service.getSettings()), owned: ['1', '2'] })
    await a.sync()
    const b = await device(repo)
    await b.sync()
    // 옛 판처럼: 새 필드를 버린 모양으로 받아 두고(shadow도 그 해시), 업데이트 전에 그 화면에서 승패와 최소 판수를 고쳤다
    const [rec] = await b.battles()
    await b.service.updateBattle({ ...rec, playedAt: null, playedAtSource: undefined })
    const stripped = await b.service.getSettings()
    await b.service.saveSettings({ ...stripped, owned: undefined })
    for (const r of (await b.service.syncSnapshot()).records) b.meta.meta.shadow[recordKey(r.kind, r.id)].h = hashDto(r.data)
    delete b.meta.meta.dto
    await b.service.updateBattle({ ...(await b.battles())[0], left: { ...rec.left, outcome: 'lose' }, right: { ...rec.right, outcome: 'win' } })
    await b.service.saveSettings({ ...(await b.service.getSettings()), minGames: 7 })
    await b.sync()
    const server = JSON.parse(repo.live('u1', 'battle')[0].data!)
    expect(server.left.outcome).toBe('lose')
    expect(server.playedAt).toBe(played)
    const serverSettings = JSON.parse(repo.live('u1', 'settings')[0].data!)
    expect(serverSettings.minGames).toBe(7)
    // 버린 owned 자리는 이 기기에서 고친 기록의 내 편 학생(1~6, 서버의 1·2를 포함)으로 다시 채워진다
    const mine = ['1', '2', '3', '4', '5', '6']
    expect(serverSettings.owned).toEqual(mine)
    expect((await b.battles())[0].playedAt).toBe(played)
    expect((await b.service.getSettings()).owned).toEqual(mine)
  })
})

describe('내 부대 동기화', () => {
  const SLOTS = ['1', '2', '3', '4', '6', '5']
  it('한 기기에서 만든 부대가 다른 기기로 오고, 고치고 지운 것도 전달된다 (지운 부대는 되살아나지 않는다)', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo)
    const b = await device(repo)
    const { id } = await a.service.saveSquad({ name: '메인 공덱', role: 'attack', slots: SLOTS })
    await a.sync()
    await b.sync()
    expect((await b.service.getSquads()).squads.map((s) => [s.id, s.name, s.slots])).toEqual([[id, '메인 공덱', SLOTS]])

    await b.service.saveSquad({ id, name: '메인 공덱 2', role: 'attack', slots: SLOTS })
    await b.sync()
    await a.sync()
    expect((await a.service.getSquads()).squads[0].name).toBe('메인 공덱 2')

    await a.service.deleteSquad(id)
    await a.sync()
    await b.sync()
    expect((await b.service.getSquads()).squads).toEqual([])
    expect(repo.live('u1', 'squad')).toHaveLength(0)
  })

  it('다른 계정으로 바꾸면 이 기기의 부대를 비우고, 앞 계정의 부대가 새 계정으로 올라가지 않는다', async () => {
    const repo = new MemoryRepo()
    const a = await device(repo, 'u1')
    await a.service.saveSquad({ name: 'u1 부대', role: 'defense', slots: SLOTS })
    await a.sync()
    a.meta.meta = freshMeta('u2', 'replace')
    const r = await runSync({ snapshot: () => a.service.syncSnapshot(), apply: (i, o) => a.service.applySyncPatch(i, o) }, transport(repo, 'u2'), a.meta)
    expect(r.unresolved).toBe(false)
    expect((await a.service.getSquads()).squads).toEqual([])
    expect(repo.live('u2', 'squad')).toHaveLength(0)
    expect(repo.live('u1', 'squad')).toHaveLength(1)
  })

  it('서버는 부대 모양을 검사한다 (빈 부대·같은 학생 둘·다른 필드)', () => {
    const ok = { name: 'x', role: 'attack', slots: SLOTS, updatedAt: '2026-10-21T00:00:00.000Z' }
    const id = '00000000-0000-4000-8000-000000000009'
    expect(normalizeRecord('squad', id, { ...ok, extra: 'secret' })).toEqual(ok)
    expect(() => normalizeRecord('squad', id, { ...ok, slots: [null, null, null, null, null, null] })).toThrow()
    expect(() => normalizeRecord('squad', id, { ...ok, slots: ['1', '1', '3', '4', '5', '6'] })).toThrow()
    expect(() => normalizeRecord('squad', 'not-uuid', ok)).toThrow()
  })
})
