// 학생 리포트: 학생별 등장·공격/방어 승률·평균 딜량·주 위치. 학생을 고르면 배치 순서, 함께 나온 학생(그때의 위치),
// 들어간 편성, 내 편·상대 편 승률과 프로필(속성·스킬)을 보여 준다.
// "공유 통계" 보기는 시즌마다 공유한 여러 사람의 기록으로 같은 학생 지표(등장률·승률·배치 순서)를 보여 준다.
// 배치는 기록마다 셋 중에 고르고 이 기기에 기억한다.
// - 내 기록: 표(전체 지표 + 상세) / 카드(학생을 크게) / 학생별(목록 + 한 학생 분석을 넓게)
// - 공유 통계: 표(근거와 함께) / 등장 구간(자주 나오는 학생부터 묶음) / 공격·방어(두 역할 순위를 나란히)
// - 휴대폰: 내 기록만 (목록 A / 마주 막대 C, 아래 "휴대폰" 조각). 공유 통계의 학생 순위는 공유 통계 화면에서

import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Columns2, FileSpreadsheet, Globe, IdCard, LayoutGrid, LayoutList, Layers3, PanelLeft, RefreshCw, Search, Shield, SlidersHorizontal, Swords, Table2, TriangleAlert, Users, X } from 'lucide-react'
import type { BattleRecord } from '../../../shared/types'
import { SIDE_LABEL, SIDE_RATE_HINT, mainSlot, parseCompositionKey, sidesOf, studentDetail, studentStats, winRate, type SideFilter, type StudentStats, type WinLoss } from '../../../shared/stats'
import { normalizeName } from '../../../shared/fuzzy'
import { STRIKER_COUNT } from '../../../shared/constants'
import { useApp } from '../lib/store'
import { exportMyStudents, exportSharedStudents } from '../lib/exportTables'
import { revealDetail } from '../lib/layout'
import { int, pct, shortDateTime, weighted } from '../lib/format'
import { SHARED_SCOPE, useSharedStats } from '../lib/sharedStats'
import { useViewMode } from '../lib/viewMode'
import { Dialog, EmptyState, InfoTip, OwnerOnlyBadge, Pager, ScopeBadge, Segmented, type SortDir, SortHeader, Spinner, StudentChip, TeamStrip, WinRateCell } from '../components/ui'
import { ProfileSummary, StudentProfile } from '../components/StudentProfile'
import { usePageState } from '../lib/pageState'
import { CARD_PAGE, PHONE_PAGE, TABLE_PAGE, usePagination } from '../lib/pagination'
import { usePhone } from '../lib/phone'
import { useBackLayer } from '../lib/backLayers'
import { SubHead, useSubScreenScroll } from '../components/PhoneParts'
import { EvidenceButton } from '../components/Evidence'
import { ContributorsButton } from '../components/Contributors'
import { DutyEmptyState } from '../components/Duty'
import { AlbumCard, BondRankBadge, StudentProfileCard, useBondTallies } from '../components/BondProfile'
import { usePortraits } from '../lib/duty'

type SortKey = 'games' | 'attackRate' | 'defenseRate' | 'totalRate' | 'avgDamage' | 'bond'
type SquadFilter = 'all' | 'striker' | 'special'

const avgDamage = (s: StudentStats) => (s.damageCount ? s.damageSum / s.damageCount : null)
const slotLabel = (i: number) => (i < 0 ? '–' : i < STRIKER_COUNT ? `STRIKER ${i + 1}` : `SPECIAL ${i - STRIKER_COUNT + 1}`)
/** '55.0% (11/20)' */
const rateText = (wl: WinLoss) => `${pct(winRate(wl))} (${wl.wins}/${wl.games})`
const damageText = (s: StudentStats) => int(avgDamage(s) === null ? null : Math.round(avgDamage(s)!))
const mainSlotText = (slot: number) => (slot < 0 ? '–' : slot < STRIKER_COUNT ? `STRIKER ${slot + 1}` : 'SPECIAL')

type View = 'mine' | 'shared'
const MY_LAYOUTS = ['table', 'cards', 'workspace'] as const
const SHARED_LAYOUTS = ['table', 'tiers', 'roles'] as const
/** 카드·학생별 보기에는 머리글이 없으므로 정렬을 도구 막대에서 고른다 (모두 큰 값부터) */
const MY_SORTS: Array<{ value: SortKey; label: string }> = [
  { value: 'games', label: '등장 많은 순' },
  { value: 'totalRate', label: '전체 승률 순' },
  { value: 'attackRate', label: '공격 승률 순' },
  { value: 'defenseRate', label: '방어 승률 순' },
  { value: 'avgDamage', label: '평균 딜량 순' },
  { value: 'bond', label: '인연 랭크 순' },
]

/** 승률 머리글에 마우스를 올리면: 학생 하나가 아니라 그 학생이 들어간 편의 결과 */

/** 고른 편에 이 학생이 나온 전투 (학생 지표가 센 전투). 함수는 (편, 학생)마다 하나로 (근거 목록 메모이즈가 매번 다시 돌지 않게) */
const studentMatchers = new Map<string, (b: BattleRecord) => boolean>()
const hasStudent = (key: string, sides: SideFilter) => {
  let f = studentMatchers.get(`${sides}:${key}`)
  if (!f) {
    f = (b: BattleRecord) => sidesOf(b, sides).some((side) => side.slots.some((s) => s.studentKey === key))
    studentMatchers.set(`${sides}:${key}`, f)
  }
  return f
}
const SIDE_FILE: Record<SideFilter, string> = { both: '', mine: '-내편', theirs: '-상대편' }


export function StudentsPage() {
  const [view, setView] = usePageState<View>('stu:view', 'mine')
  const phone = usePhone()
  const toggle = (
    <Segmented
      label="보기"
      value={view}
      options={[
        { value: 'mine', label: '내 기록', icon: <Users size={14} aria-hidden /> },
        { value: 'shared', label: '공유 통계', icon: <Globe size={14} aria-hidden /> },
      ]}
      onChange={setView}
    />
  )
  if (phone) return <MyStudents toggle={null} />
  return view === 'mine' ? <MyStudents toggle={toggle} /> : <SharedStudents toggle={toggle} />
}

