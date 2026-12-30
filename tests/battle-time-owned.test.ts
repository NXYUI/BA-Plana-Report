// 전투 시각(playedAt)과 보유 학생(settings.owned): 저장·수정·검사, 동기화 형식, 옛 기록의 해시가 바뀌지 않는지.

import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type NewBattle } from '../src/core/service'
import { SYNC_LIMITS, battleDto, normalizeBattle, normalizeSettings } from '../src/core/sync/model'
import { battleTime } from '../src/shared/stats'
import type { BattleSide } from '../src/shared/types'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-time-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  const service = new AppService(store)
  const season = await service.createSeason('시즌 1')
  return { service, seasonId: season.id }
}
let dmg = 0
const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  // 전투마다 딜량을 다르게 (같으면 같은 전투로 보고 저장을 막는다)
  slots: keys.map((k, i) => ({ studentKey: k, damage: 100 + i + 10 * dmg++ })),
})
const battle = (seasonId: string, label: string, playedAt?: string | null): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(label).digest('hex'),
  panelHash: '',
  left: side('attack', 'win', ['1', '2', '3', '4', '5', '6']),
  right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12']),
  ...(playedAt !== undefined ? { playedAt } : {}),
})
const SEASON = '5e45e45e-0000-4000-8000-000000000001'

describe('전투 시각', () => {
  it('저장할 때 받은 시각을 남기고, 없으면 가져온 시각으로 정렬한다', async () => {
    const { service, seasonId } = await setup()
    const a = (await service.saveBattle(battle(seasonId, 'a', '2026-10-01T12:00:00.000Z'), null)).record!
    const b = (await service.saveBattle(battle(seasonId, 'b'), null)).record!
    expect(a.playedAt).toBe('2026-10-01T12:00:00.000Z')
    expect('playedAt' in b).toBe(false)
    expect(battleTime(a)).toBe('2026-10-01T12:00:00.000Z')
    expect(battleTime(b)).toBe(b.createdAt)
  })

  it('고칠 때: 새 값이면 바꾸고, null이면 지우고, 보내지 않으면 그대로 둔다', async () => {
    const { service, seasonId } = await setup()
    const r = (await service.saveBattle(battle(seasonId, 'c', '2026-10-01T12:00:00.000Z'), null)).record!
    const keep = await service.updateBattle({ ...r, playedAt: undefined })
    expect(keep.playedAt).toBe('2026-10-01T12:00:00.000Z')
    const changed = await service.updateBattle({ ...r, playedAt: '2026-10-02T08:30:00.000Z', playedAtSource: 'manual' })
    expect(changed).toMatchObject({ playedAt: '2026-10-02T08:30:00.000Z', playedAtSource: 'manual' })
    const cleared = await service.updateBattle({ ...r, playedAt: null })
    expect('playedAt' in cleared).toBe(false)
  })

  it('날짜로 읽히지 않는 시각은 받지 않는다', async () => {
    const { service, seasonId } = await setup()
    await expect(service.saveBattle(battle(seasonId, 'd', 'not-a-date'), null)).rejects.toThrow(/playedAt/)
  })

  it('동기화 형식: 시각이 없는 옛 기록은 예전과 같은 모양(해시가 바뀌지 않음), 있으면 실어 보낸다', () => {
    const base = {
      seasonId: SEASON,
      createdAt: '2026-10-01T00:00:00.000Z',
      fileHash: 'a'.repeat(64),
      panelHash: '',
      left: side('attack', 'win', ['1', '2', '3', '4', '5', '6']),
      right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12']),
    }
    const old = battleDto({ ...base, id: 'x', contentKey: '', image: null })
    expect(Object.keys(old)).not.toContain('playedAt')
    expect(battleDto({ ...base, id: 'x', contentKey: '', image: null, playedAt: '2026-10-01T09:00:00.000Z' }).playedAt).toBe('2026-10-01T09:00:00.000Z')
    expect(() => normalizeBattle({ ...base, playedAt: 'nope' })).toThrow()
    // 시간대가 붙은 다른 형식은 받지 않는다 (글자 순서 = 시간 순서가 되도록 UTC 정규형만)
    expect(() => normalizeBattle({ ...base, playedAt: '2026-10-01T18:00:00+09:00' })).toThrow()
    // 출처는 시각이 있을 때만
    expect(() => normalizeBattle({ ...base, playedAtSource: 'file' })).toThrow()
    expect(normalizeBattle({ ...base, playedAt: '2026-10-01T09:00:00.000Z', playedAtSource: 'file' }).playedAtSource).toBe('file')
    expect(Object.keys(normalizeBattle({ ...base, playedAt: null }))).not.toContain('playedAt')
  })
})

