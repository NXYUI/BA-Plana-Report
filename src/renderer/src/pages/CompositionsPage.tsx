// 조합 통계: 스트라이커 4명은 순서까지, 스페셜 2명은 순서 없이 같은 조합으로 묶는다.
// 보기는 둘: 표(세 승률을 한 줄에서 비교)와 카드(편성을 크게 보고 알아보기). 고른 보기는 이 기기에 기억한다.
// 휴대폰(사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/02 A): 순위 목록 하나. 위의 공격·방어·전체 스위치가 역할 거르기와
// 크게 볼 승률을 함께 정하고, 나머지 조건은 칩 한 줄 → 필터·정렬 시트. 줄을 누르면 그 자리에서 세 승률·기대 설명·근거 전투.

import { Fragment, useId, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, FileSpreadsheet, Layers, LayoutGrid, Search, Shield, SlidersHorizontal, Swords, Table2, X } from 'lucide-react'
import { EXPECT_SOLID, SIDE_LABEL, SIDE_RATE_HINT, compositionKey, compositionStats, expectedGap, expectedLevel, sidesOf, winRate, type CompositionStats, type ExpectedWL, type SideFilter, type WinLoss } from '../../../shared/stats'
import { normalizeName } from '../../../shared/fuzzy'
import { useApp } from '../lib/store'
import { pct, shortDateTime } from '../lib/format'
import { useViewMode } from '../lib/viewMode'
import { Dialog, ExpectedLegend, ExpectedRate, InfoTip, NumberStepper, Pager, Segmented, SortHeader, TeamNames, TeamStrip, WinRateCell, type SortDir } from '../components/ui'
import { usePageState } from '../lib/pageState'
import { CARD_PAGE, PHONE_PAGE, TABLE_PAGE, usePagination } from '../lib/pagination'
import { usePhone } from '../lib/phone'
import { StatsShareSwitch, canShare } from '../components/StatsShare'
import { exportMyCompositions } from '../lib/exportTables'
import { EvidenceButton } from '../components/Evidence'
import type { BattleRecord } from '../../../shared/types'
import { DutyEmptyState } from '../components/Duty'

/** 고른 편에 이 조합이 나온 전투 (조합 통계가 센 전투). 함수는 (편, 조합)마다 하나로 (근거 목록 메모이즈가 매번 다시 돌지 않게) */
const compositionMatchers = new Map<string, (b: BattleRecord) => boolean>()
const hasComposition = (key: string, sides: SideFilter) => {
  let f = compositionMatchers.get(`${sides}:${key}`)
  if (!f) {
    f = (b: BattleRecord) => sidesOf(b, sides).some((s) => compositionKey(s) === key)
    compositionMatchers.set(`${sides}:${key}`, f)
  }
  return f
}
const SIDE_FILE: Record<SideFilter, string> = { both: '', mine: '-내편', theirs: '-상대편' }


type SortKey = 'attackRate' | 'attackGames' | 'defenseRate' | 'defenseGames' | 'totalRate' | 'totalGames' | 'lastSeen' | 'attackGap' | 'defenseGap' | 'totalGap'
type RoleFilter = 'all' | 'attack' | 'defense'
const VIEWS = ['table', 'cards'] as const
/** 도구 막대의 정렬 (모두 큰 값부터). 카드 보기에는 머리글이 없고, 기대 대비는 표 머리글에도 없어 여기서 고른다 */
const SORTS: Array<{ value: SortKey; label: string }> = [
  { value: 'totalGames', label: '판수 많은 순' },
  { value: 'totalRate', label: '전체 승률 순' },
  { value: 'attackRate', label: '공격 승률 순' },
  { value: 'defenseRate', label: '방어 승률 순' },
  { value: 'totalGap', label: '전체 기대 대비 순' },
  { value: 'attackGap', label: '공격 기대 대비 순' },
  { value: 'defenseGap', label: '방어 기대 대비 순' },
  { value: 'lastSeen', label: '최근 순' },
]