function MyStudents({ toggle }: { toggle: ReactNode }) {
  const { seasonBattles, studentsByKey, settings, activeSeason } = useApp()
  const [layout, setLayout] = useViewMode('students-mine', MY_LAYOUTS)
  // 화면을 오가도 기억한다 (고른 학생·쪽은 시즌마다, lib/pageState.ts)
  const [sortKey, setSortKey] = usePageState<SortKey>('stu:sort', 'games')
  const [dir, setDir] = usePageState<SortDir>('stu:dir', 'desc')
  const [query, setQuery] = usePageState('stu:query', '')
  const [squad, setSquad] = usePageState<SquadFilter>('stu:squad', 'all')
  const [sides, setSides] = usePageState<SideFilter>('stu:sides', 'both')
  const [selected, setSelected] = usePageState<string | null>(`stu:${activeSeason?.id ?? ''}:selected`, null)
  // 상세가 표 아래로 내려가는 폭이면 고른 뒤 상세로 내려간다
  const pick = (key: string | null) => {
    setSelected(key)
    if (key) revealDetail()
  }
  // 휴대폰: 보기(목록 A / 마주 막대 C), 목록에서 크게 볼 승률, 마주 막대에서 펼친 학생, 필터·정렬 시트
  const phone = usePhone()
  const [phoneView, setPhoneView] = useViewMode('phone:students', PHONE_STUDENT_VIEWS)
  const [metric, setMetric] = usePageState<PhoneMetric>('stu:phone-metric', 'attack')
  const [openBar, setOpenBar] = usePageState<string | null>(`stu:${activeSeason?.id ?? ''}:phone-open`, null)
  // 휴대폰 상세 화면의 학생은 PC에서 고른 학생과 따로 (폭을 바꿨다고 상세 화면이 갑자기 열리지 않게)
  const [phonePick, setPhonePick] = usePageState<string | null>(`stu:${activeSeason?.id ?? ''}:phone-selected`, null)
  const [filterOpen, setFilterOpen] = useState(false)

  const stats = useMemo(() => studentStats(seasonBattles, sides), [seasonBattles, sides])
  // 인연 랭크: 모든 시즌의 내 편 기록 (components/BondProfile.tsx)
  const tallies = useBondTallies()
  const rows = useMemo(() => {
    const q = normalizeName(query.trim())
    const value = (s: StudentStats): number => {
      switch (sortKey) {
        case 'games':
          return s.total.games
        case 'attackRate':
          return winRate(s.attack) ?? -1
        case 'defenseRate':
          return winRate(s.defense) ?? -1
        case 'totalRate':
          return winRate(s.total) ?? -1
        case 'avgDamage':
          return avgDamage(s) ?? -1
        case 'bond':
          return tallies.get(s.key)?.points ?? 0
      }
    }
    return stats
      .filter((s) => {
        const st = studentsByKey.get(s.key)
        if (squad !== 'all' && st?.squad !== squad) return false
        if (!q) return true
        return !!st && [st.name, ...st.aliases].some((n) => normalizeName(n).includes(q))
      })
      // 같은 값이면 학생 키로 (쪽을 넘겨도 순서가 흔들리지 않게)
      .sort((a, b) => (dir === 'asc' ? value(a) - value(b) : value(b) - value(a)) || a.key.localeCompare(b.key))
  }, [stats, query, squad, sortKey, dir, studentsByKey, tallies])
  // 나눠 보기 (표·카드. 학생별 보기의 목록은 높이가 정해진 창이라 그대로): 조건·정렬·배치가 바뀌면 1쪽
  const paged = usePagination(
    rows,
    phone ? PHONE_PAGE : layout === 'cards' ? CARD_PAGE : TABLE_PAGE,
    `${query}|${squad}|${sides}|${sortKey}|${dir}|${phone ? 'phone' : layout}`,
    `stu:${activeSeason?.id ?? ''}:page`,
  )

  const albumPortraits = usePortraits(
    layout === 'cards' && !phone ? paged.rows.flatMap((s) => (studentsByKey.get(s.key) ? [studentsByKey.get(s.key)!.ids[0]] : [])) : [],
  )
  const onSort = (k: SortKey) => {
    if (k === sortKey) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(k)
      setDir('desc')
    }
  }
  // 휴대폰 상세 화면: 뒤로가기로 목록 (목록을 보던 자리로)
  const phoneDetail = phone ? (rows.find((r) => r.key === phonePick) ?? null) : null
  useBackLayer(!!phoneDetail, () => setPhonePick(null))
  useSubScreenScroll(phoneDetail ? phoneDetail.key : null)

  if (!seasonBattles.length) {
    return (
      <div className="page">
        <h1 className="visually-hidden">학생 리포트</h1>
        {toggle && <div className="toolbar">{toggle}</div>}
        <DutyEmptyState icon={<Users size={40} />} title={`${activeSeason?.name ?? '이 시즌'}에 기록이 없어요`}>
          전투 리포트를 저장하면 학생별 승률과 딜량이 여기에 모여요. 여러 사람의 기록은 공유 통계에서 볼 수 있어요.
        </DutyEmptyState>
      </div>
    )
  }

  const exportCsv = () => exportMyStudents(rows, studentsByKey, `${activeSeason?.name ?? '시즌'}${SIDE_FILE[sides]}`)

  // ── 휴대폰 (시안 03 A·C) ──
  if (phone) {
    if (phoneDetail) {
      return (
        <div className="page">
          <h1 className="visually-hidden">학생 리포트</h1>
          <PhoneStudentScreen stats={phoneDetail} battles={seasonBattles} sides={sides} onBack={() => setPhonePick(null)} />
        </div>
      )
    }
    const changed = squad !== 'all' || sides !== 'both' || query.trim() !== ''
    const reset = () => {
      setSquad('all')
      setSides('both')
      setQuery('')
      setSortKey('games')
      setDir('desc')
    }
    return (
      <div className="page">
        <h1 className="visually-hidden">학생 리포트</h1>
        <div className="pscreen">
          {/* 칩 줄(누르면 필터·정렬 시트) + 오른쪽 끝 보기 전환 (목록 A / 마주 막대 C) */}
          <div className="pfilter-row">
            <div className="chips-row" role="group" aria-label="조건 (누르면 필터·정렬)">
              <button type="button" className={`chip-btn ${changed ? 'active' : ''}`} onClick={() => setFilterOpen(true)}>
                <SlidersHorizontal size={14} aria-hidden />
                필터
              </button>
              <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
                구분 <strong>{SQUAD_LABEL[squad]}</strong>
                <ChevronDown size={14} aria-hidden />
              </button>
              <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
                편 <strong>{SIDE_LABEL[sides]}</strong>
                <ChevronDown size={14} aria-hidden />
              </button>
              <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
                정렬 <strong>{SORT_SHORT[sortKey]}</strong>
                <ChevronDown size={14} aria-hidden />
              </button>
              {query.trim() ? (
                <button type="button" className="chip-btn active" aria-label={`학생 찾기 "${query.trim()}" 지우기`} onClick={() => setQuery('')}>
                  <Search size={14} aria-hidden />
                  {query.trim()}
                  <X size={14} aria-hidden />
                </button>
              ) : (
                <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
                  <Search size={14} aria-hidden />
                  학생 찾기
                </button>
              )}
            </div>
            <Segmented
              label="보기"
              value={phoneView}
              options={[
                { value: 'list', label: '목록', icon: <LayoutList size={16} aria-hidden />, iconOnly: true },
                { value: 'bars', label: '공격·방어 마주 막대', icon: <Columns2 size={16} aria-hidden />, iconOnly: true },
              ]}
              onChange={setPhoneView}
            />
          </div>
          {!rows.length ? (
            <p className="caption">조건에 맞는 학생이 없어요.</p>
          ) : phoneView === 'list' ? (
            <div className="card plist" id="stu-phone">
              <div className="plist-head">
                <span className="plist-t">
                  학생<span className="num">{rows.length}</span>
                </span>
                <Segmented
                  label="크게 볼 승률"
                  value={metric}
                  options={[
                    { value: 'attack', label: '공격', icon: <Swords size={14} aria-hidden /> },
                    { value: 'defense', label: '방어', icon: <Shield size={14} aria-hidden /> },
                    { value: 'total', label: '전체' },
                  ]}
                  onChange={setMetric}
                />
              </div>
              <ul className="prows" aria-label={`학생 ${rows.length}명, ${MY_SORTS.find((x) => x.value === sortKey)?.label}`}>
                {paged.rows.map((s) => (
                  <li key={s.key}>
                    <PhoneStudentRow s={s} metric={metric} minGames={settings.minGames} onOpen={() => setPhonePick(s.key)} />
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="card pdiv" id="stu-phone">
              <div className="pdiv-head" aria-hidden>
                <span className="pdiv-lh">
                  <ArrowLeft size={14} />
                  <span className="badge badge-attack">
                    <Swords size={12} />
                    공격 승률
                  </span>
                </span>
                <span className="pdiv-ch">
                  학생<span className="num">{rows.length}</span>
                </span>
                <span className="pdiv-rh">
                  <span className="badge badge-defense">
                    <Shield size={12} />
                    방어 승률
                  </span>
                  <ArrowRight size={14} />
                </span>
              </div>
              <div className="pdiv-axis" aria-hidden>
                <span className="pdiv-side l">
                  <span className="pdiv-lab">50%</span>
                </span>
                <span className="pdiv-axis-mid">등장</span>
                <span className="pdiv-side r">
                  <span className="pdiv-lab">50%</span>
                </span>
              </div>
              <ul className="pdiv-rows" aria-label="학생 (공격·방어 승률)">
                {paged.rows.map((s) => (
                  <li key={s.key}>
                    <PhoneStudentBars
                      s={s}
                      battles={seasonBattles}
                      sides={sides}
                      minGames={settings.minGames}
                      open={openBar === s.key}
                      onToggle={() => setOpenBar(openBar === s.key ? null : s.key)}
                      onDetail={() => setPhonePick(s.key)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Pager {...paged} label="학생" targetId="stu-phone" />
        </div>

        <Dialog
          open={filterOpen}
          title="필터·정렬"
          onClose={() => setFilterOpen(false)}
          headerAction={
            <button type="button" className="btn btn-ghost btn-sm psheet-reset" onClick={reset} disabled={!changed && sortKey === 'games'}>
              초기화
            </button>
          }
          footer={
            <>
              <button type="button" className="btn btn-secondary" disabled={!rows.length} aria-label="CSV로 내보내기" onClick={exportCsv}>
                <FileSpreadsheet size={16} aria-hidden />
                CSV
              </button>
              <button type="button" className="btn btn-primary pfilter-go" onClick={() => setFilterOpen(false)}>
                학생 <span className="num">{rows.length}</span>명 보기
              </button>
            </>
          }
        >
          <div className="pfilter-form">
            <div className="input-with-icon">
              <Search size={16} aria-hidden />
              <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" aria-label="학생 찾기" />
            </div>
            <div className="pfilter-field">
              <span className="pfilter-label">구분</span>
              <Segmented
                label="구분"
                value={squad}
                options={(Object.keys(SQUAD_LABEL) as SquadFilter[]).map((s) => ({ value: s, label: SQUAD_LABEL[s] }))}
                onChange={setSquad}
              />
            </div>
            <div className="pfilter-field">
              <span className="pfilter-label">편</span>
              <Segmented
                label="편"
                value={sides}
                options={(Object.keys(SIDE_LABEL) as SideFilter[]).map((s) => ({ value: s, label: SIDE_LABEL[s] }))}
                onChange={setSides}
              />
              <p className="caption">{SIDE_RATE_HINT[sides]}.</p>
            </div>
            <div className="pfilter-field">
              <span className="pfilter-label">
                정렬 <span className="caption">큰 값부터</span>
              </span>
              <div className="pchoices grid" role="radiogroup" aria-label="정렬">
                {MY_SORTS.map((s) => (
                  <button
                    key={s.value}
                    type="button"
                    role="radio"
                    aria-checked={sortKey === s.value}
                    className={`pchoice ${sortKey === s.value ? 'active' : ''}`}
                    onClick={() => {
                      setSortKey(s.value)
                      setDir('desc')
                    }}
                  >
                    {sortKey === s.value && <Check size={14} aria-hidden />}
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Dialog>
      </div>
    )
  }

  // 학생별 보기는 늘 한 학생을 보여 준다 (고른 학생이 없거나 걸러졌으면 맨 위 학생)
  const detail = rows.find((r) => r.key === selected) ?? (layout === 'workspace' ? (rows[0] ?? null) : null)

  return (
    <div className="page fill">
      <h1 className="visually-hidden">학생 리포트</h1>
      <div className="toolbar">
        {toggle}
        <Segmented
          label="배치"
          value={layout}
          options={[
            { value: 'table', label: '표', icon: <Table2 size={14} aria-hidden /> },
            { value: 'cards', label: '카드', icon: <LayoutGrid size={14} aria-hidden /> },
            { value: 'workspace', label: '학생별', icon: <PanelLeft size={14} aria-hidden /> },
          ]}
          onChange={setLayout}
        />
        <div className="field toolbar-search">
          <label htmlFor="stu-search" className="visually-hidden">
            학생 찾기
          </label>
          <div className="input-with-icon">
            <Search size={16} aria-hidden />
            <input id="stu-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="stu-squad">구분</label>
          <select id="stu-squad" className="select" value={squad} onChange={(e) => setSquad(e.target.value as SquadFilter)}>
            <option value="all">전체</option>
            <option value="striker">STRIKER</option>
            <option value="special">SPECIAL</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="stu-sides">편</label>
          <select id="stu-sides" className="select" value={sides} onChange={(e) => setSides(e.target.value as SideFilter)}>
            {(Object.keys(SIDE_LABEL) as SideFilter[]).map((s) => (
              <option key={s} value={s}>
                {SIDE_LABEL[s]}
              </option>
            ))}
          </select>
          <InfoTip label="편">한 전투에는 내 편과 상대 편이 있어요. 양쪽(둘 다)·내 편·상대 편 중 어느 편에 나온 학생을 셀지 골라요.</InfoTip>
        </div>
        {layout !== 'table' && (
          <div className="field">
            <label htmlFor="stu-sort">정렬</label>
            <select
              id="stu-sort"
              className="select"
              value={sortKey}
              onChange={(e) => {
                setSortKey(e.target.value as SortKey)
                setDir('desc')
              }}
            >
              {MY_SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="toolbar-actions">
          {layout === 'cards' && <span className="status-note">학생 {rows.length}</span>}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!rows.length}
            aria-label="CSV로 내보내기"
            onClick={exportCsv}
          >
            <FileSpreadsheet size={14} aria-hidden />
            <span>
              CSV<span className="label-long">로 내보내기</span>
            </span>
          </button>
        </div>
      </div>

      {layout === 'workspace' ? (
        <div className="md-layout slim">
          <section className="card md-list" aria-label="학생 목록">
            <div className="md-list-head">
              <span className="strong">
                학생 <span className="num th-count">{rows.length}</span>
              </span>
              <span className="caption">등장</span>
            </div>
            <ul className="md-items">
              {rows.map((s) => (
                <li key={s.key}>
                  <button type="button" className="md-item compact" aria-pressed={s.key === detail?.key} aria-controls="student-workspace" onClick={() => setSelected(s.key)}>
                    <StudentChip studentKey={s.key} size={32} />
                    <span className="num caption">{s.total.games}</span>
                  </button>
                </li>
              ))}
            </ul>
            {!rows.length && <p className="caption md-empty">조건에 맞는 학생이 없어요.</p>}
          </section>
          {detail && <StudentWorkspace stats={detail} battles={seasonBattles} sides={sides} />}
        </div>
      ) : (
        <div className={`split wide-detail ${detail ? 'with-detail' : ''}`}>
          {layout === 'cards' ? (
            <div className="paged-list">
              <ul className="student-gallery album" aria-label="학생" id="stu-cards">
                {paged.rows.map((s) => {
                  const st = studentsByKey.get(s.key)
                  return (
                    <li key={s.key}>
                      <AlbumCard
                        student={st}
                        games={s.total.games}
                        wins={s.total.wins}
                        tally={tallies.get(s.key)}
                        portrait={!!st && albumPortraits.has(st.ids[0])}
                        selected={s.key === selected}
                        onPick={() => pick(s.key === selected ? null : s.key)}
                      />
                    </li>
                  )
                })}
                {!rows.length && <li className="table-empty muted">조건에 맞는 학생이 없어요.</li>}
              </ul>
              <Pager {...paged} label="학생" targetId="stu-cards" />
            </div>
          ) : (
            <div className="paged-list">
              <div className="table-wrap">
                <table className="data" id="stu-table">
                  <thead>
                    <tr>
                      <th>
                        학생 <span className="num th-count">{rows.length}</span>
                      </th>
                      <SortHeader label="등장" sortKey="games" current={sortKey} dir={dir} onSort={onSort} right />
                      <SortHeader label="공격 승률" sortKey="attackRate" current={sortKey} dir={dir} onSort={onSort} hint={SIDE_RATE_HINT[sides]} />
                      <SortHeader label="방어 승률" sortKey="defenseRate" current={sortKey} dir={dir} onSort={onSort} hint={SIDE_RATE_HINT[sides]} />
                      <SortHeader label="전체 승률" sortKey="totalRate" current={sortKey} dir={dir} onSort={onSort} hint={SIDE_RATE_HINT[sides]} />
                      <SortHeader label="평균 딜량" sortKey="avgDamage" current={sortKey} dir={dir} onSort={onSort} right />
                      <SortHeader label="인연" sortKey="bond" current={sortKey} dir={dir} onSort={onSort} right className="bond-col" />
                      <th className="right">주 위치</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paged.rows.map((s) => (
                      <tr
                        key={s.key}
                        className={`clickable ${s.key === selected ? 'selected' : ''}`}
                        onClick={() => pick(s.key === selected ? null : s.key)}
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            pick(s.key === selected ? null : s.key)
                          }
                        }}
                        aria-selected={s.key === selected}
                      >
                        <td>
                          <StudentChip studentKey={s.key} size={32} />
                        </td>
                        <td className="right num">{s.total.games}</td>
                        <td className="rate-cell">
                          <WinRateCell wins={s.attack.wins} games={s.attack.games} minGames={settings.minGames} />
                        </td>
                        <td className="rate-cell">
                          <WinRateCell wins={s.defense.wins} games={s.defense.games} minGames={settings.minGames} />
                        </td>
                        <td className="rate-cell">
                          <WinRateCell wins={s.total.wins} games={s.total.games} minGames={settings.minGames} />
                        </td>
                        <td className="right num">{damageText(s)}</td>
                        <td className="right bond-col">
                          <BondRankBadge tally={tallies.get(s.key)} />
                        </td>
                        <td className="right nowrap">{mainSlotText(mainSlot(s.slotCounts))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <p className="table-empty muted">조건에 맞는 학생이 없어요.</p>}
              </div>
              <Pager {...paged} label="학생" targetId="stu-table" />
            </div>
          )}

          {detail && <DetailPanel stats={detail} battles={seasonBattles} sides={sides} />}
        </div>
      )}
    </div>
  )
}

// ── 학생 상세 조각 (표·카드의 상세 창과 학생별 보기가 같이 쓴다) ──

type Detail = ReturnType<typeof studentDetail>

/**
 * 두 관점을 나눠 적는다: 이 학생이 든 편의 결과(그 편이 이겼나, 편 필터를 따른다)와 내 입장의 승률(내가 이겼나).
 * 상대 편에서 만났을 때는 그 편의 승률과 내 승률이 반대라 섞어 두면 헷갈린다
 */
function MineAgainst({ stats, d }: { stats: StudentStats; d: Detail }) {
  return (
    <>
      <h3>
        이 학생이 든 편 <InfoTip label="이 학생이 든 편">이 학생이 든 편이 이긴 비율이에요 (위 &apos;편&apos;에서 고른 편).</InfoTip>
      </h3>
      <dl className="kv">
        <dt>공격</dt>
        <dd className="num">{rateText(stats.attack)}</dd>
        <dt>방어</dt>
        <dd className="num">{rateText(stats.defense)}</dd>
        <dt>평균 딜량</dt>
        <dd className="num">{damageText(stats)}</dd>
      </dl>
      <MyRate d={d} />
    </>
  )
}

/** 내 입장의 승률: 이 학생을 내 편으로 썼을 때 / 상대 편에서 만났을 때 내가 이긴 비율 */
function MyRate({ d, className = 'kv' }: { d: Detail; className?: string }) {
  return (
    <>
      <h3>
        내 승률 <InfoTip label="내 승률">내가 이긴 비율이에요. 상대로 만났을 때는 그 편의 승률과 반대예요.</InfoTip>
      </h3>
      <dl className={className}>
        <dt>내 편으로 썼을 때</dt>
        <dd className="num">{d.mine.games ? rateText(d.mine) : '–'}</dd>
        <dt>상대로 만났을 때</dt>
        <dd className="num">{d.against.games ? rateText(d.against) : '–'}</dd>
      </dl>
    </>
  )
}

function SlotBars({ d }: { d: Detail }) {
  const slotTotal = d.bySlot.reduce((n, s) => n + s.games, 0)
  return (
    <ul className="slot-bars">
      {d.bySlot.map((s, i) =>
        s.games ? (
          <li key={i}>
            <span className={`slot-name ${i < STRIKER_COUNT ? 'striker' : 'special'}`}>{slotLabel(i)}</span>
            <span className="slot-bar" aria-hidden>
              <span style={{ width: `${(s.games / slotTotal) * 100}%` }} />
            </span>
            <span className="num slot-value">
              {s.games}회 ({Math.round((s.games / slotTotal) * 100)}%)
              <span className="slot-rate"> · 승률 {pct(winRate(s))}</span>
            </span>
          </li>
        ) : null,
      )}
    </ul>
  )
}

function PartnerList({ d, size = 24 }: { d: Detail; size?: number }) {
  return (
    <ul className="partner-list">
      {d.partners.map((p) => (
        <li key={p.key}>
          <StudentChip studentKey={p.key} size={size} />
          <span className="partner-meta">
            <span className="caption">{slotLabel(mainSlot(p.slotCounts))}</span>
            <span className="num">
              {p.games}판 · {pct(winRate(p))}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

function TeamList({ d, size = 22, limit = 5 }: { d: Detail; size?: number; limit?: number }) {
  return (
    <ul className="team-list">
      {d.teams.slice(0, limit).map((t) => {
        const { strikers, specials } = parseCompositionKey(t.key)
        return (
          <li key={t.key}>
            <TeamStrip strikers={strikers} specials={specials} size={size} />
            <span className="evidence">
              {t.games}판 · {pct(winRate(t))}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function ProfileButton({ studentKey }: { studentKey: string }) {
  const { studentsByKey } = useApp()
  const [open, setOpen] = useState(false)
  const student = studentsByKey.get(studentKey)
  if (!student) return null
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)}>
        <IdCard size={14} aria-hidden />
        프로필·스킬
      </button>
      <Dialog open={open} title="학생 프로필" wide onClose={() => setOpen(false)}>
        <StudentProfile student={student} />
      </Dialog>
    </>
  )
}

/** 고른 학생의 세부 지표 (이 시즌 기록 기준) */
function DetailPanel({ stats, battles, sides }: { stats: StudentStats; battles: BattleRecord[]; sides: SideFilter }) {
  const { studentsByKey } = useApp()
  const d = useMemo(() => studentDetail(battles, stats.key, 8, sides), [battles, stats.key, sides])
  const student = studentsByKey.get(stats.key)
  const tallies = useBondTallies()
  return (
    <aside className="card detail" aria-label="학생 상세">
      {/* 맨 위 프로필 (시안 mockups/프로필·인연 (10-29)/A): 얼굴·학교·생일·취미·성우·일러스트·소개·인연 랭크 */}
      {student ? <StudentProfileCard student={student} tally={tallies.get(stats.key)} /> : <StudentChip studentKey={stats.key} size={48} />}
      <div className="detail-head-actions">
        <EvidenceButton title={studentsByKey.get(stats.key)?.name ?? `#${stats.key}`} match={hasStudent(stats.key, sides)} />
        <ProfileButton studentKey={stats.key} />
      </div>
      {student && <ProfileSummary student={student} />}

      <div className="detail-columns">
        <div className="detail-group">
          <MineAgainst stats={stats} d={d} />
          <h3>배치 순서</h3>
          <SlotBars d={d} />
        </div>

        <div className="detail-group">
          <h3>함께 나온 학생</h3>
          <p className="caption">같은 편으로 나온 횟수와 그때의 승률, 그 학생이 주로 선 자리예요.</p>
          <PartnerList d={d} />
          <h3>들어간 편성</h3>
          <TeamList d={d} />
        </div>
      </div>
    </aside>
  )
}

/** 학생별 보기: 한 학생을 넓게 (머리에 큰 수치, 아래에 배치·동료·편성 칸) */
function StudentWorkspace({ stats, battles, sides }: { stats: StudentStats; battles: BattleRecord[]; sides: SideFilter }) {
  const { studentsByKey } = useApp()
  const tallies = useBondTallies()
  const d = useMemo(() => studentDetail(battles, stats.key, 8, sides), [battles, stats.key, sides])
  const student = studentsByKey.get(stats.key)
  return (
    <section id="student-workspace" className="md-detail" aria-label={`${student?.name ?? '학생'} 분석`}>
      <div className="card md-head">
        <StudentChip studentKey={stats.key} size={96} showName={false} />
        <div className="workspace-name">
          <h2>{student?.name ?? `#${stats.key}`}</h2>
          {student && <ProfileSummary student={student} />}
          <div className="detail-head-actions">
            <EvidenceButton title={studentsByKey.get(stats.key)?.name ?? `#${stats.key}`} match={hasStudent(stats.key, sides)} />
            <ProfileButton studentKey={stats.key} />
          </div>
        </div>
        <dl className="kpis">
          <div>
            <dt>등장</dt>
            <dd className="num">{stats.total.games}</dd>
          </div>
          <div>
            <dt>공격 승률 ({stats.attack.wins}/{stats.attack.games})</dt>
            <dd className="num">{pct(winRate(stats.attack))}</dd>
          </div>
          <div>
            <dt>방어 승률 ({stats.defense.wins}/{stats.defense.games})</dt>
            <dd className="num">{pct(winRate(stats.defense))}</dd>
          </div>
          <div>
            <dt>평균 딜량</dt>
            <dd className="num">{damageText(stats)}</dd>
          </div>
          <div>
            <dt>인연 랭크</dt>
            <dd>
              <BondRankBadge tally={tallies.get(stats.key)} size={18} />
            </dd>
          </div>
        </dl>
      </div>
      <div className="workspace-cards">
        <section className="card" aria-labelledby="ws-slots">
          <h3 id="ws-slots">배치 순서</h3>
          <SlotBars d={d} />
          <MyRate d={d} className="kv workspace-kv" />
        </section>
        <section className="card" aria-labelledby="ws-partners">
          <h3 id="ws-partners">
            함께 나온 학생 <InfoTip label="함께 나온 학생">같은 편으로 나온 횟수와 그때의 승률, 그 학생이 주로 선 자리예요.</InfoTip>
          </h3>
          <PartnerList d={d} size={32} />
        </section>
        <section className="card" aria-labelledby="ws-teams">
          <h3 id="ws-teams">들어간 편성</h3>
          <TeamList d={d} size={32} limit={8} />
        </section>
      </div>
    </section>
  )
}

// ── 휴대폰 (사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/03 A·C) ──
// A 목록: 학생 한 줄(초상화·이름·등장·주 위치, 오른쪽에 고른 승률을 크게) → 누르면 상세 화면(뒤로가기 층)
// C 마주 막대: 가운데 학생, 왼쪽으로 공격 승률·오른쪽으로 방어 승률 막대 → 누르면 그 자리에서 두 무리 승률과 근거 전투
// 공유 통계의 학생 순위는 휴대폰에서 공유 통계 화면에 둔다 (이 화면은 내 기록만)

type PhoneMetric = 'attack' | 'defense' | 'total'
const PHONE_STUDENT_VIEWS = ['list', 'bars'] as const
const SORT_SHORT: Record<SortKey, string> = { games: '등장', totalRate: '전체 승률', attackRate: '공격 승률', defenseRate: '방어 승률', avgDamage: '평균 딜량', bond: '인연' }
const SQUAD_LABEL: Record<SquadFilter, string> = { all: '전체', striker: 'STRIKER', special: 'SPECIAL' }

/** 주 위치 글자 (STRIKER 빨강·SPECIAL 파랑, 글자로도 구분) */
function SlotText({ slot }: { slot: number }) {
  if (slot < 0) return <span className="muted">–</span>
  return <span className={`slot-name ${slot < STRIKER_COUNT ? 'striker' : 'special'}`}>{mainSlotText(slot)}</span>
}

/** 목록 보기의 학생 한 줄: 누르면 상세 화면 */
function PhoneStudentRow({ s, metric, minGames, onOpen }: { s: StudentStats; metric: PhoneMetric; minGames: number; onOpen: () => void }) {
  const { studentsByKey } = useApp()
  const wl = s[metric]
  const few = wl.games > 0 && wl.games < minGames
  return (
    <button type="button" className={`pstu ${few ? 'thin' : ''}`} onClick={onOpen}>
      <StudentChip studentKey={s.key} size={40} showName={false} />
      <span className="pstu-text">
        <strong>{studentsByKey.get(s.key)?.name ?? `#${s.key}`}</strong>
        <span className="caption">
          등장 <span className="num">{s.total.games}</span> · <SlotText slot={mainSlot(s.slotCounts)} />
        </span>
      </span>
      <span className="pstu-rate">
        <span className="visually-hidden">{SIDE_RATE_LABEL[metric]} </span>
        <span className="num pstu-big">{wl.games ? pct(winRate(wl)) : '–'}</span>
        <span className="caption num">
          {wl.games ? `${wl.wins}/${wl.games}` : '0판'}
          {few && <span className="badge badge-warning">적음</span>}
        </span>
      </span>
      <ChevronRight size={18} aria-hidden className="pstu-chev" />
    </button>
  )
}
const SIDE_RATE_LABEL: Record<PhoneMetric, string> = { attack: '공격 승률', defense: '방어 승률', total: '전체 승률' }

/** 마주 막대 한쪽: 가운데에서 바깥으로 0~100%, 점선이 50%, 숫자는 막대 끝에 붙는다. 판이 적으면 회색 막대 + "적음", 없으면 "– 0판" */
function BarSide({ wl, role, minGames }: { wl: WinLoss; role: 'attack' | 'defense'; minGames: number }) {
  const rate = winRate(wl)
  const few = wl.games > 0 && wl.games < minGames
  return (
    <span className={`pdiv-side ${role === 'attack' ? 'l' : 'r'} ${few ? 'thin' : ''} ${wl.games ? '' : 'none'}`} style={{ '--v': wl.games ? (rate ?? 0) : 0 } as CSSProperties}>
      <span className="pdiv-g" aria-hidden />
      {wl.games > 0 && <span className="pdiv-b" aria-hidden />}
      <span className="pdiv-num">
        <span className="visually-hidden">{role === 'attack' ? '공격' : '방어'} </span>
        <b className="num">{wl.games ? pct(rate) : '–'}</b>
        <span className="num">
          {wl.games ? `${wl.wins}/${wl.games}` : '0판'}
          {few && <span className="pdiv-few"> 적음</span>}
        </span>
      </span>
    </span>
  )
}

/** 마주 막대 보기의 학생 한 줄: 누르면 그 자리에서 펼친다 */
function PhoneStudentBars({
  s,
  battles,
  sides,
  minGames,
  open,
  onToggle,
  onDetail,
}: {
  s: StudentStats
  battles: BattleRecord[]
  sides: SideFilter
  minGames: number
  open: boolean
  onToggle: () => void
  onDetail: () => void
}) {
  const { studentsByKey } = useApp()
  const detailId = useId()
  const name = studentsByKey.get(s.key)?.name ?? `#${s.key}`
  return (
    <div className={`pdiv-item ${open ? 'open' : ''}`}>
      {/* 버튼은 학생만 감싸 이름을 짧게, 덮개(::after)가 줄 전체를 누를 자리로 */}
      <div className="pdiv-row">
        <BarSide wl={s.attack} role="attack" minGames={minGames} />
        <span className="pdiv-mid">
          <button type="button" className="pdiv-who" aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={onToggle}>
            <span className="pdiv-face" aria-hidden>
              <StudentChip studentKey={s.key} size={40} showName={false} />
              <span className="pdiv-games num">{s.total.games}</span>
            </span>
            <span className="pdiv-name">{name}</span>
            <span className="visually-hidden">, 등장 {s.total.games}</span>
          </button>
        </span>
        <BarSide wl={s.defense} role="defense" minGames={minGames} />
      </div>
      {open && <PhoneStudentQuick id={detailId} s={s} battles={battles} sides={sides} onDetail={onDetail} />}
    </div>
  )
}

/** 두 무리 칸의 한 줄: 이름 · 굵은 승률 · 승/판 (판이 적으면 "적음", 없으면 "– 0판") */
function PduoRow({ k, wl, minGames }: { k: string; wl: WinLoss; minGames: number }) {
  return (
    <p className="pduo-r">
      <span className="pduo-k">{k}</span>
      {wl.games ? (
        <>
          <b className="num">{pct(winRate(wl))}</b>
          <span className="num">
            {wl.wins}/{wl.games}
            {wl.games < minGames && <span className="pdiv-few"> 적음</span>}
          </span>
        </>
      ) : (
        <span className="num muted">– 0판</span>
      )}
    </p>
  )
}

/** 마주 막대에서 펼친 자리: 프로필 한 줄, "이 학생이 든 편"·"내 승률" 두 칸, 근거 전투·프로필, 상세 화면으로 */
function PhoneStudentQuick({ id, s, battles, sides, onDetail }: { id: string; s: StudentStats; battles: BattleRecord[]; sides: SideFilter; onDetail: () => void }) {
  const { studentsByKey, settings } = useApp()
  const d = useMemo(() => studentDetail(battles, s.key, 8, sides), [battles, s.key, sides])
  const student = studentsByKey.get(s.key)
  const name = student?.name ?? `#${s.key}`
  const onlyAgainst = d.mine.games === 0 && d.against.games > 0
  return (
    <div className="pdiv-detail" id={id}>
      {student && <ProfileSummary student={student} />}
      <p className="caption">
        등장 <span className="num">{s.total.games}</span> · <SlotText slot={mainSlot(s.slotCounts)} /> · 평균 딜량 <span className="num">{damageText(s)}</span>
      </p>
      <div className="pduo">
        <section className="pduo-card" aria-label="이 학생이 든 편">
          <h3>이 학생이 든 편</h3>
          <p className="caption">그 편이 이긴 비율</p>
          <PduoRow k="공격" wl={s.attack} minGames={settings.minGames} />
          <PduoRow k="방어" wl={s.defense} minGames={settings.minGames} />
        </section>
        <section className="pduo-card" aria-label="내 승률">
          <h3>내 승률</h3>
          <p className="caption">내가 이긴 비율</p>
          <PduoRow k="내 편" wl={d.mine} minGames={settings.minGames} />
          <PduoRow k="상대" wl={d.against} minGames={settings.minGames} />
        </section>
      </div>
      {onlyAgainst && (
        <p className="caption">
          <span className="num">{d.against.games}</span>판 모두 상대 편에서 만났어요. 그 편이 진 판이 곧 내가 이긴 판이라 두 무리 숫자가 반대예요.
        </p>
      )}
      <div className="pdiv-acts">
        <EvidenceButton title={name} match={hasStudent(s.key, sides)} count={s.total.games} />
        <ProfileButton studentKey={s.key} />
      </div>
      <button type="button" className="btn btn-ghost pdiv-more" onClick={onDetail}>
        배치 순서 · 함께 나온 학생 · 들어간 편성
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  )
}

/** 학생 상세 화면 (휴대폰): 머리 카드(프로필·등장·주 위치·평균 딜량·근거 전투·프로필), 두 무리 승률, 배치·동료·편성 */
function PhoneStudentScreen({ stats, battles, sides, onBack }: { stats: StudentStats; battles: BattleRecord[]; sides: SideFilter; onBack: () => void }) {
  const { studentsByKey, activeSeason, settings } = useApp()
  const d = useMemo(() => studentDetail(battles, stats.key, 8, sides), [battles, stats.key, sides])
  const student = studentsByKey.get(stats.key)
  const name = student?.name ?? `#${stats.key}`
  const tallies = useBondTallies()
  return (
    <div className="pscreen psub">
      <SubHead title="학생 리포트" sub={`${activeSeason?.name ?? '이 시즌'} · 편 ${SIDE_LABEL[sides]}`} onBack={onBack} />
      <section className="card pstu-hero" aria-label={name}>
        <div className="pstu-hero-head">
          <StudentChip studentKey={stats.key} size={64} showName={false} />
          <div className="pstu-hero-name">
            <h3>{name}</h3>
            {student && <ProfileSummary student={student} />}
          </div>
        </div>
        <dl className="pkpis plain">
          <div>
            <dt>등장</dt>
            <dd className="num">{stats.total.games}</dd>
          </div>
          <div>
            <dt>주 위치</dt>
            <dd>
              <SlotText slot={mainSlot(stats.slotCounts)} />
            </dd>
          </div>
          <div>
            <dt>평균 딜량</dt>
            <dd className="num">{damageText(stats)}</dd>
          </div>
        </dl>
        <div className="pstu-acts">
          <EvidenceButton title={name} match={hasStudent(stats.key, sides)} count={stats.total.games} />
          <ProfileButton studentKey={stats.key} />
        </div>
      </section>
      {student && (
        <section className="card pstu-sec" aria-label="프로필과 인연 랭크">
          <StudentProfileCard student={student} tally={tallies.get(stats.key)} />
        </section>
      )}
      <section className="card pstu-sec" aria-labelledby="pstu-side">
        <div className="pstu-sec-head">
          <h3 id="pstu-side">
            이 학생이 든 편 <InfoTip label="이 학생이 든 편">이 학생이 든 편이 이긴 비율이에요 (필터의 &apos;편&apos;에서 고른 편).</InfoTip>
          </h3>
          <span className="badge badge-neutral">그 편이 이긴 비율</span>
        </div>
        <div className="pstu-two">
          <div>
            <span className="badge badge-attack">
              <Swords size={12} aria-hidden />
              공격
            </span>
            <WinRateCell wins={stats.attack.wins} games={stats.attack.games} minGames={settings.minGames} />
          </div>
          <div>
            <span className="badge badge-defense">
              <Shield size={12} aria-hidden />
              방어
            </span>
            <WinRateCell wins={stats.defense.wins} games={stats.defense.games} minGames={settings.minGames} />
          </div>
        </div>
      </section>
      <section className="card pstu-sec" aria-labelledby="pstu-my">
        <div className="pstu-sec-head">
          <h3 id="pstu-my">
            내 승률 <InfoTip label="내 승률">내가 이긴 비율이에요. 상대로 만났을 때는 그 편의 승률과 반대예요.</InfoTip>
          </h3>
          <span className="badge badge-primary">내가 이긴 비율</span>
        </div>
        <dl className="pstu-my">
          <div>
            <dt>내 편으로 썼을 때</dt>
            <dd>
              <b className="num">{d.mine.games ? pct(winRate(d.mine)) : '–'}</b>
              <span className="caption num">
                {d.mine.games ? `${d.mine.wins}/${d.mine.games}` : '0판'}
                {d.mine.games > 0 && d.mine.games < settings.minGames && ' · 적음'}
              </span>
            </dd>
          </div>
          <div>
            <dt>상대로 만났을 때</dt>
            <dd>
              <b className="num">{d.against.games ? pct(winRate(d.against)) : '–'}</b>
              <span className="caption num">
                {d.against.games ? `${d.against.wins}/${d.against.games}` : '0판'}
                {d.against.games > 0 && d.against.games < settings.minGames && ' · 적음'}
              </span>
            </dd>
          </div>
        </dl>
        <p className="caption">상대로 만났을 때는 위 &quot;이 학생이 든 편&quot;의 승률과 반대예요.</p>
      </section>
      <section className="card pstu-sec" aria-labelledby="pstu-slots">
        <h3 id="pstu-slots">
          배치 순서 <span className="caption">이 학생이 선 자리</span>
        </h3>
        <SlotBars d={d} />
      </section>
      <section className="card pstu-sec" aria-labelledby="pstu-partners">
        <h3 id="pstu-partners">함께 나온 학생</h3>
        <p className="caption">같은 편으로 나온 횟수와 그때의 승률, 그 학생이 주로 선 자리예요.</p>
        <PartnerList d={d} size={32} />
      </section>
      <section className="card pstu-sec" aria-labelledby="pstu-teams">
        <h3 id="pstu-teams">들어간 편성</h3>
        <TeamList d={d} size={28} limit={8} />
      </section>
    </div>
  )
}

type SharedSortKey = 'usage' | 'rate' | 'games' | 'people'
type Role = 'attack' | 'defense'
const ROLE_LABEL: Record<Role, string> = { attack: '공격', defense: '방어' }
/** 등장 구간 (등장률 기준) */
const TIERS: Array<{ title: string; desc: string; min: number }> = [
  { title: '거의 매번', desc: '등장률 40% 이상', min: 0.4 },
  { title: '자주', desc: '등장률 10~40%', min: 0.1 },
  { title: '가끔', desc: '등장률 10% 미만', min: 0 },
]

/** 공유 통계로 본 학생 지표 (지금 고른 공식 시즌) */
function SharedStudents({ toggle }: { toggle: ReactNode }) {
  const { activeSeason, studentsByKey, cloud } = useApp()
  const seasonId = activeSeason?.kind === 'official' && !activeSeason.unknown ? activeSeason.id : null
  const { data, error, loading, reload } = useSharedStats(seasonId)
  const [layout, setLayout] = useViewMode('students-shared', SHARED_LAYOUTS)
  // 화면을 오가도 기억한다 (고른 학생·쪽은 시즌마다, lib/pageState.ts)
  const [role, setRole] = usePageState<Role>('stu-shared:role', 'attack')
  const [query, setQuery] = usePageState('stu-shared:query', '')
  const [squad, setSquad] = usePageState<SquadFilter>('stu-shared:squad', 'all')
  const [sortKey, setSortKey] = usePageState<SharedSortKey>('stu-shared:sort', 'games')
  const [dir, setDir] = usePageState<SortDir>('stu-shared:dir', 'desc')
  const [selected, setSelected] = usePageState<string | null>(`stu-shared:${activeSeason?.id ?? ''}:selected`, null)
  // 상세가 표 아래로 내려가는 폭이면 고른 뒤 상세로 내려간다
  const pick = (key: string | null) => {
    setSelected(key)
    if (key) revealDetail()
  }

  // 두 역할을 함께 거르고 정렬한다 (표·등장 구간은 고른 역할만, 공격·방어 보기는 둘 다)
  const all = useMemo(() => {
    if (!data) return []
    const q = normalizeName(query.trim())
    return data.stats.students
      .filter((s) => {
        const st = studentsByKey.get(s.key)
        if (squad !== 'all' && st?.squad !== squad) return false
        return !q || (!!st && [st.name, ...st.aliases].some((n) => normalizeName(n).includes(q)))
      })
      .map((s) => {
        // 운영자 기록만으로 보여 주는 줄은 운영자 몫의 편성 수로 나눈다
        const teams = (s.ownerOnly ? data.stats.ownerTeams : data.stats.teams)[s.role] ?? null
        return { ...s, usage: teams ? s.games / teams : null }
      })
      .sort((a, b) => {
        const v = (x: typeof a) => (sortKey === 'usage' ? (x.usage ?? x.games) : x[sortKey])
        const cmp = v(a) - v(b) || b.games - a.games
        return (dir === 'asc' ? cmp : -cmp) || a.key.localeCompare(b.key)
      })
  }, [data, query, squad, sortKey, dir, studentsByKey])
  const rowsOf = (r: Role) => all.filter((s) => s.role === r)
  const rows = rowsOf(role)
  // 표 나눠 보기 (받은 결과 안에서. 등장 구간·공격·방어 보기는 묶음이라 그대로)
  const paged = usePagination(rows, TABLE_PAGE, `${role}|${query}|${squad}|${sortKey}|${dir}|${layout}`, `stu-shared:${activeSeason?.id ?? ''}:page`)

  const onSort = (k: SharedSortKey) => {
    if (k === sortKey) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(k)
      setDir('desc')
    }
  }

  const howToShare = window.api.cloud
    ? cloud?.user
      ? '조합 통계 화면에서 "이 시즌 통계 공유"를 켜면 내 기록도 보탤 수 있어요.'
      : '설정에서 Discord로 로그인한 뒤, 조합 통계 화면에서 "이 시즌 통계 공유"를 켜면 내 기록도 보탤 수 있어요.'
    : '웹 버전에서 Discord로 로그인하면 내 기록도 보탤 수 있어요.'
  const detail = layout === 'roles' ? null : (rows.find((r) => r.key === selected) ?? null)
  const roleSwitch = (
    <Segmented
      label="역할"
      value={role}
      options={[
        { value: 'attack', label: '공격', icon: <Swords size={14} aria-hidden /> },
        { value: 'defense', label: '방어', icon: <Shield size={14} aria-hidden /> },
      ]}
      onChange={(v) => {
        setRole(v)
        setSelected(null)
      }}
    />
  )

  return (
    <div className="page fill">
      <h1 className="visually-hidden">학생 리포트 · 공유 통계</h1>
      <div className="toolbar">
        {toggle}
        {data?.status === 'ready' && (
          <>
            <Segmented
              label="배치"
              value={layout}
              options={[
                { value: 'table', label: '표', icon: <Table2 size={14} aria-hidden /> },
                { value: 'tiers', label: '등장 구간', icon: <Layers3 size={14} aria-hidden /> },
                { value: 'roles', label: '공격·방어', icon: <Columns2 size={14} aria-hidden /> },
              ]}
              onChange={setLayout}
            />
            {/* 공격·방어 보기에서는 넓으면 두 역할이 나란히라 좁은 창에서만 보인다 */}
            {layout === 'roles' ? <div className="role-toggle">{roleSwitch}</div> : roleSwitch}
            <div className="field toolbar-search">
              <label htmlFor="shared-stu-search" className="visually-hidden">
                학생 찾기
              </label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input id="shared-stu-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" />
              </div>
            </div>
            <div className="field">
              <label htmlFor="shared-stu-squad">구분</label>
              <select id="shared-stu-squad" className="select" value={squad} onChange={(e) => setSquad(e.target.value as SquadFilter)}>
                <option value="all">전체</option>
                <option value="striker">STRIKER</option>
                <option value="special">SPECIAL</option>
              </select>
            </div>
            <ScopeBadge text="여러 사람 · 양쪽 편성" detail={SHARED_SCOPE} />
          </>
        )}
        {seasonId && (
          <div className="toolbar-actions">
            {data?.status === 'ready' && (
              <span className="status-note">
                {data.stats.ownerOnly && <>운영자 기록만 · </>}
                {data.stats.people !== null && !data.stats.ownerOnly && (
                  <>
                    <span className="num">{data.stats.people}</span>명 공유 ·{' '}
                  </>
                )}
                {data.builtAt ? `${shortDateTime(data.builtAt)} 집계` : '집계 전'}
                {data.frozen && ' · 고정'}
              </span>
            )}
            {data?.status === 'ready' && (
              <InfoTip label="공유 통계 기준">
                서로 다른 {data.rules.minPeople}명 이상이 기록한 학생을 보여요. 그보다 적은 학생은 운영자 기록만으로 보여 주고 &quot;운영자 기록&quot;으로 표시해요.
                {data.frozen && ' 시즌이 끝나 통계를 고정했어요.'}
              </InfoTip>
            )}
            {data?.status === 'ready' && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!(layout === 'roles' ? all : rows).length}
                aria-label="CSV로 내보내기"
                onClick={() => exportSharedStudents(layout === 'roles' ? all : rows, studentsByKey, activeSeason?.name ?? '시즌', data.builtAt)}
              >
                <FileSpreadsheet size={14} aria-hidden />
                <span>
                  CSV<span className="label-long">로 내보내기</span>
                </span>
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-icon" aria-label="공유 통계 새로고침" title="공유 통계 새로고침" disabled={loading} onClick={() => void reload()}>
              {loading ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
            </button>
          </div>
        )}
      </div>

      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}

      {!seasonId ? (
        <EmptyState icon={<Globe size={40} />} title="공식 시즌을 골라 주세요">
          공유 통계는 공식 시즌마다 모아요. 위의 시즌 탭에서 공식 시즌을 고르세요.
        </EmptyState>
      ) : !data ? (
        loading ? (
          <Spinner label="공유 통계를 받는 중" />
        ) : null
      ) : data.status === 'none' ? (
        <DutyEmptyState icon={<Globe size={40} />} title="아직 이 시즌 기록을 공유한 사람이 없어요">
          {howToShare}
        </DutyEmptyState>
      ) : data.status === 'pending' ? (
        <EmptyState icon={<Globe size={40} />} title={data.recomputing ? '통계를 다시 계산하고 있어요' : '첫 집계를 기다리고 있어요'}>
          {data.recomputing ? '공유 설정이나 기록이 바뀌어 다시 계산하는 동안 결과를 가려 두었어요.' : '공유한 기록을 모아 계산하고 있어요.'} 잠시 뒤에 새로고침해 주세요.
        </EmptyState>
      ) : !(layout === 'roles' ? all : rows).length ? (
        <DutyEmptyState icon={<Users size={40} />} title="보여 줄 학생이 없어요">
          {query || squad !== 'all' ? '조건에 맞는 학생이 없어요.' : `아직 ${data.rules.minPeople}명 이상이 함께 기록한 학생이 없어요.`}
        </DutyEmptyState>
      ) : layout === 'roles' ? (
        <div className="role-board" data-role={role}>
          {(['attack', 'defense'] as const).map((r) => (
            <section key={r} className="role-col" data-col={r} aria-label={`${ROLE_LABEL[r]} 학생 순위`}>
              <div className="card rank-list">
                <div className="md-list-head">
                  <span className="strong">
                    <span className={`badge badge-${r}`}>
                      {r === 'attack' ? <Swords size={12} aria-hidden /> : <Shield size={12} aria-hidden />}
                      {ROLE_LABEL[r]}
                    </span>{' '}
                    학생 <span className="num th-count">{rowsOf(r).length}</span>
                  </span>
                  <span className="caption">등장률 · 승률</span>
                </div>
                <ol className="rank-rows">
                  {rowsOf(r).map((s, i) => (
                    <li key={s.key} className="rank-row">
                      <span className="rank-no num">{i + 1}</span>
                      <StudentChip studentKey={s.key} size={40} />
                      <span className="usage-cell">
                        <span className="usage-bar" aria-hidden>
                          <span style={{ width: `${(s.usage ?? 0) * 100}%` }} />
                        </span>
                        <span className="num strong">{s.usage === null ? '–' : pct(s.usage)}</span>
                      </span>
                      <span className="rank-rate">
                        <span className="num">{pct(s.rate)}</span>
                        <span className="caption num"> · {weighted(s.games)}판</span>
                      </span>
                    </li>
                  ))}
                </ol>
                {!rowsOf(r).length && <p className="caption md-empty">조건에 맞는 학생이 없어요.</p>}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className={`split ${detail ? 'with-detail' : ''}`}>
          {layout === 'tiers' ? (
            <div className="tier-board">
              {TIERS.map((t, ti) => {
                const max = ti === 0 ? Infinity : TIERS[ti - 1].min
                const list = rows.filter((s) => (s.usage ?? 0) >= t.min && (s.usage ?? 0) < max)
                if (!list.length) return null
                return (
                  <section key={t.title} className="card tier-row" aria-label={t.title}>
                    <div className="tier-head">
                      <strong>{t.title}</strong>
                      <span className="caption">{t.desc}</span>
                      <span className="caption">
                        학생 <span className="num">{list.length}</span>
                      </span>
                    </div>
                    <ul className="tier-grid">
                      {list.map((s) => (
                        <li key={s.key}>
                          <button type="button" className="tier-card" aria-pressed={s.key === selected} onClick={() => pick(s.key === selected ? null : s.key)}>
                            <StudentChip studentKey={s.key} size={56} showName={false} />
                            <span className="tier-card-text">
                              <strong>{studentsByKey.get(s.key)?.name ?? `#${s.key}`}</strong>
                              <span className="caption num">
                                등장 <b>{s.usage === null ? '–' : pct(s.usage)}</b> · 승률 <b>{pct(s.rate)}</b>
                              </span>
                              <span className="caption num">
                                {weighted(s.games)}판 · {s.ownerOnly ? '운영자 기록' : `기록자 ${s.people}명`}
                              </span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
            </div>
          ) : (
            <div className="paged-list">
              <div className="table-wrap">
                <table className="data" id="stu-shared-table">
                  <thead>
                    <tr>
                      <th>
                        학생 <span className="num th-count">{rows.length}</span>
                      </th>
                      <SortHeader
                        label="등장률"
                        sortKey="usage"
                        current={sortKey}
                        dir={dir}
                        onSort={onSort}
                        right
                        hint={`${ROLE_LABEL[role]} 편성 중 이 학생이 들어간 비율`}
                      />
                      <SortHeader label="승률" sortKey="rate" current={sortKey} dir={dir} onSort={onSort} />
                      <SortHeader label="판수" sortKey="games" current={sortKey} dir={dir} onSort={onSort} right />
                      <th className="right">주 위치</th>
                      <SortHeader label="기록한 사람" sortKey="people" current={sortKey} dir={dir} onSort={onSort} right />
                    </tr>
                  </thead>
                  <tbody>
                    {paged.rows.map((s) => (
                      <tr
                        key={s.key}
                        className={`clickable ${s.key === selected ? 'selected' : ''}`}
                        onClick={() => pick(s.key === selected ? null : s.key)}
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            pick(s.key === selected ? null : s.key)
                          }
                        }}
                        aria-selected={s.key === selected}
                      >
                        <td>
                          <StudentChip studentKey={s.key} size={32} />
                        </td>
                        <td className="right num">{s.usage === null ? '–' : pct(s.usage)}</td>
                        <td>
                          <div className="winrate">
                            <div className="winrate-top">
                              <span className="num winrate-value">{pct(s.rate)}</span>
                            </div>
                            <div className="winrate-bar" aria-hidden>
                              <div style={{ width: `${s.rate * 100}%` }} />
                            </div>
                          </div>
                        </td>
                        <td className="right num">{weighted(s.games)}</td>
                        <td className="right nowrap">{slotLabel(mainSlot(s.slots))}</td>
                        <td className="right num">{s.ownerOnly ? <OwnerOnlyBadge /> : s.people}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager {...paged} label="학생" targetId="stu-shared-table" />
            </div>
          )}
          {detail && (
            <SharedDetail
              seasonId={data.seasonId}
              stat={detail}
              other={data.stats.students.find((x) => x.key === detail.key && x.role !== role) ?? null}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** 공유 통계로 본 학생 한 명: 역할별 승률, 배치 순서 분포, 프로필 (휴대폰 공유 통계의 학생 시트도 쓴다) */
export function SharedDetail({
  seasonId,
  stat,
  other,
}: {
  seasonId: string
  stat: { key: string; role: Role; games: number; rate: number; people: number; slots: number[]; usage: number | null; ownerOnly: boolean }
  other: { role: Role; games: number; rate: number } | null
}) {
  const { studentsByKey } = useApp()
  const student = studentsByKey.get(stat.key)
  const total = stat.slots.reduce((n, v) => n + v, 0)
  return (
    <aside className="card detail" aria-label="학생 상세 (공유 통계)">
      <div className="detail-head">
        <StudentChip studentKey={stat.key} size={48} />
        <ProfileButton studentKey={stat.key} />
      </div>
      {student && <ProfileSummary student={student} />}
      <dl className="kv">
        <dt>{ROLE_LABEL[stat.role]}</dt>
        <dd className="num">
          승률 {pct(stat.rate)} · {weighted(stat.games)}판{stat.usage !== null && <> · 등장률 {pct(stat.usage)}</>}
        </dd>
        {other && (
          <>
            <dt>{ROLE_LABEL[other.role]}</dt>
            <dd className="num">
              승률 {pct(other.rate)} · {weighted(other.games)}판
            </dd>
          </>
        )}
        <dt>기록한 사람</dt>
        <dd className="num">
          {stat.ownerOnly ? (
            <OwnerOnlyBadge />
          ) : (
            <ContributorsButton
              seasonId={seasonId}
              role={stat.role}
              student={stat.key}
              people={stat.people}
              suffix="명"
              label={`${ROLE_LABEL[stat.role]} · ${student?.name ?? `#${stat.key}`}`}
            />
          )}
        </dd>
      </dl>
      <h3>배치 순서</h3>
      <ul className="slot-bars">
        {stat.slots.map((v, i) =>
          v > 0 ? (
            <li key={i}>
              <span className={`slot-name ${i < STRIKER_COUNT ? 'striker' : 'special'}`}>{slotLabel(i)}</span>
              <span className="slot-bar" aria-hidden>
                <span style={{ width: `${(v / total) * 100}%` }} />
              </span>
              <span className="num slot-value">{Math.round((v / total) * 100)}%</span>
            </li>
          ) : null,
        )}
      </ul>
      <p className="caption">한 사람이 같은 학생을 많이 기록해도 정해 둔 판수까지만 반영한 값이에요.</p>
    </aside>
  )
}