describe('보유 학생', () => {
  const settings = { server: 'global', minGames: 3, theme: { mode: 'system', preset: 'blue' } }

  it('정하지 않았으면 설정 동기화 형식에 들어가지 않고(해시 그대로), 정했으면 정렬해 싣는다', () => {
    expect(Object.keys(normalizeSettings(settings))).not.toContain('owned')
    expect(normalizeSettings({ ...settings, owned: ['10005', '10001'] }).owned).toEqual(['10001', '10005'])
    expect(normalizeSettings({ ...settings, owned: [] }).owned).toEqual([])
  })

  it('학생 키가 아니거나, 겹치거나, 너무 많으면 받지 않는다', async () => {
    expect(() => normalizeSettings({ ...settings, owned: ['abc'] })).toThrow()
    expect(() => normalizeSettings({ ...settings, owned: ['1', '1'] })).toThrow()
    expect(() => normalizeSettings({ ...settings, owned: Array.from({ length: 801 }, (_, i) => String(i)) })).toThrow()
    const { service } = await setup()
    const s = await service.getSettings()
    await expect(service.saveSettings({ ...s, owned: ['x'] })).rejects.toThrow(/owned/)
    const saved = await service.saveSettings({ ...s, owned: ['10005'] })
    expect(saved.owned).toEqual(['10005'])
  })

  it('전투를 저장·수정하면 내 편(왼쪽) 학생이 보유 학생에 더해진다 (상대 편은 아님, 빼지는 않음)', async () => {
    const { service, seasonId } = await setup()
    const s = await service.getSettings()
    await service.saveSettings({ ...s, owned: ['99'] })
    const r = (await service.saveBattle(battle(seasonId, 'own-a'), null)).record!
    expect((await service.getSettings()).owned).toEqual(['1', '2', '3', '4', '5', '6', '99'].sort())
    // 내 편을 바꾸면 새 학생만 더한다 (빠진 학생 '6'은 그대로 보유)
    await service.updateBattle({ ...r, left: side('attack', 'win', ['1', '2', '3', '4', '5', '13']) })
    const owned = (await service.getSettings()).owned!
    expect(owned).toContain('13')
    expect(owned).toContain('6')
    expect(owned).not.toContain('7')
  })

  it('예전 기록은 한 번에 더하고, 더할 게 없으면 설정을 다시 쓰지 않는다', async () => {
    const { service, seasonId } = await setup()
    await service.saveBattle(battle(seasonId, 'own-b'), null)
    // 이 기능 전처럼 보유 학생을 비워 둔 상태
    const s = await service.getSettings()
    await service.saveSettings({ ...s, owned: null })
    const filled = await service.ownUsedStudents()
    expect(filled?.owned).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(await service.ownUsedStudents()).toBeNull()
  })
})

