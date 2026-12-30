// 인연 랭크의 전투 밖 출처 (src/shared/bondLog.ts): 당번 근무 +2, 말 걸기 +1, 선물 +3, 생일 축하 +10.
// 선물은 하루 무료 1개 + 이긴 판 하나에 1개. 서비스의 지급(전후 랭크 비교), 동기화(날짜 기록은 합집합), 백업.

import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type NewBattle } from '../src/core/service'
import { applyGrant, bondExtras, emptyBondLog, giftState, mergeBondDay, normalizeBondDay, normalizeBondLog, type BondLog } from '../src/shared/bondLog'
import { bondRank, bondTallies } from '../src/shared/bondRank'
import { hashDto, normalizeRecord } from '../src/core/sync/model'
import type { BattleSide } from '../src/shared/types'

const GIFT = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const student = (key: string, name: string) => ({
  key,
  ids: [Number(key)],
  name,
  baseName: name,
  variant: null,
  squad: 'striker' as const,
  released: { jp: true, global: true },
  aliases: [],
  order: Number(key),
  icons: [`icons/${key}.webp`],
  refs: [],
})

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-bond-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  await store.writeJson('roster.json', { syncedAt: null, students: [student('10000', '아루'), student('10001', '에이미')] })
  // 생일: 아루 3월 12일
  await store.writeJson('student-bond.json', {
    schema: 1,
    fetchedAt: new Date().toISOString(),
    source: 'mirror',
    students: { '10000': { profile: { birthMonthDay: [3, 12] }, lines: {} }, '10001': { profile: {}, lines: {} } },
  })
  const service = new AppService(store)
  const season = await service.createSeason('시즌 1')
  return { service, store, seasonId: season.id }
}
let n = 0
const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({ role, outcome, slots: keys.map((k, i) => ({ studentKey: k, damage: 100 + i + 10 * n++ })) })
const battle = (seasonId: string, win: boolean): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(`b${n++}`).digest('hex'),
  panelHash: '',
  left: side('attack', win ? 'win' : 'lose', ['10001', '2', '3', '4', '5', '6']),
  right: side('defense', win ? 'lose' : 'win', ['7', '8', '9', '10', '11', '12']),
})

describe('인연 기록 점수', () => {
  it('당번 +2, 말 걸기 +1, 생일 +10은 학생마다 하루 한 번, 선물은 개수마다 +3', () => {
    let log: BondLog = emptyBondLog()
    for (const g of [
      { type: 'duty' as const, key: '1', date: '2026-10-30' },
      { type: 'duty' as const, key: '2', date: '2026-10-30' },
      { type: 'talk' as const, key: '1', date: '2026-10-30' },
      { type: 'birthday' as const, key: '1', date: '2026-10-30' },
      { type: 'duty' as const, key: '1', date: '2026-10-31' },
    ])
      log = applyGrant(log, g)!
    expect(applyGrant(log, { type: 'duty', key: '1', date: '2026-10-30' })).toBeNull()
    log = applyGrant(log, { type: 'gift', key: '1', date: '2026-10-31', count: 4, id: GIFT(1) })!
    expect(applyGrant(log, { type: 'gift', key: '1', date: '2026-10-31', count: 4, id: GIFT(1) })).toBeNull()
    const ex = bondExtras(log)
    expect(ex.get('1')).toBe(2 + 1 + 10 + 2 + 12)
    expect(ex.get('2')).toBe(2)
    // 전투 점수에 더한다 (전투가 없는 학생도 랭크가 생긴다)
    expect(bondTallies([], ex).get('1')).toEqual({ games: 0, wins: 0, points: 27 })
    expect(bondRank(27)).toBe(5)
  })

  it('선물: 날마다 첫 선물은 무료 몫, 나머지는 이겨서 쌓인 몫. 모자라도(두 기기에서 함께 씀) 오늘 무료 하나는 줄 수 있다', () => {
    let log = emptyBondLog()
    expect(giftState(log, 3, '2026-10-30')).toMatchObject({ stock: 3, freeToday: true, available: 4 })
    log = applyGrant(log, { type: 'gift', key: '1', date: '2026-10-30', count: 3, id: GIFT(1) })!
    expect(giftState(log, 3, '2026-10-30')).toMatchObject({ spent: 2, stock: 1, freeToday: false, available: 1 })
    log = applyGrant(log, { type: 'gift', key: '2', date: '2026-10-30', count: 3, id: GIFT(2) })!
    expect(giftState(log, 3, '2026-10-30')).toMatchObject({ stock: -2, available: 0 })
    // 다음 날: 무료 하나는 된다, 부족분은 다음 승리로 채운다
    expect(giftState(log, 3, '2026-10-31')).toMatchObject({ stock: -2, freeToday: true, available: 1 })
    expect(giftState(log, 6, '2026-10-31')).toMatchObject({ stock: 1, available: 2 })
  })

  it('날짜 기록은 합집합으로 합치고, 파일에 같은 날이 둘이면 하나로', () => {
    const a = normalizeBondDay({ duty: ['1'], talk: ['1'] }, '2026-10-30')
    const b = normalizeBondDay({ duty: ['2'], birthday: ['3'] }, '2026-10-30')
    expect(mergeBondDay(a, b)).toEqual({ date: '2026-10-30', duty: ['1', '2'], talk: ['1'], birthday: ['3'] })
    const f = normalizeBondLog({ schema: 1, days: [{ ...a }, { ...b }], gifts: [] })
    expect(f.days).toHaveLength(1)
    // 두 기기 것을 합쳐도 검사에 걸리지 않는다 (목록마다 재는 상한)
    const keys = (from: number) => Array.from({ length: 500 }, (_, i) => String(from + i))
    const big = mergeBondDay(normalizeBondDay({ duty: keys(10000), talk: keys(10000) }, '2026-10-30'), normalizeBondDay({ duty: keys(10500), talk: keys(10500) }, '2026-10-30'))
    expect(() => normalizeBondDay(big)).not.toThrow()
    expect(() => normalizeBondLog({ schema: 1, days: [{ date: '2026-1-1' }], gifts: [] })).toThrow()
    expect(() => normalizeBondLog({ schema: 1, days: [], gifts: [{ id: GIFT(1), date: '2026-10-30', key: '1', count: 0 }] })).toThrow()
    // 동기화 레코드: id가 날짜, 내용에는 날짜가 없다
    expect(normalizeRecord('bondDay', '2026-10-30', { duty: ['2', '1'], talk: [], birthday: [] })).toEqual({ duty: ['1', '2'], talk: [], birthday: [] })
    expect(() => normalizeRecord('bondDay', 'today', { duty: [] })).toThrow()
    expect(normalizeRecord('gift', GIFT(5), { date: '2026-10-30', key: '1', count: 2 })).toEqual({ date: '2026-10-30', key: '1', count: 2 })
    expect(() => normalizeRecord('gift', 'x', { date: '2026-10-30', key: '1', count: 2 })).toThrow()
  })
})

