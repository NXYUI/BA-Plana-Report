// 학생 프로필·대사(당번)와 전신 일러스트: 미러(bond.json)를 먼저 보고, 없으면 SchaleDB 원본 세 파일에서 만든다.
// 대사는 글자만 받는다(음성 없음). 그림은 처음 볼 때 받아 두고 다시 받지 않는다. 둘 다 백업에는 넣지 않는다.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService } from '../src/core/service'
import {
  BOND_DATA_SOURCES,
  buildBondFromMirror,
  buildBondFromSchale,
  greetingKinds,
  groupLines,
  victorySpeakers,
  pickLine,
  portraitPath,
  portraitUrls,
  type StudentBond,
} from '../src/shared/bond'
import { isBackupPath, isDataPath, isImagePath } from '../src/core/storage'
import { faceAnchor, placePortrait } from '../src/shared/portrait'

const WEBP = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0))))
const schale = BOND_DATA_SOURCES[2] as { url: string; voice: string; terms: string }

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ba-bond-'))
  const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
  await store.init()
  return { store, svc: new AppService(store) }
}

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

const schaleStudents = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    Id: 10000 + i,
    Name: `학생${i}`,
    FamilyName: '리쿠하치마',
    PersonalName: '아루',
    SchoolYear: '2학년',
    CharacterAge: '17세',
    Birthday: '3월 12일',
    BirthDay: '3/12',
    Hobby: '경영 공부',
    ProfileIntroduction: '흥신소 68의\n자칭 사장.',
    StarGrade: 3,
    CharacterVoice: '近藤玲奈',
    Illustrator: 'DoReMi',
    School: 'Gehenna',
    Club: 'Kohshinjo68',
  }))
const voice = {
  '10000': {
    Normal: [{ Group: 'CharacterGetIdle1', AudioClip: 'x.mp3', Transcription: '후후, 이 몸과 동업하고 싶다고?' }],
    Battle: [{ Group: 'TacticVictory1', AudioClip: 'y.mp3', Transcription: '후후. 이 정도는 간단하지.' }],
    Lobby: [
      { Group: 'UILobbyEnter1', AudioClip: 'a.mp3', Transcription: '선생님! 어서 와.' },
      { Group: 'UILobbyIdle2', AudioClip: 'b.mp3', Transcription: '하하하! 나의 능력이 보고 싶겠지?' },
      { Group: 'UILobbyIdle2', AudioClip: 'c.mp3', Transcription: '…응? 아니라고?' },
      { Group: 'UILobbyIdle3', AudioClip: 'd.mp3' },
      { Group: 'UILobbyUserBDay', AudioClip: 'e.mp3', Transcription: '선생님 생일 축하해!' },
      { Group: 'UILobbyStudentBDay', AudioClip: 'f.mp3', Transcription: '오늘이 바로 이 몸의 생일이니까!' },
    ],
    Event: [],
  },
}
const terms = { SchoolLong: { Gehenna: '게헨나 학원' }, Club: { Kohshinjo68: '흥신소 68' } }

describe('대사 묶기', () => {
  it('같은 묶음 이름은 한 번에 이어지는 대사, 글자 없는 것·선생님 생일은 뺀다', () => {
    const lines = groupLines(voice['10000'].Lobby)
    expect(lines.enter).toEqual([['선생님! 어서 와.']])
    expect(lines.idle).toEqual([['하하하! 나의 능력이 보고 싶겠지?', '…응? 아니라고?']])
    expect(lines.birthday).toEqual([['오늘이 바로 이 몸의 생일이니까!']])
    expect(JSON.stringify(lines)).not.toContain('선생님 생일')
    // 음성 파일 주소는 남기지 않는다
    expect(JSON.stringify(lines)).not.toContain('.mp3')
  })
})