describe('즐겨찾기 학생', () => {
  const settings = { server: 'global', minGames: 3, theme: { mode: 'system', preset: 'blue' } }

  it('보유 학생처럼 정했을 때만 설정 동기화 형식에 정렬해 싣고, 잘못된 값·100명 넘게는 받지 않는다', async () => {
    expect(Object.keys(normalizeSettings(settings))).not.toContain('favorites')
    expect(normalizeSettings({ ...settings, favorites: ['10005', '10001'] }).favorites).toEqual(['10001', '10005'])
    expect(normalizeSettings({ ...settings, favorites: [] }).favorites).toEqual([])
    expect(() => normalizeSettings({ ...settings, favorites: ['abc'] })).toThrow()
    expect(() => normalizeSettings({ ...settings, favorites: ['1', '1'] })).toThrow()
    expect(() => normalizeSettings({ ...settings, favorites: Array.from({ length: 101 }, (_, i) => String(i)) })).toThrow()
    const { service } = await setup()
    const s = await service.getSettings()
    await expect(service.saveSettings({ ...s, favorites: ['x'] })).rejects.toThrow(/favorites/)
    expect((await service.saveSettings({ ...s, favorites: ['10005'] })).favorites).toEqual(['10005'])
  })

  it('보유 학생과 즐겨찾기는 합쳐서 800명까지: 학생 키가 일곱 자리여도 설정 레코드가 동기화 한도 안', () => {
    const keys = (n: number, from: number) => Array.from({ length: n }, (_, i) => String(from + i))
    const dto = normalizeSettings({ ...settings, owned: keys(700, 1000000), favorites: keys(100, 2000000) })
    expect(new TextEncoder().encode(JSON.stringify(dto)).length).toBeLessThanOrEqual(SYNC_LIMITS.recordBytes)
    expect(() => normalizeSettings({ ...settings, owned: keys(701, 1000000), favorites: keys(100, 2000000) })).toThrow()
    expect(() => normalizeSettings({ ...settings, owned: keys(800, 1000000) })).not.toThrow()
  })

  it('켜고 끄기는 저장된 설정의 그 칸에만 더하고 빼서, 보유 학생과 즐겨찾기를 동시에 바꿔도 서로 덮지 않는다', async () => {
    const { service } = await setup()
    const s = await service.getSettings()
    await service.saveSettings({ ...s, owned: ['10001'], favorites: ['10002'] })
    await Promise.all([service.updateStudentKeys('owned', ['10003'], ['10001']), service.updateStudentKeys('favorites', ['10004'], [])])
    const after = await service.getSettings()
    expect(after.owned).toEqual(['10003'])
    expect(after.favorites).toEqual(['10002', '10004'])
    // 그사이 다른 곳(복원·동기화)에서 바뀐 값 위에 더한다 (앞에 읽은 값으로 되돌리지 않는다)
    await service.saveSettings({ ...after, favorites: ['10009'] })
    expect((await service.updateStudentKeys('favorites', ['10005'], [])).favorites).toEqual(['10005', '10009'])
    await expect(service.updateStudentKeys('theme' as 'owned', [], [])).rejects.toThrow()
    await expect(service.updateStudentKeys('favorites', ['abc'], [])).rejects.toThrow()
    await expect(service.updateStudentKeys('favorites', Array.from({ length: 101 }, (_, i) => String(30000 + i)), [])).rejects.toThrow(/favorites/)
  })

  it('이 기기 기록을 지우면(동기화 초기화) 보유 학생·즐겨찾기도 비운다 (다음 계정으로 올라가지 않게)', async () => {
    const { service } = await setup()
    const s = await service.getSettings()
    await service.saveSettings({ ...s, owned: ['10001'], favorites: ['10001'], minGames: 5 })
    await service.applySyncPatch([], { reset: true })
    const after = await service.getSettings()
    expect(after.owned ?? null).toBeNull()
    expect(after.favorites ?? null).toBeNull()
    expect(after.minGames).toBe(5)
  })
})

describe('원본 이미지 붙이기', () => {
  it('이미지가 없는 기록에만, 같은 파일이거나 같은 내용일 때만 붙이고, 이미 있으면 바꾸지 않는다', async () => {
    const { service, seasonId } = await setup()
    const input = battle(seasonId, 'attach-a')
    const r = (await service.saveBattle(input, null)).record!
    expect(r.image).toBeNull()
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    const contentKey = r.contentKey
    // 다른 파일·다른 내용이면 거절
    await expect(service.attachBattleImage(r.id, { fileHash: 'f'.repeat(64), contentKey: 'x' }, jpeg)).rejects.toThrow(/같은 전투/)
    // 같은 내용(다른 파일)이면 붙인다
    const done = await service.attachBattleImage(r.id, { fileHash: 'f'.repeat(64), contentKey }, jpeg)
    expect(done.image).toBe(`battles/${r.id}.jpg`)
    // 이미 있으면 바꾸지 않는다
    const again = await service.attachBattleImage(r.id, { fileHash: input.fileHash, contentKey }, new Uint8Array([1, 2, 3]))
    expect(again.image).toBe(done.image)
    expect((await service.findFileDuplicate(input.fileHash))?.image).toBe(done.image)
    await expect(service.attachBattleImage('nope', { fileHash: input.fileHash, contentKey }, jpeg)).rejects.toThrow(/찾지 못했어요/)
  })
})