describe('인연 지급 (서비스)', () => {
  it('하루 한 번만 더하고, 랭크가 오르면 전후 랭크를 돌려준다', async () => {
    const { service } = await setup()
    const first = await service.grantBond({ type: 'duty', key: '10000', date: '2026-10-30' })
    expect(first.rankUp).toEqual({ key: '10000', from: 0, to: 2 })
    const again = await service.grantBond({ type: 'duty', key: '10000', date: '2026-10-30' })
    expect(again.rankUp).toBeNull()
    expect(again.log.days).toHaveLength(1)
    await expect(service.grantBond({ type: 'talk', key: '99999', date: '2026-10-30' })).rejects.toThrow(/명부/)
  })

  it('선물은 줄 수 있는 만큼만: 무료 하나 + 이긴 판 수', async () => {
    const { service, seasonId } = await setup()
    await expect(service.grantBond({ type: 'gift', key: '10000', date: '2026-10-30', count: 2, id: GIFT(1) })).rejects.toThrow(/1개/)
    for (const win of [true, true, false]) await service.saveBattle(battle(seasonId, win), null)
    const r = await service.grantBond({ type: 'gift', key: '10000', date: '2026-10-30', count: 3, id: GIFT(2) })
    expect(r.log.gifts).toEqual([{ id: GIFT(2), date: '2026-10-30', key: '10000', count: 3 }])
    expect(r.rankUp?.to).toBe(bondRank(9))
    await expect(service.grantBond({ type: 'gift', key: '10000', date: '2026-10-30', count: 1, id: GIFT(3) })).rejects.toThrow(/없어요/)
    // 응답을 못 받고 같은 선물을 다시 보내면 (선물이 다 떨어졌어도) 이미 준 것으로 끝난다
    const retry = await service.grantBond({ type: 'gift', key: '10000', date: '2026-10-30', count: 3, id: GIFT(2) })
    expect(retry.log.gifts).toHaveLength(1)
  })

  it('생일 축하는 그 학생 생일에만', async () => {
    const { service } = await setup()
    await expect(service.grantBond({ type: 'birthday', key: '10000', date: '2026-10-30' })).rejects.toThrow(/생일이 아니에요/)
    await expect(service.grantBond({ type: 'birthday', key: '10001', date: '2026-03-12' })).rejects.toThrow(/생일이 아니에요/)
    const r = await service.grantBond({ type: 'birthday', key: '10000', date: '2027-03-12' })
    expect(r.rankUp).toEqual({ key: '10000', from: 0, to: bondRank(10) })
  })

  it('동기화: 날짜 기록은 그사이 이 기기에서 더했어도 받은 것과 합치고, 선물은 그대로 받는다. 계정을 바꾸면 비운다', async () => {
    const { service } = await setup()
    await service.grantBond({ type: 'duty', key: '10000', date: '2026-10-30' })
    const snap = await service.syncSnapshot()
    expect(snap.records.find((r) => r.kind === 'bondDay')).toMatchObject({ id: '2026-10-30', data: { duty: ['10000'] } })
    // 다른 기기가 같은 날 에이미에게 말을 걸었다 (이 기기의 값과 다른 기대값이어도 합친다)
    const remote = normalizeRecord('bondDay', '2026-10-30', { duty: [], talk: ['10001'], birthday: [] })
    await service.applySyncPatch([
      { kind: 'bondDay', id: '2026-10-30', op: 'upsert', data: remote, expect: hashDto(remote) },
      { kind: 'gift', id: GIFT(9), op: 'upsert', data: { date: '2026-10-30', key: '10001', count: 1 }, expect: null },
    ])
    const log = await service.getBondLog()
    expect(log.days).toEqual([{ date: '2026-10-30', duty: ['10000'], talk: ['10001'], birthday: [] }])
    expect(log.gifts.map((g) => g.id)).toEqual([GIFT(9)])
    await service.applySyncPatch([], { reset: true })
    expect(await service.getBondLog()).toEqual(emptyBondLog())
  })

  it('백업에 들어가고 되살아난다', async () => {
    const { service } = await setup()
    await service.grantBond({ type: 'talk', key: '10001', date: '2026-10-30' })
    const zip = await service.exportBackup('test')
    const other = await setup()
    await other.service.importBackup(zip)
    expect((await other.service.getBondLog()).days).toEqual([{ date: '2026-10-30', duty: [], talk: ['10001'], birthday: [] }])
  })
})
