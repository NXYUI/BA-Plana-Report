import { createHash } from 'node:crypto'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type NewBattle } from '../src/core/service'
import type { BattleSide, Roster } from '../src/shared/types'

const tmp = () => mkdtempSync(join(tmpdir(), 'ba-store-'))

async function setup(root = tmp()) {
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  const service = new AppService(store)
  // 시즌은 원래 서버의 공식 시즌을 쓰지만, 저장소 테스트에서는 예전 방식 시즌 하나를 직접 만든다
  const season = await service.createSeason('시즌 1')
  return { root, store, service, seasonId: season.id }
}

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[], damage: (number | null)[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: damage[i] })),
})
/** 테스트에서는 짧은 이름을 쓰고, 저장할 때는 실제처럼 SHA-256 16진수로 바꾼다 */
const hashOf = (label: string) => createHash('sha256').update(label).digest('hex')
const battle = (seasonId: string, fileLabel: string, damage: (number | null)[] = [1, 2, 3, 4, 0, 0]): NewBattle => ({
  seasonId,
  fileHash: hashOf(fileLabel),
  panelHash: '',
  left: side('attack', 'win', ['1', '2', '3', '4', '5', '6'], damage),
  right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12'], damage),
})

const readData = (dir: string) => JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8'))

describe('전투 저장과 중복', () => {
  it('같은 전투를 동시에 두 번 저장해도 한 건만 들어간다', async () => {
    const { service, seasonId } = await setup()
    const [a, b] = await Promise.all([service.saveBattle(battle(seasonId, 'f1'), null), service.saveBattle(battle(seasonId, 'f2'), null)])
    expect([a.duplicate, b.duplicate].sort()).toEqual(['content', null].sort())
    expect((await service.getData()).battles).toHaveLength(1)
  })

  it('같은 파일은 항상 막는다', async () => {
    const { service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const r = await service.saveBattle(battle(seasonId, 'f1', [9, 9, 9, 9, 9, 9]), null, true)
    expect(r.duplicate).toBe('file')
  })

  it('딜량이 빈 기록은 내용 중복으로 보지 않는다 (서로 다른 전투가 같은 키를 가질 수 있음)', async () => {
    const { service, seasonId } = await setup()
    const dmg = [null, 2, 3, 4, 0, 0]
    await service.saveBattle(battle(seasonId, 'f1', dmg), null)
    const r = await service.saveBattle(battle(seasonId, 'f2', dmg), null)
    expect(r.duplicate).toBeNull()
  })

  it('같은 내용이라도 "그래도 저장"하면 저장한다', async () => {
    const { service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const r = await service.saveBattle(battle(seasonId, 'f2'), null, true)
    expect(r.duplicate).toBeNull()
    expect((await service.getData()).battles).toHaveLength(2)
  })

  it('파일 쓰기가 실패하면 메모리 상태도 바뀌지 않는다', async () => {
    const { store, service, seasonId } = await setup()
    const original = store.writeFile.bind(store)
    store.writeFile = async () => {
      throw new Error('disk full')
    }
    await expect(service.saveBattle(battle(seasonId, 'f1'), null)).rejects.toThrow('disk full')
    store.writeFile = original
    expect((await service.getData()).battles).toHaveLength(0)
  })
})

describe('기본 폴더와 미러 맞추기', () => {
  it('저장할 때마다 revision이 오르고 미러에도 같은 data.json이 있다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const p = readData(join(root, 'BA-DATA'))
    const m = readData(join(root, 'mirror', 'BA-DATA'))
    expect(p.revision).toBeGreaterThan(1)
    expect(m).toEqual(p)
  })

  it('기본 폴더가 비어 있으면 미러에서 복원한다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const fresh = tmp()
    // exe를 새 폴더로 옮긴 상황: 미러만 같다
    const store = new DataStore(join(fresh, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    expect(store.status.restoredFromMirror).toBe(true)
    expect(readData(join(fresh, 'BA-DATA')).battles).toHaveLength(1)
  })

  it('같은 데이터인데 미러가 더 최신이면 미러를 따른다 (옛 백업으로 되돌린 기본 폴더)', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const old = readFileSync(join(root, 'BA-DATA', 'data.json'), 'utf8')
    await service.saveBattle(battle(seasonId, 'f2', [5, 5, 5, 5, 5, 5]), null)
    writeFileSync(join(root, 'BA-DATA', 'data.json'), old)
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    expect(readData(join(root, 'BA-DATA')).battles).toHaveLength(2)
  })

  it('미러에 다른 데이터 묶음이 있으면 덮어쓰지 않고 옆으로 옮겨 보관한다', async () => {
    const shared = tmp()
    const mirror = join(shared, 'mirror', 'BA-DATA')
    // A가 먼저 미러에 자기 데이터를 기록
    const storeA = new DataStore(join(shared, 'A', 'BA-DATA'), mirror)
    await storeA.init()
    await new AppService(storeA).createSeason('시즌 1')
    const b = new DataStore(join(shared, 'B', 'BA-DATA'), mirror)
    // B는 자기 데이터가 이미 있는 다른 exe
    mkdirSync(join(shared, 'B', 'BA-DATA'), { recursive: true })
    writeFileSync(join(shared, 'B', 'BA-DATA', 'data.json'), JSON.stringify({ version: 1, dataId: 'other-id-000000000000000000000000000', revision: 1, seasons: [], battles: [] }))
    await b.init()
    const kept = readdirSync(join(shared, 'mirror')).filter((n) => n.startsWith('BA-DATA.other-'))
    expect(kept).toHaveLength(1)
    expect(readData(mirror).dataId).toBe('other-id-000000000000000000000000000')
    expect(b.status.lastError).toContain('따로 보관')
  })

  it('data.json이 깨지면 직전 판(.bak)으로 되돌린다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.saveBattle(battle(seasonId, 'f2', [5, 5, 5, 5, 5, 5]), null)
    writeFileSync(join(root, 'BA-DATA', 'data.json'), '{ broken')
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    const d = readData(join(root, 'BA-DATA'))
    expect(Array.isArray(d.battles)).toBe(true)
    expect(readdirSync(join(root, 'BA-DATA')).some((n) => n.startsWith('data.json.corrupt-'))).toBe(true)
  })
})

