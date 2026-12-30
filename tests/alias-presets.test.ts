// 관리자 별칭 프리셋: 고치지 않은 학생은 프리셋을 따르고, 고치면 내 목록(비어 있어도)이 되며 동기화된다.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppService } from '../src/core/service'
import { isDataPath, type Storage } from '../src/core/storage'
import { effectiveAliases, ownsAliases } from '../src/shared/roster'
import { hashDto, normalizeAlias, normalizeAliasPresets } from '../src/core/sync/model'
import type { Roster } from '../src/shared/types'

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

const student = (key: string, name: string, extra: object = {}) => ({
  key,
  ids: [Number(key)],
  name,
  baseName: name,
  variant: null,
  squad: 'striker' as const,
  released: { jp: true, global: true },
  aliases: [] as string[],
  order: Number(key),
  icons: [`icons/${key}.webp`],
  refs: [] as string[],
  ...extra,
})

async function setup(presets: Record<string, string[]>) {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ version: 1, presets }), { headers: { 'content-type': 'application/json' } }))
  const storage = new MemStorage()
  const roster: Roster = {
    syncedAt: null,
    students: [student('10005', '호시노'), student('10000', '아루', { aliases: ['사장'] }), student('10001', '에이미')],
  }
  await storage.writeJson('roster.json', roster)
  const service = new AppService(storage, { seasonsUrl: 'https://example.test/api/seasons' })
  await service.refreshAliasPresets()
  return { service, storage }
}
const aliasRecords = async (service: AppService) =>
  (await service.syncSnapshot()).records.filter((r) => r.kind === 'alias').map((r) => [r.id, (r.data as { aliases: string[] }).aliases])

afterEach(() => vi.unstubAllGlobals())

describe('별칭 프리셋', () => {
  it('고치지 않은 학생은 프리셋을, 예전에 붙인 별칭이 있는 학생은 자기 별칭을 쓴다', async () => {
    const { service } = await setup({ '10005': ['아저씨', '호시'], '10000': ['아루쨩'] })
    const presets = (await service.getAliasPresets())!.presets
    const r = await service.getRoster()
    const [hoshino, aru] = r.students
    expect(ownsAliases(hoshino)).toBe(false)
    expect(effectiveAliases(hoshino, presets)).toEqual(['아저씨', '호시'])
    expect(ownsAliases(aru)).toBe(true)
    expect(effectiveAliases(aru, presets)).toEqual(['사장'])
    // 동기화에는 내 별칭만
    expect(await aliasRecords(service)).toEqual([['10000', ['사장']]])
  })

  it('고치면 내 목록이 되고(비워도), 프리셋과 같은 목록 저장은 그대로 따르며, 되돌리면 다시 프리셋', async () => {
    const { service } = await setup({ '10005': ['아저씨', '호시'] })
    // 아무것도 안 바꾼 저장
    await service.updateStudent('10005', { aliases: ['아저씨', '호시'] })
    expect(ownsAliases((await service.getRoster()).students[0])).toBe(false)
    // 하나 지우면 내 목록
    await service.updateStudent('10005', { aliases: ['호시'] })
    expect((await service.getRoster()).students[0]).toMatchObject({ aliases: ['호시'], aliasesOwn: true })
    // 모두 지워도 내 목록 (빈 레코드로 동기화)
    await service.updateStudent('10005', { aliases: [] })
    expect(await aliasRecords(service)).toContainEqual(['10005', []])
    await service.resetStudentAliases('10005')
    expect((await service.getRoster()).students[0]).toMatchObject({ aliases: [], aliasesOwn: false })
    expect((await aliasRecords(service)).map(([id]) => id)).not.toContain('10005')
  })

  it('동기화: 받은 레코드는 비어 있어도 내 별칭, 지워지면 프리셋으로, 계정을 바꾸면 모두 프리셋부터', async () => {
    const { service } = await setup({ '10005': ['아저씨'] })
    await service.applySyncPatch([{ kind: 'alias', id: '10005', op: 'upsert', data: { aliases: [] }, expect: null }])
    expect((await service.getRoster()).students[0]).toMatchObject({ aliases: [], aliasesOwn: true })
    // 다른 기기에서 기본값으로 되돌림 = 레코드 삭제 → 다시 프리셋을 따른다
    await service.applySyncPatch([{ kind: 'alias', id: '10005', op: 'delete', expect: hashDto(normalizeAlias({ aliases: [] })) }])
    expect((await service.getRoster()).students[0]).toMatchObject({ aliases: [], aliasesOwn: false })
    // 계정을 바꾸면 모두 프리셋부터 (받은 레코드로 다시 채운다)
    await service.applySyncPatch([], { reset: true })
    const r = await service.getRoster()
    expect(r.students.every((s) => s.aliasesOwn === false && s.aliases.length === 0)).toBe(true)
  })

  it('명부를 다시 동기화해도 내 별칭 표시가 남는다 (빈 목록 포함)', async () => {
    const { service } = await setup({ '10005': ['아저씨'] })
    await service.updateStudent('10005', { aliases: [] })
    const { buildRoster } = await import('../src/shared/roster')
    const prev = (await service.getRoster()).students
    const next = buildRoster([{ Id: 10005, Name: '호시노', SquadType: 'Main', IsReleased: [true, true] }], prev)
    expect(next[0]).toMatchObject({ aliases: [], aliasesOwn: true })
  })

  it('받은 프리셋을 검사한다', () => {
    expect(normalizeAliasPresets({ version: 2, presets: { '10005': [' 아저씨 ', '아저씨'], '1': [] } })).toEqual({ version: 2, presets: { '10005': ['아저씨'] } })
    expect(() => normalizeAliasPresets({ version: 1, presets: { abc: ['x'] } })).toThrow()
    expect(() => normalizeAliasPresets({ version: 1, presets: { '1': ['x'.repeat(31)] } })).toThrow()
  })
})

