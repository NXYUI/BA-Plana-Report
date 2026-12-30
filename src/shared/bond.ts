// 학생과의 유대(당번·대사·프로필): SchaleDB(또는 BA Plana Report 미러)의 학생 프로필과 대사 텍스트를 앱이 쓰는 모양으로 바꾼다.
// 음성은 쓰지 않는다 (텍스트만, 2026-10-29 사용자 결정: 넥슨 게임 IP 가이드). 대사는 화면에 글자로만 보여 준다.
// 명부와 달리 크기가 커서 당번·프로필을 처음 볼 때 받아 student-bond.json에 둔다 (SchaleDB Id별).

import { MIRROR_BASES, SCHALEDB_STUDENTS_URL } from './roster'
import { SCHALEDB_LOCALIZATION_URL } from './skills'
import type { BattleSide } from './types'

export const SCHALEDB_VOICE_URL = 'https://schaledb.com/data/kr/voice.min.json'

/** 미러(bond.json, 앱이 쓰는 필드만) → SchaleDB(학생 목록 + 대사 + 용어 사전) */
export const BOND_DATA_SOURCES: Array<{ url: string; kind: 'mirror' } | { url: string; voice: string; terms: string; kind: 'schaledb' }> = [
  ...MIRROR_BASES.map((b) => ({ url: `${b}/bond.json`, kind: 'mirror' as const })),
  { url: SCHALEDB_STUDENTS_URL, voice: SCHALEDB_VOICE_URL, terms: SCHALEDB_LOCALIZATION_URL, kind: 'schaledb' },
]

/** 전신 일러스트 (투명 배경). 당번·학생 뽑기가 받아 둔다 */
export const portraitUrls = (id: number) => [...MIRROR_BASES.map((b) => `${b}/portraits/${id}.webp`), `https://schaledb.com/images/student/portrait/${id}.webp`]
export const portraitPath = (id: number) => `portraits/${id}.webp`

/** 대사 종류: 로비(들어올 때·누를 때·학생 생일·기념일), 모집, 전투 승리, 편성, 인연 랭크 업 */
export type LineKind = 'enter' | 'idle' | 'birthday' | 'halloween' | 'xmas' | 'newyear' | 'join' | 'tacticWin' | 'battleWin' | 'formation' | 'bondUp'
export const LINE_KINDS: readonly LineKind[] = ['enter', 'idle', 'birthday', 'halloween', 'xmas', 'newyear', 'join', 'tacticWin', 'battleWin', 'formation', 'bondUp']
/** SchaleDB 대사 묶음 이름(끝 번호를 뺀 것) → 종류. 선생님 생일(UILobbyUserBDay)은 쓰지 않는다 (사용자 생일을 묻지 않는다) */
export const LINE_GROUPS: Readonly<Record<string, LineKind>> = {
  UILobbyEnter: 'enter',
  UILobbyIdle: 'idle',
  UILobbyStudentBDay: 'birthday',
  UILobbyHalloween: 'halloween',
  UILobbyXmas: 'xmas',
  UILobbyNewYear: 'newyear',
  CharacterGetIdle: 'join',
  TacticVictory: 'tacticWin',
  BattleVictory: 'battleWin',
  FormationIn: 'formation',
  RelationshipUp: 'bondUp',
}

/** 한 번에 이어지는 대사 (예: "…응? 아니라고?"까지 두 줄) */
export type LineSequence = string[]

export interface BondProfile {
  familyName: string | null
  personalName: string | null
  /** "3학년" */
  schoolYear: string | null
  /** "17세" */
  age: string | null
  /** 표시용 "3월 12일" */
  birthday: string | null
  /** 생일 [월, 일] (기념일 대사에 쓴다) */
  birthMonthDay: [number, number] | null
  hobby: string | null
  /** 소개 */
  intro: string | null
  /** SchaleDB 학교 코드 (예: Gehenna) */
  school: string | null
  /** "게헨나 학원" */
  schoolName: string | null
  /** 동아리 "흥신소 68" */
  club: string | null
  /** 처음 성급 (1~3, 학생 뽑기의 ★). 옛 캐시·미러에는 없다 */
  star: number | null
  /** 성우 (SchaleDB 표기 그대로, 예: 近藤玲奈) */
  voice: string | null
  /** 일러스트레이터 */
  illustrator: string | null
}

export interface StudentBond {
  profile: BondProfile
  lines: Partial<Record<LineKind, LineSequence[]>>
}

export interface BondCache {
  schema: 1
  fetchedAt: string
  source: 'mirror' | 'schaledb'
  /** SchaleDB Id → 프로필·대사 */
  students: Record<string, StudentBond>
}

// 원격 데이터라 길이·개수를 자른다
const MAX_LINE = 300
const MAX_PARTS = 8
const MAX_SEQUENCES = 30
const MAX_STUDENTS = 3000

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** 제어 문자를 빼고 줄바꿈은 띄어쓰기로 (말풍선은 한 문단) */
const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/\r?\n/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim()
  return s && s.length <= max ? s : null
}
const validId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e7

