// 스킬 데이터와 스킬 아이콘: data 브랜치(미러)를 먼저 보고, 아이콘 이름이 없는 옛 미러는 건너뛴다.
// 아이콘은 프로필을 열 때 그 학생 것만 받아 두고, 받아 둔 것은 다시 받지 않는다.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService } from '../src/core/service'
import { SKILL_DATA_SOURCES, skillIconNames, skillIconPath } from '../src/shared/skills'
import { isBackupPath, isImagePath } from '../src/core/storage'

const WEBP = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0))))
const [raw, , schale] = SKILL_DATA_SOURCES

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-skill-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  return { store, svc: new AppService(store) }
}

/** 학생 n명의 원본 스킬. icon이 false면 아이콘 이름이 없는 옛 형식 */
const skillStudents = (n: number, icon = true) =>
  Array.from({ length: n }, (_, i) => ({
    Id: 10000 + i,
    Skills: {
      Ex: { Name: `EX${i}`, Desc: '<?1> 대미지', Parameters: [['10%', '20%']], Cost: [3], ...(icon ? { Icon: 'COMMON_SKILLICON_FAN' } : {}) },
      Passive: { Name: `강화${i}`, Desc: '공격력 증가', ...(icon ? { Icon: 'COMMON_SKILLICON_STATBUFF' } : {}) },
    },
  }))

function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input)
    calls.push(url)
    return routes[url] ? routes[url]() : new Response('not found', { status: 404 })
  })
  return calls
}
const json = (body: unknown) => () => new Response(JSON.stringify(body))

afterEach(() => vi.unstubAllGlobals())

describe('스킬 데이터 출처', () => {
  it('아이콘 이름이 있는 미러면 미러에서 받는다', async () => {
    const calls = stubFetch({ [raw.url]: json({ schema: 1, terms: {}, students: skillStudents(120) }) })
    const { svc } = await setup()
    const { skills, error } = await svc.getStudentSkills([10000])
    expect(error).toBeNull()
    expect(skills['10000'].ex).toMatchObject({ name: 'EX0', icon: 'COMMON_SKILLICON_FAN', cost: 3, desc: '20% 대미지' })
    expect(skillIconNames(skills['10000'])).toEqual(['COMMON_SKILLICON_FAN', 'COMMON_SKILLICON_STATBUFF'])
    expect(calls).not.toContain(schale.url)
  })

  it('아이콘 이름이 없는 옛 미러는 건너뛰고 SchaleDB에서 받는다', async () => {
    const old = json({ schema: 1, terms: {}, students: skillStudents(120, false) })
    const calls = stubFetch({
      [SKILL_DATA_SOURCES[0].url]: old,
      [SKILL_DATA_SOURCES[1].url]: old,
      [schale.url]: json(skillStudents(120)),
      [schale.terms!]: json({ BuffName: {} }),
    })
    const { svc } = await setup()
    const { skills } = await svc.getStudentSkills([10001])
    expect(skills['10001'].passive?.icon).toBe('COMMON_SKILLICON_STATBUFF')
    expect(calls).toContain(schale.url)
  })

  it('아이콘이 들어가기 전(schema 1)에 받아 둔 파일은 다시 받는다', async () => {
    const calls = stubFetch({ [raw.url]: json({ schema: 1, terms: {}, students: skillStudents(120) }) })
    const { store, svc } = await setup()
    await store.writeJson('student-skills.json', { schema: 1, fetchedAt: new Date().toISOString(), source: 'mirror', students: {} })
    await svc.getStudentSkills([10000])
    expect(calls).toContain(raw.url)
  })
})

describe('스킬 아이콘', () => {
  const mirror = (name: string) => `https://raw.githubusercontent.com/NXYUI/BA-Plana-Report/data/icons/skill/${name}.webp`
  const schaleIcon = (name: string) => `https://schaledb.com/images/skill/${name}.webp`

  it('data 브랜치에서 먼저 받고, 없으면 SchaleDB에서 받는다. 받아 둔 것은 다시 받지 않는다', async () => {
    const calls = stubFetch({ [mirror('A')]: () => new Response(WEBP), [schaleIcon('B')]: () => new Response(WEBP) })
    const { store, svc } = await setup()
    expect(await svc.ensureSkillIcons(['A', 'B', 'A'])).toEqual(['A', 'B'])
    expect(await store.fileExists(skillIconPath('A'))).toBe(true)
    expect(calls.filter((u) => u.includes('/A.webp'))).toEqual([mirror('A')])
    calls.length = 0
    expect(await svc.ensureSkillIcons(['A', 'B'])).toEqual(['A', 'B'])
    expect(calls).toEqual([])
  })

  it('받지 못했거나 WebP가 아니면 빼고 돌려준다 (화면은 대신 글자를 보여 준다)', async () => {
    stubFetch({ [mirror('HTML')]: () => new Response('<html></html>') })
    const { store, svc } = await setup()
    expect(await svc.ensureSkillIcons(['HTML', 'NONE'])).toEqual([])
    expect(await store.fileExists(skillIconPath('HTML'))).toBe(false)
  })

  it('이름이 이상하거나 너무 많으면 받지 않는다', async () => {
    const calls = stubFetch({})
    const { svc } = await setup()
    await expect(svc.ensureSkillIcons(['../x'])).rejects.toThrow(/잘못된/)
    await expect(svc.ensureSkillIcons(Array.from({ length: 13 }, (_, i) => `A${i}`))).rejects.toThrow(/잘못된/)
    expect(calls).toEqual([])
  })

  it('아이콘 파일은 화면에 내보낼 수 있는 캐시이고, 백업에는 넣지 않는다', () => {
    expect(isImagePath(skillIconPath('COMMON_SKILLICON_FAN'))).toBe(true)
    expect(isBackupPath(skillIconPath('COMMON_SKILLICON_FAN'))).toBe(false)
    expect(isImagePath('skill-icons/../data.json')).toBe(false)
  })
})
