import { describe, expect, it } from 'vitest'
import { searchStudents } from '../src/shared/studentSearch'
import type { RosterStudent } from '../src/shared/types'

const st = (key: string, name: string, aliases: string[] = [], squad: 'striker' | 'special' = 'striker', released = { jp: true, global: true }): RosterStudent =>
  ({ key, name, baseName: name.replace(/\(.*\)$/, ''), aliases, squad, released }) as RosterStudent

const roster = [
  st('1', '호시노', ['아저씨']),
  st('2', '호시노(무장)', ['무장호시']),
  st('3', '호시노(수영복)', ['수호시']),
  st('4', '시로코*테러', ['테러코']),
  st('5', '히비키', [], 'special'),
  st('6', '미래학생', [], 'striker', { jp: true, global: false }),
]

describe('학생 이름·별칭 찾기', () => {
  it('이름으로 시작하는 학생이 먼저, 기본 형태(짧은 이름)가 앞', () => {
    expect(searchStudents(roster, '호시').map((m) => m.student.key)).toEqual(['1', '2', '3'])
  })
  it('별칭으로 찾으면 맞은 별칭을 함께 알려 준다', () => {
    const [m] = searchStudents(roster, '무장호시')
    expect([m.student.key, m.via, m.alias]).toEqual(['2', 'alias', '무장호시'])
  })
  it('이름이 똑같거나 그렇게 시작하면 별칭보다 앞선다', () => {
    const r = searchStudents([st('7', '아저씨팬'), ...roster], '아저씨')
    expect(r.map((m) => [m.student.key, m.via])).toEqual([
      ['7', 'name'],
      ['1', 'alias'],
    ])
  })
  it('공백·기호 차이를 무시하고, 구분·서버·이미 넣은 학생을 거른다', () => {
    expect(searchStudents(roster, '시로코 테러').map((m) => m.student.key)).toEqual(['4'])
    expect(searchStudents(roster, '히비키', { squad: 'striker' })).toEqual([])
    expect(searchStudents(roster, '미래', { server: 'global' })).toEqual([])
    expect(searchStudents(roster, '호시', { exclude: new Set(['1']) }).map((m) => m.student.key)).toEqual(['2', '3'])
  })
  it('빈 글자는 아무것도 찾지 않는다', () => {
    expect(searchStudents(roster, '  ')).toEqual([])
  })
})