/** "3/12" → [3, 12] */
export function parseMonthDay(v: unknown): [number, number] | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(v.trim())
  if (!m) return null
  const mo = Number(m[1])
  const d = Number(m[2])
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? [mo, d] : null
}

/**
 * SchaleDB 대사 목록 → 종류별 이어지는 대사. 같은 묶음 이름(예: UILobbyIdle2)이 여러 번 나오면 한 번에 이어지는 대사다.
 * 글자가 없는 항목(음성만 있는 것)은 건너뛴다
 */
export function groupLines(entries: unknown): Partial<Record<LineKind, LineSequence[]>> {
  const out: Partial<Record<LineKind, LineSequence[]>> = {}
  if (!Array.isArray(entries)) return out
  const byGroup = new Map<string, { kind: LineKind; parts: string[] }>()
  for (const e of entries.slice(0, 500)) {
    if (!isObj(e) || typeof e.Group !== 'string' || e.Group.length > 64) continue
    const kind = LINE_GROUPS[e.Group.replace(/\d+$/, '')]
    const text = clean(e.Transcription, MAX_LINE)
    if (!kind || !text) continue
    let g = byGroup.get(e.Group)
    if (!g) {
      g = { kind, parts: [] }
      byGroup.set(e.Group, g)
    }
    if (g.parts.length < MAX_PARTS) g.parts.push(text)
  }
  for (const { kind, parts } of byGroup.values()) {
    const list = (out[kind] ??= [])
    if (list.length < MAX_SEQUENCES) list.push(parts)
  }
  return out
}

/** 미러·캐시에 담긴 대사 (이미 종류별로 묶인 것)를 다시 검사한다 */
function normalizeLines(v: unknown): Partial<Record<LineKind, LineSequence[]>> {
  const out: Partial<Record<LineKind, LineSequence[]>> = {}
  if (!isObj(v)) return out
  for (const kind of LINE_KINDS) {
    const list = v[kind]
    if (!Array.isArray(list)) continue
    const seqs = list
      .slice(0, MAX_SEQUENCES)
      .map((seq) => (Array.isArray(seq) ? seq.slice(0, MAX_PARTS).map((p) => clean(p, MAX_LINE)).filter((p): p is string => p !== null) : []))
      .filter((seq) => seq.length > 0)
    if (seqs.length) out[kind] = seqs
  }
  return out
}

function normalizeProfile(v: unknown): BondProfile {
  const p = isObj(v) ? v : {}
  const md = Array.isArray(p.birthMonthDay) && p.birthMonthDay.length === 2 ? parseMonthDay(`${p.birthMonthDay[0]}/${p.birthMonthDay[1]}`) : null
  return {
    familyName: clean(p.familyName, 40),
    personalName: clean(p.personalName, 40),
    schoolYear: clean(p.schoolYear, 20),
    age: clean(p.age, 20),
    birthday: clean(p.birthday, 20),
    birthMonthDay: md,
    hobby: clean(p.hobby, 120),
    intro: clean(p.intro, 1200),
    school: typeof p.school === 'string' && /^[A-Za-z]{1,32}$/.test(p.school) ? p.school : null,
    schoolName: clean(p.schoolName, 60),
    club: clean(p.club, 60),
    star: Number.isInteger(p.star) && (p.star as number) >= 1 && (p.star as number) <= 5 ? (p.star as number) : null,
    voice: clean(p.voice, 60),
    illustrator: clean(p.illustrator, 60),
  }
}

/** SchaleDB 학생 항목(students.min.json) + 용어 사전 → 프로필 */
export function profileFromSchale(s: Record<string, unknown>, terms: { SchoolLong?: unknown; Club?: unknown } | null): BondProfile {
  const school = typeof s.School === 'string' && /^[A-Za-z]{1,32}$/.test(s.School) ? s.School : null
  const club = typeof s.Club === 'string' ? s.Club : null
  const name = (map: unknown, key: string | null) => (key && isObj(map) ? clean(map[key], 60) : null)
  return normalizeProfile({
    familyName: s.FamilyName,
    personalName: s.PersonalName,
    schoolYear: s.SchoolYear,
    age: s.CharacterAge,
    birthday: s.Birthday,
    birthMonthDay: parseMonthDay(s.BirthDay),
    hobby: s.Hobby,
    intro: s.ProfileIntroduction,
    school,
    schoolName: name(terms?.SchoolLong, school),
    club: name(terms?.Club, club),
    star: s.StarGrade,
    voice: s.CharacterVoice,
    illustrator: s.Illustrator,
  })
}

/** SchaleDB 원본 세 파일 → 학생별 유대 데이터 */
export function buildBondFromSchale(students: unknown, voice: unknown, terms: unknown): Record<string, StudentBond> {
  const list = Array.isArray(students) ? students : isObj(students) ? Object.values(students) : []
  const voices = isObj(voice) ? voice : {}
  const t = isObj(terms) ? terms : null
  const out: Record<string, StudentBond> = {}
  for (const s of list.slice(0, MAX_STUDENTS)) {
    if (!isObj(s) || !validId(s.Id)) continue
    const v = voices[String(s.Id)]
    const entries = isObj(v) ? [v.Normal, v.Battle, v.Lobby, v.Event].flatMap((g) => (Array.isArray(g) ? g : [])) : []
    out[String(s.Id)] = { profile: profileFromSchale(s, t), lines: groupLines(entries) }
  }
  return out
}

