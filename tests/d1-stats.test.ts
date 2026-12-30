// 공유 통계 (로컬 D1): 동의·트리거로 바뀐 시즌 표시, SQL 한 문장 집계의 규칙(3명, 상한, 중복 제거), 철회·계정 삭제.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { D1Repo, type D1Like } from '../worker/d1Repo'
import { startLocalD1 } from './local-d1'
import { handlePull, handlePush, utcDay } from '../src/core/sync/server'
import type { BattleDto, PushChange } from '../src/core/sync/model'
import { STATS_RULES, prepareOwnerStats, rebuildDirtyStats, rebuildSeasonStats, setConsent, statsBudgetReport, statsResponse, type StatsOwners } from '../worker/stats'
import { normalizeStatsBudget } from '../src/core/sync/model'
import { updateSeason } from '../worker/seasons'
import { ShareLimitError, saveModeration, saveShareLimit, setRecordExclusions, shareLimitsReport, shareRecordsPage } from '../worker/shareLimits'
import { STAFF_MAX, StaffError, addStaff, powersOf, removeStaff, saveStaff, staffReport } from '../worker/staff'
import { ContributorsError, contributorsReport } from '../worker/contributors'
import { createdDay, deleteAccount, discordKey, migrateDiscordIds, personCode, staffCode, upsertUser } from '../worker/ids'

let db: D1Like
let dispose: (() => Promise<void>) | undefined

beforeAll(async () => {
  ;({ db, dispose } = await startLocalD1('ba-d1-stats-'))
}, 180_000)
afterAll(async () => {
  await dispose?.()
})

let n = 0
async function user(): Promise<string> {
  const id = `s-${Date.now()}-${n++}`
  await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, `d-${id}`, 'tester', Date.now()).run()
  return id
}
async function official(): Promise<string> {
  const id = crypto.randomUUID()
  const y = 4000 + n++
  await db
    .prepare("INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at) VALUES (?, 'global', ?, ?, ?, 0, 0, 0)")
    .bind(id, `통계 ${y}`, `${y}-01-01`, `${y}-01-14`)
    .run()
  return id
}

const ATK = ['1', '2', '3', '4', '5', '6']
const DEF = ['7', '8', '9', '10', '11', '12']
let hashN = 0
const hex = (v: number) => v.toString(16).padStart(64, '0')
interface BattleOpts {
  me?: string[]
  them?: string[]
  win?: boolean
  dmg?: number | null
  fileHash?: string
  /** 상대 시점(왼쪽·오른쪽 뒤바꿈) */
  mirrored?: boolean
}
let dmgN = 0
function battle(seasonId: string, o: BattleOpts = {}): PushChange {
  // 딜량까지 같으면 같은 경기로 보므로, 따로 정하지 않으면 전투마다 다르게
  const base = o.dmg === undefined ? 1000 + 17 * dmgN++ : o.dmg
  const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]) => ({
    role,
    outcome,
    slots: keys.map((k, i) => ({ studentKey: k === '-' ? null : k, damage: base === null ? null : base + i })),
  })
  const mine = side('attack', o.win === false ? 'lose' : 'win', o.me ?? ATK)
  const theirs = side('defense', o.win === false ? 'win' : 'lose', o.them ?? DEF)
  return {
    kind: 'battle',
    id: crypto.randomUUID(),
    baseVersion: 0,
    op: 'upsert',
    data: {
      seasonId,
      createdAt: '2026-10-01T00:00:00Z',
      fileHash: o.fileHash ?? hex(++hashN),
      panelHash: '',
      left: o.mirrored ? theirs : mine,
      right: o.mirrored ? mine : theirs,
    },
  }
}
async function push(uid: string, changes: PushChange[]) {
  const res = await handlePush(new D1Repo(db), uid, changes)
  expect(res.every((r) => r.status === 'ok')).toBe(true)
}
const share = (uid: string, seasonId: string, on = true) => setConsent(db, uid, { seasonId, share: on })
async function stats(seasonId: string) {
  return JSON.parse((await statsResponse(db, seasonId))!) as {
    status: string
    stale: boolean
    stats: { battles: number | null; people: number | null; compositions: Array<{ role: string; team: string; games: number; wins: number; rate: number; people: number }> }
  }
}
const gen = (seasonId: string) => db.prepare('SELECT dirty_gen, built_gen FROM season_stats WHERE season_id = ?').bind(seasonId).first<{ dirty_gen: number; built_gen: number }>()
const ATK_KEY = '1>2>3>4|5+6'
const DEF_KEY = '7>8>9>10|11+12'

/** 운영자(사이트 주인) 계정: id가 다른 사용자보다 뒤에 오게 만든다 (겹친 기록의 대표를 서버 ID 순으로 고르면 운영자가 밀린다) */
async function ownerUser(key: string): Promise<string> {
  const id = `zz-owner-${Date.now()}-${n++}`
  await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, key, 'owner', Date.now()).run()
  return id
}
const ownerKey = () => `k1:${String(n++).padStart(43, 'o')}`
interface OwnerStats {
  battles: number | null
  people: number | null
  ownerOnly: boolean
  teams: { attack: number | null; defense: number | null }
  ownerTeams: { attack: number | null; defense: number | null }
  compositions: Array<{ role: string; team: string; games: number; wins: number; people: number; ownerOnly: boolean }>
  students: Array<{ role: string; key: string; games: number; people: number; slots: number[]; ownerOnly: boolean }>
}
async function ownerStats(seasonId: string, owners: StatsOwners) {
  await rebuildSeasonStats(db, seasonId, Date.now(), owners)
  return (JSON.parse((await statsResponse(db, seasonId))!) as { stats: OwnerStats }).stats
}