/** 휴대폰 정렬: 네 가지 × 위의 역할 스위치 (PC의 정렬 키로 바꿔 같은 상태를 쓴다) */
type SortKind = 'games' | 'rate' | 'gap' | 'recent'
const KIND_LABEL: Record<SortKind, string> = { games: '판수 많은 순', rate: '승률 높은 순', gap: '기대 대비 큰 순', recent: '최근 순' }
const KIND_SHORT: Record<SortKind, string> = { games: '판수', rate: '승률', gap: '기대 대비', recent: '최근' }
const sortKind = (k: SortKey): SortKind => (k === 'lastSeen' ? 'recent' : k.endsWith('Gap') ? 'gap' : k.endsWith('Rate') ? 'rate' : 'games')
const roleKey = (role: RoleFilter) => (role === 'all' ? 'total' : role)
const sortKeyFor = (kind: SortKind, role: RoleFilter): SortKey =>
  kind === 'recent' ? 'lastSeen' : (`${roleKey(role)}${kind === 'games' ? 'Games' : kind === 'rate' ? 'Rate' : 'Gap'}` as SortKey)
const ROLE_RATE: Record<RoleFilter, string> = { attack: '공격 승률', defense: '방어 승률', all: '전체 승률' }
/** 목록 머리의 한 줄 설명 (누구 입장의 승률인지) */
const SIDE_CAP: Record<SideFilter, string> = { both: '그 편성이 든 편이 이긴 비율', mine: '내가 썼을 때 내가 이긴 비율', theirs: '상대가 썼을 때 상대가 이긴 비율' }

/** 기대 대비 정렬값: 근거가 충분한 조합이 먼저, 근거가 적은 조합, 셀 수 없는 조합 순. 같은 단계 안에서는 판당 차이 */
const gapSort = (e: ExpectedWL, minGames: number): number => {
  const level = expectedLevel(e, minGames)
  return level === 'none' ? -10 : (expectedGap(e) ?? 0) - (level === 'weak' ? 4 : 0)
}

const sortValue = (c: CompositionStats, k: SortKey, minGames: number): number | string => {
  switch (k) {
    case 'attackRate':
      return winRate(c.attack) ?? -1
    case 'attackGames':
      return c.attack.games
    case 'defenseRate':
      return winRate(c.defense) ?? -1
    case 'defenseGames':
      return c.defense.games
    case 'totalRate':
      return winRate(c.total) ?? -1
    case 'totalGames':
      return c.total.games
    case 'lastSeen':
      return c.lastSeen
    case 'attackGap':
      return gapSort(c.expected.attack, minGames)
    case 'defenseGap':
      return gapSort(c.expected.defense, minGames)
    case 'totalGap':
      return gapSort(c.expected.total, minGames)
  }
}

