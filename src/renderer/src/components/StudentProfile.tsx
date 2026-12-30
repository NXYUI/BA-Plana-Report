// 학생 프로필: SchaleDB 속성(공격·방어 타입, 무기, 사거리, 엄폐, 포지션, 지형 적성)과 스킬.
// 속성은 명부에 들어 있고, 스킬은 처음 열 때 받아 둔다 (student-skills.json). 스킬 아이콘은 그 학생 것만 받아 둔다.
// 넓은 화면은 왼쪽에 전투 정보, 오른쪽에 스킬을 두고, 좁은 화면은 위아래로 쌓는다.

import { Fragment, useEffect, useId, useState, type ReactNode } from 'react'
import { Building2, Crosshair, DoorOpen, MapPin, RefreshCw, Ruler, ShieldCheck, ShieldOff, Trees, TriangleAlert } from 'lucide-react'
import type { RosterStudent, StudentForm } from '../../../shared/types'
import type { StudentSkills } from '../../../preload/api'
import { dataUrl } from '../../../preload/api'
import { skillIconNames, skillIconPath, type SkillInfo } from '../../../shared/skills'
import {
  ARMOR_LABEL,
  ARMOR_TONE,
  BULLET_LABEL,
  BULLET_TONE,
  POSITION_LABEL,
  ROLE_LABEL,
  SCHOOL_LABEL,
  TERRAIN_GRADE,
  WEAPON_LABEL,
  label,
  terrainLevel,
  type TypeTone,
} from '../../../shared/profile'
import { useApp } from '../lib/store'
import { Segmented, Spinner, StudentIcon } from './ui'

export function TypeChip({ text, tone }: { text: string; tone: string | undefined }) {
  return (
    <span className="type-chip">
      <span className={`type-dot tone-${tone ?? 'none'}`} aria-hidden />
      {text}
    </span>
  )
}

/** 무기: 한국어 이름과 게임 약칭(SchaleDB WeaponType, 예: 저격소총 SR) */
export function WeaponLabel({ weapon }: { weapon: string | null }) {
  if (!weapon) return <>–</>
  const name = WEAPON_LABEL[weapon]
  return (
    <span className="weapon-label">
      {name ?? weapon}
      {name && <span className="weapon-abbr">{weapon}</span>}
    </span>
  )
}

/** 공격·방어 타입 칸: 타입 색 띠 + 이름 + 상성 한 줄 (색만으로 뜻을 전하지 않는다) */
/** 공격·방어 타입 (상성은 플레이어가 다 아는 내용이라 따로 적지 않는다) */
function TypeTile({ title, value, tone }: { title: string; value: string; tone: TypeTone | undefined }) {
  return (
    <div className={`type-tile tone-${tone ?? 'none'}`}>
      <dt>{title}</dt>
      <dd>
        <strong>{value}</strong>
      </dd>
    </div>
  )
}

function StatTile({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="stat-tile">
      <dt>
        {icon}
        {title}
      </dt>
      <dd>{children}</dd>
    </div>
  )
}

const TERRAINS = [
  { key: 'street', name: '시가지', icon: <Building2 size={14} aria-hidden /> },
  { key: 'outdoor', name: '야외', icon: <Trees size={14} aria-hidden /> },
  { key: 'indoor', name: '실내', icon: <DoorOpen size={14} aria-hidden /> },
] as const

/** 형태 하나의 전투 정보: 타입 두 칸, 무기·사거리·엄폐·포지션, 지형 적성 */
function FormAttributes({ form, headingId }: { form: StudentForm; headingId: string }) {
  return (
    <>
      <dl className="type-tiles">
        <TypeTile title="공격 타입" value={label(BULLET_LABEL, form.bullet)} tone={form.bullet ? BULLET_TONE[form.bullet] : undefined} />
        <TypeTile title="방어 타입" value={label(ARMOR_LABEL, form.armor)} tone={form.armor ? ARMOR_TONE[form.armor] : undefined} />
      </dl>
      <dl className="stat-tiles">
        <StatTile icon={<Crosshair size={14} aria-hidden />} title="무기">
          {form.weapon ? (
            <span className="weapon-tile">
              {WEAPON_LABEL[form.weapon] && <span className="weapon-code">{form.weapon}</span>}
              {WEAPON_LABEL[form.weapon] ?? form.weapon}
            </span>
          ) : (
            '–'
          )}
        </StatTile>
        <StatTile icon={<Ruler size={14} aria-hidden />} title="사거리">
          <span className="num">{form.range ?? '–'}</span>
        </StatTile>
        <StatTile icon={form.cover === false ? <ShieldOff size={14} aria-hidden /> : <ShieldCheck size={14} aria-hidden />} title="엄폐">
          {form.cover === null ? '–' : form.cover ? '가능' : '불가'}
        </StatTile>
        <StatTile icon={<MapPin size={14} aria-hidden />} title="포지션">
          {label(POSITION_LABEL, form.position)}
        </StatTile>
      </dl>
      <h4 id={headingId}>지형 적성</h4>
      {form.terrain ? (
        <dl className="terrain-tiles" aria-labelledby={headingId}>
          {TERRAINS.map((t) => {
            const grade = form.terrain![t.key]
            return (
              <div key={t.key} className={`terrain-tile ${terrainLevel(grade)}`}>
                <dt>
                  {t.icon}
                  {t.name}
                </dt>
                <dd className="terrain-grade">{TERRAIN_GRADE[grade]}</dd>
              </div>
            )
          })}
        </dl>
      ) : (
        <p className="caption">지형 적성 정보가 없어요.</p>
      )}
    </>
  )
}