describe('학생 프로필·대사 출처', () => {
  it('SchaleDB 원본 세 파일로 프로필(학교·동아리 이름)과 대사를 만든다', () => {
    const b = buildBondFromSchale(schaleStudents(1), voice, terms)['10000']
    expect(b.profile).toMatchObject({
      familyName: '리쿠하치마',
      personalName: '아루',
      birthday: '3월 12일',
      birthMonthDay: [3, 12],
      intro: '흥신소 68의 자칭 사장.',
      schoolName: '게헨나 학원',
      club: '흥신소 68',
      star: 3,
      voice: '近藤玲奈',
      illustrator: 'DoReMi',
    })
    expect(b.lines.join).toEqual([['후후, 이 몸과 동업하고 싶다고?']])
    expect(b.lines.tacticWin).toEqual([['후후. 이 정도는 간단하지.']])
  })

  it('미러는 형식을 다시 검사한다 (모르는 종류·긴 글자는 버리고, 형식이 다르면 던진다)', () => {
    const m = buildBondFromMirror({
      schema: 1,
      students: [{ Id: 10000, profile: { personalName: '아루', birthMonthDay: [3, 12], school: 'Gehenna; drop' }, lines: { enter: [['안녕']], voice: [['x']], idle: [['가'.repeat(400)]] } }],
    })
    expect(m['10000'].profile).toMatchObject({ personalName: '아루', birthMonthDay: [3, 12], school: null })
    expect(m['10000'].lines).toEqual({ enter: [['안녕']] })
    expect(() => buildBondFromMirror({ schema: 2, students: [] })).toThrow()
  })

  it('미러가 없으면 SchaleDB에서 받아 두고, 두 번째는 받아 둔 것을 쓴다', async () => {
    const calls = stubFetch({ [schale.url]: json(schaleStudents(120)), [schale.voice]: json(voice), [schale.terms]: json(terms) })
    const { svc } = await setup()
    const first = await svc.getStudentBond([10000])
    expect(first.error).toBeNull()
    expect(first.bonds['10000'].profile.club).toBe('흥신소 68')
    expect(calls).toContain(BOND_DATA_SOURCES[0].url)
    const n = calls.length
    expect((await svc.getStudentBond([10000])).bonds['10000'].lines.enter).toEqual([['선생님! 어서 와.']])
    expect(calls.length).toBe(n)
    // 생일은 모든 학생 것을 한 번에
    expect((await svc.getStudentBirthdays())['10001']).toEqual([3, 12])
  })

  it('미러에서 받으면 SchaleDB에 묻지 않는다', async () => {
    const students = Array.from({ length: 120 }, (_, i) => ({ Id: 10000 + i, profile: { personalName: `학생${i}` }, lines: { enter: [['어서 와']] } }))
    const calls = stubFetch({ [BOND_DATA_SOURCES[0].url]: json({ schema: 1, students }) })
    const { svc } = await setup()
    expect((await svc.getStudentBond([10005])).bonds['10005'].profile.personalName).toBe('학생5')
    expect(calls).not.toContain(schale.url)
  })

  it('받지 못하면 이유를 돌려주고, 잘못된 Id는 막는다', async () => {
    stubFetch({})
    const { svc } = await setup()
    const r = await svc.getStudentBond([10000])
    expect(r.bonds).toEqual({})
    expect(r.error).toMatch(/학생 프로필을 받지 못했어요/)
    await expect(svc.getStudentBond([-1])).rejects.toThrow()
    expect(await svc.getStudentBirthdays()).toEqual({})
  })
})

describe('전신 일러스트', () => {
  it('없는 것만 받고, WebP가 아니면 버린다', async () => {
    const calls = stubFetch({
      [portraitUrls(10000).at(-1)!]: () => new Response(WEBP),
      [portraitUrls(10001).at(-1)!]: () => new Response('<html>'),
    })
    const { svc, store } = await setup()
    // 따로 부른다: 한 묶음 안에서는 WebP가 아닌 응답을 준 곳을 건너뛰므로 순서에 따라 결과가 달라진다 (아이콘 받기와 같은 규칙)
    expect(await svc.ensurePortraits([10000])).toEqual([10000])
    expect(await svc.ensurePortraits([10001])).toEqual([])
    expect(await store.fileExists(portraitPath(10000))).toBe(true)
    const n = calls.length
    expect(await svc.ensurePortraits([10000])).toEqual([10000])
    expect(calls.length).toBe(n)
    await expect(svc.ensurePortraits([1.5])).rejects.toThrow()
  })

  it('그림은 이미지로 내주되 백업에는 넣지 않는다. 프로필 캐시도 백업에서 뺀다', () => {
    expect(isImagePath(portraitPath(10000))).toBe(true)
    expect(isBackupPath(portraitPath(10000))).toBe(false)
    expect(isImagePath('portraits/../data.json')).toBe(false)
    expect(isDataPath('student-bond.json')).toBe(true)
    expect(isBackupPath('student-bond.json')).toBe(false)
    expect(isImagePath('student-bond.json')).toBe(false)
  })
})

