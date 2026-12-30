// 백업 ZIP: 내보낸 그대로 되살아나는지, 손상·조작된 파일은 아무것도 바꾸지 않고 거절하는지.

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService, type NewBattle } from '../src/core/service'
import { readBackup } from '../src/core/backup'
import type { BattleSide, Roster } from '../src/shared/types'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-backup-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  const service = new AppService(store)
  // 시즌은 원래 서버의 공식 시즌을 쓰지만, 저장소 테스트에서는 예전 방식 시즌 하나를 직접 만든다
  const season = await service.createSeason('시즌 1')
  return { root, store, service, seasonId: season.id }
}

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: i * 100 })),
})
const battle = (seasonId: string, label: string): NewBattle => ({
  seasonId,
  fileHash: createHash('sha256').update(label).digest('hex'),
  panelHash: 'ab12',
  left: side('attack', 'win', ['1', '2', '3', '4', '5', '6']),
  right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12']),
})

const roster: Roster = {
  syncedAt: '2026-10-01T00:00:00.000Z',
  source: 'mirror',
  students: [
    {
      key: '1',
      ids: [1],
      name: '학생1',
      baseName: '학생1',
      variant: null,
      squad: 'striker',
      released: { jp: true, global: true },
      aliases: ['별칭'],
      order: 0,
      icons: ['icons/1.webp'],
      refs: [],
    },
  ],
}

/** 기록 1건, 명부, 아이콘, 기준 이미지, 리포트 이미지가 있는 데이터 */
async function populated() {
  const ctx = await setup()
  await ctx.store.writeJson('roster.json', roster)
  await ctx.store.writeFile('icons/1.webp', new Uint8Array([9, 9, 9]))
  const { record } = await ctx.service.saveBattle(battle(ctx.seasonId, 'a'), new Uint8Array([0xff, 0xd8, 1, 2]))
  await ctx.service.addStudentRef('1', new Uint8Array([7, 7]), { battleId: record!.id, side: 'left', slot: 0 })
  return { ...ctx, record: record! }
}

/** ZIP을 풀어 고친 뒤 다시 묶는다 */
function rezip(zip: Uint8Array, edit: (entries: Record<string, Uint8Array>) => void): Uint8Array {
  const entries = unzipSync(zip)
  edit(entries)
  return zipSync(entries)
}

