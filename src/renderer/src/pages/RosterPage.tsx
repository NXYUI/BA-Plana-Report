// 학생 명부: 동기화(학생 목록·아이콘은 BA Plana Report 미러 → SchaleDB), 보유 학생, 즐겨찾기, 별칭, 기준 이미지 관리.
// 왼쪽은 학생 목록(즐겨찾기 별·보유 체크), 오른쪽은 고른 학생의 사전: 보유·즐겨찾기·별칭·기준 이미지와 프로필·스킬.
// 휴대폰(사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/08 A): 목록 줄을 누르면 학생 화면(위아래로 다음 학생), 보유는 줄 끝 넓은 칸.

import { useMemo, useState } from 'react'
import { BookUser, ChevronDown, ChevronUp, Crosshair, RefreshCw, RotateCcw, Search, Trash2, X, Zap } from 'lucide-react'
import type { RosterStudent } from '../../../shared/types'
import { normalizeName } from '../../../shared/fuzzy'
import { dataUrl } from '../../../preload/api'
import { useApp } from '../lib/store'
import { shortDateTime } from '../lib/format'
import { useMediaQuery } from '../lib/layout'
import { EmptyState, InfoTip, Pager, Spinner, StudentIcon } from '../components/ui'
import { ARMOR_LABEL, ARMOR_TONE, BULLET_LABEL, BULLET_TONE, POSITION_LABEL, ROLE_LABEL, SCHOOL_LABEL, WEAPON_LABEL, label } from '../../../shared/profile'
import { usePhone } from '../lib/phone'
import { useBackLayer } from '../lib/backLayers'
import { TABLE_PAGE, usePagination } from '../lib/pagination'
import { SubHead, useSubScreenScroll } from '../components/PhoneParts'
import { useFavorites, useOwned, usedByMe } from '../lib/owned'
import { FavoriteStar } from '../components/Favorite'
import { ProfileSummary, StudentProfile, TypeChip } from '../components/StudentProfile'
import { AliasChips } from '../components/AliasChips'

type SquadFilter = 'all' | 'striker' | 'special'
type OwnedFilter = 'all' | 'owned' | 'missing'
const SQUAD_LABEL: Record<SquadFilter, string> = { all: '전체', striker: 'STRIKER', special: 'SPECIAL' }
const schoolOf = (s: RosterStudent) => {
  const school = s.forms?.[0]?.school ?? null
  return school ? label(SCHOOL_LABEL, school) : null
}

/**
 * 별칭 편집. 고치지 않은 학생은 관리자 기본 별칭(프리셋)을 흐리게 보여 주고, 고치면 그 목록이 내 별칭이 된다.
 * 고친 학생은 기본 별칭으로 되돌릴 수 있다
 */
function AliasEditor({
  student,
  preset,
  onSave,
  onReset,
}: {
  student: RosterStudent
  preset: string[]
  onSave: (aliases: string[]) => Promise<void>
  onReset: () => Promise<void>
}) {
  const inherited = student.aliasesOwn === false
  // 내 목록이면 프리셋과 같아도 되돌릴 수 있다(앞으로 프리셋이 바뀌면 따라가게). 프리셋이 없으면 "모두 지우기"가 되므로 보이지 않는다
  const canReset = !inherited && preset.length > 0
  return (
    <div className="alias-editor">
      {inherited && student.aliases.length > 0 && (
        <span className="alias-origin caption" title="관리자가 정해 둔 기본 별칭이에요. 고치면 이 학생은 내 별칭을 써요.">
          기본
        </span>
      )}
      <AliasChips id={student.key} name={student.name} aliases={student.aliases} muted={inherited} onSave={onSave} />
      {canReset && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void onReset()}
          aria-label={`${student.name} 별칭을 기본값으로 되돌리기`}
          title={`기본 별칭: ${preset.join(', ')}`}
        >
          <RotateCcw size={12} aria-hidden />
          기본값으로
        </button>
      )}
    </div>
  )
}

/** 상세가 두 칸(프로필 왼쪽 · 보유·별칭 오른쪽)이 되는 폭. app.css의 .roster-detail 규칙과 같은 값 */
const ROSTER_WIDE = '(min-width: 1600px)'

