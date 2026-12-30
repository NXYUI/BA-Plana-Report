// 상대 기록(이 기기에만): 만들기·이름 겹침, 연결 조건(내 공격·같은 시즌), 전투·상대·시즌 삭제 정리, 합치기,
// 옮겨진 전투는 "확인 필요"로, 계정을 바꾸면 비우기, 백업에는 들어가고 동기화에는 들어가지 않기,
// 익명은 한 상대로 만들지 않고 "익명이라 뺌"으로만 (연결과 함께 있을 수 없음).

import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type NewBattle } from '../src/core/service'
import { readBackup } from '../src/core/backup'
import { battleDto, hashDto, seasonDto } from '../src/core/sync/model'
import { EXCLUDED, emptyOpponents, normalizeOpponents, resolveLinks, targetOf } from '../src/shared/opponents'
import type { BattleSide } from '../src/shared/types'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-opp-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  const service = new AppService(store)
  const s1 = (await service.createSeason('시즌 1')).id
  const s2 = (await service.createSeason('시즌 2')).id
  return { service, s1, s2, store }
}
let n = 0
const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: 1000 + i + 10 * n })),
})
const battle = (seasonId: string, role: 'attack' | 'defense' = 'attack'): NewBattle => {
  n++
  const other = role === 'attack' ? 'defense' : 'attack'
  return {
    seasonId,
    fileHash: createHash('sha256').update(`b${n}`).digest('hex'),
    panelHash: '',
    left: side(role, 'win', ['1', '2', '3', '4', '5', '6']),
    right: side(other, 'lose', ['7', '8', '9', '10', '11', '12']),
  }
}
const save = async (service: AppService, b: NewBattle) => (await service.saveBattle(b, null)).record!

