// 공식 시즌(서버 공통)을 앱이 받아 쓰는 흐름: 목록 받기·캐시, 공식 시즌에 저장, 예전 시즌에서 옮기기, 백업 v2,
// 그리고 다른 기기에서 예전 시즌을 지워도 옮긴 기록이 지워지지 않는지.

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppService, type NewBattle } from '../src/core/service'
import { isDataPath, type Storage } from '../src/core/storage'
import { freshMeta, runSync, type SyncMeta, type SyncMetaStore, type SyncTransport } from '../src/core/sync/engine'
import { MemoryRepo } from '../src/core/sync/memoryRepo'
import { handlePull, handlePush } from '../src/core/sync/server'
import { currentOfficialSeason, normalizeSeasonInput, type OfficialSeasonList, type PushChange } from '../src/core/sync/model'
import type { BattleSide } from '../src/shared/types'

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

const OFFICIAL_ID = '11111111-1111-4111-8111-111111111111'
const LIST: OfficialSeasonList = {
  version: 3,
  seasons: [
    { id: OFFICIAL_ID, region: 'global', name: '10월 시즌', startsOn: '2026-10-01', endsOn: '2026-10-31', archived: false },
    { id: '22222222-2222-4222-8222-222222222222', region: 'global', name: '9월 시즌', startsOn: '2026-09-01', endsOn: '2026-09-30', archived: false },
    { id: '33333333-3333-4333-8333-333333333333', region: 'jp', name: 'JP 10월', startsOn: '2026-10-01', endsOn: '2026-10-31', archived: false },
  ],
}

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', d: number): BattleSide => ({
  role,
  outcome,
  slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 1), damage: d + i })),
})
const battle = (seasonId: string, label: string, d = 1): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(label).digest('hex'),
  panelHash: '',
  left: side('attack', 'win', d),
  right: side('defense', 'lose', d),
})

/** 이 기기가 받을 공식 시즌 목록을 정해 두고 서비스를 만든다 */
function serviceWithList(list: OfficialSeasonList = LIST): { service: AppService; storage: MemStorage } {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }))
  const storage = new MemStorage()
  return { service: new AppService(storage, { seasonsUrl: 'https://example.test/api/seasons' }), storage }
}

afterEach(() => vi.unstubAllGlobals())

