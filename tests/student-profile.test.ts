// 학생 개편: 상세 지표(배치 순서·함께 나온 학생·편성·내 편/상대 편), 스킬 문장 만들기, SchaleDB 속성 읽기.

import { describe, expect, it } from 'vitest'
import { mainSlot, studentDetail } from '../src/shared/stats'
import { buildSkills, isSkillsCache, renderSkillText, toStudentSkills, toTerms } from '../src/shared/skills'
import { buildRoster, toForm } from '../src/shared/roster'
import { assertRosterFile } from '../src/core/validate'
import { terrainLevel } from '../src/shared/profile'
import type { BattleRecord, BattleSide } from '../src/shared/types'

const side = (role: 'attack' | 'defense', outcome: 'win' | 'lose', keys: Array<string | null>): BattleSide => ({
  role,
  outcome,
  slots: keys.map((k, i) => ({ studentKey: k, damage: k ? 100 + i : null })),
})
let n = 0
const battle = (left: BattleSide, right: BattleSide): BattleRecord => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  seasonId: 's',
  createdAt: '2026-10-15T00:00:00Z',
  fileHash: 'a'.repeat(64),
  panelHash: '',
  contentKey: String(n),
  image: null,
  left,
  right,
})

describe('학생 상세 지표', () => {
  const A = ['1', '2', '3', '4', '5', '6']
  const B = ['7', '1', '8', '9', '10', '11']
  const battles = [
    battle(side('attack', 'win', A), side('defense', 'lose', B)),
    battle(side('attack', 'lose', A), side('defense', 'win', B)),
    battle(side('attack', 'win', ['2', '1', '3', '4', '5', '6']), side('defense', 'lose', ['7', '8', '9', '10', '11', '12'])),
  ]

  it('배치 순서는 양쪽 편성을 모두 센다', () => {
    const d = studentDetail(battles, '1')
    expect(d.bySlot.map((s) => s.games)).toEqual([2, 3, 0, 0, 0, 0])
    expect(d.bySlot[1]).toEqual({ games: 3, wins: 2 })
  })

  it('내 편으로 썼을 때와 상대로 만났을 때는 내(왼쪽) 결과로 본다', () => {
    const d = studentDetail(battles, '1')
    expect(d.mine).toEqual({ games: 3, wins: 2 })
    // 상대 편에 있던 두 판: 내가 1승 1패
    expect(d.against).toEqual({ games: 2, wins: 1 })
  })

  it('함께 나온 학생은 같은 편만, 그 학생이 선 자리도 센다', () => {
    const d = studentDetail(battles, '1')
    const two = d.partners.find((p) => p.key === '2')!
    expect(two).toMatchObject({ games: 3, wins: 2 })
    expect(mainSlot(two.slotCounts)).toBe(1)
    // 7은 상대 편에서만 1과 함께 나왔다
    expect(d.partners.find((p) => p.key === '7')).toMatchObject({ games: 2, wins: 1 })
    expect(d.teams[0]).toMatchObject({ key: '1>2>3>4|5+6', games: 2, wins: 1 })
  })

  it('mainSlot: 없으면 -1', () => {
    expect(mainSlot([0, 0, 0, 0, 0, 0])).toBe(-1)
    expect(mainSlot([1, 3, 3, 0, 0, 0])).toBe(1)
  })
})