describe('상대 기록', () => {
  it('만들고 고치되, 같은 시즌에 같은 이름(대소문자 무시)은 거절한다', async () => {
    const { service, s1, s2 } = await setup()
    const a = await service.saveOpponent({ seasonId: s1, name: 'Alpha' })
    await expect(service.saveOpponent({ seasonId: s1, name: ' alpha ' })).rejects.toThrow(/이미 있어요/)
    // 다른 시즌이면 같은 이름도 된다
    await service.saveOpponent({ seasonId: s2, name: 'Alpha' })
    const renamed = await service.saveOpponent({ id: a.id, seasonId: s1, name: '상대갑', note: '자주 바꿈' })
    expect(renamed.file.opponents.find((o) => o.id === a.id)).toMatchObject({ name: '상대갑', note: '자주 바꿈', seasonId: s1 })
    await expect(service.saveOpponent({ seasonId: s1, name: '' })).rejects.toThrow()
    await expect(service.saveOpponent({ seasonId: s1, name: 'x'.repeat(31) })).rejects.toThrow()
  })

  it('연결은 공격·방어 전투 모두 되고, 같은 시즌의 상대일 때만', async () => {
    const { service, s1, s2 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const atk = await save(service, battle(s1))
    const def = await save(service, battle(s1, 'defense'))
    const other = await save(service, battle(s2))
    expect((await service.linkBattle(atk.id, opp)).links[atk.id]).toBe(opp)
    // 상대가 나를 공격한 판도 연결한다 (형식 3부터)
    expect((await service.linkBattle(def.id, opp)).links[def.id]).toBe(opp)
    await expect(service.linkBattle(other.id, opp)).rejects.toThrow(/같은 시즌/)
    expect((await service.linkBattle(atk.id, null)).links[atk.id]).toBeUndefined()
  })

  it('전투마다 다른 대상으로 한 번에 바꾸고, 그사이 바뀐 전투는 건너뛴다 (자동 분류와 되돌리기)', async () => {
    const { service, s1, s2 } = await setup()
    const a = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const b = (await service.saveOpponent({ seasonId: s1, name: 'B' })).id
    const x = await save(service, battle(s1))
    const y = await save(service, battle(s1, 'defense'))
    const z = await save(service, battle(s1))
    const first = await service.applyLinks([
      { battleId: x.id, target: a, expect: null },
      { battleId: y.id, target: b, expect: null },
      { battleId: z.id, target: 'excluded', expect: null },
    ])
    expect(first).toMatchObject({ applied: [x.id, y.id, z.id], skipped: 0 })
    expect(first.file.links).toMatchObject({ [x.id]: a, [y.id]: b })
    expect(first.file.excluded).toContain(z.id)
    // 사용자가 y를 손으로 A로 바꾼 뒤 되돌리면 y는 건너뛴다
    await service.linkBattle(y.id, a)
    const undo = await service.applyLinks([
      { battleId: x.id, target: null, expect: a },
      { battleId: y.id, target: null, expect: b },
      { battleId: z.id, target: null, expect: 'excluded' },
    ])
    expect(undo).toMatchObject({ applied: [x.id, z.id], skipped: 1 })
    expect(undo.file.links).toEqual({ [y.id]: a })
    expect(undo.file.excluded).not.toContain(z.id)
    // 그사이 지워진 전투는 건너뛴다
    await service.deleteBattle(z.id)
    expect(await service.applyLinks([{ battleId: z.id, target: a, expect: null }])).toMatchObject({ applied: [], skipped: 1 })
    // 하나라도 안 되면 아무것도 바꾸지 않는다
    const other = await save(service, battle(s2))
    await expect(service.applyLinks([{ battleId: x.id, target: a, expect: null }, { battleId: other.id, target: a, expect: null }])).rejects.toThrow(/같은 시즌/)
    expect((await service.getOpponents()).links[x.id]).toBeUndefined()
  })

  it('전투·상대·시즌을 지우면 연결도 정리되고, 합치면 연결이 옮겨진다', async () => {
    const { service, s1 } = await setup()
    const a = (await service.saveOpponent({ seasonId: s1, name: 'A', note: '메모1' })).id
    const b = (await service.saveOpponent({ seasonId: s1, name: 'B', note: '메모2' })).id
    const x = await save(service, battle(s1))
    const y = await save(service, battle(s1))
    await service.linkBattle(x.id, a)
    await service.linkBattle(y.id, b)
    await service.deleteBattle(x.id)
    expect((await service.getOpponents()).links[x.id]).toBeUndefined()
    const merged = await service.mergeOpponents(b, a)
    expect(merged.opponents.map((o) => o.id)).toEqual([a])
    expect(merged.links[y.id]).toBe(a)
    expect(merged.opponents[0].note).toBe('메모1 / 메모2')
    expect((await service.deleteOpponent(a)).links).toEqual({})
    await service.saveOpponent({ seasonId: s1, name: 'C' })
    await service.deleteSeason(s1)
    expect((await service.getOpponents()).opponents).toEqual([])
  })

  it('전투를 다른 시즌으로 옮기면 "확인 필요"로 돌려주고, 공격을 방어로 고쳐도 연결은 그대로', async () => {
    const { service, s1, s2 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const moved = await save(service, battle(s1))
    const flipped = await save(service, battle(s1))
    const kept = await save(service, battle(s1))
    for (const b of [moved, flipped, kept]) await service.linkBattle(b.id, opp)
    await service.updateBattle({ ...moved, seasonId: s2 })
    await service.updateBattle({ ...flipped, left: { ...flipped.left, role: 'defense' }, right: { ...flipped.right, role: 'attack' } })
    const { byBattle, pending } = resolveLinks(await service.getOpponents(), (await service.getData()).battles)
    expect([...byBattle.keys()].sort()).toEqual([kept.id, flipped.id].sort())
    expect(pending.map((p) => [p.battle.id, p.reason])).toEqual([[moved.id, 'season']])
  })

  it('계정을 바꾸거나 이 기기 기록을 지우면(동기화 초기화) 상대 기록도 비운다', async () => {
    const { service, s1 } = await setup()
    await service.saveOpponent({ seasonId: s1, name: 'A' })
    await service.applySyncPatch([], { reset: true })
    expect((await service.getOpponents()).opponents).toEqual([])
  })

  it('백업에는 들어가고 형식을 검사하며, 동기화 스냅샷에는 없다', async () => {
    const { service, s1 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: '상대갑' })).id
    const b = await save(service, battle(s1))
    await service.linkBattle(b.id, opp)
    const { files } = await readBackup(await service.exportBackup('test'))
    const inBackup = normalizeOpponents(JSON.parse(new TextDecoder().decode(files.get('opponents.json'))))
    expect(inBackup.links[b.id]).toBe(opp)
    const snapshot = JSON.stringify(await service.syncSnapshot())
    expect(snapshot).not.toContain('상대갑')
    expect(snapshot).not.toContain(opp)
    expect(() => normalizeOpponents({ schema: 1, opponents: [], links: { [b.id]: opp } })).toThrow()
  })

  it('여러 전투를 한 번에 연결·해제하고, 하나라도 안 되면 아무것도 바꾸지 않는다', async () => {
    const { service, s1, s2 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const a = await save(service, battle(s1))
    const b = await save(service, battle(s1))
    const other = await save(service, battle(s2))
    expect(Object.keys((await service.linkBattles([a.id, b.id], opp)).links).sort()).toEqual([a.id, b.id].sort())
    await expect(service.linkBattles([a.id, other.id], opp)).rejects.toThrow(/같은 시즌/)
    expect((await service.getOpponents()).links[other.id]).toBeUndefined()
    expect((await service.linkBattles([a.id, b.id], null)).links).toEqual({})
  })

  it('익명은 상대 이름으로 만들 수 없다', async () => {
    const { service, s1 } = await setup()
    await expect(service.saveOpponent({ seasonId: s1, name: '익명' })).rejects.toThrow(/익명/)
    await expect(service.saveOpponent({ seasonId: s1, name: ' 익 명 ' })).rejects.toThrow(/익명/)
    await expect(service.saveOpponent({ seasonId: s1, name: 'Anonymous' })).rejects.toThrow(/익명/)
    // 익명이 들어간 다른 이름은 된다 (누구인지 정한 이름일 수 있다)
    await service.saveOpponent({ seasonId: s1, name: '익명 상대갑' })
  })

  it('익명이라 빼기: 연결과 함께 있을 수 없고, 다시 연결하거나 풀 수 있고, 전투를 지우면 정리된다', async () => {
    const { service, s1 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const a = await save(service, battle(s1))
    const b = await save(service, battle(s1))
    const def = await save(service, battle(s1, 'defense'))
    await service.linkBattle(a.id, opp)
    // 연결돼 있던 전투를 빼면 연결이 풀린다
    let file = await service.linkBattles([a.id, b.id], EXCLUDED)
    expect(file.links).toEqual({})
    expect([...file.excluded].sort()).toEqual([a.id, b.id].sort())
    expect(targetOf(file, a.id)).toBe(EXCLUDED)
    // 다시 상대에 연결하면 뺌이 풀린다
    file = await service.linkBattle(a.id, opp)
    expect(file.excluded).toEqual([b.id])
    expect(targetOf(file, a.id)).toBe(opp)
    // null은 뺌도 푼다
    file = await service.linkBattle(b.id, null)
    expect(file.excluded).toEqual([])
    expect(targetOf(file, b.id)).toBeNull()
    // 나를 공격한 익명도 뺄 수 있다
    expect((await service.linkBattle(def.id, EXCLUDED)).excluded).toContain(def.id)
    await service.linkBattle(b.id, EXCLUDED)
    await service.deleteBattle(b.id)
    expect((await service.getOpponents()).excluded).toEqual([def.id])
  })

  it('예전 파일(뺌 목록 없음)도 읽고, 연결과 뺌이 겹친 파일은 거절한다', () => {
    const id = '00000000-0000-4000-8000-000000000001'
    const oppId = '00000000-0000-4000-8000-000000000002'
    const season = '00000000-0000-4000-8000-000000000003'
    expect(normalizeOpponents({ schema: 1, opponents: [], links: {} })).toEqual(emptyOpponents())
    const opponents = [{ id: oppId, seasonId: season, name: 'A', note: '', createdAt: '' }]
    expect(() => normalizeOpponents({ schema: 1, opponents, links: { [id]: oppId }, excluded: [id] })).toThrow()
    expect(() => normalizeOpponents({ schema: 1, opponents: [], links: {}, excluded: ['x'] })).toThrow()
    expect(normalizeOpponents({ schema: 1, opponents: [], links: {}, excluded: [id] }).excluded).toEqual([id])
  })

  it('이 규칙 전에 만든 "익명" 상대: 더 연결하거나 합쳐 넣지 못하고, 메모를 고치거나 이름을 바꿀 수는 있다', async () => {
    const { service, s1, store } = await setup()
    const a = await save(service, battle(s1))
    const other = (await service.saveOpponent({ seasonId: s1, name: 'B' })).id
    const anonId = crypto.randomUUID()
    // 예전 앱이 남긴 파일처럼 바로 쓴다
    await store.writeJson('opponents.json', { schema: 1, opponents: [{ id: anonId, seasonId: s1, name: '익명', note: '', createdAt: '' }], links: {} })
    const fresh = new AppService(store)
    await expect(fresh.linkBattle(a.id, anonId)).rejects.toThrow(/익명/)
    await expect(fresh.mergeOpponents(other, anonId)).rejects.toThrow()
    await fresh.saveOpponent({ id: anonId, seasonId: s1, name: '익명', note: '여러 명' })
    const renamed = await fresh.saveOpponent({ id: anonId, seasonId: s1, name: '상대갑' })
    expect((await fresh.linkBattle(a.id, renamed.id)).links[a.id]).toBe(anonId)
  })

  it('다른 기기에서 지운 전투(동기화)를 가리키는 연결·뺌도 정리한다', async () => {
    const { service, s1 } = await setup()
    const opp = (await service.saveOpponent({ seasonId: s1, name: 'A' })).id
    const a = await save(service, battle(s1))
    const b = await save(service, battle(s1))
    await service.linkBattle(a.id, opp)
    await service.linkBattle(b.id, EXCLUDED)
    await service.applySyncPatch([
      { kind: 'battle', id: a.id, op: 'delete', expect: hashDto(battleDto(a)) },
      { kind: 'battle', id: b.id, op: 'delete', expect: hashDto(battleDto(b)) },
    ])
    const file = await service.getOpponents()
    expect(file.links).toEqual({})
    expect(file.excluded).toEqual([])
  })

  it('파일 판: 옛 판(1·2)은 읽어 지금 판(3)으로 저장하고, 더 새 판은 지우지 않게 거절한다', async () => {
    const { s1, store } = await setup()
    const id = crypto.randomUUID()
    await store.writeJson('opponents.json', { schema: 1, opponents: [{ id, seasonId: s1, name: 'A', note: '', createdAt: '' }], links: {} })
    const fresh = new AppService(store)
    expect((await fresh.getOpponents()).opponents.map((o) => o.id)).toEqual([id])
    await fresh.saveOpponent({ id, seasonId: s1, name: 'A', note: '메모' })
    expect((await store.readJson<{ schema: number }>('opponents.json', { schema: 0 })).schema).toBe(3)
    expect(normalizeOpponents({ schema: 2, opponents: [], links: {}, excluded: [] }).schema).toBe(3)
    expect(() => normalizeOpponents({ schema: 4, opponents: [], links: {}, excluded: [] })).toThrow(/더 새 버전/)
  })

  it('상대 기록 파일이 손상돼도 전투 삭제는 끝나고, 다른 기기에서 지운 시즌의 상대도 정리한다', async () => {
    const { service, s1, s2, store } = await setup()
    const b = await save(service, battle(s1))
    await store.writeJson('opponents.json', { schema: 2, opponents: 'broken' })
    const broken = new AppService(store)
    await expect(broken.deleteBattle(b.id)).resolves.toBeUndefined()
    expect((await broken.getData()).battles.find((x) => x.id === b.id)).toBeUndefined()

    await store.writeJson('opponents.json', emptyOpponents())
    const ok = new AppService(store)
    await ok.saveOpponent({ seasonId: s2, name: 'B' })
    const season = (await ok.getData()).seasons.find((s) => s.id === s2)!
    await ok.applySyncPatch([{ kind: 'season', id: s2, op: 'delete', expect: hashDto(seasonDto(season)) }])
    expect((await ok.getOpponents()).opponents).toEqual([])
  })

  it('옛 판 파일은 읽자마자 지금 판으로 다시 쓰고, 백업에도 지금 판으로 담는다', async () => {
    const { service, s1, store } = await setup()
    const b = await save(service, battle(s1))
    await store.writeJson('opponents.json', { schema: 1, opponents: [], links: {}, excluded: [b.id] })
    const fresh = new AppService(store)
    const { files } = await readBackup(await fresh.exportBackup('test'))
    const inBackup = JSON.parse(new TextDecoder().decode(files.get('opponents.json')))
    expect(inBackup).toMatchObject({ schema: 3, excluded: [b.id] })
    expect((await store.readJson<{ schema: number }>('opponents.json', { schema: 0 })).schema).toBe(3)
  })
})
