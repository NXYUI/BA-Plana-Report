// 학생 스킬: SchaleDB(또는 BA Plana Report 미러)의 스킬 데이터를 최고 레벨 수치로 채운 짧은 설명으로 바꾼다.
// 명부와 달리 크기가 커서(원본 약 1.7MB) 학생 프로필을 처음 열 때 받아 student-skills.json에 둔다.

import { MIRROR_BASES, SCHALEDB_STUDENTS_URL } from './roster'

export const SCHALEDB_LOCALIZATION_URL = 'https://schaledb.com/data/kr/localization.min.json'

/** 스킬 아이콘 이름 (SchaleDB Icon, 예: COMMON_SKILLICON_FAN). 파일 경로에 들어가므로 글자를 좁게 받는다 */
export const SKILL_ICON_NAME = /^[A-Za-z0-9_]{1,80}$/
export const isSkillIconName = (v: unknown): v is string => typeof v === 'string' && SKILL_ICON_NAME.test(v)
/** 아이콘 이미지 (흰 그림, 배경 투명). 프로필을 열 때 그 학생 것만 data 브랜치 → SchaleDB 순서로 받아 둔다 */
export const skillIconUrls = (name: string) => [...MIRROR_BASES.map((b) => `${b}/icons/skill/${name}.webp`), `https://schaledb.com/images/skill/${name}.webp`]
export const skillIconPath = (name: string) => `skill-icons/${name}.webp`

/** 미러(skills.json)는 { schema, terms, students: [{ Id, Skills }] }. 원본은 학생 목록 + 용어 사전 두 파일 */
export const SKILL_DATA_SOURCES: Array<{ url: string; terms?: string; kind: 'mirror' | 'schaledb' }> = [
  { url: 'https://raw.githubusercontent.com/NXYUI/BA-Plana-Report/data/skills.json', kind: 'mirror' },
  { url: 'https://cdn.jsdelivr.net/gh/NXYUI/BA-Plana-Report@data/skills.json', kind: 'mirror' },
  { url: SCHALEDB_STUDENTS_URL, terms: SCHALEDB_LOCALIZATION_URL, kind: 'schaledb' },
]

export interface SkillInfo {
  name: string
  /** 아이콘 이름. 옛 미러처럼 없으면 null */
  icon: string | null
  /** EX 스킬 코스트 (최고 레벨). 다른 스킬은 null */
  cost: number | null
  /** 최고 레벨 수치와 한국어 효과 이름으로 채운 설명 */
  desc: string
  /** 강화된 모습: 기본 스킬은 애용품, 강화 스킬은 고유무기 2성 */
  upgraded: { name: string; desc: string } | null
}

/** EX · 기본 · 강화 · 서브 (게임 표기) */
export interface StudentSkills {
  ex: SkillInfo | null
  normal: SkillInfo | null
  passive: SkillInfo | null
  sub: SkillInfo | null
}

/** 2: 아이콘 이름이 들어간 형식. 1(아이콘 없음)은 다시 받는다 */
export interface SkillsCache {
  schema: 2
  fetchedAt: string
  source: 'mirror' | 'schaledb'
  /** SchaleDB Id → 스킬 */
  students: Record<string, StudentSkills>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)

/** 레벨별 값 배열에서 마지막(최고 레벨) */
function last<T>(v: unknown, ok: (x: unknown) => x is T): T | null {
  if (!Array.isArray(v) || !v.length || v.length > 20) return null
  const x = v[v.length - 1]
  return ok(x) ? x : null
}
const isShortStr = (x: unknown): x is string => typeof x === 'string' && x.length <= 200
const isCost = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 20

const TAG_PREFIX: Record<string, string> = { b: 'Buff_', d: 'Debuff_', c: 'CC_', s: 'Special_' }

/**
 * 설명 글자 채우기: <?n> → n번째 수치(최고 레벨), <b:DEF>·<d:…>·<c:Stunned>·<s:…> → 용어 사전의 효과 이름,
 * <kb:n>(넉백 거리) → "일정 거리". 모르는 태그는 안의 글자만 남긴다. 줄 끝의 구분자 '/'는 지운다
 */