describe('복구 분기', () => {
  it('기본 폴더가 없고 미러가 깨졌어도 미러의 직전 판(.bak)이 멀쩡하면 그것으로 복원한다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.saveBattle(battle(seasonId, 'f2', [5, 5, 5, 5, 5, 5]), null)
    const mirror = join(root, 'mirror', 'BA-DATA')
    writeFileSync(join(mirror, 'data.json'), '{ broken')
    const fresh = tmp()
    const store = new DataStore(join(fresh, 'BA-DATA'), mirror)
    await store.init()
    expect(store.status.restoredFromMirror).toBe(true)
    // .bak은 저장 1건 시점의 판
    expect(readData(join(fresh, 'BA-DATA')).battles).toHaveLength(1)
  })

  it('깨진 파일로 멀쩡한 .bak을 덮지 않는다', async () => {
    const { root, store, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    const bakBefore = readFileSync(join(root, 'BA-DATA', 'data.json.bak'), 'utf8')
    writeFileSync(join(root, 'BA-DATA', 'data.json'), '{ broken')
    await store.writeJson('data.json', { version: 1, seasons: [], battles: [] })
    expect(readFileSync(join(root, 'BA-DATA', 'data.json.bak'), 'utf8')).toBe(bakBefore)
  })

  it('battles가 배열이 아닌 data.json은 빈 기록으로 읽지 않고 멈춘다', async () => {
    const root = tmp()
    mkdirSync(join(root, 'BA-DATA'), { recursive: true })
    writeFileSync(join(root, 'BA-DATA', 'data.json'), JSON.stringify({ version: 1, seasons: [{ id: 's', name: 'x', createdAt: '' }], battles: null }))
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    // 시작 시 손상으로 판정해 .corrupt-로 남기고, 서비스는 빈 기록으로 덮어쓰지 않는다
    expect(readdirSync(join(root, 'BA-DATA')).some((n) => n.startsWith('data.json.corrupt-'))).toBe(true)
  })

  it('식별자가 없는 옛 형식 기본 파일이 더 최신인 미러를 덮지 않는다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'f1'), null)
    writeFileSync(join(root, 'BA-DATA', 'data.json'), JSON.stringify({ version: 1, seasons: [{ id: 'old', name: 'old', createdAt: '' }], battles: [] }))
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    expect(readData(join(root, 'BA-DATA')).battles).toHaveLength(1)
    expect(readData(join(root, 'mirror', 'BA-DATA')).battles).toHaveLength(1)
  })
})