describe('공유 통계 (로컬 D1)', () => {
  it('동의한 사람이 3명이 되어야 편성을 공개하고, 동의 전에 올린 기록도 들어간다', async () => {
    const s = await official()
    const [a, b, c] = [await user(), await user(), await user()]
    for (const u of [a, b, c]) await push(u, [battle(s)])
    expect((await stats(s)).status).toBe('none')
    await share(a, s)
    await share(b, s)
    expect((await stats(s)).status).toBe('pending')
    await rebuildSeasonStats(db, s)
    let r = await stats(s)
    expect(r.status).toBe('ready')
    // 2명뿐이면 합계도 숨긴다
    expect(r.stats).toEqual({ battles: null, people: null, ownerOnly: false, compositions: [], teams: { attack: null, defense: null }, ownerTeams: { attack: null, defense: null }, students: [] })
    await share(c, s)
    expect((await stats(s)).stale).toBe(true)
    await rebuildDirtyStats(db, { now: Date.now() + 11 * 60_000, perRun: 10 })
    r = await stats(s)
    expect(r.stale).toBe(false)
    expect(r.stats.battles).toBe(3)
    const atk = r.stats.compositions.find((x) => x.role === 'attack')
    expect(atk).toMatchObject({ team: ATK_KEY, games: 3, wins: 3, people: 3 })
    expect(r.stats.compositions.find((x) => x.role === 'defense')).toMatchObject({ team: DEF_KEY, games: 3, wins: 0, people: 3 })
  })

  it('학생별: 3명 이상만, 자리별 분포와 역할별 전체 편성 수(등장률 분모)', async () => {
    const s = await official()
    const us = [await user(), await user(), await user()]
    // 1은 공격 1번 자리 두 번, 2번 자리 한 번 / 99는 한 사람만 썼다
    await push(us[0], [battle(s)])
    await push(us[1], [battle(s)])
    await push(us[2], [battle(s, { me: ['2', '1', '3', '4', '5', '6'] }), battle(s, { me: ['99', '2', '3', '4', '5', '6'] })])
    for (const u of us) await share(u, s)
    await rebuildSeasonStats(db, s)
    const r = JSON.parse((await statsResponse(db, s))!) as {
      stats: { teams: { attack: number | null; defense: number | null }; students: Array<{ role: string; key: string; games: number; wins: number; people: number; slots: number[] }> }
    }
    const one = r.stats.students.find((x) => x.role === 'attack' && x.key === '1')!
    expect(one).toMatchObject({ games: 3, wins: 3, people: 3, slots: [2, 1, 0, 0, 0, 0] })
    expect(r.stats.students.some((x) => x.key === '99')).toBe(false)
    // 방어 편성의 학생도 센다 (7~12)
    expect(r.stats.students.find((x) => x.role === 'defense' && x.key === '7')).toMatchObject({ games: 4, wins: 0, people: 3 })
    expect(r.stats.teams).toEqual({ attack: 4, defense: 4 })
  })

  it('편성 상한과 사람 상한: 한 사람이 많이 올려도 정해 둔 만큼만, 승수도 같은 비율로', async () => {
    const s = await official()
    const [a, b, c] = [await user(), await user(), await user()]
    // a: 같은 편성으로 상한보다 20판 더 (상한만큼 승, 20패)
    const W = STATS_RULES.perTeamCap
    const T = W + 20
    await push(a, [...Array.from({ length: W }, () => battle(s)), ...Array.from({ length: 20 }, () => battle(s, { win: false }))])
    await push(b, [battle(s)])
    await push(c, [battle(s)])
    for (const u of [a, b, c]) await share(u, s)
    await rebuildSeasonStats(db, s)
    const atk = (await stats(s)).stats.compositions.find((x) => x.role === 'attack')!
    // a는 상한만큼(승수도 같은 비율 W/T) + b·c 각 1판
    expect(atk.games).toBe(W + 2)
    expect(atk.wins).toBeCloseTo(W * (W / T) + 2, 1)
    expect(atk.rate).toBeCloseTo((W * (W / T) + 2) / (W + 2), 3)
  })

  it('승률은 반올림 전 값으로, 공유 켜기는 하루 쓰기 예산에 세고 끄기는 언제나 된다', async () => {
    const s = await official()
    const us = [await user(), await user(), await user()]
    for (const u of us) {
      await push(u, [battle(s)])
      await share(u, s)
    }
    await rebuildSeasonStats(db, s)
    const atk = (await stats(s)).stats.compositions.find((x) => x.role === 'attack')!
    expect(atk.rate).toBe(1)
    const u = us[0]
    await db
      .prepare('INSERT INTO sync_budget (key, day, writes) VALUES (?1, ?2, 3000) ON CONFLICT (key) DO UPDATE SET writes = 3000, day = ?2')
      .bind(`d-${u}`, utcDay())
      .run()
    // 끄기는 예산을 넘어도 된다 (철회를 막지 않는다)
    expect(await share(u, s, false)).not.toContain(s)
    // 켜기는 예산에 센다
    await expect(share(u, s)).rejects.toMatchObject({ status: 429 })
    expect(((await db.prepare('SELECT count(*) AS n FROM season_consents WHERE user_id = ? AND season_id = ?').bind(u, s).first<{ n: number }>())!).n).toBe(0)
    expect(await setConsent(db, us[1], { seasonId: s, share: true })).toContain(s)
  })

  it('같은 스크린샷은 한 번, 같은 경기를 양쪽이 올린 것은 딜량을 다 읽었을 때만 한 번', async () => {
    const s = await official()
    const [a, b, c] = [await user(), await user(), await user()]
    const same = hex(999_000 + n)
    await push(a, [battle(s, { fileHash: same })])
    await push(b, [battle(s, { fileHash: same }), battle(s, { mirrored: true, dmg: 500 })])
    await push(c, [battle(s, { dmg: 500 }), battle(s, { mirrored: true, dmg: null }), battle(s, { dmg: null })])
    for (const u of [a, b, c]) await share(u, s)
    await rebuildSeasonStats(db, s)
    // a=b 같은 파일 → 1, b 뒤바꿈(500)=c(500) → 1, 딜량 모르는 두 판은 따로 → 2
    expect((await stats(s)).stats.battles).toBe(4)
  })

  it('한 편성에 같은 학생이 둘인 기록은 빼고, 빈 칸은 - 로 센다', async () => {
    const s = await official()
    const us = [await user(), await user(), await user()]
    for (const u of us) {
      await push(u, [battle(s, { me: ['1', '1', '3', '4', '5', '6'] }), battle(s, { me: ['1', '2', '-', '-', '6', '-'] })])
      await share(u, s)
    }
    await rebuildSeasonStats(db, s)
    const r = (await stats(s)).stats
    expect(r.battles).toBe(3)
    expect(r.compositions.map((x) => x.team)).toContain('1>2>->-|-+6')
  })

  it('동의한 사람이 전투를 다른 시즌으로 옮기면 두 시즌 모두 다시 계산 대상이 된다', async () => {
    const [s1, s2] = [await official(), await official()]
    const [u, v, w] = [await user(), await user(), await user()]
    const b = battle(s1)
    await push(u, [b])
    // 다른 두 사람은 두 시즌에 하나씩
    for (const x of [v, w]) await push(x, [battle(s1), battle(s2)])
    for (const x of [u, v, w]) {
      await share(x, s1)
      await share(x, s2)
    }
    await rebuildSeasonStats(db, s1)
    await rebuildSeasonStats(db, s2)
    expect((await stats(s1)).stats.battles).toBe(3)
    expect((await stats(s2)).stats.battles).toBeNull()
    await push(u, [{ ...b, baseVersion: 1, data: { ...(b.data as BattleDto), seasonId: s2 } }])
    for (const s of [s1, s2]) {
      const g = (await gen(s))!
      expect(g.dirty_gen).toBeGreaterThan(g.built_gen)
    }
    // s1은 공유한 전투가 빠졌으므로 urgent(바로), s2는 간격(10분) 뒤
    expect((await stats(s1)).status).toBe('pending')
    await rebuildDirtyStats(db, { now: Date.now() + 11 * 60_000, perRun: 10 })
    // s1은 2명이 남아 합계를 숨기고, s2는 3명이 됐다
    expect((await stats(s1)).stats.battles).toBeNull()
    expect((await stats(s2)).stats).toMatchObject({ battles: 3, people: 3 })
  })

  it('철회하면 다시 계산되고, 마지막 사람이 철회하면 빈 결과로 덮는다. 같은 요청 반복은 표시를 바꾸지 않는다', async () => {
    const s = await official()
    const u = await user()
    await push(u, [battle(s)])
    await share(u, s)
    await rebuildSeasonStats(db, s)
    await share(u, s)
    expect(await gen(s)).toMatchObject({ dirty_gen: 1, built_gen: 1 })
    await share(u, s, false)
    await share(u, s, false)
    expect((await gen(s))!.dirty_gen).toBe(2)
    // 다시 계산하기 전까지 결과를 가린다
    expect(await stats(s)).toMatchObject({ status: 'pending', reason: 'recomputing' })
    await rebuildSeasonStats(db, s)
    expect((await stats(s)).stats).toEqual({ battles: null, people: null, ownerOnly: false, compositions: [], teams: { attack: null, defense: null }, ownerTeams: { attack: null, defense: null }, students: [] })
  })

  it('계정을 지우면(동의 먼저 삭제) 그 시즌이 다시 계산 대상이 된다', async () => {
    const s = await official()
    const u = await user()
    await push(u, [battle(s)])
    await share(u, s)
    await rebuildSeasonStats(db, s)
    await db.batch([db.prepare('DELETE FROM season_consents WHERE user_id = ?').bind(u), db.prepare('DELETE FROM users WHERE id = ?').bind(u)])
    const g = (await gen(s))!
    expect(g.dirty_gen).toBeGreaterThan(g.built_gen)
  })

  describe('사람마다 반영 상한 (관리자 지정 > 전술분석가 역할 > 기본)', () => {
    /** a는 같은 편성으로 기본 상한보다 20판 더(W승 20패, 모두 T판), b·c는 1판씩. 공격 편성의 반영 판수를 본다 */
    const W = STATS_RULES.perTeamCap
    const T = W + 20
    async function setup() {
      const s = await official()
      const [a, b, c] = [await user(), await user(), await user()]
      await push(a, [...Array.from({ length: W }, () => battle(s)), ...Array.from({ length: 20 }, () => battle(s, { win: false }))])
      await push(b, [battle(s)])
      await push(c, [battle(s)])
      for (const u of [a, b, c]) await share(u, s)
      return { s, a, b, c }
    }
    const attackGames = async (s: string) => {
      await rebuildDirtyStats(db, { now: Date.now() + 11 * 60_000, perRun: 50 })
      await rebuildSeasonStats(db, s)
      return (await stats(s)).stats.compositions.find((x) => x.role === 'attack')!
    }
    // 전술분석가 = 권한 목록(staff)의 analyst. 같은 값으로 다시 써도 트리거는 시즌을 표시하지 않는다
    const role = (u: string, on: boolean) =>
      db
        .prepare(
          `INSERT INTO staff (discord_id, analyst, updated_at) VALUES (?1, ?2, ?3)
           ON CONFLICT (discord_id) DO UPDATE SET analyst = excluded.analyst, updated_at = excluded.updated_at`,
        )
        .bind(`d-${u}`, on ? 1 : 0, Date.now())
        .run()

    it('전술분석가 역할이면 두 상한 모두 없이 전부, 관리자 지정이 역할보다 앞선다', async () => {
      const { s, a } = await setup()
      expect((await attackGames(s)).games).toBe(STATS_RULES.perTeamCap + 2)
      await role(a, true)
      const all = await attackGames(s)
      expect(all.games).toBe(T + 2)
      expect(all.wins).toBe(W + 2)
      await saveShareLimit(db, 'admin', a, { teamCap: 10, battleCap: null })
      expect((await attackGames(s)).games).toBe(12)
      // 지정을 지우면(둘 다 따르기) 다시 역할대로 무제한
      await saveShareLimit(db, 'admin', a, { teamCap: null, battleCap: null })
      expect(await db.prepare('SELECT 1 FROM share_limits WHERE user_id = ?').bind(a).first()).toBeNull()
      expect((await attackGames(s)).games).toBe(T + 2)
      await role(a, false)
      expect((await attackGames(s)).games).toBe(STATS_RULES.perTeamCap + 2)
    })

    it('관리자가 정한 0은 무제한, 전투 수 상한은 그 사람 전체(양쪽 편성)를 같은 비율로 줄인다', async () => {
      const { s, a } = await setup()
      await saveShareLimit(db, 'admin', a, { teamCap: 0, battleCap: null })
      expect((await attackGames(s)).games).toBe(T + 2)
      // 전투 6건 = 편성 12건까지: a는 편성 2T건(공격 T + 방어 T)이라 6/T배 → 공격 6판
      await saveShareLimit(db, 'admin', a, { teamCap: 0, battleCap: 6 })
      const capped = await attackGames(s)
      expect(capped.games).toBe(6 + 2)
      expect(capped.wins).toBeCloseTo(W * (6 / T) + 2, 1)
    })

    it('지정·역할이 바뀌면 그 사람이 공유 중인 시즌만 다시 계산 대상이 되고, 같은 값이면 표시하지 않는다', async () => {
      const { s, a } = await setup()
      const other = await official()
      const d = await user()
      await push(d, [battle(other)])
      await share(d, other)
      await rebuildSeasonStats(db, s)
      await rebuildSeasonStats(db, other)
      const clean = async (id: string) => {
        const g = (await gen(id))!
        return g.dirty_gen === g.built_gen
      }
      await saveShareLimit(db, 'admin', a, { teamCap: 5, battleCap: null })
      expect(await clean(s)).toBe(false)
      expect(await clean(other)).toBe(true)
      await rebuildSeasonStats(db, s)
      await saveShareLimit(db, 'admin', a, { teamCap: 5, battleCap: null })
      expect(await clean(s)).toBe(true)
      await role(a, true)
      expect(await clean(s)).toBe(false)
      await rebuildSeasonStats(db, s)
      // 역할이 그대로면 확인 시각만 고치고 표시하지 않는다
      await role(a, true)
      expect(await clean(s)).toBe(true)
    })

    it('관리 보고: 지금 공유 중인 사람만, 값 검사, 공유하지 않는 사람은 지정할 수 없다', async () => {
      const { a, b } = await setup()
      const lonely = await user()
      await saveShareLimit(db, 'admin', b, { teamCap: 0, battleCap: 300 })
      const report = await shareLimitsReport(db)
      expect(report.defaults).toEqual({ teamCap: STATS_RULES.perTeamCap, battleCap: STATS_RULES.perPersonCap / 2 })
      const ids = report.people.map((p) => p.id)
      expect(ids).toContain(a)
      expect(ids).not.toContain(lonely)
      expect(report.people.find((p) => p.id === b)).toMatchObject({ teamCap: 0, battleCap: 300, seasons: 1, analyst: false })
      // 관리자에게는 이름·Discord ID 없이 가명 코드만
      expect(report.people.find((p) => p.id === a)?.code).toBe(personCode(a))
      expect(JSON.stringify(report)).not.toContain(`d-${a}`)
      expect(JSON.stringify(report)).not.toContain('tester')
      await expect(saveShareLimit(db, 'admin', lonely, { teamCap: 5, battleCap: null })).rejects.toMatchObject({ status: 404 })
      for (const bad of [{ teamCap: -1, battleCap: null }, { teamCap: 1.5, battleCap: null }, { teamCap: null, battleCap: 100_001 }, { teamCap: '5', battleCap: null }, { teamCap: 5 }]) {
        await expect(saveShareLimit(db, 'admin', a, bad)).rejects.toBeInstanceOf(ShareLimitError)
      }
    })
  })

  it('권한 목록: 주인은 설정, 관리자를 넣고 빼는 것은 주인만, 관리자는 전술분석가만', async () => {
    const OWNER = '900000000000000001'
    const owners = [OWNER]
    const admin = { userId: 'admin-user', owner: false }
    const owner = { userId: 'owner-user', owner: true }
    const id = (n: number) => `80000000000000${String(n).padStart(4, '0')}`
    // 주인은 행이 없어도 관리자, 개발 서버 규칙은 켤 때만
    expect(await powersOf(db, OWNER, { owners, devRules: false })).toEqual({ owner: true, admin: true, analyst: false })
    expect(await powersOf(db, 'dev:admin1', { owners, devRules: false })).toMatchObject({ admin: false })
    expect(await powersOf(db, 'dev:owner1', { owners, devRules: true })).toMatchObject({ owner: true, admin: true })
    // 관리자는 전술분석가를 넣을 수 있지만 관리자는 못 넣는다
    await addStaff(db, admin, owners, id(1), { admin: false, analyst: true, memo: '  분석가 ' })
    expect(await powersOf(db, id(1), { owners, devRules: false })).toEqual({ owner: false, admin: false, analyst: true })
    await expect(addStaff(db, admin, owners, id(2), { admin: true, analyst: false })).rejects.toMatchObject({ status: 403 })
    // 주인은 관리자를 넣고, 관리자는 그 관리자를 뺄 수 없다
    await addStaff(db, owner, owners, id(2), { admin: true, analyst: false, memo: null })
    expect((await powersOf(db, id(2), { owners, devRules: false })).admin).toBe(true)
    await expect(removeStaff(db, admin, owners, id(2))).rejects.toMatchObject({ status: 403 })
    await expect(saveStaff(db, admin, owners, id(2), { admin: false, analyst: true })).rejects.toMatchObject({ status: 403 })
    // 관리자가 관리자 행의 전술분석가만 바꾸는 것은 된다 (관리자 여부는 그대로)
    await saveStaff(db, admin, owners, id(2), { admin: true, analyst: true, memo: null })
    expect(await powersOf(db, id(2), { owners, devRules: false })).toMatchObject({ admin: true, analyst: true })
    // 주인의 관리자 여부는 설정에서만. 주인도 전술분석가는 될 수 있다
    await expect(saveStaff(db, owner, owners, OWNER, { admin: false, analyst: false })).rejects.toMatchObject({ status: 403 })
    await saveStaff(db, owner, owners, OWNER, { admin: true, analyst: true, memo: '주인' })
    expect(await powersOf(db, OWNER, { owners, devRules: false })).toEqual({ owner: true, admin: true, analyst: true })
    // 둘 다 끄면 목록에서 빠진다
    await saveStaff(db, admin, owners, id(1), { admin: false, analyst: false })
    expect(await db.prepare('SELECT 1 FROM staff WHERE discord_id = ?').bind(id(1)).first()).toBeNull()
    // 목록: 주인은 행이 없어도 나오고, 로그인한 적이 있으면 이름이 붙는다
    const other = '900000000000000099'
    const report = await staffReport(db, [...owners, other], { owner: false, admin: true, analyst: false })
    expect(report.canManageAdmins).toBe(false)
    expect(report.people.find((p) => p.ref === other)).toMatchObject({ owner: true, admin: true, analyst: false, code: staffCode(other) })
    expect(report.people.find((p) => p.ref === OWNER)).toMatchObject({ owner: true, admin: true, analyst: true, memo: '주인' })
    for (const bad of ['abc', '123', 'x'.repeat(65)]) {
      await expect(saveStaff(db, owner, owners, bad, { admin: false, analyst: true })).rejects.toBeInstanceOf(StaffError)
    }
    await expect(saveStaff(db, owner, owners, id(3), { admin: 'yes', analyst: true })).rejects.toMatchObject({ status: 400 })
    for (const d of [id(2), OWNER]) await db.prepare('DELETE FROM staff WHERE discord_id = ?').bind(d).run()
  })

  it('권한 목록: 주인이 아닌 관리자는 관리자 칸을 쓰지 않고, 목록은 정해 둔 인원까지', async () => {
    const owners = ['900000000000000001']
    const admin = { userId: 'admin-user', owner: false }
    const owner = { userId: 'owner-user', owner: true }
    const id = (n: number) => `70000000000000${String(n).padStart(4, '0')}`
    await addStaff(db, owner, owners, id(1), { admin: true, analyst: true, memo: null })
    // 관리자 행의 전술분석가를 꺼도 행은 남고 관리자는 그대로
    await saveStaff(db, admin, owners, id(1), { admin: true, analyst: false, memo: null })
    expect(await powersOf(db, id(1), { owners, devRules: false })).toMatchObject({ admin: true, analyst: false })
    // 주인이 그사이 관리자를 뺀 뒤 늦게 온 저장: 관리자 칸을 쓰지 않으므로 되살리지 않는다 (지금은 관리자가 아니라 거절)
    await saveStaff(db, owner, owners, id(1), { admin: false, analyst: true, memo: null })
    await expect(saveStaff(db, admin, owners, id(1), { admin: true, analyst: true, memo: null })).rejects.toMatchObject({ status: 403 })
    expect((await powersOf(db, id(1), { owners, devRules: false })).admin).toBe(false)
    // 관리자 행은 주인이 아니면 지우지 못하고 그대로 남는다
    await addStaff(db, owner, owners, id(2), { admin: true, analyst: false, memo: null })
    await expect(removeStaff(db, admin, owners, id(2))).rejects.toMatchObject({ status: 403 })
    expect((await powersOf(db, id(2), { owners, devRules: false })).admin).toBe(true)
    // 인원 상한: 가득 차면 새 사람은 409, 이미 있는 사람은 고칠 수 있다
    const before = (await db.prepare('SELECT count(*) AS n FROM staff').first<{ n: number }>())!.n
    const fill = Array.from({ length: STAFF_MAX - before }, (_, i) => `71${String(i).padStart(16, '0')}`)
    await db.batch(fill.map((d) => db.prepare('INSERT INTO staff (discord_id, analyst, updated_at) VALUES (?, 1, 0)').bind(d)))
    await expect(addStaff(db, admin, owners, id(3), { admin: false, analyst: true, memo: null })).rejects.toMatchObject({ status: 409 })
    await saveStaff(db, admin, owners, id(1), { admin: false, analyst: true, memo: '고침' })
    expect((await staffReport(db, owners, { owner: false, admin: true, analyst: false })).people.find((p) => p.ref === id(1))?.memo).toBe('고침')
    await db.prepare("DELETE FROM staff WHERE discord_id LIKE '71%' OR discord_id LIKE '70%'").run()
  })

  it('권한 목록: 넣기는 새 사람만(함께 넣어도 하나만, 덮어쓰지 않음), 고치기는 있는 사람만(빠진 사람을 되살리지 않음)', async () => {
    const owners = ['900000000000000001']
    const admin = { userId: 'admin-user', owner: false }
    const owner = { userId: 'owner-user', owner: true }
    const k = `k1:${'r'.repeat(40)}${Date.now() % 1000}`.slice(0, 46)
    // 같은 사람을 두 요청이 함께 넣으면 하나만 들어가고 다른 하나는 409
    const both = await Promise.allSettled([
      addStaff(db, admin, owners, k, { admin: false, analyst: true, memo: '먼저' }),
      addStaff(db, owner, owners, k, { admin: true, analyst: false, memo: '나중' }),
    ])
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } })
    const winner = both[0].status === 'fulfilled' ? { admin: 0, memo: '먼저' } : { admin: 1, memo: '나중' }
    expect(await db.prepare('SELECT admin, memo FROM staff WHERE discord_id = ?').bind(k).first()).toEqual(winner)
    // 이미 있는 사람을 다시 넣어도 바뀌지 않는다
    await expect(addStaff(db, owner, owners, k, { admin: false, analyst: true, memo: '덮기' })).rejects.toMatchObject({ status: 409 })
    expect(await db.prepare('SELECT memo FROM staff WHERE discord_id = ?').bind(k).first()).toEqual({ memo: winner.memo })
    // 주인(설정)은 넣지 않고 고친다, 둘 다 아니면 넣지 않는다
    await expect(addStaff(db, owner, owners, owners[0], { admin: true, analyst: true })).rejects.toMatchObject({ status: 409 })
    await expect(addStaff(db, owner, owners, `${k}x`, { admin: false, analyst: false })).rejects.toMatchObject({ status: 400 })
    // 빠진 뒤 늦게 온 고치기는 404이고 되살리지 않는다 (주인·관리자 모두)
    await removeStaff(db, owner, owners, k)
    await expect(saveStaff(db, owner, owners, k, { admin: false, analyst: true, memo: null })).rejects.toMatchObject({ status: 404 })
    await expect(saveStaff(db, admin, owners, k, { admin: false, analyst: true, memo: null })).rejects.toMatchObject({ status: 404 })
    expect(await db.prepare('SELECT 1 FROM staff WHERE discord_id = ?').bind(k).first()).toBeNull()
  })

  describe('공유 통계에서 빼기 (관리자, 기록은 그대로)', () => {
    /** a·b·c가 같은 편성을 1판씩, a는 더해서 4판. 공격 편성의 판수와 사람 수를 본다 */
    async function setup() {
      const s = await official()
      const [a, b, c] = [await user(), await user(), await user()]
      await push(a, Array.from({ length: 5 }, () => battle(s)))
      await push(b, [battle(s)])
      await push(c, [battle(s)])
      for (const u of [a, b, c]) await share(u, s)
      await rebuildSeasonStats(db, s)
      return { s, a, b, c }
    }
    const attack = async (s: string) => {
      await rebuildSeasonStats(db, s)
      return (await stats(s)).stats.compositions.find((x) => x.role === 'attack')
    }
    const urgent = async (s: string) => (await db.prepare('SELECT urgent FROM season_stats WHERE season_id = ?').bind(s).first<{ urgent: number }>())!.urgent
    const ids = async (u: string) => (await shareRecordsPage(db, u, null)).rows.map((r) => r.id)

    it('서버가 받아들인 시각(written_at)은 올리기·고치기 때 남고, 앱으로는 내려가지 않는다', async () => {
      const { a } = await setup()
      const row = await db.prepare("SELECT written_at FROM records WHERE user_id = ? AND kind = 'battle'").bind(a).first<{ written_at: number }>()
      expect(row!.written_at).toBeGreaterThan(Date.now() - 60_000)
      const pulled = await handlePull(new D1Repo(db), a, '0', null)
      expect(JSON.stringify(pulled)).not.toContain('written')
    })

    it('모두 빼기: 그 사람 기록만 빠지고 공개 결과를 바로 가린다. 끄면 돌아온다', async () => {
      const { s, a } = await setup()
      expect(await attack(s)).toMatchObject({ games: 7, people: 3 })
      await saveModeration(db, 'admin', a, { excludeAll: true, excludeAfter: null })
      expect(await urgent(s)).toBe(1)
      expect(await stats(s)).toMatchObject({ status: 'pending', reason: 'recomputing' })
      // a가 빠지면 2명뿐이라 그 편성은 공개되지 않는다
      expect(await attack(s)).toBeUndefined()
      await saveModeration(db, 'admin', a, { excludeAll: false, excludeAfter: null })
      expect(await db.prepare('SELECT 1 FROM share_moderation WHERE discord_id = ?').bind(`d-${a}`).first()).toBeNull()
      expect(await attack(s)).toMatchObject({ games: 7, people: 3 })
    })

    it('이 시각 이후: 그 뒤에 올라오거나 고친 기록만, 이 기능 전 기록(written_at 없음)은 남는다', async () => {
      const { s, a } = await setup()
      const [x, y, z] = await ids(a)
      const t = Date.now()
      await db.batch([
        db.prepare("UPDATE records SET written_at = NULL WHERE user_id = ? AND kind = 'battle'").bind(a),
        db.prepare('UPDATE records SET written_at = ? WHERE user_id = ? AND id IN (?, ?)').bind(t + 1000, a, x, y),
        db.prepare('UPDATE records SET written_at = ? WHERE user_id = ? AND id = ?').bind(t - 1000, a, z),
      ])
      await saveModeration(db, 'admin', a, { excludeAll: false, excludeAfter: t })
      // a의 5판 중 t 이후 2판만 빠진다 (z와 NULL 2판은 남음)
      expect(await attack(s)).toMatchObject({ games: 5, people: 3 })
      const page = await shareRecordsPage(db, a, null)
      expect(page.rows.filter((r) => r.excluded === 'after').map((r) => r.id).sort()).toEqual([x, y].sort())
    })

    it('골라서 빼기: 그 사람의 공유 중인 전투만, 다른 사람의 기록 ID는 무시하고, 되돌릴 수 있다', async () => {
      const { s, a, b } = await setup()
      const [x] = await ids(a)
      const [other] = await ids(b)
      await rebuildSeasonStats(db, s)
      const p = await setRecordExclusions(db, 'admin', a, { exclude: [x, other, 'nope'] })
      expect(p.excludedRecords).toBe(1)
      expect(await urgent(s)).toBe(1)
      expect(await attack(s)).toMatchObject({ games: 6 })
      expect((await shareRecordsPage(db, a, null)).rows.find((r) => r.id === x)).toMatchObject({ picked: true, excluded: 'record' })
      expect((await setRecordExclusions(db, 'admin', a, { include: [x] })).excludedRecords).toBe(0)
      expect(await attack(s)).toMatchObject({ games: 7 })
      await expect(setRecordExclusions(db, 'admin', a, { exclude: Array.from({ length: 501 }, (_, i) => `id${i}`) })).rejects.toBeInstanceOf(ShareLimitError)
    })

    it('사람 단위 조치는 Discord ID에 묶여 계정을 지웠다 다시 만들어도 이어진다', async () => {
      const { a } = await setup()
      await saveModeration(db, 'admin', a, { excludeAll: true, excludeAfter: null })
      await db.batch([db.prepare('DELETE FROM season_consents WHERE user_id = ?').bind(a), db.prepare('DELETE FROM users WHERE id = ?').bind(a)])
      const again = `${a}-again`
      await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(again, `d-${a}`, 'tester', Date.now()).run()
      const s2 = await official()
      await push(again, [battle(s2)])
      await share(again, s2)
      expect((await shareLimitsReport(db)).people.find((p) => p.id === again)).toMatchObject({ excludeAll: true })
    })

    it('기록 목록: 편성·승패·시각만 (딜량·파일 해시 없음), 한 쪽 100건씩, 공유하지 않는 사람은 404', async () => {
      const s = await official()
      const [a, b, c] = [await user(), await user(), await user()]
      await push(a, Array.from({ length: 100 }, () => battle(s)))
      await push(a, Array.from({ length: 30 }, () => battle(s)))
      for (const u of [a, b, c]) await share(u, s)
      const first = await shareRecordsPage(db, a, null)
      expect(first.total).toBe(130)
      expect(first.rows).toHaveLength(100)
      expect(first.next).not.toBeNull()
      const second = await shareRecordsPage(db, a, first.next)
      expect(second.rows).toHaveLength(30)
      expect(second.next).toBeNull()
      expect(second.total).toBeNull()
      expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(130)
      const json = JSON.stringify(first)
      expect(json).not.toContain('damage')
      expect(json).not.toContain('fileHash')
      expect(json).not.toContain('playedAt')
      expect(first.rows[0].left).toMatchObject({ role: 'attack', outcome: 'win', team: ATK })
      await expect(shareRecordsPage(db, await user(), null)).rejects.toMatchObject({ status: 404 })
    })
  })

  it('기여자 보기: 고른 조합·학생을 누가 몇 판 올렸는지, 튀는 값, 읽은 양은 예산에, 예산이 없으면 거절', async () => {
    const s = await official()
    const [a, b, c] = [await user(), await user(), await user()]
    await push(a, Array.from({ length: 6 }, () => battle(s)))
    await push(b, [battle(s, { win: false })])
    await push(c, [battle(s, { me: ['2', '1', '3', '4', '5', '6'] })])
    for (const u of [a, b, c]) await share(u, s)
    const q = { seasonId: s, role: 'attack', team: ATK_KEY, student: null }
    const today = new Date().toISOString().slice(0, 10)
    const before = await db.prepare('SELECT rows_read FROM stats_budget WHERE day = ?').bind(today).first<{ rows_read: number }>()
    const r = await contributorsReport(db, q, 2_000_000)
    expect(r.total).toBe(7)
    expect(r.rows.map((x) => x.userId)).toEqual([a, b])
    expect(r.rows[0]).toMatchObject({ games: 6, wins: 6, code: personCode(a) })
    expect(JSON.stringify(r)).not.toContain(`d-${a}`)
    expect(r.rows[0].share).toBeCloseTo(6 / 7, 5)
    expect(r.rows[0].flags).toContain('dominant')
    // 학생으로: 1은 세 사람 모두의 공격 편성에 있다
    const st = await contributorsReport(db, { seasonId: s, role: 'attack', team: null, student: '1' }, 2_000_000)
    expect(st.total).toBe(8)
    expect(st.rows.map((x) => x.userId).sort()).toEqual([a, b, c].sort())
    // 방어 쪽 조합은 따로
    expect((await contributorsReport(db, { ...q, role: 'defense', team: DEF_KEY }, 2_000_000)).total).toBe(8)
    const after = await db.prepare('SELECT rows_read FROM stats_budget WHERE day = ?').bind(today).first<{ rows_read: number }>()
    expect((after?.rows_read ?? 0) > (before?.rows_read ?? 0)).toBe(true)
    for (const bad of [{ ...q, team: 'x' }, { ...q, team: null }, { ...q, student: '1' }, { ...q, role: 'both' }, { ...q, seasonId: 'nope' }]) {
      await expect(contributorsReport(db, bad, 2_000_000)).rejects.toMatchObject({ status: 400 })
    }
    await expect(contributorsReport(db, q, 0)).rejects.toBeInstanceOf(ContributorsError)
    // "새 계정": 저장해 둔 Discord 계정 생성일(날짜)로
    await db.prepare('UPDATE users SET discord_created_day = ? WHERE id = ?').bind(Date.now() - 3 * 86_400_000, a).run()
    expect((await contributorsReport(db, q, 2_000_000)).rows.find((x) => x.userId === a)?.flags).toContain('new')
  })

  it('Discord ID 키 해시: 비밀키가 있어야 계산되고, 같은 ID면 같은 값, 키가 다르면 다른 값. 계정 생성일은 날짜까지만', async () => {
    const secret = 'x'.repeat(40)
    const raw = '661901441433600000'
    const k1 = await discordKey(secret, raw)
    expect(k1).toMatch(/^k1:[A-Za-z0-9_-]{43}$/)
    expect(await discordKey(secret, raw)).toBe(k1)
    expect(await discordKey('y'.repeat(40), raw)).not.toBe(k1)
    expect(k1).not.toContain(raw)
    expect(await discordKey(undefined, raw)).toBeNull()
    expect(await discordKey('short', raw)).toBeNull()
    expect(await discordKey(secret, 'dev:someone')).toBe('dev:someone')
    expect(new Date(createdDay(raw)!).toISOString()).toBe('2020-01-01T00:00:00.000Z')
  })

  it('원래 ID로 저장된 사용자: 로그인하면 같은 사용자 번호로 키로 옮기고, 예약 작업은 남은 사람을 한꺼번에 옮긴다', async () => {
    const secret = 'z'.repeat(40)
    const rawA = '661901441433600100'
    const rawB = '661901441433600200'
    const [a, b] = [`legacy-${Date.now()}-a`, `legacy-${Date.now()}-b`]
    // 계정을 지운 사람의 조치도 원래 ID로 남아 있을 수 있다
    const rawGone = '661901441433600300'
    await db.batch([
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(a, rawA, 'old a', 0),
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(b, rawB, 'old b', 0),
      db.prepare('INSERT INTO share_moderation (discord_id, exclude_all, updated_at) VALUES (?, 1, 0)').bind(rawA),
      db.prepare('INSERT INTO share_moderation (discord_id, exclude_all, updated_at) VALUES (?, 1, 0)').bind(rawGone),
    ])
    const keyA = (await discordKey(secret, rawA))!
    expect(await upsertUser(db, { key: keyA, raw: rawA, createdDay: createdDay(rawA) }, 'new a')).toBe(a)
    expect(await db.prepare('SELECT discord_id, discord_created_day FROM users WHERE id = ?').bind(a).first()).toEqual({ discord_id: keyA, discord_created_day: createdDay(rawA) })
    // 조치도 같이 옮겨 그 사람에게 계속 걸린다
    expect(await db.prepare('SELECT exclude_all FROM share_moderation WHERE discord_id = ?').bind(keyA).first()).toEqual({ exclude_all: 1 })
    // 다시 로그인해도 같은 사람
    expect(await upsertUser(db, { key: keyA, raw: rawA, createdDay: createdDay(rawA) }, 'new a')).toBe(a)
    // 예약 작업: b를 옮기고, 원래 ID는 하나도 남지 않는다
    expect(await migrateDiscordIds(db, secret)).toBeGreaterThanOrEqual(1)
    expect((await db.prepare('SELECT discord_id FROM users WHERE id = ?').bind(b).first<{ discord_id: string }>())!.discord_id).toBe(await discordKey(secret, rawB))
    expect(await db.prepare("SELECT count(*) AS n FROM users WHERE discord_id GLOB '[0-9]*'").first<{ n: number }>()).toEqual({ n: 0 })
    expect(await db.prepare("SELECT count(*) AS n FROM share_moderation WHERE discord_id GLOB '[0-9]*'").first<{ n: number }>()).toEqual({ n: 0 })
    expect(await db.prepare('SELECT exclude_all FROM share_moderation WHERE discord_id = ?').bind(await discordKey(secret, rawGone)).first()).toEqual({ exclude_all: 1 })
    expect(await migrateDiscordIds(db, secret)).toBe(0)
    expect(await migrateDiscordIds(db, undefined)).toBe(0)
  })

  it('원래 ID와 키 행이 둘 다 있으면: 합치지 않고 원래 ID 계정을 떼어 내고(공유 끔), 조치는 엄한 쪽으로 합친다. 뒤의 사람도 막히지 않는다', async () => {
    const secret = 'w'.repeat(40)
    const raw = '661901441433600400'
    const rawNext = '661901441433600500'
    const key = (await discordKey(secret, raw))!
    const [keyUser, rawUser, nextUser] = ['k', 'r', 'n'].map((s) => `dup-${Date.now()}-${s}`)
    const season = `dup-season-${Date.now()}`
    await db.batch([
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(keyUser, key, 'key', 0),
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(rawUser, raw, 'raw', 0),
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(nextUser, rawNext, 'next', 0),
      db.prepare('INSERT INTO season_consents (user_id, season_id, created_at) VALUES (?, ?, 0)').bind(rawUser, season),
      db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, 0, ?)').bind(`t-${rawUser}`, rawUser, 'c', Date.now() + 86_400_000),
      db.prepare('INSERT INTO share_moderation (discord_id, exclude_all, exclude_after, updated_at) VALUES (?, 0, 5000, 0)').bind(key),
      db.prepare('INSERT INTO share_moderation (discord_id, exclude_all, exclude_after, updated_at) VALUES (?, 0, 3000, 0)').bind(raw),
    ])
    // 한 번에 하나씩 옮겨도 겹친 ID가 뒤를 막지 않는다
    expect(await migrateDiscordIds(db, secret, 1)).toBe(1)
    expect(await migrateDiscordIds(db, secret, 1)).toBe(1)
    expect(await migrateDiscordIds(db, secret, 1)).toBe(0)
    const rows = await db.prepare('SELECT id, discord_id FROM users WHERE id IN (?, ?, ?) ORDER BY id').bind(keyUser, rawUser, nextUser).all<{ id: string; discord_id: string }>()
    expect(Object.fromEntries(rows.results.map((r) => [r.id, r.discord_id]))).toEqual({
      [keyUser]: key,
      [rawUser]: `dup:${key}:${rawUser}`,
      [nextUser]: await discordKey(secret, rawNext),
    })
    expect(await db.prepare('SELECT count(*) AS n FROM season_consents WHERE user_id = ?').bind(rawUser).first()).toEqual({ n: 0 })
    // 떼어 낸 계정의 로그인 세션도 지운다 (그 세션으로 공유를 다시 켜지 못하게)
    expect(await db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').bind(rawUser).first()).toEqual({ n: 0 })
    expect(await db.prepare('SELECT exclude_all, exclude_after FROM share_moderation WHERE discord_id = ?').bind(key).first()).toEqual({ exclude_all: 0, exclude_after: 3000 })
    expect(await db.prepare("SELECT count(*) AS n FROM share_moderation WHERE discord_id GLOB '[0-9]*'").first()).toEqual({ n: 0 })
    // 로그인은 키 행으로
    expect(await upsertUser(db, { key, raw, createdDay: createdDay(raw) }, 'again')).toBe(keyUser)
    // 공유 동의가 만든 가짜 시즌의 통계 행은 치운다 (뒤의 예산 보고 테스트가 공식 시즌만 기대한다)
    await db.prepare('DELETE FROM season_stats WHERE season_id = ?').bind(season).run()
    // 계정을 지우면 떼어 낸 옛 계정도 함께
    await deleteAccount(db, secret, { userId: keyUser, discordId: key })
    expect(await db.prepare('SELECT count(*) AS n FROM users WHERE id IN (?, ?)').bind(keyUser, rawUser).first()).toEqual({ n: 0 })
  })

  it('계정 삭제: 아직 옮기지 않은 같은 사람의 원래 ID 계정도 지워, 나중에 키로 옮겨져 되살아나지 않는다', async () => {
    const secret = 'v'.repeat(40)
    const raw = '661901441433600600'
    const key = (await discordKey(secret, raw))!
    const [keyUser, rawUser] = ['k', 'r'].map((s) => `del-${Date.now()}-${s}`)
    await db.batch([
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(keyUser, key, 'key', 0),
      db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(rawUser, raw, 'raw', 0),
    ])
    await deleteAccount(db, secret, { userId: keyUser, discordId: key })
    expect(await db.prepare('SELECT count(*) AS n FROM users WHERE id IN (?, ?)').bind(keyUser, rawUser).first()).toEqual({ n: 0 })
    expect(await migrateDiscordIds(db, secret)).toBe(0)
    // 다시 로그인하면 새 계정
    const again = await upsertUser(db, { key, raw, createdDay: createdDay(raw) }, 'new')
    expect([keyUser, rawUser]).not.toContain(again)
    await db.prepare('DELETE FROM users WHERE id = ?').bind(again).run()
  })

  it('공식 시즌이 아니면 공유를 켤 수 없고 통계도 없다', async () => {
    const u = await user()
    await expect(share(u, crypto.randomUUID())).rejects.toMatchObject({ status: 404 })
    expect(await statsResponse(db, crypto.randomUUID())).toBeNull()
    expect(await statsResponse(db, 'not-a-uuid')).toBeNull()
  })
})