/** 미러 bond.json ({ schema: 1, students: [{ Id, profile, lines }] }) → 학생별 유대 데이터. 형식이 다르면 던진다 */
export function buildBondFromMirror(v: unknown): Record<string, StudentBond> {
  if (!isObj(v) || v.schema !== 1 || !Array.isArray(v.students)) throw new Error('형식이 달라요')
  const out: Record<string, StudentBond> = {}
  for (const s of v.students.slice(0, MAX_STUDENTS)) {
    if (!isObj(s) || !validId(s.Id)) continue
    out[String(s.Id)] = { profile: normalizeProfile(s.profile), lines: normalizeLines(s.lines) }
  }
  return out
}

/** 받아 둔 student-bond.json이 쓸 만한가 (읽을 때마다 다시 검사한다) */
export function normalizeBondCache(v: unknown): BondCache | null {
  if (!isObj(v) || v.schema !== 1 || typeof v.fetchedAt !== 'string' || Number.isNaN(Date.parse(v.fetchedAt))) return null
  if (v.source !== 'mirror' && v.source !== 'schaledb') return null
  if (!isObj(v.students)) return null
  const students: Record<string, StudentBond> = {}
  for (const [id, s] of Object.entries(v.students).slice(0, MAX_STUDENTS)) {
    if (!validId(Number(id)) || !isObj(s)) continue
    students[id] = { profile: normalizeProfile(s.profile), lines: normalizeLines(s.lines) }
  }
  return { schema: 1, fetchedAt: v.fetchedAt, source: v.source, students }
}

/** 이 날짜(기기 시간)에 맞는 들어올 때 대사 종류: 학생 생일 → 기념일 → 보통 */
export function greetingKinds(profile: BondProfile | null, date: Date): LineKind[] {
  const m = date.getMonth() + 1
  const d = date.getDate()
  const kinds: LineKind[] = []
  if (profile?.birthMonthDay && profile.birthMonthDay[0] === m && profile.birthMonthDay[1] === d) kinds.push('birthday')
  if (m === 10 && d === 31) kinds.push('halloween')
  if (m === 12 && (d === 24 || d === 25)) kinds.push('xmas')
  if (m === 1 && d <= 3) kinds.push('newyear')
  kinds.push('enter')
  return kinds
}

export const isBirthday = (profile: BondProfile | null | undefined, date: Date): boolean =>
  !!profile?.birthMonthDay && profile.birthMonthDay[0] === date.getMonth() + 1 && profile.birthMonthDay[1] === date.getDate()

/**
 * 종류 목록에서 처음으로 대사가 있는 종류의 이어지는 대사 하나를 고른다. 바로 전에 보여 준 대사(avoid)는 다른 것이 있으면 피한다.
 * single이면 한 줄짜리 대사를 먼저 (넘길 수 없는 자리: 빈 화면, 승리 카드). rand는 0 이상 1 미만 (시험에서 고정한다)
 */
export function pickLine(
  bond: StudentBond | null | undefined,
  kinds: readonly LineKind[],
  { avoid, rand = Math.random, single = false }: { avoid?: string | null; rand?: () => number; single?: boolean } = {},
): { kind: LineKind; parts: LineSequence } | null {
  if (!bond) return null
  for (const kind of kinds) {
    const all = bond.lines[kind]
    if (!all?.length) continue
    const ones = single ? all.filter((seq) => seq.length === 1) : []
    const list = ones.length ? ones : all
    // 모두 같은 대사라 피할 것이 없으면 그대로 고른다
    const others = avoid ? list.filter((seq) => seq.join('\n') !== avoid) : list
    const pool = others.length ? others : list
    const parts = pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]
    return { kind, parts }
  }
  return null
}

/**
 * 이긴 판 저장 뒤 승리 대사를 할 학생 후보: 이긴 판들의 내 편(왼쪽) 학생을 무작위 순서로, 같은 학생은 한 번 (2026-10-29 사용자 결정).
 * 딜량 1위로 고르지 않는다: 딜러만 나와 다른 학생이 소외된다. 앞에서부터 승리 대사가 있는 학생을 쓴다 (대사가 없는 학생도 있다)
 */
export function victorySpeakers(mine: BattleSide[], rand: () => number = Math.random): string[] {
  const keys = [...new Set(mine.filter((s) => s.outcome === 'win').flatMap((s) => s.slots.flatMap((x) => (x.studentKey ? [x.studentKey] : []))))]
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rand() * (i + 1)))
    ;[keys[i], keys[j]] = [keys[j], keys[i]]
  }
  return keys
}

/** 승리 대사 종류: 전술대항전 승리 → 전투 승리 */
export const VICTORY_KINDS: readonly LineKind[] = ['tacticWin', 'battleWin']