describe('대사 고르기와 얼굴 위치', () => {
  const bond: StudentBond = {
    profile: buildBondFromSchale(schaleStudents(1), voice, terms)['10000'].profile,
    lines: { enter: [['어서 와']], idle: [['가'], ['나']], birthday: [['생일이야']], halloween: [['사탕!']] },
  }

  it('들어올 때: 학생 생일 → 기념일 → 보통', () => {
    expect(greetingKinds(bond.profile, new Date(2026, 2, 12))[0]).toBe('birthday')
    expect(greetingKinds(bond.profile, new Date(2026, 9, 31))).toEqual(['halloween', 'enter'])
    expect(greetingKinds(bond.profile, new Date(2026, 9, 29))).toEqual(['enter'])
    expect(pickLine(bond, greetingKinds(bond.profile, new Date(2026, 2, 12)))?.parts).toEqual(['생일이야'])
  })

  it('바로 전 대사는 다른 것이 있으면 피하고, 대사가 없는 종류는 건너뛴다', () => {
    expect(pickLine(bond, ['idle'], { avoid: '가', rand: () => 0 })?.parts).toEqual(['나'])
    expect(pickLine(bond, ['xmas', 'enter'])?.kind).toBe('enter')
    expect(pickLine({ ...bond, lines: {} }, ['enter'])).toBeNull()
    // 넘길 수 없는 자리는 한 줄짜리 대사를 먼저, 없으면 이어지는 대사
    expect(pickLine({ ...bond, lines: { idle: [['가', '나'], ['다']] } }, ['idle'], { single: true, rand: () => 0 })?.parts).toEqual(['다'])
    expect(pickLine({ ...bond, lines: { idle: [['가', '나']] } }, ['idle'], { single: true })?.parts).toEqual(['가', '나'])
    // 같은 대사만 여러 개여도 비지 않는다
    expect(pickLine({ ...bond, lines: { idle: [['가'], ['가']] } }, ['idle'], { avoid: '가' })?.parts).toEqual(['가'])
  })

  it('스냅숏에 있는 학생은 계산한 얼굴 위치, 없으면 평균 위치로 놓는다', () => {
    expect(faceAnchor(10000).guess).toBe(false)
    expect(faceAnchor(9_999_999).guess).toBe(true)
    // 얼굴 둘레 100px, 얼굴 중심을 칸 가운데 위 1/4에
    const a = { cx: 0.5, cy: 0.2, s: 0.1, guess: false }
    expect(placePortrait(a, { w: 500, h: 1000 }, { w: 200, h: 400 }, { face: 100, fx: 0.5, fy: 0.25 })).toEqual({ left: -150, top: -100, width: 500, height: 1000 })
  })
})

describe('승리 대사를 할 학생', () => {
  const side = (outcome: 'win' | 'lose', keys: Array<string | null>) => ({
    role: 'attack' as const,
    outcome,
    slots: keys.map((studentKey) => ({ studentKey, damage: null })),
  })
  it('이긴 판의 내 편 학생을 무작위 순서로, 한 번씩 (딜량과 상관없이, 빈칸·진 판은 빼고)', () => {
    const mine = [side('lose', ['1', '2']), side('win', ['3', null, '4']), side('win', ['4', '5'])]
    expect(victorySpeakers(mine, () => 0).sort()).toEqual(['3', '4', '5'])
    const firsts = new Set(Array.from({ length: 10 }, (_, i) => victorySpeakers(mine, () => i / 10)[0]))
    expect(firsts.size).toBeGreaterThan(1)
    expect(victorySpeakers([side('lose', ['1'])])).toEqual([])
  })
})