describe('백업 내보내기·복원', () => {
  it('내보낸 백업을 새 데이터 폴더에 복원하면 기록·명부·이미지가 그대로 돌아온다', async () => {
    const src = await populated()
    const zip = await src.service.exportBackup('9.9.9')

    const dst = await setup()
    const r = await dst.service.importBackup(zip)
    expect(r.battles).toBe(1)

    const data = await dst.service.getData()
    expect(data.battles.map((b) => b.id)).toEqual([src.record.id])
    const st = (await dst.service.getRoster()).students[0]
    expect(st.aliases).toEqual(['별칭'])
    expect(st.refs).toHaveLength(1)
    // 기준 이미지의 출처(전투 ID)가 이어져 있어야 기록을 지울 때 함께 철회된다
    expect(readFileSync(join(dst.root, 'BA-DATA', st.refs[0]))).toEqual(Buffer.from([7, 7]))
    expect(readFileSync(join(dst.root, 'BA-DATA', 'icons', '1.webp'))).toEqual(Buffer.from([9, 9, 9]))
    // 미러에도 같은 내용
    expect(readFileSync(join(dst.root, 'mirror', 'BA-DATA', st.refs[0]))).toEqual(Buffer.from([7, 7]))

    await dst.service.deleteBattle(src.record.id)
    expect((await dst.service.getRoster()).students[0].refs).toHaveLength(0)
  })

  it('복원 전 데이터는 지우지 않고 before-restore 폴더로 옮겨 둔다', async () => {
    const src = await populated()
    const zip = await src.service.exportBackup('1')
    const dst = await setup()
    await dst.service.saveBattle(battle(dst.seasonId, 'old'), null)
    const before = readFileSync(join(dst.root, 'BA-DATA', 'data.json'), 'utf8')

    const r = await dst.service.importBackup(zip)
    expect(r.previousSavedTo).toBeTruthy()
    expect(readFileSync(join(r.previousSavedTo!, 'data.json'), 'utf8')).toBe(before)
    // 보관 폴더는 미러로 복제하지 않는다
    expect(readdirSync(join(dst.root, 'mirror', 'BA-DATA')).some((n) => n.startsWith('before-restore'))).toBe(false)
  })

  it('파일 내용이 manifest의 해시와 다르면 거절하고 지금 데이터는 그대로 둔다', async () => {
    const src = await populated()
    const zip = await src.service.exportBackup('1')
    const tampered = rezip(zip, (e) => {
      const rel = Object.keys(e).find((k) => k.startsWith('refs/'))!
      e[rel] = new Uint8Array([6, 6])
    })
    const dst = await setup()
    await dst.service.saveBattle(battle(dst.seasonId, 'keep'), null)
    await expect(dst.service.importBackup(tampered)).rejects.toThrow(/손상/)
    expect((await dst.service.getData()).battles).toHaveLength(1)
  })

  it('허용되지 않는 경로가 manifest에 있으면 거절한다', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    for (const path of ['../evil.json', 'refs/1/../../x.png', 'app.exe', 'C:/x/data.json']) {
      const bad = rezip(zip, (e) => {
        const m = JSON.parse(strFromU8(e['manifest.json']))
        m.files.push({ path, size: 1, sha256: '00' })
        e['manifest.json'] = strToU8(JSON.stringify(m))
      })
      await expect(readBackup(bad), path).rejects.toThrow(/허용되지 않는/)
    }
  })

  it('manifest에 없는 파일은 무시한다 (몰래 끼워 넣은 파일이 쓰이지 않는다)', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    const extra = rezip(zip, (e) => {
      e['icons/999.webp'] = new Uint8Array([1])
      e['../outside.txt'] = new Uint8Array([1])
    })
    const { files } = await readBackup(extra)
    expect(files.has('icons/999.webp')).toBe(false)
    expect([...files.keys()].some((k) => k.includes('..'))).toBe(false)
  })

  it('BA Plana Report 백업이 아니거나 더 새 형식이면 알아듣게 거절한다', async () => {
    await expect(readBackup(zipSync({ 'a.txt': new Uint8Array([1]) }))).rejects.toThrow(/백업 파일이 아니에요/)
    await expect(readBackup(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/열 수 없어요/)
    const zip = await (await populated()).service.exportBackup('1')
    const newer = rezip(zip, (e) => {
      const m = JSON.parse(strFromU8(e['manifest.json']))
      m.version = 99
      e['manifest.json'] = strToU8(JSON.stringify(m))
    })
    await expect(readBackup(newer)).rejects.toThrow(/더 새 버전/)
    // 이름을 바꾸기 전(BA Combat)에 만든 백업도 복원한다
    const legacy = rezip(zip, (e) => {
      const m = JSON.parse(strFromU8(e['manifest.json']))
      m.format = 'ba-combat-backup'
      e['manifest.json'] = strToU8(JSON.stringify(m))
    })
    await expect(readBackup(legacy)).resolves.toBeTruthy()
    // 판이 정수가 아니면(문자열·NaN 등) 손상으로 본다
    for (const bad of ['3', 2.5, null]) {
      const odd = rezip(zip, (e) => {
        const m = JSON.parse(strFromU8(e['manifest.json']))
        m.version = bad
        e['manifest.json'] = strToU8(JSON.stringify(m))
      })
      await expect(readBackup(odd), String(bad)).rejects.toThrow(/손상/)
    }
  })

  it('data.json 모양이 이상하면 거절한다', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    const broken = rezip(zip, (e) => {
      const body = strToU8(JSON.stringify({ battles: 'nope' }))
      e['data.json'] = body
      const m = JSON.parse(strFromU8(e['manifest.json']))
      const f = m.files.find((x: { path: string }) => x.path === 'data.json')
      f.size = body.length
      f.sha256 = createHash('sha256').update(body).digest('hex')
      e['manifest.json'] = strToU8(JSON.stringify(m))
    })
    await expect(readBackup(broken)).rejects.toThrow()
  })
})

/** 백업 안의 JSON 하나를 바꾸고 manifest의 크기·해시도 맞춰 준다 (해시가 맞아도 내용 검사로 걸러야 한다) */
function withJson(zip: Uint8Array, path: string, edit: (v: any) => unknown): Uint8Array {
  return rezip(zip, (e) => {
    const body = strToU8(JSON.stringify(edit(JSON.parse(strFromU8(e[path])))))
    e[path] = body
    const m = JSON.parse(strFromU8(e['manifest.json']))
    const f = m.files.find((x: { path: string }) => x.path === path)
    f.size = body.length
    f.sha256 = createHash('sha256').update(body).digest('hex')
    e['manifest.json'] = strToU8(JSON.stringify(m))
  })
}