describe('별칭과 동기화: 명부에 없던 학생', () => {
  it('맡아 둔 옛 별칭이, 학생이 명부로 돌아올 때 함께 온 서버의 새 별칭을 덮지 않는다', async () => {
    const { MemoryRepo } = await import('../src/core/sync/memoryRepo')
    const { handlePull, handlePush } = await import('../src/core/sync/server')
    const { freshMeta, runSync } = await import('../src/core/sync/engine')
    type Meta = ReturnType<typeof freshMeta>
    const repo = new MemoryRepo()
    const transport = {
      pull: async (since: string | number, upto: string | number | null) => JSON.parse(JSON.stringify(await handlePull(repo, 'u1', since, upto))),
      push: async (changes: unknown[]) => JSON.parse(JSON.stringify(await handlePush(repo, 'u1', JSON.parse(JSON.stringify(changes))))),
    }
    const metaStore = () => {
      let m: Meta = freshMeta('u1')
      return { load: async () => structuredClone(m), save: async (x: Meta) => void (m = structuredClone(x)) }
    }
    const sync = (service: AppService, meta: ReturnType<typeof metaStore>) =>
      runSync({ snapshot: () => service.syncSnapshot(), apply: (i, o) => service.applySyncPatch(i, o) }, transport as never, meta)

    // A는 학생 10005를 알고, B는 모른다
    const a = await setup({})
    const aMeta = metaStore()
    await a.service.updateStudent('10005', { aliases: [] })
    await sync(a.service, aMeta)
    const bStorage = new MemStorage()
    await bStorage.writeJson('roster.json', { syncedAt: null, students: [student('10000', '아루')] })
    const bMeta = metaStore()
    await sync(new AppService(bStorage), bMeta)
    // A가 별칭을 바꾸고, B는 명부를 새로 받아 10005가 생긴 뒤 동기화
    await a.service.updateStudent('10005', { aliases: ['새별칭'] })
    await sync(a.service, aMeta)
    await bStorage.writeJson('roster.json', { syncedAt: null, students: [student('10005', '호시노'), student('10000', '아루')] })
    const b2 = new AppService(bStorage)
    await sync(b2, bMeta)
    expect((await b2.getRoster()).students[0]).toMatchObject({ aliases: ['새별칭'], aliasesOwn: true })
    expect(repo.live('u1', 'alias').map((r) => JSON.parse(r.data!).aliases)).toEqual([['새별칭']])
  })
})

describe('별칭과 동기화: 맡아 둔 별칭 (planApply)', () => {
  it('명부로 돌아온 학생에게 서버의 새 별칭이 오면 맡아 둔 옛 값은 버리고, 적용 기대값은 실제 명부(없음) 기준', async () => {
    const { planApply } = await import('../src/core/sync/engine')
    const { recordKey } = await import('../src/core/sync/model')
    const k = recordKey('alias', '10005')
    const newer = { aliases: ['새별칭'] }
    const remote = new Map([[k, { kind: 'alias' as const, id: '10005', version: 2, seq: 5, deleted: false, data: newer, h: hashDto(newer) }]])
    // 맡아 둔 값(빈 목록)은 로컬처럼 비교된다
    const local = new Map([[k, { kind: 'alias' as const, id: '10005', data: { aliases: [] }, h: hashDto({ aliases: [] }) }]])
    const meta = {
      owner: 'u1',
      cursor: 3,
      mode: 'normal' as const,
      shadow: { [k]: { v: 1, h: hashDto({ aliases: [] }) } },
      inflight: null,
      parkedAliases: { '10005': [] as string[] },
    }
    const plan = planApply(remote, local, meta, new Set(['10005']), new Map())
    expect(plan.items).toEqual([{ kind: 'alias', id: '10005', op: 'upsert', data: newer, expect: null }])
    expect(plan.parked).toEqual({})
  })
})
