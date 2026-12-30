// SchaleDB 학생 데이터 → 앱 학생 명부.

import type { RosterStudent, Squad, StudentDataSource, StudentForm } from './types'

export const SCHALEDB_STUDENTS_URL = 'https://schaledb.com/data/kr/students.min.json'

/**
 * 학생 목록을 받는 순서. 공개 리포(NXYUI/BA-Plana-Report)의 data 브랜치에 GitHub Actions가 매일 SchaleDB 데이터를
 * 받아 두므로 먼저 그곳을 보고(SchaleDB 서버 부담을 줄이고, 형식 변화도 그 작업에서 걸러진다),
 * 안 되면 SchaleDB에서 직접 받는다. 학생·스킬 아이콘도 같은 순서로 받는다.
 */
export const STUDENT_DATA_SOURCES: Array<{ url: string; kind: StudentDataSource }> = [
  { url: 'https://raw.githubusercontent.com/NXYUI/BA-Plana-Report/data/students.json', kind: 'mirror' },
  { url: 'https://cdn.jsdelivr.net/gh/NXYUI/BA-Plana-Report@data/students.json', kind: 'mirror' },
  { url: SCHALEDB_STUDENTS_URL, kind: 'schaledb' },
]
/** 받은 목록이 이보다 적으면 깨진 데이터로 보고 다음 주소로 넘어간다 (2026-10 기준 약 280명) */
export const MIN_STUDENTS = 100
/** 이보다 많은 항목은 읽지 않는다 */
export const MAX_STUDENTS = 3000
export const schaleIconUrl = (id: number) => `https://schaledb.com/images/student/icon/${id}.webp`
/** 공개 리포 data 브랜치: GitHub 원본 → jsDelivr CDN */
export const MIRROR_BASES = ['https://raw.githubusercontent.com/NXYUI/BA-Plana-Report/data', 'https://cdn.jsdelivr.net/gh/NXYUI/BA-Plana-Report@data']
/** 학생 아이콘을 받는 순서: data 브랜치 → SchaleDB */
export const studentIconUrls = (id: number) => [...MIRROR_BASES.map((b) => `${b}/icons/student/${id}.webp`), schaleIconUrl(id)]
export const iconPath = (id: number) => `icons/${id}.webp`

/** 사용자가 이 학생의 별칭을 고쳤는가 (예전 데이터는 별칭이 있으면 고친 것) */
export const ownsAliases = (s: Pick<RosterStudent, 'aliases' | 'aliasesOwn'>): boolean => s.aliasesOwn ?? s.aliases.length > 0

/** 화면·검색에 쓰는 별칭: 고쳤으면 내 목록, 아니면 관리자 프리셋 */
export const effectiveAliases = (s: Pick<RosterStudent, 'key' | 'aliases' | 'aliasesOwn'>, presets: Record<string, string[]> | null | undefined): string[] =>
  ownsAliases(s) ? s.aliases : (presets?.[s.key] ?? [])

interface SchaleStudent {
  Id: number
  Name: string
  SquadType: string
  IsReleased: boolean[]
  DefaultOrder?: number
  // 프로필 속성 (미러는 schema 2부터)
  BulletType?: unknown
  ArmorType?: unknown
  WeaponType?: unknown
  Cover?: unknown
  Range?: unknown
  Position?: unknown
  TacticRole?: unknown
  School?: unknown
  StreetBattleAdaptation?: unknown
  OutdoorBattleAdaptation?: unknown
  IndoorBattleAdaptation?: unknown
}

/** 원격 데이터의 짧은 영문 식별자만 받는다 */
const word = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z]{1,32}$/.test(v) ? v : null)
const adaptation = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5 ? (v as number) : null)

/** 받은 학생 목록에 프로필 속성(공격·방어 타입 등)이 있는가. 없으면 옛 형식(갱신 전 미러, 오래된 CDN 캐시) */
export function hasProfileAttributes(raw: unknown): boolean {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw) : []
  return list.slice(0, 50).some((s) => typeof (s as { WeaponType?: unknown } | null)?.WeaponType === 'string')
}

