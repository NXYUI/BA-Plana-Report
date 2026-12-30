// 지표 CSV 내보내기: 엑셀이 한글을 읽게 BOM, 따옴표 처리, 스프레드시트 수식 주입 방어, 화면 표와 같은 열 수.

import { describe, expect, it } from 'vitest'
import { csvCell, fileSafe, pctCell, rateCell, toCsv } from '../src/shared/csv'
import { pct } from '../src/renderer/src/lib/format'
import { myCompositionsTable, myStudentsTable, sharedCompositionsTable, sharedStudentsTable } from '../src/renderer/src/lib/exportTables'
import { compositionStats, studentStats } from '../src/shared/stats'
import type { BattleRecord, BattleSide, RosterStudent } from '../src/shared/types'

describe('CSV 칸', () => {
  it('수식으로 읽힐 글자는 앞에 따옴표 하나를 붙여 글자로만 읽힌다', () => {
    for (const v of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', ' =x', '\t=x', '\r=x', '\n=x', '\uff1d1+1', '\uff0bx', '\uff0dx', '\uff20x'])
      expect(csvCell(v).replace(/^"/, '')).toMatch(/^'/)
    expect(csvCell('평범한 이름')).toBe('평범한 이름')
    // 숫자 칸은 숫자 그대로 (음수도 숫자)
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell(NaN)).toBe('')
    expect(csvCell(null)).toBe('')
  })
  it('쉼표·따옴표·줄바꿈·앞뒤 공백은 따옴표로 감싸고 따옴표는 두 번', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell(' pad')).toBe('" pad"')
  })
  it('파일은 BOM으로 시작하고 줄은 CRLF', () => {
    const bytes = toCsv(['학생', '승률(%)'], [['에이미', 57.9]])
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    // TextDecoder는 BOM을 떼고 읽는다
    expect(new TextDecoder().decode(bytes)).toBe('학생,승률(%)\r\n에이미,57.9\r\n')
  })
  it('승률은 % 숫자, 판수가 없으면 빈칸, 파일 이름에 못 쓰는 글자는 뺀다', () => {
    expect(pctCell(1, 3)).toBe(33.3)
    expect(pctCell(0, 0)).toBeNull()
    expect(rateCell(0.6129)).toBe(61.3)
    // 화면 표시(pct)와 같은 반올림: 41/80 = 51.25% → 화면 51.2%, CSV도 51.2
    expect(pctCell(41, 80)).toBe(Number(pct(41 / 80).replace('%', '')))
    expect(rateCell(0.5125)).toBe(51.2)
    expect(fileSafe('시즌 11/글로벌:*?')).toBe('시즌 11 글로벌')
    // 글자 방향 제어문자로 확장자를 속여 보이게 하지 못한다
    expect(fileSafe('시즌\u202evsc.exe')).toBe('시즌 vsc.exe')
  })
})

describe('표 열', () => {
  const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: string[]): BattleSide => ({ role, outcome, slots: keys.map((k, i) => ({ studentKey: k, damage: 100 * (i + 1) })) })
  const battle: BattleRecord = {
    id: '00000000-0000-4000-8000-000000000001',
    seasonId: 's',
    createdAt: '2026-10-01T00:00:00.000Z',
    fileHash: '',
    panelHash: '',
    contentKey: '',
    left: side('attack', 'win', ['1', '2', '3', '4', '5', '6']),
    right: side('defense', 'lose', ['7', '8', '9', '10', '11', '12']),
    image: null,
  }
  const students = new Map<string, RosterStudent>([['1', { key: '1', name: '=에이미', squad: 'striker' } as RosterStudent]])
  it('머리글과 각 행의 열 수가 같고, 학생은 공식 이름(수식처럼 보여도 글자)으로', () => {
    for (const [header, rows] of [myCompositionsTable(compositionStats([battle]), students), myStudentsTable(studentStats([battle]), students)]) {
      expect(rows.length).toBeGreaterThan(0)
      for (const r of rows) expect(r.length).toBe(header.length)
    }
    const csv = new TextDecoder().decode(toCsv(...myStudentsTable(studentStats([battle]), students)))
    expect(csv).toContain("'=에이미")
    const shared = sharedCompositionsTable([{ role: 'attack', team: '1>2>3>4|5+6', games: 3, wins: 2, rate: 0.6667, people: 3 }], students, '2026-10-17T04:10:34.002Z')
    expect(shared[1][0].length).toBe(shared[0].length)
    const st = sharedStudentsTable([{ role: 'defense', key: '1', games: 3, wins: 1, rate: 0.3333, people: 3, usage: 0.5, slots: [1, 0, 0, 0, 2, 0] }], students, null)
    expect(st[1][0].length).toBe(st[0].length)
    // 운영자 기록만으로 보여 주는 줄은 기록한 사람 칸에 '운영자'
    const own = sharedCompositionsTable([{ role: 'attack', team: '1>2>3>4|5+6', games: 2, wins: 2, rate: 1, people: 1, ownerOnly: true }], students, null)
    expect(own[1][0][own[0].indexOf('기록한 사람')]).toBe('운영자')
    const ownSt = sharedStudentsTable([{ role: 'attack', key: '1', games: 2, wins: 2, rate: 1, people: 1, usage: 1, slots: [2, 0, 0, 0, 0, 0], ownerOnly: true }], students, null)
    expect(ownSt[1][0][ownSt[0].indexOf('기록한 사람')]).toBe('운영자')
  })
})
