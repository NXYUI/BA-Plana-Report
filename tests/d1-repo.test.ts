// D1 저장소를 로컬 D1(실제 SQLite, wrangler)로 확인한다: 한 트랜잭션 쓰기, 트리거 사용량, 한도 초과 시 전체 취소,
// 메모리 저장소와 같은 결과. 마이그레이션 파일을 그대로 적용한다.

import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { D1Repo, type D1Like } from '../worker/d1Repo'
import { startLocalD1 } from './local-d1'
import { MemoryRepo } from '../src/core/sync/memoryRepo'
import { handlePull, handlePush, utcDay } from '../src/core/sync/server'
import { SYNC_LIMITS, type PushChange } from '../src/core/sync/model'
import { VAULT_LIMITS } from '../src/core/vault/model'
import { SeasonError, createSeason, updateSeason } from '../worker/seasons'
import { PRESET_LIMITS, aliasPresetsResponse, saveAliasPreset } from '../worker/aliases'

let db: D1Like
let dispose: (() => Promise<void>) | undefined

beforeAll(async () => {
  ;({ db, dispose } = await startLocalD1('ba-d1-'))
}, 180_000)
afterAll(async () => {
  await dispose?.()
})

let n = 0
async function user(): Promise<string> {
  const id = `u-${Date.now()}-${n++}`
  await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(id, `d-${id}`, 'tester', Date.now()).run()
  return id
}
const usage = (id: string) => db.prepare('SELECT seq, battles, seasons, aliases, bytes, rows FROM users WHERE id = ?').bind(id).first<Record<string, number>>()

const season = (id: string, name = '시즌'): PushChange => ({ kind: 'season', id, baseVersion: 0, op: 'upsert', data: { name, createdAt: '2026-10-01T00:00:00Z' } })
const battle = (id: string, seasonId: string, dmg = 1): PushChange => ({
  kind: 'battle',
  id,
  baseVersion: 0,
  op: 'upsert',
  data: {
    seasonId,
    createdAt: '2026-10-01T00:00:00Z',
    fileHash: 'a'.repeat(64),
    panelHash: '',
    left: { role: 'attack', outcome: 'win', slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 1), damage: dmg })) },
    right: { role: 'defense', outcome: 'lose', slots: Array.from({ length: 6 }, (_, i) => ({ studentKey: String(i + 7), damage: dmg })) },
  },
})