describe('해시가 맞아도 내용이 이상한 백업은 바꾸기 전에 거절한다', () => {
  async function expectRejected(bad: Uint8Array, pattern: RegExp) {
    const dst = await setup()
    await dst.service.saveBattle(battle(dst.seasonId, 'keep'), null)
    const before = readFileSync(join(dst.root, 'BA-DATA', 'data.json'), 'utf8')
    await expect(dst.service.importBackup(bad)).rejects.toThrow(pattern)
    expect(readFileSync(join(dst.root, 'BA-DATA', 'data.json'), 'utf8')).toBe(before)
    expect(readdirSync(join(dst.root, 'BA-DATA')).some((n) => n.startsWith('before-restore'))).toBe(false)
  }

  it('기록 항목이 null', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    await expectRejected(withJson(zip, 'data.json', (d) => ({ ...d, battles: [...d.battles, null] })), /data\.json 내용이 올바르지 않아요/)
  })

  it('없는 시즌을 가리키는 기록, 반대가 아닌 양쪽 역할', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    await expectRejected(withJson(zip, 'data.json', (d) => ({ ...d, battles: d.battles.map((x: any) => ({ ...x, seasonId: 'nope' })) })), /seasonId/)
    await expectRejected(
      withJson(zip, 'data.json', (d) => ({ ...d, battles: d.battles.map((x: any) => ({ ...x, right: { ...x.right, role: x.left.role } })) })),
      /반대/,
    )
  })

  it('설정이 null', async () => {
    const src = await populated()
    await src.service.saveSettings({ server: 'global', minGames: 3, theme: { mode: 'dark', preset: 'blue' } })
    const zip = await src.service.exportBackup('1')
    await expectRejected(withJson(zip, 'settings.json', () => null), /settings\.json/)
  })

  it('기준 이미지가 다른 학생 폴더를 가리킴', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    await expectRejected(
      withJson(zip, 'roster.json', (r) => ({ ...r, students: r.students.map((s: any) => ({ ...s, refs: s.refs.map((x: string) => x.replace('refs/1/', 'refs/9/')) })) })),
      /refs/,
    )
  })

  it('파일 종류에 비해 너무 큰 항목', async () => {
    const zip = await (await populated()).service.exportBackup('1')
    const big = rezip(zip, (e) => {
      const body = new Uint8Array(600 * 1024)
      e['icons/1.webp'] = body
      const m = JSON.parse(strFromU8(e['manifest.json']))
      const f = m.files.find((x: { path: string }) => x.path === 'icons/1.webp')
      f.size = body.length
      f.sha256 = createHash('sha256').update(body).digest('hex')
      e['manifest.json'] = strToU8(JSON.stringify(m))
    })
    await expectRejected(big, /너무 커요/)
  })
})

describe('복원 도중 실패하면 원래 데이터를 지킨다', () => {
  afterEach(() => vi.restoreAllMocks())

  async function prepared() {
    const zip = await (await populated()).service.exportBackup('1')
    const dst = await setup()
    await dst.service.saveBattle(battle(dst.seasonId, 'keep'), null)
    const primary = join(dst.root, 'BA-DATA')
    return { zip, dst, primary, before: readFileSync(join(primary, 'data.json'), 'utf8') }
  }
  const leftovers = (primary: string) => readdirSync(primary).filter((n) => n.startsWith('before-restore') || n.startsWith('.restore-staging'))

  it('새 파일을 쓰다 디스크가 꽉 차면 지금 데이터는 손대지 않는다', async () => {
    const { zip, dst, primary, before } = await prepared()
    const real = fsp.writeFile.bind(fsp)
    vi.spyOn(fsp, 'writeFile').mockImplementation(async (file, data, opts) => {
      if (String(file).includes('.restore-staging') && String(file).endsWith('roster.json')) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })
      return real(file, data, opts)
    })
    await expect(dst.service.importBackup(zip)).rejects.toThrow(/지금 데이터는 그대로/)
    vi.restoreAllMocks()
    expect(readFileSync(join(primary, 'data.json'), 'utf8')).toBe(before)
    expect(leftovers(primary)).toEqual([])
    expect((await dst.service.getData()).battles).toHaveLength(1)
  })

  it('파일을 맞바꾸다 실패하면 옮긴 것을 모두 되돌린다', async () => {
    const { zip, dst, primary, before } = await prepared()
    const real = fsp.rename.bind(fsp)
    let placed = 0
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(from).includes('.restore-staging') && ++placed === 2) throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' })
      return real(from, to)
    })
    await expect(dst.service.importBackup(zip)).rejects.toThrow(/원래 데이터로 되돌렸어요/)
    vi.restoreAllMocks()
    expect(readFileSync(join(primary, 'data.json'), 'utf8')).toBe(before)
    expect(leftovers(primary)).toEqual([])
    expect((await dst.service.getData()).battles.map((b) => b.fileHash)).toEqual([battle(dst.seasonId, 'keep').fileHash])
  })
})

describe('미러에는 앱 데이터 파일만 복제한다', () => {
  it('데이터 폴더의 다른 파일·폴더는 미러로 옮기지 않는다', async () => {
    const { root, service, seasonId } = await setup()
    const primary = join(root, 'BA-DATA')
    writeFileSync(join(primary, 'notes.txt'), 'x')
    mkdirSync(join(primary, 'before-restore-x'), { recursive: true })
    writeFileSync(join(primary, 'before-restore-x', 'data.json'), '{}')
    await service.saveBattle(battle(seasonId, 'm'), null)
    // 다시 켜서 기본 → 미러 맞추기를 거친다
    const again = new DataStore(primary, join(root, 'mirror', 'BA-DATA'))
    await again.init()
    expect(existsSync(join(root, 'mirror', 'BA-DATA', 'notes.txt'))).toBe(false)
    expect(existsSync(join(root, 'mirror', 'BA-DATA', 'before-restore-x'))).toBe(false)
  })
})