describe('스킬 문장', () => {
  const terms = toTerms({ Buff_DEF: '방어력', CC_Stunned: '기절', Debuff_ATK: '공격력 감소', 'bad key': 'x' })

  it('수치는 최고 레벨, 효과 태그는 한국어, 모르는 태그는 글자만, 줄 끝 / 는 지운다', () => {
    const text = renderSkillText('<b:DEF> <?1> 증가/\n적을 <kb:1>씩 넉백<?2>, <d:ATK> <x:Unknown>', [['10%', '20%'], ['', '/\n<c:Stunned>(1초간)']], terms)
    expect(text).toBe('방어력 20% 증가\n적을 일정 거리씩 넉백\n기절(1초간), 공격력 감소 Unknown')
    expect(terms['bad key']).toBeUndefined()
  })

  it('네 가지 스킬과 강화된 모습(애용품·고유무기)', () => {
    const s = toStudentSkills(
      {
        Ex: { Name: 'EX', Desc: '<?1> 대미지', Parameters: [['1%', '5%']], Cost: [5, 5, 4], Icon: 'COMMON_SKILLICON_FAN' },
        Public: { Name: '기본', Desc: 'a' },
        GearPublic: { Name: '기본+', Desc: 'b' },
        Passive: { Name: '강화', Desc: 'c', Icon: '../bad' },
        WeaponPassive: { Name: '강화+', Desc: 'd' },
        ExtraPassive: { Name: '서브', Desc: 'e' },
      },
      terms,
    )!
    expect(s.ex).toEqual({ name: 'EX', icon: 'COMMON_SKILLICON_FAN', cost: 4, desc: '5% 대미지', upgraded: null })
    // 파일 이름이 되는 아이콘 이름은 글자를 좁게 받는다
    expect(s.passive?.icon).toBeNull()
    expect(s.normal?.upgraded).toEqual({ name: '기본+', desc: 'b' })
    expect(s.passive?.upgraded).toEqual({ name: '강화+', desc: 'd' })
    expect(s.sub).toMatchObject({ name: '서브', cost: null })
  })

  it('학생이 너무 적으면 깨진 데이터로 보고, 저장한 파일 형식을 검사한다', () => {
    const one = [{ Id: 1, Skills: { Ex: { Name: 'a', Desc: 'b' } } }]
    expect(() => buildSkills(one, terms)).toThrow(/1명/)
    const students = buildSkills(one, terms, 1)
    expect(isSkillsCache({ schema: 2, fetchedAt: 'x', source: 'mirror', students })).toBe(true)
    // 아이콘이 들어가기 전 형식(1)은 다시 받는다
    expect(isSkillsCache({ schema: 1, fetchedAt: 'x', source: 'mirror', students })).toBe(false)
    expect(isSkillsCache({ schema: 2, fetchedAt: 'x', source: 'mirror', students: { '1': { ex: { name: 1 } } } })).toBe(false)
    expect(isSkillsCache({ schema: 2, fetchedAt: 'x', source: 'mirror', students: { '1': { ...students['1'], ex: { ...students['1'].ex!, icon: '../x' } } } })).toBe(false)
  })
})

describe('프로필 표시', () => {
  it('지형 적성 강조: SS·S 높음, A 보통, 그 아래 낮음', () => {
    expect([5, 4, 3, 2, 0].map(terrainLevel)).toEqual(['high', 'high', 'mid', 'low', 'low'])
  })
})

describe('SchaleDB 속성', () => {
  const raw = {
    Id: 10005,
    Name: '호시노',
    SquadType: 'Main',
    IsReleased: [true, true, true],
    BulletType: 'Pierce',
    ArmorType: 'HeavyArmor',
    WeaponType: 'SG',
    Cover: false,
    Range: 350,
    Position: 'Front',
    TacticRole: 'Tanker',
    School: 'Abydos',
    StreetBattleAdaptation: 0,
    OutdoorBattleAdaptation: 4,
    IndoorBattleAdaptation: 2,
  }

  it('형태 속성을 읽고, 이상한 값은 버린다', () => {
    expect(toForm(raw)).toEqual({
      id: 10005,
      bullet: 'Pierce',
      armor: 'HeavyArmor',
      weapon: 'SG',
      cover: false,
      range: 350,
      position: 'Front',
      role: 'Tanker',
      school: 'Abydos',
      terrain: { street: 0, outdoor: 4, indoor: 2 },
    })
    expect(toForm({ ...raw, BulletType: '<script>', Range: -1, StreetBattleAdaptation: 9 })).toMatchObject({ bullet: null, range: null, terrain: null })
    // 속성이 하나도 없는 예전 미러
    expect(toForm({ Id: 1, Name: 'a', SquadType: 'Main', IsReleased: [true, true] })).toBeNull()
  })

  it('명부에 담기고, 속성이 없는 데이터로 다시 받으면 예전 속성을 이어 쓴다. 백업 검사도 통과한다', () => {
    const first = buildRoster([raw])
    expect(first[0].forms?.[0].weapon).toBe('SG')
    const plain = { Id: 10005, Name: '호시노', SquadType: 'Main', IsReleased: [true, true, true] }
    const again = buildRoster([plain], first)
    expect(again[0].forms).toEqual(first[0].forms)
    expect(() => assertRosterFile({ students: again, syncedAt: null })).not.toThrow()
    expect(() => assertRosterFile({ students: [{ ...again[0], forms: [{ ...again[0].forms![0], weapon: 'x y' }] }], syncedAt: null })).toThrow(/forms/)
  })
})