const SKILL_ROWS: Array<{ key: keyof StudentSkills; title: string; short: string; upgradedTitle?: string }> = [
  { key: 'ex', title: 'EX 스킬', short: 'EX' },
  { key: 'normal', title: '기본 스킬', short: '기본', upgradedTitle: '애용품 장착 시' },
  { key: 'passive', title: '강화 스킬', short: '강화', upgradedTitle: '고유무기 2성' },
  { key: 'sub', title: '서브 스킬', short: '서브' },
]

/** 설명 속 수치(20%, 15초, 3회…)를 굵게: 긴 문장에서 숫자를 먼저 찾을 수 있게 */
const NUMBER = /(\d+(?:\.\d+)?(?:%|초|회|명|개|배|칸|중첩)?)/
function SkillText({ text }: { text: string }) {
  return (
    <p className="skill-desc">
      {text.split(NUMBER).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>))}
    </p>
  )
}

/**
 * 스킬 아이콘: 게임처럼 학생의 공격 타입 색 바탕에 흰 그림. 그림을 받는 중이면 바탕만, 받지 못했으면 스킬 종류 글자.
 * 옆에 스킬 이름이 있으므로 그림은 화면 낭독기에 읽히지 않게 둔다
 */
function SkillIcon({ icon, state, tone, short }: { icon: string | null; state: 'loading' | Set<string>; tone: TypeTone; short: string }) {
  const ready = icon && state !== 'loading' && state.has(icon)
  return (
    <span className={`skill-icon tone-${tone}`} aria-hidden>
      {ready ? <img src={dataUrl(skillIconPath(icon))} alt="" width={40} height={40} draggable={false} /> : state === 'loading' && icon ? null : short}
    </span>
  )
}

function SkillCard({
  skill,
  title,
  short,
  upgradedTitle,
  icons,
  tone,
}: {
  skill: SkillInfo
  title: string
  short: string
  upgradedTitle?: string
  icons: 'loading' | Set<string>
  tone: TypeTone
}) {
  const [view, setView] = useState<'base' | 'up'>('base')
  const up = upgradedTitle && skill.upgraded ? skill.upgraded : null
  const shown = up && view === 'up' ? up : skill
  return (
    <li className="skill-card">
      <SkillIcon icon={skill.icon} state={icons} tone={tone} short={short} />
      <div className="skill-body">
        <div className="skill-head">
          <span className="skill-kind">{title}</span>
          {skill.cost !== null && <span className="skill-cost num">코스트 {skill.cost}</span>}
          {up && (
            <span className="skill-variant">
              <Segmented
                label={`${title} 효과`}
                value={view}
                options={[
                  { value: 'base', label: '기본' },
                  { value: 'up', label: upgradedTitle! },
                ]}
                onChange={setView}
              />
            </span>
          )}
        </div>
        <h5 className="skill-name">{shown.name}</h5>
        <SkillText text={shown.desc} />
      </div>
    </li>
  )
}

function SkillList({ skills, tone }: { skills: StudentSkills; tone: TypeTone }) {
  const [icons, setIcons] = useState<'loading' | Set<string>>('loading')
  useEffect(() => {
    let alive = true
    const names = skillIconNames(skills)
    setIcons('loading')
    window.api
      .ensureSkillIcons(names)
      .then((ok) => alive && setIcons(new Set(ok)))
      .catch(() => alive && setIcons(new Set()))
    return () => {
      alive = false
    }
  }, [skills])
  return (
    <ul className="skill-list">
      {SKILL_ROWS.map(({ key, title, short, upgradedTitle }) => {
        const s = skills[key]
        return s ? <SkillCard key={key} skill={s} title={title} short={short} upgradedTitle={upgradedTitle} icons={icons} tone={tone} /> : null
      })}
    </ul>
  )
}