/** SchaleDB 항목 → 형태 속성. 속성이 하나도 없으면(예전 미러) null */
export function toForm(s: SchaleStudent): StudentForm | null {
  const street = adaptation(s.StreetBattleAdaptation)
  const outdoor = adaptation(s.OutdoorBattleAdaptation)
  const indoor = adaptation(s.IndoorBattleAdaptation)
  const form: StudentForm = {
    id: s.Id,
    bullet: word(s.BulletType),
    armor: word(s.ArmorType),
    weapon: word(s.WeaponType),
    cover: typeof s.Cover === 'boolean' ? s.Cover : null,
    range: Number.isInteger(s.Range) && (s.Range as number) > 0 && (s.Range as number) < 10_000 ? (s.Range as number) : null,
    position: word(s.Position),
    role: word(s.TacticRole),
    school: word(s.School),
    terrain: street !== null && outdoor !== null && indoor !== null ? { street, outdoor, indoor } : null,
  }
  const known = [form.bullet, form.armor, form.weapon, form.cover, form.range, form.position, form.role, form.school, form.terrain]
  return known.some((v) => v !== null) ? form : null
}

/** "에이미(수영복)" → ["에이미", "수영복"], "시로코*테러" → ["시로코", "테러"] */
export function splitVariant(name: string): { baseName: string; variant: string | null } {
  const paren = /^(.+?)\((.+)\)$/.exec(name)
  if (paren) return { baseName: paren[1].trim(), variant: paren[2].trim() }
  const star = name.indexOf('*')
  if (star > 0) return { baseName: name.slice(0, star).trim(), variant: name.slice(star + 1).trim() }
  return { baseName: name, variant: null }
}

/**
 * SchaleDB 목록을 명부로 바꾼다. 이름이 같은 항목(예: 호시노(무장)의 탱커형/딜러형)은 게임 화면에서
 * 구분할 수 없으므로 한 학생으로 합친다. 기존 명부의 별칭과 기준 이미지는 그대로 이어받는다.
 */
export function buildRoster(raw: unknown, previous: RosterStudent[] = []): RosterStudent[] {
  if (!raw || typeof raw !== 'object') return []
  // 원격 데이터라 개수·값 범위를 제한한다 (형식이 비슷한 엉뚱한 데이터로 명부가 부풀지 않게)
  const list: SchaleStudent[] = (Array.isArray(raw) ? raw : Object.values(raw as Record<string, SchaleStudent>)).slice(0, MAX_STUDENTS)
  const byName = new Map<string, SchaleStudent[]>()
  for (const s of list) {
    if (!Number.isInteger(s?.Id) || s.Id <= 0 || s.Id > 9_999_999) continue
    if (typeof s?.Name !== 'string' || !s.Name.trim() || s.Name.length > 64) continue
    const group = byName.get(s.Name) ?? []
    group.push(s)
    byName.set(s.Name, group)
  }

  const prevById = new Map<number, RosterStudent>()
  for (const p of previous) for (const id of p.ids) prevById.set(id, p)

  const students: RosterStudent[] = []
  for (const [name, group] of byName) {
    group.sort((a, b) => a.Id - b.Id)
    const ids = group.map((s) => s.Id)
    const first = group[0]
    const squad: Squad = first.SquadType === 'Support' ? 'special' : 'striker'
    const { baseName, variant } = splitVariant(name)
    const prev = ids.map((id) => prevById.get(id)).find(Boolean)
    const forms = group.map(toForm)
    students.push({
      key: String(ids[0]),
      ids,
      name,
      baseName,
      variant,
      squad,
      released: {
        jp: group.some((s) => s.IsReleased?.[0] === true),
        global: group.some((s) => s.IsReleased?.[1] === true),
      },
      aliases: prev?.aliases ?? [],
      ...(prev?.aliasesOwn !== undefined ? { aliasesOwn: prev.aliasesOwn } : {}),
      order: Math.min(...group.map((s) => s.DefaultOrder ?? s.Id)),
      icons: ids.map(iconPath),
      refs: prev?.refs ?? [],
      // 속성이 있는 데이터에서 받았을 때만 (없으면 예전 명부 값을 이어 쓴다)
      ...(forms.every((f): f is StudentForm => f !== null)
        ? { forms }
        : prev?.forms && prev.ids.join() === ids.join()
          ? { forms: prev.forms }
          : {}),
    })
  }
  students.sort((a, b) => a.order - b.order)
  return students
}