describe('기준 이미지 철회', () => {
  async function withRoster() {
    const ctx = await setup()
    const roster: Roster = {
      syncedAt: null,
      students: ['1', '9'].map((key) => ({
        key,
        ids: [Number(key)],
        name: `학생${key}`,
        baseName: `학생${key}`,
        variant: null,
        squad: 'striker' as const,
        released: { jp: true, global: true },
        aliases: [],
        order: 0,
        icons: [],
        refs: [],
      })),
    }
    await ctx.store.writeJson('roster.json', roster)
    return ctx
  }

  it('기록을 지우면 그 기록에서 나온 기준 이미지도 지운다', async () => {
    const { root, service, seasonId } = await withRoster()
    const { record } = await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.addStudentRef('1', new Uint8Array([1, 2, 3]), { battleId: record!.id, side: 'left', slot: 0 })
    expect((await service.getRoster()).students[0].refs).toHaveLength(1)
    await service.deleteBattle(record!.id)
    expect((await service.getRoster()).students[0].refs).toHaveLength(0)
    expect(existsSync(join(root, 'BA-DATA', 'refs', '1'))).toBe(true)
    expect(readdirSync(join(root, 'BA-DATA', 'refs', '1'))).toHaveLength(0)
  })

  it('철회하다 명부 쓰기가 실패해도 다음 시작 때 다시 정리한다', async () => {
    const { root, store, service, seasonId } = await withRoster()
    const { record } = await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.addStudentRef('1', new Uint8Array([1]), { battleId: record!.id, side: 'left', slot: 0 })
    const fixed = structuredClone(record!)
    fixed.left.slots[0].studentKey = '9'
    // 기록 저장은 성공하고 명부 쓰기만 실패
    const original = store.writeFile.bind(store)
    store.writeFile = async (rel, data) => {
      if (rel === 'roster.json') throw new Error('locked')
      return original(rel, data)
    }
    await expect(service.updateBattle(fixed)).rejects.toThrow('locked')
    store.writeFile = original
    // 앱을 다시 켠 상황
    const again = new AppService(new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA')))
    expect((await again.getRoster()).students.find((s) => s.key === '1')!.refs).toHaveLength(0)
  })

  it('기록의 그 칸이 다른 학생이면 기준 이미지를 쓰지 않는다', async () => {
    const { root, service, seasonId } = await withRoster()
    const { record } = await service.saveBattle(battle(seasonId, 'f1'), null)
    // 왼쪽 0번 칸은 학생 1이다
    await expect(service.addStudentRef('9', new Uint8Array([1]), { battleId: record!.id, side: 'left', slot: 0 })).rejects.toThrow(/이 학생이 아니에요/)
    await expect(
      service.addStudentRef('1', new Uint8Array([1]), { battleId: '00000000-0000-4000-8000-000000000000', side: 'left', slot: 0 }),
    ).rejects.toThrow(/이 학생이 아니에요/)
    await expect(service.addStudentRef('1', new Uint8Array([1]), { battleId: record!.id, side: 'left', slot: 7 })).rejects.toThrow(/잘못된 입력/)
    expect(existsSync(join(root, 'BA-DATA', 'refs', '9'))).toBe(false)
    expect((await service.getRoster()).students.every((s) => s.refs.length === 0)).toBe(true)
  })

  it('그 학생의 기준 이미지 목록에 없는 파일은 지우지 않는다', async () => {
    const { root, service, seasonId } = await withRoster()
    const { record } = await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.addStudentRef('1', new Uint8Array([1]), { battleId: record!.id, side: 'left', slot: 0 })
    for (const rel of ['data.json', 'roster.json', '../outside.png', (await service.getRoster()).students[0].refs[0].replace('refs/1/', 'refs/9/')]) {
      await expect(service.removeStudentRef('1', rel), rel).rejects.toThrow()
    }
    await expect(service.removeStudentRef('../1', 'data.json')).rejects.toThrow(/잘못된 입력/)
    expect(existsSync(join(root, 'BA-DATA', 'data.json'))).toBe(true)
    expect((await service.getRoster()).students[0].refs).toHaveLength(1)
  })

  it('기록에서 그 칸의 학생을 바꾸면 잘못 확인된 기준 이미지를 철회한다', async () => {
    const { service, seasonId } = await withRoster()
    const { record } = await service.saveBattle(battle(seasonId, 'f1'), null)
    await service.addStudentRef('1', new Uint8Array([1]), { battleId: record!.id, side: 'left', slot: 0 })
    const fixed = structuredClone(record!)
    fixed.left.slots[0].studentKey = '9'
    await service.updateBattle(fixed)
    expect((await service.getRoster()).students.find((s) => s.key === '1')!.refs).toHaveLength(0)
  })
})

describe('데스크톱 계정 동기화', () => {
  it('데이터 묶음 ID는 처음 물을 때 저장해 두고, 다시 켜도 같다', async () => {
    const root = tmp()
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    const id = await new AppService(store).dataId()
    expect(readData(join(root, 'BA-DATA')).dataId).toBe(id)
    expect(await new AppService(store).dataId()).toBe(id)
    // 예전 형식(dataId 없는 data.json)도 처음 물을 때 저장한다
    writeFileSync(join(root, 'BA-DATA', 'data.json'), JSON.stringify({ version: 1, seasons: [], battles: [] }))
    const store2 = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store2.init()
    const old = await new AppService(store2).dataId()
    expect(readData(join(root, 'BA-DATA')).dataId).toBe(old)
    expect(await new AppService(store2).dataId()).toBe(old)
  })

  it('로그아웃하며 이 기기 기록을 지우면 직전 판(.bak)과 복원 전 보관 폴더도 기본·미러에서 지운다', async () => {
    const { root, service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'a'), null)
    await service.saveBattle(battle(seasonId, 'b'), null)
    const primary = join(root, 'BA-DATA')
    const mirror = join(root, 'mirror', 'BA-DATA')
    mkdirSync(join(primary, 'before-restore-2026-10-30T00-00-00-000Z'), { recursive: true })
    writeFileSync(join(primary, 'before-restore-2026-10-30T00-00-00-000Z', 'data.json'), '{}')
    writeFileSync(join(primary, 'data.json.123.456.tmp'), '{}')
    writeFileSync(join(mirror, 'data.json.corrupt-1700000000000'), '{')
    expect(existsSync(join(primary, 'data.json.bak'))).toBe(true)
    expect(existsSync(join(mirror, 'data.json.bak'))).toBe(true)

    await service.applySyncPatch([], { reset: true })
    await service.purgeLocalHistory()
    for (const dir of [primary, mirror]) {
      expect(readdirSync(dir).filter((n) => n.endsWith('.bak') || n.endsWith('.tmp') || n.includes('.corrupt-') || n.startsWith('before-restore-'))).toEqual([])
      expect(readData(dir).battles).toEqual([])
    }
  })
})
