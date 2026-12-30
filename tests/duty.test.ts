// 당번 고르기 (src/shared/duty.ts)와 duty.json(이 기기에만, 백업·동기화 안 함).
// 열 때마다 바뀜은 열 때마다 무작위(지난번 당번은 피한다), 그날 처음 열 때는 오늘이 생일인 학생이 먼저.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DataStore } from '../src/main/store'
import { AppService } from '../src/core/service'
import { isBackupPath, isDataPath } from '../src/core/storage'
import { defaultDuty, dutyCandidates, dutyFavorites, localDate, normalizeDuty, pickDuty, shuffleDuty, type DutyFile } from '../src/shared/duty'
import type { RosterStudent } from '../src/shared/types'

const student = (key: string, released = { jp: true, global: true }): RosterStudent => ({
  key,
  ids: [Number(key)],
  name: `학생${key}`,
  baseName: `학생${key}`,
  variant: null,
  squad: 'striker',
  released,
  aliases: [],
  order: Number(key),
  icons: [],
  refs: [],
})
const students = ['10000', '10001', '10002', '10003', '10004'].map((k) => student(k))
const duty = (over: Partial<DutyFile> = {}): DutyFile => ({ ...defaultDuty(), ...over })
const noBirthday = () => false

describe('당번 후보', () => {
  it('내 서버에 나온 학생, 보유 학생을 정했으면 그중에서 (겹치는 학생이 없으면 모두)', () => {
    const list = [...students, student('20000', { jp: true, global: false })]
    expect(dutyCandidates(list, { server: 'global', owned: null }, 'owned').map((s) => s.key)).not.toContain('20000')
    expect(dutyCandidates(list, { server: 'global', owned: ['10001', '10003'] }, 'owned').map((s) => s.key)).toEqual(['10001', '10003'])
    expect(dutyCandidates(list, { server: 'global', owned: ['10001'] }, 'all')).toHaveLength(5)
    expect(dutyCandidates(list, { server: 'global', owned: ['99999'] }, 'owned')).toHaveLength(5)
  })

  it('즐겨찾기한 학생이 있으면 범위와 상관없이 그중에서, 내 서버에 나온 즐겨찾기가 없으면 범위대로', () => {
    const list = [...students, student('20000', { jp: true, global: false })]
    expect(dutyCandidates(list, { server: 'global', owned: ['10001'], favorites: ['10004', '10002'] }, 'owned').map((s) => s.key)).toEqual(['10002', '10004'])
    expect(dutyCandidates(list, { server: 'global', owned: null, favorites: ['10003'] }, 'all').map((s) => s.key)).toEqual(['10003'])
    // 일본에만 나온 학생은 글로벌 당번이 될 수 없다
    expect(dutyCandidates(list, { server: 'global', owned: ['10001'], favorites: ['20000'] }, 'owned').map((s) => s.key)).toEqual(['10001'])
    expect(dutyCandidates(list, { server: 'jp', owned: null, favorites: ['20000'] }, 'all').map((s) => s.key)).toEqual(['20000'])
    expect(dutyCandidates(list, { server: 'global', owned: null, favorites: [] }, 'all')).toHaveLength(5)
    expect(dutyFavorites(list, { server: 'global', favorites: ['20000', '10001'] }).map((s) => s.key)).toEqual(['10001'])
  })

  it('즐겨찾기가 한 명이면 열 때마다 그 학생 (지난번 당번이어도), 여럿이면 지난번 당번을 피한다', () => {
    const one = dutyCandidates(students, { server: 'global', owned: null, favorites: ['10002'] }, 'all')
    expect(pickDuty(duty({ last: { date: '2026-10-28', key: '10002' } }), students, one, '2026-10-29', noBirthday)?.student.key).toBe('10002')
    const two = dutyCandidates(students, { server: 'global', owned: null, favorites: ['10002', '10003'] }, 'all')
    for (const r of [0, 0.5, 0.99]) expect(pickDuty(duty({ last: { date: '2026-10-29', key: '10002' } }), students, two, '2026-10-29', noBirthday, null, () => r)?.student.key).toBe('10003')
    // 직접 고르면 즐겨찾기가 아니어도 그 학생
    expect(pickDuty(duty({ mode: 'fixed', key: '10000' }), students, two, '2026-10-29', noBirthday)?.student.key).toBe('10000')
  })
})

