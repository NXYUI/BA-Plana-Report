// 내 부대 (매치업 찾기 프리셋): 형식 검사, 만들기 상한·이름 겹침, 백업에 넣고 되살리기.

import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService } from '../src/core/service'
import { BACKUP_VERSION } from '../src/core/backup'
import { SQUAD_LIMITS, emptySquads, normalizeSquad, normalizeSquads, slotsKey } from '../src/shared/squads'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-squads-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  const service = new AppService(store)
  await service.createSeason('시즌 1')
  return { root, service }
}
const SLOTS = ['1', '2', '3', '4', '6', '5']
const ID = '00000000-0000-4000-8000-000000000001'
const ok = { id: ID, name: '메인 공덱', role: 'attack', slots: SLOTS, updatedAt: '2026-10-21T00:00:00.000Z' }

describe('부대 형식', () => {
  it('6칸 원본을 그대로 두고, 조합 키는 스페셜을 정렬해 만든다', () => {
    expect(normalizeSquad(ok).slots).toEqual(SLOTS)
    expect(slotsKey(SLOTS)).toBe('1>2>3>4|5+6')
    expect(slotsKey(['1', null, '3', '4', null, '5'])).toBe('1>->3>4|-+5')
  })
  it('빈 부대, 같은 학생 둘, 칸 수·키·역할·이름이 틀리면 거절한다', () => {
    expect(() => normalizeSquad({ ...ok, slots: [null, null, null, null, null, null] })).toThrow(/빈 부대/)
    expect(() => normalizeSquad({ ...ok, slots: ['1', '1', '3', '4', '5', '6'] })).toThrow(/같은 학생/)
    expect(() => normalizeSquad({ ...ok, slots: SLOTS.slice(0, 5) })).toThrow(/편성/)
    expect(() => normalizeSquad({ ...ok, slots: ['x', '2', '3', '4', '5', '6'] })).toThrow(/학생/)
    expect(() => normalizeSquad({ ...ok, role: 'both' })).toThrow(/역할/)
    expect(() => normalizeSquad({ ...ok, name: '   ' })).toThrow(/이름/)
    expect(() => normalizeSquad({ ...ok, name: 'x'.repeat(SQUAD_LIMITS.name + 1) })).toThrow(/이름/)
  })
  it('허용한 필드만 남기고, 더 새 판 파일은 거절한다', () => {
    const n = normalizeSquad({ ...ok, note: '상대 이름 같은 다른 값' }) as unknown as Record<string, unknown>
    expect(Object.keys(n).sort()).toEqual(['id', 'name', 'role', 'slots', 'updatedAt'])
    expect(() => normalizeSquads({ schema: 2, squads: [] })).toThrow(/새 버전/)
    expect(() => normalizeSquads({ schema: 1, squads: [ok, ok] })).toThrow(/겹침/)
    expect(normalizeSquads(emptySquads()).squads).toEqual([])
  })
})

describe('부대 저장', () => {
  it('만들고 고치고 지운다. 같은 이름은 둘 수 없다', async () => {
    const { service } = await setup()
    const { id } = await service.saveSquad({ name: '메인 공덱', role: 'attack', slots: SLOTS })
    await expect(service.saveSquad({ name: ' 메인 공덱 ', role: 'defense', slots: SLOTS })).rejects.toThrow(/이미 있어요/)
    const { file } = await service.saveSquad({ id, name: '메인 공덱 2', role: 'attack', slots: ['1', '2', '3', '4', '5', null] })
    expect(file.squads.map((s) => [s.id, s.name, s.slots[5]])).toEqual([[id, '메인 공덱 2', null]])
    expect((await service.deleteSquad(id)).squads).toEqual([])
  })
  it(`새로 만드는 것은 ${SQUAD_LIMITS.create}개까지`, async () => {
    const { service } = await setup()
    for (let i = 0; i < SQUAD_LIMITS.create; i++) await service.saveSquad({ name: `부대 ${i}`, role: 'attack', slots: SLOTS })
    await expect(service.saveSquad({ name: '하나 더', role: 'attack', slots: SLOTS })).rejects.toThrow(/까지/)
  })
})

describe('백업', () => {
  it(`백업 ${BACKUP_VERSION}에 넣고, 복원하면 되살아난다`, async () => {
    const src = await setup()
    await src.service.saveSquad({ name: '메인 공덱', role: 'attack', slots: SLOTS })
    const zip = await src.service.exportBackup('1')
    const dst = await setup()
    await dst.service.importBackup(zip)
    expect((await dst.service.getSquads()).squads.map((s) => s.name)).toEqual(['메인 공덱'])
    expect(JSON.parse(readFileSync(join(dst.root, 'BA-DATA', 'squads.json'), 'utf8')).schema).toBe(1)
  })
  it('부대가 없는 예전 백업을 복원하면 내 부대가 비어 있다 (복원 전 메모리 값이 남지 않는다)', async () => {
    const src = await setup()
    const zip = await src.service.exportBackup('1')
    const dst = await setup()
    await dst.service.saveSquad({ name: '복원 전', role: 'defense', slots: SLOTS })
    await dst.service.importBackup(zip)
    expect((await dst.service.getSquads()).squads).toEqual([])
  })
})