describe('재계산 비용 제한과 종료 시즌 고정', () => {
  const MIN = 60_000
  /** 다른 테스트가 남긴 시즌은 다시 계산할 것이 없게 해 둔다 (예약 작업이 이 테스트의 시즌만 보게) */
  const settleOthers = (...keep: string[]) =>
    db
      .prepare(`UPDATE season_stats SET built_gen = dirty_gen, urgent = 0, body = coalesce(body, '{}') WHERE season_id NOT IN (${keep.map(() => '?').join(',') || "''"})`)
      .bind(...keep)
      .run()
  async function seasonWith(o: { endsOn?: string | null; archived?: boolean } = {}): Promise<string> {
    const id = crypto.randomUUID()
    await db
      .prepare("INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at) VALUES (?, 'global', ?, NULL, ?, ?, 0, ?)")
      .bind(id, `고정 ${n++}`, o.endsOn ?? null, o.archived ? 1 : 0, Date.now())
      .run()
    return id
  }
  /** 세 사람이 공유한 시즌 (첫 계산까지) */
  async function sharedSeason(s: string, battles = 1): Promise<string[]> {
    const us = [await user(), await user(), await user()]
    for (const u of us) {
      await push(u, Array.from({ length: battles }, () => battle(s)))
      await share(u, s)
    }
    await rebuildSeasonStats(db, s)
    return us
  }
  const row = (s: string) =>
    db.prepare('SELECT urgent, last_rows, last_battles, built_at FROM season_stats WHERE season_id = ?').bind(s).first<{ urgent: number; last_rows: number | null; last_battles: number | null; built_at: number }>()
  const spent = async () => ((await db.prepare('SELECT rows_read FROM stats_budget WHERE day = ?').bind(new Date().toISOString().slice(0, 10)).first<{ rows_read: number }>())?.rows_read ?? 0)

  it('공유한 전투를 지우면 urgent: 바로 가리고, 재동의로는 꺼지지 않으며 다시 계산해야 꺼진다. 내용 수정은 urgent가 아니다', async () => {
    const s = await official()
    const us = await sharedSeason(s)
    const mine = battle(s)
    await push(us[0], [mine])
    // 내용 수정(편성 바꿈): 다시 계산 대상이지만 결과는 그대로 보여 준다
    await push(us[0], [{ ...mine, baseVersion: 1, data: { ...(mine.data as BattleDto), fileHash: hex(777_000 + n) } }])
    expect((await row(s))!.urgent).toBe(0)
    expect((await stats(s)).status).toBe('ready')
    // 삭제: urgent
    await push(us[0], [{ ...mine, baseVersion: 2, op: 'delete', data: undefined }])
    expect((await row(s))!.urgent).toBe(1)
    expect(await stats(s)).toMatchObject({ status: 'pending', reason: 'recomputing' })
    // 다른 사람의 재동의(같은 요청 반복)로는 꺼지지 않는다
    await share(us[1], s)
    expect((await row(s))!.urgent).toBe(1)
    await settleOthers(s)
    // urgent는 간격을 기다리지 않는다
    const r = await rebuildDirtyStats(db, { perRun: 10 })
    expect(r.rebuilt).toContain(s)
    expect((await row(s))!.urgent).toBe(0)
    expect((await stats(s)).status).toBe('ready')
  })

  it('진행 중 시즌: 직전 비용에 비례한 간격이 지나야 다시 계산하고, 실제 읽은 양으로 예산을 맞춘다', async () => {
    const s = await official()
    await sharedSeason(s, 2)
    await settleOthers(s)
    const before = await spent()
    // 첫 계산은 rebuildSeasonStats로 했으므로 last_rows가 없다: 새 기록 → 10분 뒤
    const u = await user()
    await push(u, [battle(s)])
    await share(u, s)
    expect((await rebuildDirtyStats(db, { now: Date.now() + 5 * MIN })).rebuilt).not.toContain(s)
    expect((await rebuildDirtyStats(db, { now: Date.now() + 11 * MIN })).rebuilt).toContain(s)
    const r = (await row(s))!
    expect(r.last_battles).toBe(7)
    expect(r.last_rows).toBeGreaterThan(0)
    // 예약한 추정치가 아니라 실제 읽은 양(+ 전투 수 세기)만 남는다
    const used = (await spent()) - before
    expect(used).toBeGreaterThanOrEqual(r.last_rows!)
    expect(used).toBeLessThan(7 * 50 + 1000)
    // 예산이 아주 작으면 비용이 큰 것처럼 간격이 길어진다: 하루 뒤에야
    await push(u, [battle(s)])
    const small = { dailyRows: r.last_rows! * 10 }
    expect((await rebuildDirtyStats(db, { ...small, now: r.built_at + 60 * MIN })).rebuilt).not.toContain(s)
  })

  it('오늘 예산으로 모자라면 건너뛰고(시도 시각만 남김), 뒤의 시즌은 막지 않는다', async () => {
    const big = await official()
    await sharedSeason(big, 30)
    const small = await official()
    await sharedSeason(small, 1)
    await settleOthers(big, small)
    // big을 먼저 보게 urgent로, small은 첫 계산 대기로
    await db.prepare('UPDATE season_stats SET urgent = 1 WHERE season_id = ?').bind(big).run()
    await db.prepare('UPDATE season_stats SET built_gen = 0, dirty_gen = 1, body = NULL WHERE season_id = ?').bind(small).run()
    const today = await spent()
    // big(90건 × 50행)은 못 들어가고 small(3건)은 들어가는 예산
    const r = await rebuildDirtyStats(db, { dailyRows: today + 3000 })
    expect(r.skipped).toContain(big)
    expect(r.rebuilt).toContain(small)
    expect((await stats(big)).status).toBe('pending')
    expect(await spent()).toBeLessThanOrEqual(today + 3000)
    // 세는 데 읽은 양은 예산에 남고, 미룬 시즌은 오늘 다시 세지 않는다 (다른 시즌을 막지도 않는다)
    const held = await db.prepare('SELECT hold_day FROM season_stats WHERE season_id = ?').bind(big).first<{ hold_day: string }>()
    expect(held!.hold_day).toBe(new Date().toISOString().slice(0, 10))
    const afterSkip = await spent()
    expect(afterSkip).toBeGreaterThan(today)
    const again = await rebuildDirtyStats(db, { dailyRows: afterSkip + 100_000 })
    expect(again.skipped).not.toContain(big)
    expect(again.rebuilt).not.toContain(big)
    // 다음 UTC 날에는 다시 본다
    const tomorrow = await rebuildDirtyStats(db, { now: Date.now() + 86_400_000, dailyRows: 1_000_000 })
    expect(tomorrow.rebuilt).toContain(big)
  })

  it('보관한 시각은 이름을 고쳐도 바뀌지 않고, 보관을 풀면 지운다', async () => {
    const s = await seasonWith({})
    const admin = await user()
    const at = () => db.prepare('SELECT archived_at FROM official_seasons WHERE id = ?').bind(s).first<{ archived_at: number | null }>()
    await updateSeason(db, admin, s, { archived: true })
    const first = (await at())!.archived_at
    expect(first).toBeGreaterThan(0)
    await updateSeason(db, admin, s, { name: '이름 고침' })
    expect((await at())!.archived_at).toBe(first)
    await updateSeason(db, admin, s, { archived: false })
    expect((await at())!.archived_at).toBeNull()
  })

  it('끝난 시즌(보관, 종료일 + 3일 지남)은 새로 공유할 수 없고, 끄기는 된다', async () => {
    const archived = await seasonWith({ archived: true })
    const ended = await seasonWith({ endsOn: '2026-01-01' })
    const u = await user()
    await expect(share(u, archived)).rejects.toMatchObject({ status: 409 })
    await expect(share(u, ended)).rejects.toMatchObject({ status: 409 })
    // 아직 여유 기간이면 된다
    const recent = new Date(Date.now() + 9 * 3_600_000)
    recent.setUTCDate(recent.getUTCDate() - 2)
    const grace = await seasonWith({ endsOn: recent.toISOString().slice(0, 10) })
    expect(await share(u, grace)).toContain(grace)
    expect(JSON.parse((await statsResponse(db, archived))!).frozen).toBe(true)
    expect(JSON.parse((await statsResponse(db, grace))!).frozen).toBe(false)
    // 고정 전에 켜 둔 것은 그대로 두고, 끌 수 있다
    await db.prepare('INSERT INTO season_consents (user_id, season_id, created_at) VALUES (?, ?, 0)').bind(u, archived).run()
    expect(await share(u, archived)).toContain(archived)
    expect(await share(u, archived, false)).not.toContain(archived)
  })

  it('고정된 시즌: 고정 전 변화는 마지막으로 한 번 반영하고, 그 뒤 새 기록으로는 다시 계산하지 않는다. 철회는 반영한다', async () => {
    const s = await official()
    const us = await sharedSeason(s)
    await settleOthers(s)
    // 시즌이 끝났는데 그 전에 들어온 기록이 아직 반영되지 않았다
    await push(us[0], [battle(s)])
    await db.prepare("UPDATE official_seasons SET ends_on = '2026-01-01', archived = 0 WHERE id = ?").bind(s).run()
    await db.prepare('UPDATE season_stats SET built_at = ? WHERE season_id = ?').bind(Date.parse('2026-01-02T00:00:00Z'), s).run()
    expect((await rebuildDirtyStats(db)).rebuilt).toContain(s)
    expect((await stats(s)).stats.battles).toBe(4)
    // 고정된 뒤의 새 기록: 다시 계산하지 않는다
    await push(us[1], [battle(s)])
    expect((await rebuildDirtyStats(db, { now: Date.now() + 2 * 86_400_000 })).rebuilt).not.toContain(s)
    expect((await stats(s)).stats.battles).toBe(4)
    // 철회: 고정돼도 다시 계산해서 뺀다
    await share(us[2], s, false)
    expect((await stats(s)).status).toBe('pending')
    expect((await rebuildDirtyStats(db)).rebuilt).toContain(s)
    expect((await stats(s)).stats.battles).toBeNull()
  })

  it('관리 화면 보고: 오늘 쓴 예산과 시즌마다 상태(최신·간격 대기·가림·미룸·고정)', async () => {
    const [idle, waiting, hidden, held, frozenS] = [await official(), await official(), await official(), await official(), await official()]
    const people = await sharedSeason(idle)
    for (const s of [waiting, hidden, held, frozenS]) await sharedSeason(s)
    await push(people[0], [battle(waiting)].map((x) => ({ ...x, data: { ...(x.data as BattleDto), seasonId: waiting } })))
    await share(people[0], waiting)
    await db.prepare('UPDATE season_stats SET urgent = 1 WHERE season_id = ?').bind(hidden).run()
    await db.prepare('UPDATE season_stats SET hold_day = ? WHERE season_id = ?').bind(new Date().toISOString().slice(0, 10), held).run()
    await db.prepare('UPDATE official_seasons SET archived = 1, archived_at = ? WHERE id = ?').bind(Date.now() - 1000, frozenS).run()
    const report = normalizeStatsBudget(JSON.parse(JSON.stringify(await statsBudgetReport(db, { dailyRows: 2_000_000 }))))
    const state = (id: string) => report.seasons.find((s) => s.id === id)!.state
    expect(report.cap).toBe(2_000_000)
    expect(report.spent).toBeGreaterThanOrEqual(0)
    expect(state(idle)).toBe('idle')
    expect(state(waiting)).toBe('waiting')
    expect(state(hidden)).toBe('recomputing')
    expect(state(held)).toBe('held')
    expect(state(frozenS)).toBe('frozen')
    expect(report.seasons.find((s) => s.id === idle)!.name).toMatch(/^통계 /)
    // 사이트 전체 하루 쓰기: 위에서 올린 기록과 공유 동의가 들어 있고, 상한은 write_caps
    expect(report.writes?.cap).toBe(70000)
    expect(report.writes!.spent).toBeGreaterThan(0)
  })
})