describe('열 때의 당번', () => {
  it('열 때마다 무작위로 고르고, 지난번 당번은 피해서 남긴다', () => {
    const picks = new Set<string>()
    for (let i = 0; i < 10; i++) {
      const r = pickDuty(duty({ last: { date: '2026-10-29', key: '10002' } }), students, students, '2026-10-29', noBirthday, null, () => i / 10)!
      expect(r.student.key).not.toBe('10002')
      expect(r.save).toEqual({ date: '2026-10-29', key: r.student.key })
      picks.add(r.student.key)
    }
    expect(picks.size).toBe(4)
  })

  it('이번에 이미 고른 당번이 후보에 있으면 그대로, 범위를 바꿔 빠졌으면 다시 고른다', () => {
    expect(pickDuty(duty({ last: { date: '2026-10-29', key: '10003' } }), students, students, '2026-10-29', noBirthday, '10003')).toEqual({ student: students[3], save: null })
    const r = pickDuty(duty(), students, students.slice(0, 2), '2026-10-29', noBirthday, '10003')
    expect(['10000', '10001']).toContain(r?.student.key)
    expect(r?.save).not.toBeNull()
  })

  it('그날 처음 열 때 오늘이 생일인 후보가 있으면 그 학생, 같은 날 다시 열면 다른 학생', () => {
    const birthday = (s: RosterStudent) => s.key === '10004'
    expect(pickDuty(duty({ last: { date: '2026-10-28', key: '10001' } }), students, students, '2026-10-29', birthday)?.student.key).toBe('10004')
    // 지난번 당번이 생일 학생이면 처음 열 때도 다른 학생 (열 때마다 다른 학생)
    expect(pickDuty(duty({ last: { date: '2026-10-28', key: '10004' } }), students, students, '2026-10-29', birthday)?.student.key).not.toBe('10004')
    for (let i = 0; i < 10; i++) {
      const again = pickDuty(duty({ last: { date: '2026-10-29', key: '10004' } }), students, students, '2026-10-29', birthday, null, () => i / 10)
      expect(again?.student.key).not.toBe('10004')
    }
  })

  it('직접 고르면 그 학생, 끄면 없음, 명부에 없는 학생이면 열 때마다 바뀜처럼', () => {
    expect(pickDuty(duty({ mode: 'fixed', key: '10002' }), students, students, '2026-10-29', noBirthday)).toEqual({ student: students[2], save: null })
    expect(pickDuty(duty({ mode: 'off' }), students, students, '2026-10-29', noBirthday)).toBeNull()
    expect(pickDuty(duty({ mode: 'fixed', key: '99999' }), students, students, '2026-10-29', noBirthday)?.save).not.toBeNull()
    expect(pickDuty(duty(), [], [], '2026-10-29', noBirthday)).toBeNull()
    // 후보가 한 명이면 지난번과 같아도 그 학생
    expect(pickDuty(duty({ last: { date: '2026-10-29', key: '10000' } }), students, [students[0]], '2026-10-29', noBirthday)?.student.key).toBe('10000')
  })

  it('당번 바꾸기는 지금 당번이 아닌 학생', () => {
    for (let i = 0; i < 10; i++) expect(shuffleDuty(students, '10000', () => i / 10)?.key).not.toBe('10000')
    expect(shuffleDuty([students[0]], '10000')).toBeNull()
  })

  it('기기 시간 날짜', () => {
    expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})

describe('duty.json', () => {
  it('잘못된 칸은 기본값으로', () => {
    const d = normalizeDuty({ mode: 'weird', pool: 'all', key: '../x', last: { date: '어제', key: '10000' } })
    expect(d).toEqual({ schema: 1, mode: 'random', pool: 'all', key: null, last: null })
    expect(normalizeDuty({ last: { date: '2026-10-29', key: '10000' } }).last).toEqual({ date: '2026-10-29', key: '10000' })
  })

  it('처음 읽으면 만들어 두고, 지난번 당번은 고르는 방식을 바꿔도 남는다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ba-duty-'))
    const store = new DataStore(join(root, 'BA-DATA'), join(root, 'mirror', 'BA-DATA'))
    await store.init()
    const svc = new AppService(store)
    const first = await svc.getDuty()
    expect(first).toEqual(defaultDuty())
    expect((await svc.saveDuty({ last: { date: '2026-10-29', key: '10001' } })).last).toEqual({ date: '2026-10-29', key: '10001' })
    const fixed = await svc.saveDuty({ mode: 'fixed', key: '10002' })
    expect(fixed).toMatchObject({ mode: 'fixed', key: '10002', last: { date: '2026-10-29', key: '10001' } })
    await expect(svc.saveDuty({ last: { date: '어제', key: '10001' } })).rejects.toThrow()
    await expect(svc.saveDuty({ mode: 'sometimes' as never })).rejects.toThrow()
    await expect(svc.saveDuty({ key: 'abc' })).rejects.toThrow()
  })

  it('이 기기에만: 저장은 하지만 백업에는 넣지 않는다 (옛 앱이 새 백업을 열 수 있게)', () => {
    expect(isDataPath('duty.json')).toBe(true)
    expect(isBackupPath('duty.json')).toBe(false)
  })
})