export function renderSkillText(desc: string, params: unknown, terms: Record<string, string>): string {
  const values = Array.isArray(params) ? params.map((p) => last(p, isShortStr) ?? '') : []
  const filled = desc.replace(/<\?(\d{1,2})>/g, (_, n: string) => values[Number(n) - 1] ?? '')
  return filled
    .replace(/<([a-z]{1,3}):([A-Za-z0-9_]{1,64})>/g, (_, tag: string, name: string) => {
      if (tag === 'kb') return '일정 거리'
      const prefix = TAG_PREFIX[tag[0]]
      return (prefix && terms[`${prefix}${name}`]) || name
    })
    .replace(/<[^>]{0,80}>/g, '')
    .replace(/[ \t]*\/[ \t]*\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function skill(raw: unknown, terms: Record<string, string>): { name: string; icon: string | null; cost: number | null; desc: string } | null {
  if (!isObj(raw)) return null
  const name = str(raw.Name, 80)
  const desc = str(raw.Desc, 3000)
  if (!name || desc === null) return null
  return {
    name,
    icon: isSkillIconName(raw.Icon) ? raw.Icon : null,
    cost: last(raw.Cost, isCost),
    desc: renderSkillText(desc, raw.Parameters, terms).slice(0, 1500),
  }
}

/** 한 학생의 원본 Skills → 네 가지 스킬 */
export function toStudentSkills(raw: unknown, terms: Record<string, string>): StudentSkills | null {
  if (!isObj(raw)) return null
  const ex = skill(raw.Ex, terms)
  const normal = skill(raw.Public, terms)
  const passive = skill(raw.Passive, terms)
  const sub = skill(raw.ExtraPassive, terms)
  if (!ex && !normal && !passive && !sub) return null
  const up = (s: ReturnType<typeof skill>) => (s ? { name: s.name, desc: s.desc } : null)
  return {
    ex: ex && { ...ex, upgraded: null },
    normal: normal && { ...normal, cost: null, upgraded: up(skill(raw.GearPublic, terms)) },
    passive: passive && { ...passive, cost: null, upgraded: up(skill(raw.WeaponPassive, terms)) },
    sub: sub && { ...sub, cost: null, upgraded: null },
  }
}

/** 용어 사전(BuffName)에서 효과 이름만 */
export function toTerms(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isObj(raw)) return out
  for (const [k, v] of Object.entries(raw).slice(0, 2000)) {
    if (/^[A-Za-z0-9_]{1,80}$/.test(k) && typeof v === 'string' && v.length <= 60) out[k] = v
  }
  return out
}

/** 아이콘 이름이 하나라도 있는가 (아이콘을 넣기 전의 미러는 건너뛰고 SchaleDB에서 받는다) */
export const hasSkillIcons = (students: Record<string, StudentSkills>): boolean =>
  Object.values(students).some((s) => s.ex?.icon || s.normal?.icon || s.passive?.icon || s.sub?.icon)

/** 한 학생의 스킬 아이콘 이름들 (중복 없이) */
export const skillIconNames = (s: StudentSkills): string[] =>
  [...new Set([s.ex, s.normal, s.passive, s.sub].flatMap((k) => (k?.icon ? [k.icon] : [])))]

/** 학생 목록(원본 또는 미러) → Id별 스킬. 학생이 너무 적으면 깨진 데이터로 본다 */
export function buildSkills(rawStudents: unknown, terms: Record<string, string>, minStudents = 100): Record<string, StudentSkills> {
  const list = Array.isArray(rawStudents) ? rawStudents : isObj(rawStudents) ? Object.values(rawStudents) : []
  const out: Record<string, StudentSkills> = {}
  for (const s of list.slice(0, 3000)) {
    if (!isObj(s) || !Number.isInteger(s.Id) || (s.Id as number) <= 0 || (s.Id as number) > 9_999_999) continue
    const skills = toStudentSkills(s.Skills, terms)
    if (skills) out[String(s.Id)] = skills
  }
  if (Object.keys(out).length < minStudents) throw new Error(`스킬 데이터가 ${Object.keys(out).length}명 분뿐이에요.`)
  return out
}

const isSkill = (v: unknown): boolean =>
  v === null ||
  (isObj(v) &&
    typeof v.name === 'string' &&
    v.name.length <= 80 &&
    (v.icon === null || isSkillIconName(v.icon)) &&
    typeof v.desc === 'string' &&
    v.desc.length <= 1500 &&
    (v.cost === null || isCost(v.cost)) &&
    (v.upgraded === null || (isObj(v.upgraded) && typeof v.upgraded.name === 'string' && typeof v.upgraded.desc === 'string')))

/** 저장해 둔 스킬 파일이 맞는 형식인가 (깨졌으면 다시 받는다) */
export function isSkillsCache(v: unknown): v is SkillsCache {
  if (!isObj(v) || v.schema !== 2 || typeof v.fetchedAt !== 'string' || (v.source !== 'mirror' && v.source !== 'schaledb') || !isObj(v.students)) return false
  return Object.entries(v.students).every(
    ([id, s]) => /^\d{1,7}$/.test(id) && isObj(s) && isSkill(s.ex) && isSkill(s.normal) && isSkill(s.passive) && isSkill(s.sub),
  )
}