describe('공유 통계: 운영자 기록은 조건 없이 (섞어서 보기)', () => {
  it('운영자가 아닌 사람이 3명 미만이면 운영자 몫만(ownerOnly), 3명이 되면 모두의 기록, 빠지면 다시 운영자 몫만', async () => {
    const s = await official()
    const key = ownerKey()
    const owners = { keys: [key], dev: false }
    const o = await ownerUser(key)
    const [a, b, c] = [await user(), await user(), await user()]
    await push(o, [battle(s), battle(s)])
    await push(a, [battle(s, { win: false })])
    await push(b, [battle(s)])
    await push(c, [battle(s)])
    // 운영자는 켜지 않아도 동의가 들어간다
    await prepareOwnerStats(db, owners)
    expect(await db.prepare('SELECT count(*) AS n FROM season_consents WHERE user_id = ? AND season_id = ?').bind(o, s).first()).toEqual({ n: 1 })
    await share(a, s)
    await share(b, s)
    let st = await ownerStats(s, owners)
    // 운영자 + 2명: 운영자 몫만. 사람 수도 운영자만 (다른 사람이 있다는 것도 알 수 없게)
    expect(st.compositions.find((x) => x.team === ATK_KEY && x.role === 'attack')).toMatchObject({ games: 2, wins: 2, people: 1, ownerOnly: true })
    expect(st).toMatchObject({ battles: 2, people: 1, ownerOnly: true, teams: { attack: null, defense: null }, ownerTeams: { attack: 2, defense: 2 } })
    expect(st.students.find((x) => x.key === '1' && x.role === 'attack')).toMatchObject({ games: 2, people: 1, ownerOnly: true, slots: [2, 0, 0, 0, 0, 0] })
    // 운영자를 빼고 3명: 모두의 기록 (사람 수에 운영자도 들어간다)
    await share(c, s)
    st = await ownerStats(s, owners)
    expect(st.compositions.find((x) => x.team === ATK_KEY && x.role === 'attack')).toMatchObject({ games: 5, wins: 4, people: 4, ownerOnly: false })
    expect(st).toMatchObject({ battles: 5, people: 4, ownerOnly: false, teams: { attack: 5, defense: 5 } })
    // 한 명이 끄면 다시 운영자 몫만 (공개되는 값이 운영자 기록 그대로)
    await share(c, s, false)
    st = await ownerStats(s, owners)
    expect(st.compositions.find((x) => x.team === ATK_KEY && x.role === 'attack')).toMatchObject({ games: 2, wins: 2, people: 1, ownerOnly: true })
    // 운영자는 끌 수 없다
    await expect(setConsent(db, o, { seasonId: s, share: false }, Date.now(), true)).rejects.toMatchObject({ status: 409 })
  })

  it('운영자가 여럿이어도 일반 공유자 1명의 기록은 섞지 않는다', async () => {
    const s = await official()
    const keys = [ownerKey(), ownerKey()]
    const owners = { keys, dev: false }
    const [o1, o2] = [await ownerUser(keys[0]), await ownerUser(keys[1])]
    const a = await user()
    await push(o1, [battle(s)])
    await push(o2, [battle(s, { win: false })])
    await push(a, [battle(s), battle(s)])
    await prepareOwnerStats(db, owners)
    await share(a, s)
    const st = await ownerStats(s, owners)
    expect(st.compositions.find((x) => x.team === ATK_KEY && x.role === 'attack')).toMatchObject({ games: 2, wins: 1, people: 2, ownerOnly: true })
    expect(st).toMatchObject({ battles: 2, people: 2, ownerOnly: true })
  })

  it('같은 전투를 운영자와 다른 사람이 올리면 운영자 기록을 남겨, 다른 사람의 공유로 운영자 몫이 바뀌지 않는다', async () => {
    const s = await official()
    const key = ownerKey()
    const owners = { keys: [key], dev: false }
    const o = await ownerUser(key)
    const a = await user()
    const same = { fileHash: hex(++hashN), dmg: 5000 }
    await push(o, [battle(s, same)])
    await push(a, [battle(s, same), battle(s, { mirrored: true, dmg: 5000, fileHash: hex(++hashN) })])
    await prepareOwnerStats(db, owners)
    const before = await ownerStats(s, owners)
    await share(a, s)
    const after = await ownerStats(s, owners)
    expect(before.compositions.find((x) => x.team === ATK_KEY && x.role === 'attack')).toMatchObject({ games: 1, ownerOnly: true })
    expect(after.compositions).toEqual(before.compositions)
    expect(after).toMatchObject({ battles: 1, people: 1, ownerOnly: true })
  })

  it('운영자 동의는 진행 중 시즌에만, 결과의 지문이 지금과 다르면(설정 변경·보관 해제·옛 버전 계산) 가리고 다시 계산', async () => {
    const open = await official()
    const archived = await official()
    await db.prepare('UPDATE official_seasons SET archived = 1 WHERE id = ?').bind(archived).run()
    const ended = crypto.randomUUID()
    await db
      .prepare("INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at) VALUES (?, 'global', ?, '2020-01-01', '2020-01-14', 0, 0, 0)")
      .bind(ended, `끝난 ${ended.slice(0, 4)}`)
      .run()
    const key = ownerKey()
    const owners = { keys: [key], dev: false }
    const o = await ownerUser(key)
    await prepareOwnerStats(db, owners)
    const consents = await db.prepare('SELECT season_id FROM season_consents WHERE user_id = ?').bind(o).all<{ season_id: string }>()
    const ids = consents.results.map((r) => r.season_id)
    expect(ids).toContain(open)
    expect(ids).not.toContain(archived)
    expect(ids).not.toContain(ended)
    const urgentOf = async (s: string) => (await db.prepare('SELECT urgent FROM season_stats WHERE season_id = ?').bind(s).first<{ urgent: number }>())!.urgent
    // 계산해 두면 같은 설정으로는 다시 표시하지 않고, 운영자가 바뀌면 가리고 표시한다
    await rebuildSeasonStats(db, open, Date.now(), owners)
    await prepareOwnerStats(db, owners)
    let g = await gen(open)
    expect(g!.dirty_gen).toBe(g!.built_gen)
    expect(await urgentOf(open)).toBe(0)
    const owners2 = { keys: [key, ownerKey()], dev: false }
    await prepareOwnerStats(db, owners2)
    g = await gen(open)
    expect(g!.dirty_gen).toBeGreaterThan(g!.built_gen)
    expect(await urgentOf(open)).toBe(1)
    await rebuildSeasonStats(db, open, Date.now(), owners2)
    // 배포가 바뀌는 사이 옛 버전이 계산한 결과(지문 없음)도 다시
    await db.prepare('UPDATE season_stats SET stats_fp = NULL WHERE season_id = ?').bind(open).run()
    await prepareOwnerStats(db, owners2)
    expect(await urgentOf(open)).toBe(1)
    await rebuildSeasonStats(db, open, Date.now(), owners2)
    // 보관한 동안 설정이 바뀌면 그 시즌은 그대로 두었다가, 보관을 풀면 다시
    await db.prepare('UPDATE official_seasons SET archived = 1 WHERE id = ?').bind(open).run()
    await prepareOwnerStats(db, owners)
    expect(await urgentOf(open)).toBe(0)
    await db.prepare('UPDATE official_seasons SET archived = 0 WHERE id = ?').bind(open).run()
    await prepareOwnerStats(db, owners)
    expect(await urgentOf(open)).toBe(1)
  })

  it('운영자에서 빠져도 인원에서 계속 빼, 예전에 공개된 운영자 몫으로 다른 사람의 기록을 알아낼 수 없다', async () => {
    const s = await official()
    const keys = [ownerKey(), ownerKey()]
    const [o1, o2] = [await ownerUser(keys[0]), await ownerUser(keys[1])]
    const a = await user()
    await push(o1, [battle(s)])
    await push(o2, [battle(s)])
    await push(a, [battle(s, { win: false })])
    const owners = { keys, dev: false }
    await prepareOwnerStats(db, owners)
    await share(a, s)
    expect(await ownerStats(s, owners)).toMatchObject({ battles: 2, people: 2, ownerOnly: true })
    // 둘 다 운영자에서 빠짐: 운영자였던 둘은 여전히 인원에서 빠지므로 a 혼자 → 숨김 (모두의 기록 3판을 공개하지 않는다)
    const none = { keys: [], dev: false }
    await prepareOwnerStats(db, none)
    const st = await ownerStats(s, none)
    expect(st).toMatchObject({ battles: null, people: null, ownerOnly: false, compositions: [], students: [] })
  })
})