export function CompositionsPage() {
  const { seasonBattles, settings, saveSettings, studentsByKey, activeSeason, cloud } = useApp()
  // 화면을 오가도 기억한다 (펼친 조합·쪽은 시즌마다, lib/pageState.ts)
  const [sortKey, setSortKey] = usePageState<SortKey>('comp:sort', 'totalGames')
  const [dir, setDir] = usePageState<SortDir>('comp:dir', 'desc')
  const [query, setQuery] = usePageState('comp:query', '')
  const [role, setRole] = usePageState<RoleFilter>('comp:role', 'all')
  const [sides, setSides] = usePageState<SideFilter>('comp:sides', 'both')
  const [hideLow, setHideLow] = usePageState('comp:hide-low', false)
  const [expanded, setExpanded] = usePageState<string | null>(`comp:${activeSeason?.id ?? ''}:expanded`, null)
  const [view, setView] = useViewMode('compositions', VIEWS)
  const phone = usePhone()
  const [filterOpen, setFilterOpen] = useState(false)

  const stats = useMemo(() => compositionStats(seasonBattles, sides), [seasonBattles, sides])

  /** 역할 말고 다른 조건(학생 찾기·표본 숨기기)까지 거른 조합 (휴대폰 역할 스위치의 칸 숫자도 여기서) */
  const matched = useMemo(() => {
    const q = normalizeName(query.trim())
    const containsStudent = (c: CompositionStats) =>
      !q ||
      [...c.strikers, ...c.specials].some((k) => {
        const s = studentsByKey.get(k)
        return s && [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))
      })
    return stats.filter(containsStudent).filter((c) => !hideLow || c.total.games >= settings.minGames)
  }, [stats, query, hideLow, settings.minGames, studentsByKey])
  const roleCounts = useMemo(
    () => ({ all: matched.length, attack: matched.filter((c) => c.attack.games > 0).length, defense: matched.filter((c) => c.defense.games > 0).length }),
    [matched],
  )

  const rows = useMemo(() => {
    return matched
      .filter((c) => (role === 'all' ? true : c[role].games > 0))
      .sort((a, b) => {
        const x = sortValue(a, sortKey, settings.minGames)
        const y = sortValue(b, sortKey, settings.minGames)
        const cmp = x < y ? -1 : x > y ? 1 : b.total.games - a.total.games
        // 같은 값이면 조합 키로 (쪽을 넘겨도 순서가 흔들리지 않게)
        return (dir === 'asc' ? cmp : -cmp) || a.key.localeCompare(b.key)
      })
  }, [matched, role, settings.minGames, sortKey, dir])
  // 나눠 보기: 조건·정렬·보기가 바뀌면 1쪽 (조합을 고치거나 지울 때는 그대로). 휴대폰은 한 쪽을 짧게
  const paged = usePagination(
    rows,
    phone ? PHONE_PAGE : view === 'cards' ? CARD_PAGE : TABLE_PAGE,
    `${query}|${role}|${sides}|${hideLow}|${settings.minGames}|${sortKey}|${dir}|${phone ? 'phone' : view}`,
    `comp:${activeSeason?.id ?? ''}:page`,
  )

  const rateHint = (
    <>
      <p>{SIDE_RATE_HINT[sides]}.</p>
      <p>
        <strong>기대</strong>: 승률 아래 줄
      </p>
      <ExpectedLegend />
    </>
  )

  const onSort = (k: SortKey) => {
    if (k === sortKey) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(k)
      setDir('desc')
    }
  }

  if (!seasonBattles.length) {
    return (
      <DutyEmptyState icon={<Layers size={40} />} title={`${activeSeason?.name ?? '이 시즌'}에 기록이 없어요`}>
        가져오기 화면에서 전투 리포트 스크린샷을 저장하면 조합별 승률이 여기에 모여요.
      </DutyEmptyState>
    )
  }

  const exportCsv = () => exportMyCompositions(rows, studentsByKey, `${activeSeason?.name ?? '시즌'}${SIDE_FILE[sides]}`)

  // ── 휴대폰 (시안 02 A) ──
  if (phone) {
    const kind = sortKind(sortKey)
    const pickRole = (next: RoleFilter) => {
      setRole(next)
      setSortKey(sortKeyFor(kind, next))
      setDir('desc')
    }
    const pickKind = (next: SortKind) => {
      setSortKey(sortKeyFor(next, role))
      setDir('desc')
    }
    const changed = sides !== 'both' || hideLow || query.trim() !== ''
    const reset = () => {
      setSides('both')
      setHideLow(false)
      setQuery('')
      pickKind('games')
    }
    const first = paged.page * paged.size
    return (
      <div className="page">
        <h1 className="visually-hidden">조합 통계</h1>
        <div className="pscreen">
          <div className="pmetric">
            <Segmented
              label="역할 (크게 볼 승률)"
              value={role}
              options={[
                { value: 'attack', label: '공격', icon: <Swords size={14} aria-hidden />, count: roleCounts.attack },
                { value: 'defense', label: '방어', icon: <Shield size={14} aria-hidden />, count: roleCounts.defense },
                { value: 'all', label: '전체', count: roleCounts.all },
              ]}
              onChange={pickRole}
            />
          </div>
          <div className="chips-row" role="group" aria-label="조건 (누르면 필터·정렬)">
            <button type="button" className={`chip-btn ${changed ? 'active' : ''}`} onClick={() => setFilterOpen(true)}>
              <SlidersHorizontal size={14} aria-hidden />
              필터
            </button>
            <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
              편 <strong>{SIDE_LABEL[sides]}</strong>
              <ChevronDown size={14} aria-hidden />
            </button>
            <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
              최소 <strong className="num">{settings.minGames}판</strong>
              <ChevronDown size={14} aria-hidden />
            </button>
            <button type="button" className="chip-btn" onClick={() => setFilterOpen(true)}>
              정렬 <strong>{KIND_SHORT[kind]}</strong>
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
                학생으로 찾기
              </button>
            )}
          </div>
          <p className="pcomp-cap caption">
            <span>
              <strong>{ROLE_RATE[role]}</strong> · {SIDE_CAP[sides]}
            </span>
            <span>전체 판수</span>
          </p>
          {rows.length ? (
            <ol className="card prows pcomps" id="comp-phone" aria-label={`조합 ${rows.length}개, ${KIND_LABEL[kind]}`}>
              {paged.rows.map((c, i) => (
                <li key={c.key}>
                  <PhoneCompRow
                    c={c}
                    rank={first + i + 1}
                    role={role}
                    sides={sides}
                    minGames={settings.minGames}
                    open={expanded === c.key}
                    onToggle={() => setExpanded(expanded === c.key ? null : c.key)}
                  />
                </li>
              ))}
            </ol>
          ) : (
            <p className="caption">조건에 맞는 조합이 없어요.</p>
          )}
          <Pager {...paged} label="조합" targetId="comp-phone" />
        </div>

        <Dialog
          open={filterOpen}
          title="필터·정렬"
          onClose={() => setFilterOpen(false)}
          headerAction={
            <button type="button" className="btn btn-ghost btn-sm psheet-reset" onClick={reset} disabled={!changed && kind === 'games'}>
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
                조합 <span className="num">{rows.length}</span>개 보기
              </button>
            </>
          }
        >
          <div className="pfilter-form">
            <div className="input-with-icon">
              <Search size={16} aria-hidden />
              <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생으로 찾기 · 이름 또는 별칭" aria-label="학생으로 찾기" />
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
            <div className="pfilter-line">
              <span className="pfilter-line-text">
                <label className="pfilter-label" htmlFor="comp-min-phone">
                  최소 판수
                </label>
                <span className="caption">이보다 적으면 "적음" 표시 · 모든 화면 공통</span>
              </span>
              <NumberStepper id="comp-min-phone" label="최소 판수" value={settings.minGames} min={1} max={99} onChange={(minGames) => void saveSettings({ ...settings, minGames })} />
            </div>
            <label className="pfilter-line">
              <span className="pfilter-line-text">
                <span className="pfilter-label">표본 적은 조합 숨기기</span>
                <span className="caption">전체 판수가 최소 판수보다 적은 조합</span>
              </span>
              <input type="checkbox" className="pswitch" role="switch" checked={hideLow} onChange={(e) => setHideLow(e.target.checked)} />
            </label>
            <div className="pfilter-field">
              <span className="pfilter-label">
                정렬 <span className="caption">위에서 고른 {ROLE_RATE[role].replace(' 승률', '')} 기준 · 큰 값부터</span>
              </span>
              <div className="pchoices grid" role="radiogroup" aria-label="정렬">
                {(Object.keys(KIND_LABEL) as SortKind[]).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={kind === k} className={`pchoice ${kind === k ? 'active' : ''}`} onClick={() => pickKind(k)}>
                    {kind === k && <Check size={14} aria-hidden />}
                    {KIND_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </Dialog>
      </div>
    )
  }

  return (
    <div className="page fill">
      {/* 화면 이름은 왼쪽 메뉴가 알려 주므로 제목은 화면 낭독기에만 (도구 막대 한 줄로 높이를 아낀다) */}
      <h1 className="visually-hidden">조합 통계</h1>
      <div className="toolbar">
        <Segmented
          label="보기"
          value={view}
          options={[
            { value: 'table', label: '표', icon: <Table2 size={14} aria-hidden /> },
            { value: 'cards', label: '카드', icon: <LayoutGrid size={14} aria-hidden /> },
          ]}
          onChange={setView}
        />
        <div className="field toolbar-search">
          <label htmlFor="comp-search" className="visually-hidden">
            학생으로 찾기
          </label>
          <div className="input-with-icon">
            <Search size={16} aria-hidden />
            <input id="comp-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생으로 찾기 · 이름 또는 별칭" />
          </div>
        </div>
        <div className="field">
          <label htmlFor="comp-role">역할</label>
          <select id="comp-role" className="select" value={role} onChange={(e) => setRole(e.target.value as RoleFilter)}>
            <option value="all">전체</option>
            <option value="attack">공격으로 쓴 조합</option>
            <option value="defense">방어로 쓴 조합</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="comp-sides">편</label>
          <select id="comp-sides" className="select" value={sides} onChange={(e) => setSides(e.target.value as SideFilter)}>
            {(Object.keys(SIDE_LABEL) as SideFilter[]).map((s) => (
              <option key={s} value={s}>
                {SIDE_LABEL[s]}
              </option>
            ))}
          </select>
          <InfoTip label="편">한 전투에는 내 편과 상대 편이 있어요. 양쪽(둘 다)·내 편·상대 편 중 어느 편 편성을 셀지 골라요.</InfoTip>
        </div>
        <div className="field">
          <label htmlFor="comp-min">최소 판수</label>
          <NumberStepper id="comp-min" label="최소 판수" value={settings.minGames} min={1} max={99} onChange={(minGames) => void saveSettings({ ...settings, minGames })} />
        </div>
        <label className="check">
          <input type="checkbox" checked={hideLow} onChange={(e) => setHideLow(e.target.checked)} />
          표본이 적은 조합 숨기기
        </label>
        <div className="field">
          <label htmlFor="comp-sort">정렬</label>
          <select
            id="comp-sort"
            className="select"
            value={sortKey}
            onChange={(e) => {
              setSortKey(e.target.value as SortKey)
              setDir('desc')
            }}
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div className="toolbar-actions">
          {view === 'cards' && (
            <>
              <span className="status-note">조합 {rows.length}</span>
              <InfoTip label="승률과 기대">{rateHint}</InfoTip>
            </>
          )}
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
            {canShare(!!cloud?.user, cloud?.status, activeSeason) && <StatsShareSwitch season={activeSeason} />}
        </div>
      </div>

      {view === 'cards' ? (
        <>
          <CompositionCards rows={paged.rows} minGames={settings.minGames} sides={sides} />
          <Pager {...paged} label="조합" targetId="comp-cards" />
        </>
      ) : (
        <div className="table-wrap">
          <table className="data" id="comp-table">
            <thead>
              <tr>
                <th>
                  조합 <span className="num th-count">{rows.length}</span> <span className="caption">STRIKER 1→4 · SPECIAL</span>
                  <InfoTip label="조합">
                    한 전투마다 공격 조합 1건과 방어 조합 1건이 기록돼요. STRIKER 4명은 배치 순서까지, SPECIAL 2명은 순서 없이 같은 조합으로 묶어요.
                  </InfoTip>
                </th>
                <SortHeader label="공격 승률" sortKey="attackRate" current={sortKey} dir={dir} onSort={onSort} hint={rateHint} />
                <SortHeader label="방어 승률" sortKey="defenseRate" current={sortKey} dir={dir} onSort={onSort} hint={rateHint} />
                <SortHeader label="전체 승률" sortKey="totalRate" current={sortKey} dir={dir} onSort={onSort} hint={rateHint} />
                <SortHeader label="판수" sortKey="totalGames" current={sortKey} dir={dir} onSort={onSort} right />
                <SortHeader label="최근" sortKey="lastSeen" current={sortKey} dir={dir} onSort={onSort} right />
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((c) => {
                const low = c.total.games < settings.minGames
                const open = expanded === c.key
                return (
                  <Fragment key={c.key}>
                    <tr className={low ? 'dim' : ''}>
                      <td>
                        {/* 버튼 이름은 안의 조합 이름(화면 낭독기용 글자)으로 정해지고, 펼침 상태는 aria-expanded가 알린다 */}
                        <button
                          type="button"
                          className="comp-toggle"
                          aria-expanded={open}
                          onClick={() => setExpanded(open ? null : c.key)}
                        >
                          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                          <TeamStrip strikers={c.strikers} specials={c.specials} size={32} />
                        </button>
                        {low && <span className="badge badge-neutral low-badge">표본 부족</span>}
                      </td>
                      <td className="rate-cell">
                        <WinRateCell wins={c.attack.wins} games={c.attack.games} minGames={settings.minGames} />
                        <ExpectedRate e={c.expected.attack} games={c.attack.games} minGames={settings.minGames} />
                      </td>
                      <td className="rate-cell">
                        <WinRateCell wins={c.defense.wins} games={c.defense.games} minGames={settings.minGames} />
                        <ExpectedRate e={c.expected.defense} games={c.defense.games} minGames={settings.minGames} />
                      </td>
                      <td className="rate-cell">
                        <WinRateCell wins={c.total.wins} games={c.total.games} minGames={settings.minGames} />
                        <ExpectedRate e={c.expected.total} games={c.total.games} minGames={settings.minGames} />
                      </td>
                      <td className="right num">{c.total.games}</td>
                      <td className="right num caption">{shortDateTime(c.lastSeen)}</td>
                    </tr>
                    {open && (
                      <tr className="detail-row">
                        <td colSpan={6}>
                          <div className="detail-row-body">
                            <TeamNames strikers={c.strikers} specials={c.specials} />
                            <EvidenceButton title="이 조합" match={hasComposition(c.key, sides)} />
                          </div>
                          <ExpectedNote c={c} minGames={settings.minGames} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          {!rows.length && <p className="table-empty muted">조건에 맞는 조합이 없어요.</p>}
        </div>
      )}
      {view !== 'cards' && <Pager {...paged} label="조합" targetId="comp-table" />}
    </div>
  )
}

/** 휴대폰 조합 줄: 1행 순위·편성, 2행 고른 역할의 큰 승률·승/판·기대·전체 판수. 줄 어디를 눌러도 그 자리에서 펼친다
 * (버튼은 편성만 감싸 이름을 짧게, 덮개(::after)가 줄 전체를 누를 자리로) */
function PhoneCompRow({
  c,
  rank,
  role,
  sides,
  minGames,
  open,
  onToggle,
}: {
  c: CompositionStats
  rank: number
  role: RoleFilter
  sides: SideFilter
  minGames: number
  open: boolean
  onToggle: () => void
}) {
  const { studentsByKey } = useApp()
  const detailId = useId()
  const name = (k: string | null) => (k && k !== '-' ? (studentsByKey.get(k)?.name ?? '알 수 없음') : '빈칸')
  const r = roleKey(role)
  const wl = c[r]
  const few = wl.games > 0 && wl.games < minGames
  return (
    <div className={`pcomp ${open ? 'open' : ''} ${c.total.games < minGames ? 'dim' : ''}`}>
      <div className="pcomp-head">
        <span className="pcomp-rank num" aria-hidden>
          {rank}
        </span>
        <button type="button" className="pcomp-toggle" aria-expanded={open} aria-controls={open ? detailId : undefined} onClick={onToggle}>
          <span className="visually-hidden">{rank}위 </span>
          <span className="fluid-team">
            <TeamStrip strikers={c.strikers} specials={c.specials} size={40} />
          </span>
        </button>
        <ChevronDown size={18} aria-hidden className={`pcomp-chev ${open ? 'open' : ''}`} />
        <div className="pcomp-nums">
          <span className="pcomp-rate num">{pct(winRate(wl))}</span>
          <span className="pcomp-ev num">
            {wl.wins}/{wl.games}
          </span>
          {few && <span className="badge badge-warning">적음</span>}
          <ExpectedRate e={c.expected[r]} games={wl.games} minGames={minGames} />
          <span className="pcomp-games num">{c.total.games}판</span>
        </div>
      </div>
      {open && (
        <div className="pcomp-detail" id={detailId}>
          <p className="pcomp-names caption">
            <span className="visually-hidden">STRIKER </span>
            {c.strikers.map(name).join(' · ')}
            <span className="pcomp-names-rule" aria-hidden>
              |
            </span>
            <span className="visually-hidden">SPECIAL </span>
            {c.specials.map(name).join(' · ')}
          </p>
          <dl className="pcomp-roles">
            <RoleCell role="attack" wl={c.attack} e={c.expected.attack} minGames={minGames} />
            <RoleCell role="defense" wl={c.defense} e={c.expected.defense} minGames={minGames} />
            <RoleCell role="total" wl={c.total} e={c.expected.total} minGames={minGames} />
          </dl>
          <ExpectedSentence wl={wl} e={c.expected[r]} minGames={minGames} />
          <EvidenceButton title="이 조합" match={hasComposition(c.key, sides)} count={c.total.games} block />
        </div>
      )}
    </div>
  )
}

/** 펼친 줄의 역할 한 칸: 배지 · 승률 · 승/판 · 기대 (근거가 적으면 "적음") */
function RoleCell({ role, wl, e, minGames }: { role: 'attack' | 'defense' | 'total'; wl: WinLoss; e: ExpectedWL; minGames: number }) {
  const level = expectedLevel(e, minGames)
  const gap = e.games ? Math.round(((e.wins - e.expected) / e.games) * 100) : 0
  const gapText = `${gap > 0 ? '+' : gap < 0 ? '−' : '±'}${Math.abs(gap)}%p`
  return (
    <div>
      <dt>
        {role === 'attack' ? (
          <span className="badge badge-attack">
            <Swords size={12} aria-hidden />
            공격
          </span>
        ) : role === 'defense' ? (
          <span className="badge badge-defense">
            <Shield size={12} aria-hidden />
            방어
          </span>
        ) : (
          <span className="badge badge-neutral">전체</span>
        )}
      </dt>
      <dd className="pcomp-role-v num">{wl.games ? pct(winRate(wl)) : '–'}</dd>
      <dd className="pcomp-role-ev num">
        {wl.games ? `${wl.wins}/${wl.games}` : '0판'}
        {wl.games > 0 && wl.games < minGames && <span className="pcomp-few"> · 적음</span>}
      </dd>
      {wl.games > 0 && level !== 'none' && (
        <dd className="pcomp-role-exp num">
          기대 {Math.round((e.expected / e.games) * 100)}%
          <br />
          <span className={level === 'weak' ? 'weak' : gap > 0 ? 'up' : gap < 0 ? 'down' : ''}>{level === 'weak' ? `(${gapText})` : gapText}</span>
        </dd>
      )}
    </div>
  )
}

/** 펼친 줄의 기대 설명: 고른 역할의 숫자로 한 문단 (시안 02 A ④) */
function ExpectedSentence({ wl, e, minGames }: { wl: WinLoss; e: ExpectedWL; minGames: number }) {
  const level = expectedLevel(e, minGames)
  if (!wl.games) return null
  if (level === 'none')
    return (
      <p className="pcomp-explain">
        이 조합이 만난 상대를 이 시즌 다른 조합이 만난 기록이 없거나 편성에 빈 칸이 있어 기대 승률을 셀 수 없어요.{' '}
        <span className="caption">상대를 다른 판에서도 만나면 셀 수 있어요.</span>
      </p>
    )
  const expected = Math.round((e.expected / e.games) * 100)
  const gap = Math.round(((e.wins - e.expected) / e.games) * 100)
  return (
    <p className="pcomp-explain">
      기대 {expected}%는 이 조합이 만난 상대를 이 시즌 <strong>다른 조합들</strong>이 만났을 때 이긴 비율이에요. 실제로는 {pct(e.wins / e.games)}를 이겨 같은 상대를 만난 다른 조합들보다{' '}
      <strong>{gap === 0 ? '비슷하게 싸웠어요.' : `${Math.abs(gap)}%p ${gap > 0 ? '잘' : '못'} 싸웠어요.`}</strong>{' '}
      <span className="caption">
        이 조합의 판은 빼고, 판이 적은 상대는 평균 쪽으로 조금 당겨 셉니다.
        {e.games < wl.games && ` 기대를 셀 수 있었던 ${e.games}/${wl.games}판끼리 비교했어요.`}
        {level === 'weak' && ` 상대를 다른 판에서 만난 기록이 적어 참고만 하세요.`}
      </span>
    </p>
  )
}

/** 카드 보기: 편성을 카드 폭만큼 크게, 그 아래 공격·방어·전체 승률 (4열까지) */
function CompositionCards({ rows, minGames, sides }: { rows: CompositionStats[]; minGames: number; sides: SideFilter }) {
  if (!rows.length) return <p className="table-empty muted">조건에 맞는 조합이 없어요.</p>
  return (
    <ul className="card-gallery" aria-label="조합" id="comp-cards">
      {rows.map((c) => (
        <li key={c.key} className={`comp-card ${c.total.games < minGames ? 'dim' : ''}`}>
          <div className="fluid-team">
            <TeamStrip strikers={c.strikers} specials={c.specials} />
          </div>
          <dl className="comp-card-rates">
            <dt>
              <span className="badge badge-attack">
                <Swords size={12} aria-hidden />
                공격
              </span>
            </dt>
            <dd>
              <WinRateCell wins={c.attack.wins} games={c.attack.games} minGames={minGames} />
              <ExpectedRate e={c.expected.attack} games={c.attack.games} minGames={minGames} />
            </dd>
            <dt>
              <span className="badge badge-defense">
                <Shield size={12} aria-hidden />
                방어
              </span>
            </dt>
            <dd>
              <WinRateCell wins={c.defense.wins} games={c.defense.games} minGames={minGames} />
              <ExpectedRate e={c.expected.defense} games={c.defense.games} minGames={minGames} />
            </dd>
            <dt>
              <span className="badge badge-neutral">전체</span>
            </dt>
            <dd>
              <WinRateCell wins={c.total.wins} games={c.total.games} minGames={minGames} />
              <ExpectedRate e={c.expected.total} games={c.total.games} minGames={minGames} />
            </dd>
          </dl>
          <div className="comp-card-foot">
            <span className="caption num">
              {c.total.games}판 · 최근 {shortDateTime(c.lastSeen)}
            </span>
            <EvidenceButton title="이 조합" match={hasComposition(c.key, sides)} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** 펼친 조합 아래: 기대 승률을 어떻게 셌는지, 셀 수 없었던 판과 근거가 적은지 */
function ExpectedNote({ c, minGames }: { c: CompositionStats; minGames: number }) {
  const roles = [
    ['attack', '공격'],
    ['defense', '방어'],
  ] as const
  const missing = roles.filter(([r]) => c[r].games > c.expected[r].games).map(([r, name]) => `${name} ${c[r].games}판 중 ${c[r].games - c.expected[r].games}판`)
  const weak = roles.filter(([r]) => expectedLevel(c.expected[r], minGames) === 'weak').map(([, name]) => name)
  return (
    <p className="caption expected-note">
      기대 승률은 이 조합이 만난 상대를 이 시즌 다른 조합들이 만났을 때 이긴 비율이에요. 이 조합 자신의 판은 빼고, 판이 적은 상대는 평균 쪽으로 조금 당겨 셉니다. 기대보다 높으면 같은 상대를 만난 다른 조합들보다 잘 싸운
      거예요.
      {missing.length > 0 && ` 상대를 다른 판에서 만난 적이 없거나 빈 칸이 있는 판(${missing.join(', ')})은 기대를 셀 수 없어 차이 계산에서 뺐어요.`}
      {weak.length > 0 &&
        ` ${weak.join('·')}${weak[weak.length - 1] === '방어' ? '는' : '은'} 상대를 다른 판에서 ${EXPECT_SOLID}번 이상 만난 판이 최소 판수(${minGames})보다 적어 차이를 괄호로 보여 주고, 기대 대비 정렬에서 뒤로 보내요.`}
    </p>
  )
}