describe('D1 저장소 (로컬 D1)', () => {
  it('메모리 저장소와 같은 결과: 쓰기·충돌·시즌 연쇄 삭제·받기', async () => {
    const d1 = new D1Repo(db)
    const mem = new MemoryRepo()
    const uid = await user()
    const s1 = crypto.randomUUID()
    const b1 = crypto.randomUUID()
    const b2 = crypto.randomUUID()
    const steps: PushChange[][] = [
      [season(s1), battle(b1, s1, 1), battle(b2, s1, 2)],
      [{ ...battle(b1, s1, 9), baseVersion: 1 }, { ...battle(b2, s1, 9), baseVersion: 5 }],
      [{ kind: 'season', id: s1, baseVersion: 1, op: 'delete' }],
      [{ ...battle(b1, s1, 3), baseVersion: 3 }],
    ]
    for (const changes of steps) {
      const [a, b] = await Promise.all([handlePush(d1, uid, changes), handlePush(mem, uid, changes)])
      expect(a).toEqual(b)
    }
    const [pa, pb] = await Promise.all([handlePull(d1, uid, 0, null), handlePull(mem, uid, 0, null)])
    expect(pa.changes.map(({ kind, id, version, deleted }) => ({ kind, id, version, deleted }))).toEqual(
      pb.changes.map(({ kind, id, version, deleted }) => ({ kind, id, version, deleted })),
    )
    expect(pa.upto).toBe(pb.upto)
    // 순번은 빈틈없이 차례로
    expect(pa.changes.map((c) => c.seq)).toEqual([...pa.changes.map((c) => c.seq)].sort((x, y) => x - y))
    // 트리거 사용량 = 메모리 저장소 사용량
    const u = (await usage(uid))!
    const m = await mem.counters(uid)
    expect({ battles: u.battles, seasons: u.seasons, aliases: u.aliases, bytes: u.bytes, rows: u.rows }).toEqual(m)
  })

  it('받기 순번은 쓰기와 같은 트랜잭션에서 오른다 (끝 순번까지의 행이 모두 보인다)', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    const s = crypto.randomUUID()
    await handlePush(d1, uid, [season(s), ...Array.from({ length: 5 }, (_, i) => battle(crypto.randomUUID(), s, i))])
    const page = await handlePull(d1, uid, 0, null)
    expect(page.changes).toHaveLength(6)
    expect(page.changes[page.changes.length - 1].seq).toBe(page.upto)
  })

  it('한도를 넘는 쓰기는 트리거가 트랜잭션 전체를 취소한다 (먼저 확인을 건너뛴 동시 요청 흉내)', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    await db.prepare('UPDATE users SET seasons = ? WHERE id = ?').bind(SYNC_LIMITS.seasons, uid).run()
    const before = (await usage(uid))!
    const id = crypto.randomUUID()
    const rows = await d1.commit(uid, [
      { prev: null, next: { kind: 'season', id, version: 1, deleted: false, data: '{"createdAt":"x","name":"y"}', parent: null } },
    ])
    expect(rows.size).toBe(0)
    const after = (await usage(uid))!
    expect(after.seq).toBe(before.seq) // 순번 예약도 함께 취소됨
    expect(after.seasons).toBe(SYNC_LIMITS.seasons)
  })

  it('하루 쓰기 예산을 넘으면 아무것도 반영하지 않고 한도로 알린다 (날짜가 바뀌면 다시 센다)', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    // 예산은 Discord ID 키 해시(users.discord_id)로 센다
    await db.prepare('INSERT INTO sync_budget (key, day, writes) VALUES (?, ?, ?)').bind(`d-${uid}`, utcDay(), SYNC_LIMITS.dailyWrites - 1).run()
    const s = crypto.randomUUID()
    const res = await handlePush(d1, uid, [season(s), battle(crypto.randomUUID(), s)])
    expect(res.map((r) => r.status)).toEqual(['limit', 'limit'])
    expect((await usage(uid))!.seq).toBe(0)
    // 어제 예산을 다 쓴 사용자도 오늘은 쓸 수 있다
    await db.prepare('UPDATE sync_budget SET day = ? WHERE key = ?').bind(utcDay() - 1, `d-${uid}`).run()
    const ok = await handlePush(d1, uid, [season(s)])
    expect(ok[0].status).toBe('ok')
  })

  it('계정을 지웠다 같은 Discord로 다시 만들어도 그날 쓴 양이 남는다', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    const s = crypto.randomUUID()
    expect((await handlePush(d1, uid, [season(s)]))[0].status).toBe('ok')
    await db.prepare('UPDATE sync_budget SET writes = ? WHERE key = ?').bind(SYNC_LIMITS.dailyWrites, `d-${uid}`).run()
    await db.prepare('DELETE FROM users WHERE id = ?').bind(uid).run()
    const again = `${uid}-again`
    await db.prepare('INSERT INTO users (id, discord_id, name, created_at) VALUES (?, ?, ?, ?)').bind(again, `d-${uid}`, 'tester', Date.now()).run()
    const res = await handlePush(d1, again, [season(crypto.randomUUID())])
    expect(res[0].status).toBe('limit')
  })

  it('사이트 전체 하루 상한(write_caps)을 넘으면 모두의 쓰기를 멈추고 따로 알린다', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    const used = (await db.prepare('SELECT writes FROM global_budget WHERE day = ?').bind(utcDay()).first<{ writes: number }>())?.writes ?? 0
    await db.prepare("UPDATE write_caps SET cap = ? WHERE name = 'global'").bind(used + 1).run()
    try {
      const s = crypto.randomUUID()
      const res = await handlePush(d1, uid, [season(s), battle(crypto.randomUUID(), s)])
      expect(res.map((r) => r.status)).toEqual(['limit', 'limit'])
      expect(res[0].error).toMatch(/서버가 받을 수 있는 양/)
      expect((await usage(uid))!.seq).toBe(0)
      expect((await handlePush(d1, uid, [season(s)]))[0].status).toBe('ok')
    } finally {
      await db.prepare("UPDATE write_caps SET cap = 70000 WHERE name = 'global'").run()
    }
  })

  it('저장량은 UTF-8 바이트로 센다', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    await handlePush(d1, uid, [{ kind: 'alias', id: '10000', baseVersion: 0, op: 'upsert', data: { aliases: ['가나다라마바사'] } }])
    const row = await db.prepare('SELECT data FROM records WHERE user_id = ?').bind(uid).first<{ data: string }>()
    expect((await usage(uid))!.bytes).toBe(new TextEncoder().encode(row!.data).length)
  })

  it('공식 시즌을 가리키는 전투를 받아들인다 (0002 마이그레이션)', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    const official = crypto.randomUUID()
    await db
      .prepare("INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at) VALUES (?, 'global', '공식', '2026-10-01', '2026-10-14', 0, 0, 0)")
      .bind(official)
      .run()
    expect([...(await d1.officialSeasonIds([official, crypto.randomUUID()]))]).toEqual([official])
    const res = await handlePush(d1, uid, [battle(crypto.randomUUID(), official), battle(crypto.randomUUID(), crypto.randomUUID())])
    expect(res.map((r) => r.status)).toEqual(['ok', 'invalid'])
  })

  it('시즌을 지우며 함께 지워진 전투를 다른 기기가 옮겨 다시 올리면 되살린다 (전투만 지운 것은 그대로)', async () => {
    const d1 = new D1Repo(db)
    const uid = await user()
    const official = crypto.randomUUID()
    await db
      .prepare("INSERT INTO official_seasons (id, region, name, starts_on, ends_on, archived, created_at, updated_at) VALUES (?, 'global', '공식2', '2027-10-01', '2027-10-14', 0, 0, 0)")
      .bind(official)
      .run()
    const s = crypto.randomUUID()
    const s2 = crypto.randomUUID()
    const moved = crypto.randomUUID()
    const lone = crypto.randomUUID()
    await handlePush(d1, uid, [season(s), season(s2), battle(moved, s), battle(lone, s2, 2)])
    // 다른 기기: 시즌 s 삭제(전투 연쇄 삭제), 전투 lone만 삭제
    await handlePush(d1, uid, [
      { kind: 'season', id: s, baseVersion: 1, op: 'delete' },
      { kind: 'battle', id: lone, baseVersion: 1, op: 'delete' },
    ])
    expect((await usage(uid))!.battles).toBe(0)
    // 이 기기: 삭제를 본 뒤(버전 2) 공식 시즌으로 옮긴 것을 올린다
    const res = await handlePush(d1, uid, [
      { ...battle(moved, official), baseVersion: 2 },
      { ...battle(lone, official, 2), baseVersion: 2 },
    ])
    expect(res.map((r) => r.status)).toEqual(['ok', 'gone'])
    expect((await usage(uid))!.battles).toBe(1)
    const pulled = await handlePull(d1, uid, 0, null)
    expect(pulled.changes.find((c) => c.id === moved)).toMatchObject({ deleted: false, version: 3 })
  })

  it('공식 시즌 쓰기: 기간 겹침은 쓰는 문장에서 막고, 읽은 뒤 다른 관리자가 고쳤으면 덮어쓰지 않는다', async () => {
    const D = db
    const year = 3000 + (Date.now() % 900)
    const a = await createSeason(D, 'admin', { region: 'jp', name: 'A', startsOn: `${year}-01-01`, endsOn: `${year}-01-14` })
    await expect(createSeason(D, 'admin', { region: 'jp', name: 'B', startsOn: `${year}-01-10`, endsOn: `${year}-01-20` })).rejects.toMatchObject({ status: 409 })
    // 다른 지역은 겹쳐도 된다
    await createSeason(D, 'admin', { region: 'global', name: 'G', startsOn: `${year}-01-10`, endsOn: `${year}-01-20` })
    // 이름을 고치려고 읽은 직후, 다른 관리자가 보관한다
    const racing = {
      prepare(sql: string) {
        const st = D.prepare(sql)
        if (!sql.startsWith('SELECT id, region')) return st
        return {
          bind: (...args: unknown[]) => ({
            first: async () => {
              const row = await st.bind(...args).first()
              await D.prepare('UPDATE official_seasons SET archived = 1, updated_at = updated_at + 5 WHERE id = ?').bind(a.id).run()
              return row
            },
          }),
        }
      },
      batch: (s: Parameters<D1Like['batch']>[0]) => D.batch(s),
    } as unknown as D1Like
    const err = await updateSeason(racing, 'admin', a.id, { name: 'A2' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SeasonError)
    expect((err as SeasonError).message).toMatch(/다른 관리자가 방금/)
    const row = await db.prepare('SELECT name, archived FROM official_seasons WHERE id = ?').bind(a.id).first<{ name: string; archived: number }>()
    expect(row).toEqual({ name: 'A', archived: 1 })
  })

  it('공식 시즌 기간은 비워 둘 수 있다: 미정끼리는 겹치지 않고, null을 보내면 비우고, 안 보낸 필드는 그대로', async () => {
    const D = db
    const year = 5000 + (Date.now() % 900)
    const u1 = await createSeason(D, 'admin', { region: 'jp', name: '미정1', startsOn: null, endsOn: null })
    const u2 = await createSeason(D, 'admin', { region: 'jp', name: '미정2' })
    expect(u1).toMatchObject({ startsOn: null, endsOn: null })
    expect(u2).toMatchObject({ startsOn: null, endsOn: null })
    const dated = await createSeason(D, 'admin', { region: 'jp', name: '정함', startsOn: `${year}-03-01`, endsOn: `${year}-03-14` })
    // 이름만 고치면 기간은 그대로
    expect(await updateSeason(D, 'admin', dated.id, { name: '정함2' })).toMatchObject({ name: '정함2', startsOn: `${year}-03-01`, endsOn: `${year}-03-14` })
    // 기간을 비운다
    expect(await updateSeason(D, 'admin', dated.id, { startsOn: null, endsOn: null })).toMatchObject({ startsOn: null, endsOn: null })
    // 미정 시즌에 날짜를 넣는다 (다른 미정 시즌과는 겹치지 않는다)
    expect(await updateSeason(D, 'admin', u1.id, { startsOn: `${year}-04-01`, endsOn: `${year}-04-14` })).toMatchObject({ startsOn: `${year}-04-01` })
    await expect(createSeason(D, 'admin', { region: 'jp', name: '겹침', startsOn: `${year}-04-10`, endsOn: `${year}-04-20` })).rejects.toMatchObject({ status: 409 })
  })

  it('별칭 프리셋: 공개 응답, 같은 내용은 판 번호를 올리지 않고, 비우면 지우고, 전체 크기 상한', async () => {
    const read = async () => JSON.parse(await aliasPresetsResponse(db)) as { version: number; presets: Record<string, string[]> }
    const v0 = (await read()).version
    await saveAliasPreset(db, 'admin', '10005', { aliases: [' 아저씨 ', '호시'] })
    let r = await read()
    expect(r.presets['10005']).toEqual(['아저씨', '호시'])
    expect(r.version).toBe(v0 + 1)
    await saveAliasPreset(db, 'admin', '10005', { aliases: ['아저씨', '호시'] })
    expect((await read()).version).toBe(v0 + 1)
    await saveAliasPreset(db, 'admin', '10005', { aliases: [] })
    r = await read()
    expect(r.presets['10005']).toBeUndefined()
    expect(r.version).toBe(v0 + 2)
    await expect(saveAliasPreset(db, 'admin', 'abc', { aliases: ['x'] })).rejects.toMatchObject({ status: 404 })
    await expect(saveAliasPreset(db, 'admin', '1', { aliases: ['x'.repeat(31)] })).rejects.toMatchObject({ status: 400 })
    // 전체 크기를 넘기면 거절 (다른 학생 하나가 거의 다 차지하게 해 둔다)
    await db.prepare('INSERT INTO alias_presets (student_key, aliases, updated_at) VALUES (?, ?, 0)').bind('9999999', JSON.stringify(['y'.repeat(PRESET_LIMITS.totalBytes)])).run()
    await expect(saveAliasPreset(db, 'admin', '10006', { aliases: ['넘침'] })).rejects.toMatchObject({ status: 409 })
    await db.prepare('DELETE FROM alias_presets WHERE student_key = ?').bind('9999999').run()
    // 바이트로 센다: 한글은 글자 수보다 3배 크다
    await db.prepare('INSERT INTO alias_presets (student_key, aliases, updated_at) VALUES (?, ?, 0)').bind('9999998', JSON.stringify(['가'.repeat(Math.ceil(PRESET_LIMITS.totalBytes / 3))])).run()
    await expect(saveAliasPreset(db, 'admin', '10007', { aliases: ['넘침'] })).rejects.toMatchObject({ status: 409 })
    await db.prepare('DELETE FROM alias_presets WHERE student_key = ?').bind('9999998').run()
  })

  it('마이그레이션의 한도 값이 SYNC_LIMITS와 같다', () => {
    const sql = readFileSync('migrations/0001_init.sql', 'utf8')
    expect(sql).toContain(`NEW.battles > ${SYNC_LIMITS.battles}`)
    expect(sql).toContain(`NEW.seasons > ${SYNC_LIMITS.seasons}`)
    expect(sql).toContain(`NEW.aliases > ${SYNC_LIMITS.aliases}`)
    expect(sql).toContain(`NEW.bytes > ${SYNC_LIMITS.userBytes}`)
    expect(sql).toContain(`NEW.rows > ${SYNC_LIMITS.rows}`)
    const budgets = readFileSync('migrations/0013_write_budgets.sql', 'utf8')
    expect(budgets).toContain(`NEW.writes > ${SYNC_LIMITS.dailyWrites}`)
    const vault = readFileSync('migrations/0012_vault.sql', 'utf8')
    expect(vault).toContain(`NEW.items > ${VAULT_LIMITS.items}`)
    expect(vault).toContain(`NEW.bytes > ${VAULT_LIMITS.bytes}`)
    expect(vault).toContain(`NEW.writes > ${VAULT_LIMITS.dailyWrites}`)
  })
})