describe('공식 시즌', () => {
  it('목록을 받아 두고, 서버에 닿지 않으면 받아 둔 목록을 그대로 쓴다', async () => {
    const { service } = serviceWithList()
    const first = await service.refreshOfficialSeasons()
    expect(first.error).toBeNull()
    expect(first.list?.seasons).toHaveLength(3)
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline')
    })
    const again = await service.refreshOfficialSeasons()
    expect(again.error).toMatch(/시즌 목록을 받지 못했어요/)
    expect(again.list?.version).toBe(3)
  })

  it('오늘 날짜와 서버(지역)에 맞는 시즌을 기본으로 고른다', () => {
    const at = (s: string) => Date.parse(`${s}T03:00:00Z`)
    expect(currentOfficialSeason(LIST.seasons, 'global', at('2026-10-15'))?.name).toBe('10월 시즌')
    expect(currentOfficialSeason(LIST.seasons, 'jp', at('2026-10-15'))?.name).toBe('JP 10월')
    // 기간 밖이면 이미 시작한 것 중 가장 최근 시즌
    expect(currentOfficialSeason(LIST.seasons, 'global', at('2026-11-05'))?.name).toBe('10월 시즌')
    // UTC 자정 직후라도 게임 서버 시간(UTC+9)으로는 다음 날
    expect(currentOfficialSeason(LIST.seasons, 'global', Date.parse('2026-09-30T16:00:00Z'))?.name).toBe('10월 시즌')
    expect(currentOfficialSeason([{ ...LIST.seasons[0], archived: true }], 'global', at('2026-10-15'))).toBeNull()
  })

  it('기간 미정 시즌: 기간이 맞는 시즌이 있으면 그쪽, 없으면 미정 시즌을 진행 중으로 본다', () => {
    const at = (s: string) => Date.parse(`${s}T03:00:00Z`)
    const undated = { id: '44444444-4444-4444-8444-444444444444', region: 'global' as const, name: '11월 시즌', startsOn: null, endsOn: null, archived: false }
    const withUndated = [...LIST.seasons, undated]
    expect(currentOfficialSeason(withUndated, 'global', at('2026-10-15'))?.name).toBe('10월 시즌')
    expect(currentOfficialSeason(withUndated, 'global', at('2026-11-05'))?.name).toBe('11월 시즌')
    // 시작일만 정해진 시즌은 그날부터 계속
    const open = { ...undated, startsOn: '2026-11-01' }
    expect(currentOfficialSeason([...LIST.seasons, open], 'global', at('2026-12-20'))?.name).toBe('11월 시즌')
    expect(currentOfficialSeason([...LIST.seasons, open], 'global', at('2026-10-20'))?.name).toBe('10월 시즌')
  })

  it('시즌 입력: 날짜는 비울 수 있고, 둘 다 있으면 순서를 본다', () => {
    expect(normalizeSeasonInput({ region: 'jp', name: ' 미정 ', startsOn: '', endsOn: null })).toEqual({ region: 'jp', name: '미정', startsOn: null, endsOn: null })
    expect(normalizeSeasonInput({ region: 'jp', name: 'a', endsOn: '2026-12-31' })).toMatchObject({ startsOn: null, endsOn: '2026-12-31' })
    expect(() => normalizeSeasonInput({ region: 'jp', name: 'a', startsOn: '2026-12-31', endsOn: '2026-12-01' })).toThrow(/늦어요/)
    expect(() => normalizeSeasonInput({ region: 'jp', name: 'a', startsOn: '2026-02-30' })).toThrow()
  })

  it('공식 시즌에 저장할 수 있고, 모르는 시즌에는 저장하지 않는다', async () => {
    const { service } = serviceWithList()
    await service.refreshOfficialSeasons()
    expect((await service.saveBattle(battle(OFFICIAL_ID, 'a'), null)).record?.seasonId).toBe(OFFICIAL_ID)
    await expect(service.saveBattle(battle(crypto.randomUUID(), 'b'), null)).rejects.toThrow(/시즌을 찾지 못했어요/)
  })

  it('예전 시즌의 기록을 공식 시즌으로 옮긴다 (전투 ID 그대로, 예전 시즌은 남는다)', async () => {
    const { service } = serviceWithList()
    await service.refreshOfficialSeasons()
    const legacy = await service.createSeason('시즌 1')
    const { record } = await service.saveBattle(battle(legacy.id, 'm1'), null)
    await service.saveBattle(battle(legacy.id, 'm2', 9), null)
    expect(await service.moveSeasonBattles(legacy.id, OFFICIAL_ID)).toBe(2)
    const d = await service.getData()
    expect(d.battles.every((b) => b.seasonId === OFFICIAL_ID)).toBe(true)
    expect(d.battles.map((b) => b.id)).toContain(record!.id)
    expect(d.seasons.map((s) => s.id)).toEqual([legacy.id])
    await expect(service.moveSeasonBattles(legacy.id, crypto.randomUUID())).rejects.toThrow(/공식 시즌을 찾지 못했어요/)
  })

  it('공식 시즌을 받지 못하면 임시 시즌을 하나만 만든다', async () => {
    const service = new AppService(new MemStorage())
    const a = await service.ensureScratchSeason()
    const b = await service.ensureScratchSeason()
    expect(a.id).toBe(b.id)
    expect((await service.getData()).seasons).toHaveLength(1)
  })

  it('목록 받기가 겹쳐도 늦게 온 옛 응답이 새 목록을 덮지 않는다', async () => {
    const { service } = serviceWithList()
    const older = { ...LIST, version: 3 }
    const newer = { ...LIST, version: 4 }
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      // 첫 요청(옛 목록)이 더 늦게 온다
      const body = calls++ === 0 ? older : newer
      await new Promise((r) => setTimeout(r, body === older ? 30 : 1))
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    })
    await Promise.all([service.refreshOfficialSeasons(), service.refreshOfficialSeasons(true)])
    expect((await service.getOfficialSeasons())?.version).toBe(4)
  })

  it('받아 둔 목록에 없는 시즌의 기록도 내용은 고칠 수 있고, 백업에서 복원된다', async () => {
    // 이 기기는 OFFICIAL_ID를 모른다 (목록이 오래됨). 동기화로 받은 기록이라고 친다
    const { service } = serviceWithList({ version: 2, seasons: LIST.seasons.slice(1) })
    await service.refreshOfficialSeasons()
    const b = battle(OFFICIAL_ID, 'u1')
    await service.applySyncPatch([
      { kind: 'battle', id: crypto.randomUUID(), op: 'upsert', expect: null, data: { seasonId: b.seasonId, createdAt: '2026-10-15T00:00:00Z', fileHash: b.fileHash, panelHash: '', left: b.left, right: b.right } },
    ])
    const [rec] = (await service.getData()).battles
    const edited = await service.updateBattle({ ...rec, left: side('attack', 'lose', 5), right: side('defense', 'win', 5) })
    expect(edited.left.outcome).toBe('lose')
    // 모르는 시즌으로 옮기는 것은 여전히 막는다
    await expect(service.updateBattle({ ...rec, seasonId: crypto.randomUUID() })).rejects.toThrow(/시즌을 찾지 못했어요/)
    const zip = await service.exportBackup('t')
    const other = new AppService(new MemStorage())
    expect((await other.importBackup(zip)).battles).toBe(1)
    expect((await other.getData()).battles[0].seasonId).toBe(OFFICIAL_ID)
  })

  it('백업 v2: 공식 시즌을 가리키는 기록도 복원되고, 목록은 캐시로만 따라온다', async () => {
    const { service } = serviceWithList()
    await service.refreshOfficialSeasons()
    await service.saveBattle(battle(OFFICIAL_ID, 'z1'), null)
    const zip = await service.exportBackup('t')
    const other = new AppService(new MemStorage())
    expect((await other.importBackup(zip)).battles).toBe(1)
    expect((await other.getOfficialSeasons())?.version).toBe(3)
    expect((await other.getData()).battles[0].seasonId).toBe(OFFICIAL_ID)
  })
})