export function RosterPage() {
  const { roster, refreshRoster, aliasPresets, notify, settings, rosterSync, syncRoster, battles } = useApp()
  const { running: syncing, progress } = rosterSync
  const [query, setQuery] = useState('')
  const [squad, setSquad] = useState<SquadFilter>('all')
  const [ownedFilter, setOwnedFilter] = useState<OwnedFilter>('all')
  const { owned, toggle } = useOwned()
  const { favorites, toggle: toggleFavorite } = useFavorites()
  // 내 기록에서 내 편으로 쓴 학생: 저장할 때 자동으로 보유가 되고, 기록에 남아 있는 동안은 해제할 수 없다
  const used = useMemo(() => new Set(usedByMe(battles)), [battles])
  const [pick, setPick] = useState<string | null>(null)
  const wide = useMediaQuery(ROSTER_WIDE)

  // 화면의 명부는 프리셋을 합친 것이라, 저장한 뒤에는 저장된 원본을 다시 읽는다
  const saveAliases = async (key: string, aliases: string[]) => {
    try {
      await window.api.updateStudent(key, aliases)
      await refreshRoster()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  const resetAliases = async (key: string) => {
    try {
      await window.api.resetStudentAliases(key)
      await refreshRoster()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const rows = useMemo(() => {
    const q = normalizeName(query.trim())
    return roster.students.filter(
      (s) =>
        (squad === 'all' || s.squad === squad) &&
        (ownedFilter === 'all' || (ownedFilter === 'owned') === (used.has(s.key) || !!owned?.has(s.key))) &&
        (!q || [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))),
    )
  }, [roster, query, squad, ownedFilter, owned, used])
  // 고른 학생이 없거나 걸러졌으면 맨 위 학생
  const sel = rows.find((s) => s.key === pick) ?? rows[0] ?? null
  // 휴대폰: 줄을 누르면 학생 화면 (PC에서 고른 학생과 따로, 뒤로가기로 목록의 보던 자리로)
  const phone = usePhone()
  const [phonePick, setPhonePick] = useState<string | null>(null)
  const [profileOpen, setProfileOpen] = useState<'info' | 'skills' | null>(null)
  const phoneIndex = phone && phonePick ? rows.findIndex((s) => s.key === phonePick) : -1
  const phoneSel = phoneIndex >= 0 ? rows[phoneIndex] : null
  useBackLayer(!!phoneSel, () => setPhonePick(null))
  useSubScreenScroll(phoneSel ? 'student' : null)
  const paged = usePagination(rows, TABLE_PAGE, `${query}|${squad}|${ownedFilter}`, 'roster:phone-page')
  const isOwned = (s: RosterStudent) => used.has(s.key) || !!owned?.has(s.key)
  const counts = useMemo(
    () => ({
      all: roster.students.length,
      striker: roster.students.filter((s) => s.squad === 'striker').length,
      special: roster.students.filter((s) => s.squad === 'special').length,
      owned: roster.students.filter((s) => used.has(s.key) || !!owned?.has(s.key)).length,
    }),
    [roster, owned, used],
  )
  const profile = sel && (
    <section className="card roster-profile" aria-label="프로필 · 스킬">
      <StudentProfile key={sel.key} student={sel} />
    </section>
  )

  // 동기화 상태와 버튼 (도구 막대 오른쪽 끝). 출처·시각 전체는 마우스를 올리면 보인다
  const syncActions = (
    <>
      {syncing && progress && progress.total > 0 ? (
        <span className="status-note num" role="status">
          아이콘 {progress.done}/{progress.total}
        </span>
      ) : (
        <span
          className="status-note"
          title={
            roster.syncedAt
              ? `마지막 동기화 ${new Date(roster.syncedAt).toLocaleString('ko-KR')} · 데이터 출처 SchaleDB${roster.source === 'mirror' ? ' (BA Plana Report 미러 경유)' : roster.source === 'schaledb' ? ' (직접)' : ''} · 인식 대상: ${settings.server === 'jp' ? '일본 서버' : '글로벌(한국) 서버'}에 출시된 학생`
              : undefined
          }
        >
          {roster.syncedAt ? `${shortDateTime(roster.syncedAt)} 동기화` : '아직 동기화하지 않았어요'}
        </span>
      )}
      <button type="button" className="btn btn-primary btn-sm" onClick={() => void syncRoster()} disabled={syncing}>
        {syncing ? <Spinner /> : <RefreshCw size={14} aria-hidden />}
        학생 명부 동기화
      </button>
    </>
  )
  // 보유 체크: 내 기록에 나온 학생은 자동 보유라 해제할 수 없다
  const ownedInput = (s: RosterStudent) => (
    <input
      type="checkbox"
      className="owned-check"
      checked={used.has(s.key) || !!owned?.has(s.key)}
      disabled={used.has(s.key)}
      onChange={() => toggle(s.key)}
      aria-label={used.has(s.key) ? `${s.name} 보유 (내 기록에 나옴)` : `${s.name} 보유`}
    />
  )
  /** 기준 이미지 (지우기 버튼과 함께). overlay: 휴대폰은 이미지 위 오른쪽 위에 작은 × */
  const refsOf = (s: RosterStudent, overlay = false) =>
    s.refs.length ? (
      <ul className="ref-grid">
        {s.refs.map((rel) => (
          <li key={rel}>
            <img src={dataUrl(rel)} width={64} height={64} alt={`${s.name} 기준 이미지`} />
            <button
              type="button"
              className={overlay ? 'ref-del' : 'btn btn-ghost btn-icon btn-sm danger-text'}
              aria-label="이 기준 이미지 지우기"
              onClick={async () => {
                try {
                  await window.api.removeStudentRef(s.key, rel)
                  await refreshRoster()
                } catch (e) {
                  notify((e as Error).message, 'error')
                }
              }}
            >
              {overlay ? <X size={12} strokeWidth={3} aria-hidden /> : <Trash2 size={14} aria-hidden />}
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <span className="caption">가져오기에서 이 학생을 직접 고르면 그 초상화가 기준 이미지로 남아요.</span>
    )
  const ownedBox = (s: RosterStudent) => (
    <label className="owned-hit" title={used.has(s.key) ? '내 기록에 나온 학생이라 보유로 쳐요' : '보유'}>
      {ownedInput(s)}
    </label>
  )

  // ── 휴대폰 (시안 08 A) ──
  if (phone && roster.students.length) {
    if (phoneSel) {
      const s = phoneSel
      const mine = used.has(s.key)
      const form = s.forms?.[0] ?? null
      return (
        <div className="page">
          <h1 className="visually-hidden">학생 명부</h1>
          <div className="pscreen psub">
            <SubHead
              title="학생 정보"
              sub={
                <>
                  목록 <span className="num">{rows.length}</span>명 중 <span className="num">{phoneIndex + 1}</span>번째
                </>
              }
              onBack={() => setPhonePick(null)}
              action={
                <span className="psub-nav">
                  <button type="button" className="btn btn-ghost btn-icon" aria-label="이전 학생" disabled={phoneIndex <= 0} onClick={() => setPhonePick(rows[phoneIndex - 1].key)}>
                    <ChevronUp size={20} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label="다음 학생"
                    disabled={phoneIndex >= rows.length - 1}
                    onClick={() => setPhonePick(rows[phoneIndex + 1].key)}
                  >
                    <ChevronDown size={20} aria-hidden />
                  </button>
                </span>
              }
            />
            <section className="proster-hero" aria-label={s.name}>
              <StudentIcon student={s} size={96} />
              <div className="proster-hero-text">
                <h3>{s.name}</h3>
                <p className="proster-hero-line">
                  <span className={`badge ${s.squad === 'striker' ? 'badge-striker' : 'badge-special'}`}>{s.squad === 'striker' ? 'STRIKER' : 'SPECIAL'}</span>
                  <span>{[schoolOf(s), form?.role ? label(ROLE_LABEL, form.role) : null, form?.position ? label(POSITION_LABEL, form.position) : null].filter(Boolean).join(' · ')}</span>
                </p>
                {form && (
                  <p className="proster-types">
                    <span className="ptype">
                      <TypeChip text={`공격 ${label(BULLET_LABEL, form.bullet)}`} tone={form.bullet ? BULLET_TONE[form.bullet] : undefined} />
                    </span>
                    <span className="ptype">
                      <TypeChip text={`방어 ${label(ARMOR_LABEL, form.armor)}`} tone={form.armor ? ARMOR_TONE[form.armor] : undefined} />
                    </span>
                  </p>
                )}
                {!s.released.global && <span className="caption">{s.released.jp ? '일본 서버에만 출시' : '아직 출시 전'}</span>}
              </div>
            </section>
            <section className="card">
              <label className="pfilter-line">
                <span className="pfilter-line-text">
                  <span className="pfilter-label">보유</span>
                  <span className="caption">{mine ? '내 기록에 나온 학생이라 보유로 쳐요' : '매치업 찾기 "보유 학생으로 짤 수 있는 덱만"에 써요'}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="pswitch"
                  checked={isOwned(s)}
                  disabled={mine}
                  onChange={() => toggle(s.key)}
                  aria-label={mine ? `${s.name} 보유 (내 기록에 나옴)` : `${s.name} 보유`}
                />
              </label>
              <label className="pfilter-line">
                <span className="pfilter-line-text">
                  <span className="pfilter-label">즐겨찾기</span>
                  <span className="caption">즐겨찾기한 학생이 있으면 당번은 그중에서 서요</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="pswitch"
                  checked={!!favorites?.has(s.key)}
                  onChange={() => toggleFavorite(s.key)}
                  aria-label={`${s.name} 즐겨찾기`}
                />
              </label>
            </section>
            <section className="proster-sec" aria-labelledby="proster-alias">
              <h3 id="proster-alias">
                별칭 <span className="caption">학생 찾기에 써요</span>
              </h3>
              <AliasEditor student={s} preset={aliasPresets?.presets[s.key] ?? []} onSave={(a) => saveAliases(s.key, a)} onReset={() => resetAliases(s.key)} />
            </section>
            <section className="proster-sec" aria-labelledby="proster-refs">
              <h3 id="proster-refs">
                기준 이미지 <span className="num">{s.refs.length}</span>
              </h3>
              <div className="proster-refs">
                {refsOf(s, true)}
                {s.refs.length > 0 && <span className="caption">가져오기에서 직접 고른 초상화예요. 인식할 때 함께 비교해요.</span>}
              </div>
            </section>
            {/* 전투 정보 · 스킬: 요약 한 줄로 접어 두고 누르면 펼친다 */}
            <div className="card proster-folds">
              {(
                [
                  {
                    id: 'info' as const,
                    icon: <Crosshair size={18} aria-hidden />,
                    title: '전투 정보',
                    sub: form
                      ? [
                          form.weapon ? `${form.weapon} ${WEAPON_LABEL[form.weapon] ?? ''}`.trim() : null,
                          form.range ? `사거리 ${form.range}` : null,
                          form.cover === null ? null : form.cover ? '엄폐 가능' : '엄폐 불가',
                          '지형 적성',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : '명부를 동기화하면 보여요',
                  },
                  { id: 'skills' as const, icon: <Zap size={18} aria-hidden />, title: '스킬', sub: 'EX · 기본 · 강화 · 서브' },
                ]
              ).map((f) => (
                <section key={f.id} className="proster-fold">
                  <button type="button" className="proster-fold-head" aria-expanded={profileOpen === f.id} onClick={() => setProfileOpen(profileOpen === f.id ? null : f.id)}>
                    <span className="padmin-icon" aria-hidden>
                      {f.icon}
                    </span>
                    <span className="proster-fold-text">
                      <strong>{f.title}</strong>
                      <span className="caption">{f.sub}</span>
                    </span>
                    <ChevronDown size={16} aria-hidden className={profileOpen === f.id ? 'chev open' : 'chev'} />
                  </button>
                  {profileOpen === f.id && (
                    <div className="pfold-body">
                      <StudentProfile key={`${s.key}-${f.id}`} student={s} part={f.id} />
                    </div>
                  )}
                </section>
              ))}
            </div>
          </div>
        </div>
      )
    }
    return (
      <div className="page">
        <h1 className="visually-hidden">학생 명부</h1>
        <div className="pscreen">
          <div className="input-with-icon">
            <Search size={16} aria-hidden />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" aria-label="학생 찾기" />
          </div>
          <div className="chips-row" role="group" aria-label="거르기">
            {(Object.keys(SQUAD_LABEL) as SquadFilter[]).map((v) => (
              <button key={v} type="button" className={`chip-btn ${squad === v ? 'active' : ''}`} aria-pressed={squad === v} onClick={() => setSquad(v)}>
                {SQUAD_LABEL[v]} <span className="num chip-count">{counts[v]}</span>
              </button>
            ))}
            <span className="chips-sep" aria-hidden />
            <button
              type="button"
              className={`chip-btn ${ownedFilter === 'owned' ? 'active' : ''}`}
              aria-pressed={ownedFilter === 'owned'}
              onClick={() => setOwnedFilter(ownedFilter === 'owned' ? 'all' : 'owned')}
            >
              보유 <span className="num chip-count">{counts.owned}</span>
            </button>
            <button
              type="button"
              className={`chip-btn ${ownedFilter === 'missing' ? 'active' : ''}`}
              aria-pressed={ownedFilter === 'missing'}
              onClick={() => setOwnedFilter(ownedFilter === 'missing' ? 'all' : 'missing')}
            >
              미보유 <span className="num chip-count">{counts.all - counts.owned}</span>
            </button>
          </div>
          <div className="psec-head">
            <h2>
              학생 <span className="num">{rows.length}</span>
            </h2>
            <span className="caption">
              보유 <span className="num">{counts.owned}</span>
              <InfoTip label="보유">
                줄 끝 칸을 누르면 보유를 켜고 꺼요. 내 기록에서 내 편으로 쓴 학생은 저장할 때 자동으로 보유가 돼요(흐린 체크). 매치업 찾기는 보유 학생으로 짤 수 있는 편성만 골라 볼 수
                있어요.
              </InfoTip>
            </span>
            <span className="proster-sync">
              {syncing && progress && progress.total > 0 ? (
                <span className="caption num" role="status">
                  아이콘 {progress.done}/{progress.total}
                </span>
              ) : (
                <span className="caption">{roster.syncedAt ? shortDateTime(roster.syncedAt) : '동기화 전'}</span>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void syncRoster()} disabled={syncing}>
                {syncing ? <Spinner /> : <RefreshCw size={14} aria-hidden />}
                동기화
              </button>
            </span>
          </div>
          {rows.length ? (
            <ul className="card prows" id="roster-phone" aria-label="학생 목록">
              {paged.rows.map((s) => (
                <li key={s.key} className="proster">
                  <button type="button" className="proster-main" onClick={() => setPhonePick(s.key)}>
                    <StudentIcon student={s} size={40} />
                    <span className="proster-text">
                      <strong>
                        {s.name}
                        {!s.released.global && <span className="badge badge-neutral">{s.released.jp ? '일본만' : '미출시'}</span>}
                      </strong>
                      <span className="caption">
                        <span className={`slot-name ${s.squad}`}>{s.squad === 'striker' ? 'STRIKER' : 'SPECIAL'}</span>
                        {used.has(s.key) ? ' · 기록에서 자동 보유' : schoolOf(s) ? ` · ${schoolOf(s)}` : ''}
                      </span>
                    </span>
                  </button>
                  <label className="proster-own" title={used.has(s.key) ? '내 기록에 나온 학생이라 보유로 쳐요' : '보유'}>
                    {ownedInput(s)}
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="caption">조건에 맞는 학생이 없어요.</p>
          )}
          <Pager {...paged} label="학생" targetId="roster-phone" />
        </div>
      </div>
    )
  }

  return (
    <div className="page fill">
      <h1 className="visually-hidden">학생 명부</h1>
      {!roster.students.length ? (
        <>
          <div className="toolbar">
            <div className="toolbar-actions">{syncActions}</div>
          </div>
          <EmptyState icon={<BookUser size={40} />} title="학생 명부가 비어 있어요">
            학생 목록과 아이콘(SchaleDB 데이터)을 받아 와야 스크린샷의 초상화를 알아볼 수 있어요. 위의 동기화 버튼을 눌러 주세요.
          </EmptyState>
        </>
      ) : (
        <>
          <div className="toolbar">
            <div className="field toolbar-search">
              <label htmlFor="roster-search" className="visually-hidden">
                학생 찾기
              </label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input id="roster-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="roster-squad">구분</label>
              <select id="roster-squad" className="select" value={squad} onChange={(e) => setSquad(e.target.value as SquadFilter)}>
                <option value="all">전체</option>
                <option value="striker">STRIKER</option>
                <option value="special">SPECIAL</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="roster-owned">보유</label>
              <select id="roster-owned" className="select" value={ownedFilter} onChange={(e) => setOwnedFilter(e.target.value as OwnedFilter)}>
                <option value="all">전체</option>
                <option value="owned">보유</option>
                <option value="missing">미보유</option>
              </select>
            </div>
            <div className="toolbar-actions">{syncActions}</div>
          </div>
          <div className="md-layout slim">
            <section className="card md-list" aria-label="학생 목록">
              <div className="md-list-head">
                <span className="strong">
                  학생 <span className="num th-count">{rows.length}</span>
                </span>
                <span className="caption">
                  보유 <span className="num">{owned?.size ?? 0}</span> · 즐겨찾기 <span className="num">{favorites?.size ?? 0}</span>
                  <InfoTip label="보유 · 즐겨찾기">
                    내 기록에서 내 편으로 쓴 학생은 저장할 때 자동으로 보유가 돼요(흐린 체크). 대전 분석의 매치업 찾기는 보유 학생으로 짤 수 있는 편성만 골라 보여 줄 수 있어요.
                    별을 누른 즐겨찾기 학생이 있으면 당번은 그 학생들 중에서 서요.
                  </InfoTip>
                </span>
              </div>
              <ul className="md-items">
                {rows.map((s) => (
                  <li key={s.key} className="roster-item">
                    <button type="button" className="md-item compact" aria-pressed={s.key === sel?.key} aria-controls="roster-detail" onClick={() => setPick(s.key)}>
                      <span className="student-chip">
                        <StudentIcon student={s} size={32} />
                        <span className="student-chip-name">{s.name}</span>
                      </span>
                      {!s.released.global && <span className="badge badge-neutral">{s.released.jp ? '일본만' : '미출시'}</span>}
                    </button>
                    <FavoriteStar student={s} on={!!favorites?.has(s.key)} onToggle={() => toggleFavorite(s.key)} />
                    {ownedBox(s)}
                  </li>
                ))}
              </ul>
              {!rows.length && <p className="caption md-empty">조건에 맞는 학생이 없어요.</p>}
            </section>
            {sel && (
              <div id="roster-detail" className="md-detail roster-detail" aria-label={`${sel.name} 사전`}>
                {wide && profile}
                <section className="card roster-manage" aria-label="보유 · 별칭 · 기준 이미지">
                  <div className="roster-manage-head">
                    <span className="roster-manage-marks">
                      <label className="check" title={used.has(sel.key) ? '내 기록에 나온 학생이라 보유로 쳐요' : undefined}>
                        {ownedInput(sel)}
                        보유{used.has(sel.key) && <span className="caption"> (내 기록에 나옴)</span>}
                      </label>
                      <label className="check" title="즐겨찾기한 학생이 있으면 당번은 그중에서 서요">
                        <input type="checkbox" checked={!!favorites?.has(sel.key)} onChange={() => toggleFavorite(sel.key)} />
                        즐겨찾기
                      </label>
                    </span>
                    <span className="caption">
                      {sel.squad === 'striker' ? 'STRIKER' : 'SPECIAL'} · {sel.released.global ? '글로벌 출시' : sel.released.jp ? '일본만 출시' : '미출시'}
                      {sel.ids.length > 1 && <> · {sel.ids.length}개 형태를 하나로 합침</>}
                    </span>
                  </div>
                  <ProfileSummary student={sel} />
                  <div className="stack-tight">
                    <h3>별칭</h3>
                    <AliasEditor student={sel} preset={aliasPresets?.presets[sel.key] ?? []} onSave={(a) => saveAliases(sel.key, a)} onReset={() => resetAliases(sel.key)} />
                    <span className="caption">별칭은 학생 찾기에만 써요.</span>
                  </div>
                  <div className="stack-tight">
                    <h3>
                      기준 이미지 <span className="num th-count">{sel.refs.length}</span>
                    </h3>
                    {refsOf(sel)}
                  </div>
                </section>
                {!wide && profile}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