/** 프로필 전체: 머리(초상화·이름·구분) · 형태 고르기 · 전투 정보 · 스킬. part를 주면 그 부분만 (휴대폰 학생 명부의 접기 줄) */
export function StudentProfile({ student, part = 'all' }: { student: RosterStudent; part?: 'all' | 'info' | 'skills' }) {
  const { syncRoster, rosterSync } = useApp()
  const [formIndex, setFormIndex] = useState(0)
  const [skills, setSkills] = useState<Record<string, StudentSkills> | null>(null)
  const [skillError, setSkillError] = useState<string | null>(null)
  const ids = useId()
  const forms = student.forms ?? null
  const form = forms?.[Math.min(formIndex, forms.length - 1)] ?? null
  const id = student.ids[Math.min(formIndex, student.ids.length - 1)]
  const tone: TypeTone = (form?.bullet && BULLET_TONE[form.bullet]) || 'none'

  useEffect(() => {
    if (part === 'info') return
    let alive = true
    setSkills(null)
    setSkillError(null)
    window.api
      .getStudentSkills(student.ids)
      .then((r) => {
        if (!alive) return
        setSkills(r.skills)
        setSkillError(r.error)
      })
      .catch((e: unknown) => alive && setSkillError((e as Error).message))
    return () => {
      alive = false
    }
  }, [student.ids, part])

  const formLabel = (f: StudentForm, i: number) => (f.role ? `${label(ROLE_LABEL, f.role)}형` : `형태 ${i + 1}`)

  const formSwitch = forms && forms.length > 1 && (
    <div className="profile-forms">
      <Segmented
        label="형태"
        value={String(formIndex)}
        options={forms.map((f, i) => ({ value: String(i), label: formLabel(f, i) }))}
        onChange={(v) => setFormIndex(Number(v))}
      />
    </div>
  )
  const info = (
    <section className="profile-info" aria-labelledby={`${ids}-info`}>
      <h4 id={`${ids}-info`} className={part === 'all' ? undefined : 'visually-hidden'}>
        전투 정보
      </h4>
      {form ? (
        <FormAttributes form={form} headingId={`${ids}-terrain`} />
      ) : (
        <div className="notice notice-action" role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>학생 명부를 다시 동기화하면 공격·방어 타입, 무기, 사거리 같은 정보가 보여요.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void syncRoster()} disabled={rosterSync.running}>
            {rosterSync.running ? <Spinner /> : <RefreshCw size={14} aria-hidden />}
            학생 명부 동기화
          </button>
        </div>
      )}
    </section>
  )
  const skillPart = (
    <section className="profile-skills" aria-labelledby={`${ids}-skills`}>
      <h4 id={`${ids}-skills`} className={part === 'all' ? undefined : 'visually-hidden'}>
        스킬
      </h4>
      {skills?.[String(id)] ? (
        <SkillList key={id} skills={skills[String(id)]} tone={tone} />
      ) : skillError ? (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {skillError}
        </p>
      ) : skills ? (
        <p className="caption">이 학생의 스킬 정보가 아직 없어요.</p>
      ) : (
        <Spinner label="스킬 정보를 받는 중" />
      )}
      <p className="caption profile-source">수치는 최고 레벨 기준이에요. 데이터 출처: SchaleDB</p>
    </section>
  )
  if (part !== 'all')
    return (
      <div className="profile">
        {formSwitch}
        {part === 'info' ? info : skillPart}
      </div>
    )

  return (
    <div className="profile">
      <header className="profile-hero">
        <StudentIcon student={student} size={72} />
        <div className="profile-hero-text">
          <h3 className="profile-name">{student.name}</h3>
          <p className="profile-tags">
            <span className={`squad-pill ${student.squad}`}>{student.squad === 'striker' ? 'STRIKER' : 'SPECIAL'}</span>
            {form?.school && <span className="profile-tag">{label(SCHOOL_LABEL, form.school)}</span>}
          </p>
        </div>
        {formSwitch}
      </header>

      <div className="profile-grid">
        {info}
        {skillPart}
      </div>
    </div>
  )
}

/** 한 줄 요약 (학생 리포트 세부 패널): 공격·방어 타입, 무기, 포지션 */
export function ProfileSummary({ student }: { student: RosterStudent }) {
  const f = student.forms?.[0]
  if (!f) return null
  return (
    <p className="profile-summary">
      <TypeChip text={label(BULLET_LABEL, f.bullet)} tone={f.bullet ? BULLET_TONE[f.bullet] : undefined} />
      <TypeChip text={label(ARMOR_LABEL, f.armor)} tone={f.armor ? ARMOR_TONE[f.armor] : undefined} />
      <WeaponLabel weapon={f.weapon} />
      <span>{label(POSITION_LABEL, f.position)}</span>
      {student.forms!.length > 1 && <span className="caption">외 {student.forms!.length - 1}개 형태</span>}
    </p>
  )
}