describe('공식 시즌과 동기화', () => {
  class MemMeta implements SyncMetaStore {
    meta: SyncMeta = freshMeta('u1')
    async load() {
      return structuredClone(this.meta)
    }
    async save(m: SyncMeta) {
      this.meta = structuredClone(m)
    }
  }
  const transport = (repo: MemoryRepo): SyncTransport => ({
    pull: async (since, upto) => JSON.parse(JSON.stringify(await handlePull(repo, 'u1', since, upto))),
    push: async (changes: PushChange[]) => JSON.parse(JSON.stringify(await handlePush(repo, 'u1', JSON.parse(JSON.stringify(changes))))),
  })
  async function device(repo: MemoryRepo, list: OfficialSeasonList = LIST) {
    const { service } = serviceWithList(list)
    await service.refreshOfficialSeasons()
    const meta = new MemMeta()
    return {
      service,
      sync: () => runSync({ snapshot: () => service.syncSnapshot(), apply: (i, o) => service.applySyncPatch(i, o) }, transport(repo), meta),
    }
  }

  it('한 기기가 기록을 공식 시즌으로 옮기는 동안 다른 기기가 예전 시즌을 지워도 옮긴 기록은 남는다', async () => {
    const repo = new MemoryRepo()
    repo.official.add(OFFICIAL_ID)
    const a = await device(repo)
    const legacy = await a.service.createSeason('시즌 1')
    await a.service.saveBattle(battle(legacy.id, 'k1'), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    // A: 공식 시즌으로 옮김 / B: (아직 모른 채) 예전 시즌 삭제
    await a.service.moveSeasonBattles(legacy.id, OFFICIAL_ID)
    await a.sync()
    await b.service.deleteSeason(legacy.id)
    await b.sync()
    await a.sync()
    for (const d of [a, b]) {
      const bs = (await d.service.getData()).battles
      expect(bs).toHaveLength(1)
      expect(bs[0].seasonId).toBe(OFFICIAL_ID)
    }
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('옮겨 간 공식 시즌을 아직 모르는 기기가 예전 시즌을 지워도 옮긴 기록은 남는다', async () => {
    const repo = new MemoryRepo()
    repo.official.add(OFFICIAL_ID)
    const a = await device(repo)
    const legacy = await a.service.createSeason('시즌 1')
    await a.service.saveBattle(battle(legacy.id, 'n1'), null)
    await a.sync()
    // B는 목록이 오래돼 OFFICIAL_ID를 모른다
    const b = await device(repo, { version: 2, seasons: LIST.seasons.slice(1) })
    await b.sync()
    await a.service.moveSeasonBattles(legacy.id, OFFICIAL_ID)
    await a.sync()
    await b.service.deleteSeason(legacy.id)
    await b.sync()
    await a.sync()
    for (const d of [a, b]) {
      const bs = (await d.service.getData()).battles
      expect(bs).toHaveLength(1)
      expect(bs[0].seasonId).toBe(OFFICIAL_ID)
    }
    expect(repo.live('u1', 'battle')).toHaveLength(1)
  })

  it('오프라인에서 옮기는 동안 다른 기기가 예전 시즌을 먼저 지워도 옮긴 기록은 남는다', async () => {
    const repo = new MemoryRepo()
    repo.official.add(OFFICIAL_ID)
    const a = await device(repo)
    const legacy = await a.service.createSeason('시즌 1')
    await a.service.saveBattle(battle(legacy.id, 'o1'), null)
    await a.service.saveBattle(battle(legacy.id, 'o2', 7), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    // A: 아직 올리지 않은 채 옮김 / B: 예전 시즌 삭제를 먼저 올림
    await a.service.moveSeasonBattles(legacy.id, OFFICIAL_ID)
    await b.service.deleteSeason(legacy.id)
    await b.sync()
    await a.sync()
    await b.sync()
    for (const d of [a, b]) {
      const data = await d.service.getData()
      expect(data.battles).toHaveLength(2)
      expect(data.battles.every((x) => x.seasonId === OFFICIAL_ID)).toBe(true)
      expect(data.seasons).toHaveLength(0)
    }
    expect(repo.live('u1', 'battle')).toHaveLength(2)
    expect(repo.live('u1', 'season')).toHaveLength(0)
  })

  it('다른 기기가 전투 하나만 지웠다면(시즌은 그대로) 옮겨도 되살리지 않는다', async () => {
    const repo = new MemoryRepo()
    repo.official.add(OFFICIAL_ID)
    const a = await device(repo)
    const legacy = await a.service.createSeason('시즌 1')
    const { record } = await a.service.saveBattle(battle(legacy.id, 'p1'), null)
    await a.sync()
    const b = await device(repo)
    await b.sync()
    await a.service.moveSeasonBattles(legacy.id, OFFICIAL_ID)
    await b.service.deleteBattle(record!.id)
    await b.sync()
    await a.sync()
    expect((await a.service.getData()).battles).toHaveLength(0)
    expect(repo.live('u1', 'battle')).toHaveLength(0)
  })
})
