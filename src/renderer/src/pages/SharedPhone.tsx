// 공유 통계 휴대폰 화면 (사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/07 A·C). 보기 전환:
// - A 순위: 머리 카드(시즌·사람 수·집계 시각·기준·내 공유 스위치) → 공격/방어 토글 → 학생/조합 순위 (등장률 막대 + 승률)
// - C 메타 요약: 가장 많이 쓴 공덱·방덱 3개씩, 학생 순위 5명, 맨 아래 "내 기록도 보태기" 카드
// "이 시즌 통계 공유" 스위치는 휴대폰에서 조합 통계 대신 여기에 둔다. 받은 집계를 보여 주기만 한다 (SharedStatsPage와 같은 자료).
// 머리 카드: 제목 · 상태 · 보기 전환 · 새로고침 / 사람 수와 집계 시각 / 기준 칩 · "내 기록 공유 중" 칩(누르면 보태기 시트).
// 머리 카드가 화면 위로 지나가면 한 줄 머리(시즌 · 사람 · 전투 · 집계 시각)를 위에 붙여 둔다.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Eye, FileSpreadsheet, Globe, Info, LayoutList, Layers, Lock, RefreshCw, RotateCcw, Search, Shield, SlidersHorizontal, Sparkles, Swords, TriangleAlert, Users } from 'lucide-react'
import type { SharedStats } from '../../../preload/api'
import { parseCompositionKey } from '../../../shared/stats'
import { normalizeName } from '../../../shared/fuzzy'
import { useApp } from '../lib/store'
import { SHARED_SCOPE } from '../lib/sharedStats'
import { useViewMode } from '../lib/viewMode'
import { usePageState } from '../lib/pageState'
import { PHONE_PAGE, usePagination } from '../lib/pagination'
import { int, pct, shortDateTime, weighted } from '../lib/format'
import { exportSharedCompositions, exportSharedStudents } from '../lib/exportTables'
import { Dialog, EmptyState, InfoTip, OwnerOnlyBadge, Pager, ScopeBadge, Segmented, Spinner, StudentChip, TeamStrip } from '../components/ui'
import { ContributorsButton } from '../components/Contributors'
import { StatsShareSwitch, canShare } from '../components/StatsShare'
import { OfficialSeasonPicker } from '../components/SeasonTabs'
import { SharedDetail } from './StudentsPage'
import { DutyEmptyState } from '../components/Duty'

type Role = 'attack' | 'defense'
type Kind = 'students' | 'teams'
type SortKey = 'usage' | 'rate' | 'games' | 'people'
type Squad = 'all' | 'striker' | 'special'
const ROLE_LABEL: Record<Role, string> = { attack: '공격', defense: '방어' }
const SORT_LABEL: Record<SortKey, string> = { usage: '등장률 높은 순', rate: '승률 높은 순', games: '판수 많은 순', people: '기록한 사람 많은 순' }
const SORT_SHORT: Record<SortKey, string> = { usage: '등장률', rate: '승률', games: '판수', people: '사람' }
const SQUAD_LABEL: Record<Squad, string> = { all: '전체', striker: 'STRIKER', special: 'SPECIAL' }
const VIEWS = ['rank', 'meta'] as const

type StudentRow = SharedStats['stats']['students'][number] & { usage: number | null }
type TeamRow = SharedStats['stats']['compositions'][number] & { strikers: string[]; specials: string[]; usage: number | null }
type Lists = { students: StudentRow[]; teams: TeamRow[] }
/** 정렬 (모두 큰 값부터, 같으면 판수). 등장률이 없으면(분모 비공개) 0으로 */
const rankBy =
  (k: SortKey) =>
  <T extends { usage: number | null; rate: number; games: number; people: number }>(a: T, b: T) => {
    const v = (x: T) => (k === 'usage' ? (x.usage ?? 0) : x[k])
    return v(b) - v(a) || b.games - a.games
  }

const RoleIcon = ({ role }: { role: Role }) => (role === 'attack' ? <Swords size={12} aria-hidden /> : <Shield size={12} aria-hidden />)

export function SharedStatsPhone({
  seasonId,
  data,
  loading,
  error,
  reload,
}: {
  seasonId: string | null
  data: SharedStats | null
  loading: boolean
  error: string | null
  reload: () => void
}) {
  const { activeSeason, studentsByKey, cloud } = useApp()
  const [view, setView] = useViewMode('phone:shared', VIEWS)
  const [role, setRole] = usePageState<Role>('shared:role', 'attack')
  const [kind, setKind] = usePageState<Kind>('shared:phone-kind', 'students')
  const [query, setQuery] = usePageState('shared:query', '')
  const [squad, setSquad] = usePageState<Squad>('stu-shared:squad', 'all')
  const [sortKey, setSortKey] = usePageState<SortKey>('shared:phone-sort', 'usage')
  const [metaRole, setMetaRole] = usePageState<Role>('shared:meta-role', 'attack')
  const [filterOpen, setFilterOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [student, setStudent] = useState<string | null>(null)
  // 머리 카드가 화면 위로 지나갔는가 (한 줄 머리를 붙인다)
  const headRef = useRef<HTMLElement>(null)
  const [headHidden, setHeadHidden] = useState(false)
  const ready = data?.status === 'ready'
  useEffect(() => {
    const el = headRef.current
    if (!el) return setHeadHidden(false)
    const io = new IntersectionObserver(([e]) => setHeadHidden(!e.isIntersecting && e.boundingClientRect.top < 0), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [seasonId, ready])

  // 등장률 분모: 운영자 기록만으로 보여 주는 줄은 운영자 몫의 편성 수 (SharedStatsPage·StudentsPage와 같다)
  const lists = useMemo((): Lists | null => {
    if (!data || data.status !== 'ready') return null
    const teamsOf = (ownerOnly: boolean, r: Role) => (ownerOnly ? data.stats.ownerTeams : data.stats.teams)[r] ?? null
    const usage = (games: number, ownerOnly: boolean, r: Role) => {
      const n = teamsOf(ownerOnly, r)
      return n ? games / n : null
    }
    return {
      students: data.stats.students.map((s) => ({ ...s, usage: usage(s.games, s.ownerOnly, s.role) })),
      teams: data.stats.compositions.map((c) => ({ ...c, ...parseCompositionKey(c.team), usage: usage(c.games, c.ownerOnly, c.role) })),
    }
  }, [data])
  const nameHit = useMemo(() => {
    const q = normalizeName(query.trim())
    return (key: string) => {
      if (!q) return true
      const s = studentsByKey.get(key)
      return !!s && [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))
    }
  }, [query, studentsByKey])
  const studentRows = useMemo(() => {
    const by = rankBy(sortKey)
    return (lists?.students ?? [])
      .filter((s) => s.role === role && nameHit(s.key) && (squad === 'all' || studentsByKey.get(s.key)?.squad === squad))
      .sort((a, b) => by(a, b) || a.key.localeCompare(b.key))
  }, [lists, role, nameHit, squad, sortKey, studentsByKey])
  const teamRows = useMemo(() => {
    const by = rankBy(sortKey)
    return (lists?.teams ?? [])
      .filter((c) => c.role === role && (!query.trim() || [...c.strikers, ...c.specials].some(nameHit)))
      .sort((a, b) => by(a, b) || a.team.localeCompare(b.team))
  }, [lists, role, nameHit, query, sortKey])
  const resetKey = `${role}|${query}|${squad}|${sortKey}`
  const stuPaged = usePagination(studentRows, PHONE_PAGE, resetKey, `shared:${seasonId ?? ''}:phone-stu-page`, !!lists)
  const teamPaged = usePagination(teamRows, PHONE_PAGE, resetKey, `shared:${seasonId ?? ''}:phone-team-page`, !!lists)

  const shareable = canShare(!!cloud?.user, cloud?.status, activeSeason)
  const sharing = !!activeSeason && (cloud?.alwaysShares === true || (cloud?.statsSeasons ?? []).includes(activeSeason.id))
  const howToShare = window.api.cloud
    ? cloud?.user
      ? '위의 "이 시즌 통계 공유"를 켜면 내 기록도 보탤 수 있어요.'
      : '설정에서 Discord로 로그인하면 이 화면에서 내 기록도 보탤 수 있어요.'
    : '웹 버전에서 Discord로 로그인하면 내 기록도 보탤 수 있어요.'

  if (!seasonId) {
    return (
      <div className="pscreen">
        <section className="card pempty-card" aria-labelledby="pshare-pick">
          <div className="pempty-top">
            <span className="pempty-ic" aria-hidden>
              <Globe size={26} />
            </span>
            <h2 id="pshare-pick">공식 시즌을 골라 주세요</h2>
            <p className="caption">
              공유 통계는 공식 시즌마다 모아요. 지금은 <strong>{activeSeason?.name ?? '이전 기록'}</strong>을 보고 있어요.
            </p>
          </div>
          <OfficialSeasonPicker />
          <p className="notice info">
            <Info size={14} aria-hidden />
            고르면 앱의 지금 시즌이 바뀌어요. 새로 가져오는 기록도 그 시즌에 저장돼요.
          </p>
        </section>
      </div>
    )
  }

  const peopleLine =
    data?.status === 'ready' ? (
      <>
        {data.stats.ownerOnly && data.stats.battles !== null ? (
          <>
            운영자 기록만 · 전투 <span className="num">{data.stats.battles}</span>건
          </>
        ) : data.stats.people === null ? (
          <>공유한 사람 {data.rules.minPeople}명 미만</>
        ) : (
          <>
            기록한 사람 <strong className="num">{int(data.stats.people)}</strong>명 · 전투 <strong className="num">{int(data.stats.battles)}</strong>건
          </>
        )}
        {data.builtAt && <> · {shortDateTime(data.builtAt)} 집계</>}
      </>
    ) : null
  const rulesTip =
    data?.status === 'ready' ? (
      <InfoTip label="공유 통계 기준">
        서로 다른 {data.rules.minPeople}명 이상이 기록한 조합·학생을 보여요. 그보다 적으면 운영자 기록만으로 보여 주고 &quot;운영자 기록&quot;으로 표시해요. 한 사람의 같은 조합은 기본{' '}
        {data.rules.perTeamCap}판까지 반영해요.
        {data.frozen ? ' 시즌이 끝나 통계를 고정했어요.' : data.stale ? ' 새 기록은 다음 집계 때 반영돼요.' : ''}
      </InfoTip>
    ) : null
  const refresh = (
    <button type="button" className="btn btn-ghost btn-icon" aria-label="공유 통계 새로고침" disabled={loading} onClick={() => void reload()}>
      {loading ? <Spinner /> : <RefreshCw size={18} aria-hidden />}
    </button>
  )
  const stateBadge = data?.frozen ? <span className="badge">고정</span> : activeSeason?.current ? <span className="badge badge-win">진행 중</span> : null

  const viewSwitch = (
    <Segmented
      label="보기"
      value={view}
      options={[
        { value: 'rank', label: '순위', icon: <LayoutList size={16} aria-hidden />, iconOnly: true },
        { value: 'meta', label: '메타 요약', icon: <Sparkles size={16} aria-hidden />, iconOnly: true },
      ]}
      onChange={setView}
    />
  )

  // 받기 전·공유한 사람 없음·계산 중: 머리 카드(스위치 포함)와 안내
  const body: ReactNode = !data ? (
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
  ) : null

  const head = (
    <section ref={headRef} className="card pshare-head" aria-label="공유 통계 요약">
      <div className="pshare-title">
        <h2>
          {activeSeason?.name ?? '이 시즌'} {view === 'meta' ? '메타 한눈에' : '공유 통계'}
        </h2>
        {stateBadge}
        <span className="pshare-tools">
          {viewSwitch}
          {refresh}
        </span>
      </div>
      {peopleLine && (
        <div className="caption pshare-people">
          {peopleLine} {rulesTip}
        </div>
      )}
      <div className="pshare-chips">
        <ScopeBadge text="여러 사람 · 양쪽 편성" detail={SHARED_SCOPE} />
        {view === 'rank' && (
          <button type="button" className="pmine-share" onClick={() => setShareOpen(true)}>
            <span className={`pmine-dot ${sharing ? 'on' : ''}`} aria-hidden />
            {sharing ? '내 기록 공유 중' : shareable ? '내 기록 공유 안 함' : '내 기록도 보태기'}
            <ChevronRight size={14} aria-hidden />
          </button>
        )}
      </div>
    </section>
  )
  // 머리 카드가 지나가면 붙는 한 줄 머리 (높이 0인 자리에 붙어 있어 나타날 때 아래가 밀리지 않는다)
  const stick =
    ready && headHidden ? (
      <div className="pstick-wrap">
        <div className="pstick" role="region" aria-label="공유 통계 요약 (한 줄)">
          <strong className="num">
            {activeSeason?.name ?? '이 시즌'}
            {data.stats.people !== null && !data.stats.ownerOnly && <> · {int(data.stats.people)}명</>}
            {data.stats.battles !== null && <> · 전투 {int(data.stats.battles)}</>}
          </strong>
          {data.builtAt && <span className="caption num">{shortDateTime(data.builtAt)} 집계</span>}
        </div>
      </div>
    ) : null

  return (
    <div className="pscreen">
      {stick}
      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}
      {head}
      {body}
      {data?.status === 'ready' && lists && view === 'meta' && (
        <MetaView
          lists={lists}
          metaRole={metaRole}
          setMetaRole={setMetaRole}
          onStudent={setStudent}
          onAll={(k, r) => {
            setKind(k)
            setRole(r)
            setView('rank')
          }}
        />
      )}
      {data?.status === 'ready' && lists && view === 'rank' && (
        <>
          <div className="pmetric">
            <Segmented
              label="역할"
              value={role}
              options={[
                { value: 'attack', label: '공격', icon: <Swords size={14} aria-hidden /> },
                { value: 'defense', label: '방어', icon: <Shield size={14} aria-hidden /> },
              ]}
              onChange={setRole}
            />
          </div>
          <div className="pshare-bar">
            <Segmented
              label="순위"
              value={kind}
              options={[
                { value: 'students', label: '학생', count: studentRows.length },
                { value: 'teams', label: '조합', count: teamRows.length },
              ]}
              onChange={setKind}
            />
            <span className="caption pshare-cond">
              <span>
                정렬 <strong>{SORT_SHORT[sortKey]}</strong>
              </span>
              {(kind === 'students' || query.trim()) && (
                <span>
                  {kind === 'students' && (
                    <>
                      구분 <strong>{SQUAD_LABEL[squad]}</strong>
                    </>
                  )}
                  {query.trim() && (
                    <>
                      {kind === 'students' && ' · '}
                      <strong>{query.trim()}</strong>
                    </>
                  )}
                </span>
              )}
            </span>
            <button
              type="button"
              className={`btn btn-secondary btn-icon ${query.trim() || squad !== 'all' || sortKey !== 'usage' ? 'is-active' : ''}`}
              aria-label="찾기·정렬"
              onClick={() => setFilterOpen(true)}
            >
              <SlidersHorizontal size={18} aria-hidden />
            </button>
          </div>
          {kind === 'students' ? (
            studentRows.length ? (
              <>
                <section className="card pshr-list" aria-label={`${ROLE_LABEL[role]} 학생 순위`}>
                  <p className="pshr-cap caption">
                    <span>
                      <strong>{ROLE_LABEL[role]} 편성</strong> 중 이 학생이 든 비율
                    </span>
                    <span>승률 · 판 · 사람</span>
                  </p>
                  <ol className="pshr-rows" id="shared-phone-stu">
                    {stuPaged.rows.map((s, i) => (
                      <li key={s.key}>
                        <StudentRank s={s} rank={stuPaged.page * stuPaged.size + i + 1} seasonId={data.seasonId} onOpen={() => setStudent(s.key)} />
                      </li>
                    ))}
                  </ol>
                </section>
                <Pager {...stuPaged} label="학생 순위" targetId="shared-phone-stu" />
              </>
            ) : (
              <p className="caption">{query || squad !== 'all' ? '조건에 맞는 학생이 없어요.' : `아직 ${data.rules.minPeople}명 이상이 함께 기록한 학생이 없어요.`}</p>
            )
          ) : teamRows.length ? (
            <>
              <section className="card pshr-list" aria-label={`${ROLE_LABEL[role]} 조합 순위`}>
                <p className="pshr-cap caption">
                  <span>
                    <strong>{ROLE_LABEL[role]} 편성</strong> 중 이 조합의 비율
                  </span>
                  <span>승률 · 판 · 사람</span>
                </p>
                <ol className="pshr-rows" id="shared-phone-team">
                  {teamPaged.rows.map((c, i) => (
                    <li key={c.team}>
                      <TeamRank c={c} rank={teamPaged.page * teamPaged.size + i + 1} seasonId={data.seasonId} />
                    </li>
                  ))}
                </ol>
              </section>
              <Pager {...teamPaged} label="조합 순위" targetId="shared-phone-team" />
            </>
          ) : (
            <p className="caption">{query ? '찾는 학생이 들어간 조합이 없어요.' : `아직 ${data.rules.minPeople}명 이상이 함께 기록한 조합이 없어요.`}</p>
          )}
        </>
      )}
      {view === 'meta' && <ShareCard shareable={shareable} howToShare={howToShare} />}
      <Dialog open={shareOpen} title="내 기록도 보태기" onClose={() => setShareOpen(false)}>
        <ShareCard shareable={shareable} howToShare={howToShare} plain />
      </Dialog>

      <Dialog
        open={filterOpen}
        title="찾기·정렬"
        onClose={() => setFilterOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!query && squad === 'all' && sortKey === 'usage'}
              onClick={() => {
                setQuery('')
                setSquad('all')
                setSortKey('usage')
              }}
            >
              <RotateCcw size={16} aria-hidden />
              초기화
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              aria-label="CSV로 내보내기"
              disabled={!(kind === 'students' ? studentRows : teamRows).length || !data}
              onClick={() =>
                data &&
                (kind === 'students'
                  ? exportSharedStudents(studentRows, studentsByKey, activeSeason?.name ?? '시즌', data.builtAt)
                  : exportSharedCompositions(teamRows, studentsByKey, activeSeason?.name ?? '시즌', data.builtAt))
              }
            >
              <FileSpreadsheet size={16} aria-hidden />
              CSV
            </button>
            <button type="button" className="btn btn-primary pfilter-go" onClick={() => setFilterOpen(false)}>
              {kind === 'students' ? (
                <>
                  학생 <span className="num">{studentRows.length}</span>명 보기
                </>
              ) : (
                <>
                  조합 <span className="num">{teamRows.length}</span>개 보기
                </>
              )}
            </button>
          </>
        }
      >
        <div className="pfilter-form">
          <div className="input-with-icon">
            <Search size={16} aria-hidden />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생으로 찾기 · 이름 또는 별칭" aria-label="학생으로 찾기" />
          </div>
          {kind === 'students' && (
            <div className="pfilter-field">
              <span className="pfilter-label">구분</span>
              <Segmented label="구분" value={squad} options={(Object.keys(SQUAD_LABEL) as Squad[]).map((s) => ({ value: s, label: SQUAD_LABEL[s] }))} onChange={setSquad} />
            </div>
          )}
          <div className="pfilter-field">
            <span className="pfilter-label">
              정렬 <span className="caption">큰 값부터</span>
            </span>
            <div className="pchoices grid" role="radiogroup" aria-label="정렬">
              {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={sortKey === k} className={`pchoice ${sortKey === k ? 'active' : ''}`} onClick={() => setSortKey(k)}>
                  {SORT_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Dialog>
      <StudentSheet
        studentKey={student}
        data={data}
        role={view === 'meta' ? metaRole : role}
        rows={lists?.students ?? []}
        onClose={() => setStudent(null)}
      />
    </div>
  )

}

/** 학생 한 줄: 순위 · 초상화·이름 · 등장률 막대와 % · 승률 + 판·사람 */
function StudentRank({ s, rank, seasonId: sid, onOpen }: { s: StudentRow; rank: number; seasonId: string; onOpen: () => void }) {
  const { studentsByKey } = useApp()
  const name = studentsByKey.get(s.key)?.name ?? `#${s.key}`
  return (
    <div className="pshr">
      <span className={`pshr-rank num ${rank <= 3 ? 'top' : ''}`}>{rank}</span>
      <button type="button" className="pshr-main" onClick={onOpen} aria-label={`${rank}위 ${name}, 등장률 ${s.usage === null ? '없음' : pct(s.usage)}, 승률 ${pct(s.rate)} (자세히)`}>
        <StudentChip studentKey={s.key} size={40} showName={false} />
        <span className="pshr-text">
          <strong>{name}</strong>
          <span className="pshr-usage">
            <span className={`usage-bar ${s.role}`} aria-hidden>
              <span style={{ width: `${(s.usage ?? 0) * 100}%` }} />
            </span>
            <span className="num">{s.usage === null ? '–' : pct(s.usage)}</span>
          </span>
        </span>
      </button>
      <span className="pshr-side">
        <span className="num pshr-rate">
          <small>승</small> {pct(s.rate)}
        </span>
        <span className="caption num">
          {weighted(s.games)}판 · {s.ownerOnly ? <OwnerOnlyBadge /> : <ContributorsButton seasonId={sid} role={s.role} student={s.key} people={s.people} suffix="명" label={`${ROLE_LABEL[s.role]} · ${name}`} />}
        </span>
      </span>
    </div>
  )
}

/** 조합 한 줄: 순위 · 편성 띠, 아래에 등장률 막대 · 오른쪽에 승률 + 판·사람 */
function TeamRank({ c, rank, seasonId }: { c: TeamRow; rank: number; seasonId: string }) {
  return (
    <div className="pshr team">
      <span className={`pshr-rank num ${rank <= 3 ? 'top' : ''}`}>{rank}</span>
      <span className="pshr-text">
        <span className="fluid-team">
          <TeamStrip strikers={c.strikers} specials={c.specials} size={32} />
        </span>
        <span className="pshr-usage">
          <span className={`usage-bar ${c.role}`} aria-hidden>
            <span style={{ width: `${(c.usage ?? 0) * 100}%` }} />
          </span>
          <span className="caption">등장</span>
          <span className="num">{c.usage === null ? '–' : pct(c.usage)}</span>
        </span>
      </span>
      <span className="pshr-side">
        <span className="num pshr-rate">
          <small>승</small> {pct(c.rate)}
        </span>
        <span className="caption num">
          {weighted(c.games)}판 · {c.ownerOnly ? <OwnerOnlyBadge /> : <ContributorsButton seasonId={seasonId} role={c.role} team={c.team} people={c.people} suffix="명" label={`${ROLE_LABEL[c.role]} 조합`} />}
        </span>
      </span>
    </div>
  )
}

/** 시안 C: 가장 많이 쓴 공덱·방덱 3개씩, 학생 순위 5명 */
function MetaView({
  lists,
  metaRole,
  setMetaRole,
  onStudent,
  onAll,
}: {
  lists: Lists
  metaRole: Role
  setMetaRole: (r: Role) => void
  onStudent: (key: string) => void
  onAll: (kind: Kind, role: Role) => void
}) {
  const byUsage = <T extends { usage: number | null; games: number }>(a: T, b: T) => (b.usage ?? 0) - (a.usage ?? 0) || b.games - a.games
  const top = (r: Role) => lists.teams.filter((c) => c.role === r).sort(byUsage)
  const students = lists.students.filter((s) => s.role === metaRole).sort(byUsage)
  const count = (r: Role) => lists.teams.filter((c) => c.role === r).length
  return (
    <>
      <section className="card pmeta" aria-label="가장 많이 쓴 편성">
        {(['attack', 'defense'] as const).map((r) => (
          <div key={r} className="pmeta-group">
            <div className="pmeta-head">
              <span className={`badge badge-${r}`}>
                <RoleIcon role={r} />
                {ROLE_LABEL[r]}
              </span>
              <h3>가장 많이 쓴 {r === 'attack' ? '공덱' : '방덱'}</h3>
              <span className="caption">등장률 · 승률</span>
            </div>
            {top(r).length ? (
              <ol className="pmeta-rows">
                {top(r)
                  .slice(0, 3)
                  .map((c, i) => (
                    <li key={c.team} className="pmeta-row">
                      <span className="pshr-rank num">{i + 1}</span>
                      <span className="fluid-team">
                        <TeamStrip strikers={c.strikers} specials={c.specials} size={28} />
                      </span>
                      <span className="pmeta-num">
                        <b className="num">{c.usage === null ? '–' : pct(c.usage)}</b>
                        <span className="caption num">
                          승 {pct(c.rate)} · {weighted(c.games)}판
                        </span>
                        {c.ownerOnly && <OwnerOnlyBadge />}
                      </span>
                    </li>
                  ))}
              </ol>
            ) : (
              <p className="caption">아직 함께 기록한 {ROLE_LABEL[r]} 조합이 없어요.</p>
            )}
          </div>
        ))}
        <button type="button" className="btn btn-ghost pmeta-more" onClick={() => onAll('teams', 'attack')}>
          <Layers size={16} aria-hidden />
          조합 순위 모두 보기
          <span className="caption num">
            공격 {count('attack')} · 방어 {count('defense')}
          </span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </section>
      <section className="card pmeta" aria-label="학생 순위">
        <div className="pmeta-head">
          <h3>학생 순위</h3>
          <Segmented
            label="학생 순위 역할"
            value={metaRole}
            options={[
              { value: 'attack', label: '공격' },
              { value: 'defense', label: '방어' },
            ]}
            onChange={setMetaRole}
          />
        </div>
        {students.length ? (
          <ol className="pmeta-rows">
            <li className="pmeta-cap caption" aria-hidden>
              <span />
              <span>{ROLE_LABEL[metaRole]} 편성 중 비율</span>
              <span>등장률</span>
              <span>승률</span>
            </li>
            {students.slice(0, 5).map((s, i) => (
              <li key={s.key}>
                <button type="button" className="pmeta-stu" onClick={() => onStudent(s.key)}>
                  <span className="pshr-rank num">{i + 1}</span>
                  <StudentChip studentKey={s.key} size={32} />
                  <b className="num">{s.usage === null ? '–' : pct(s.usage)}</b>
                  <span className="caption num">
                    <span>승 {pct(s.rate)}</span>
                    {s.ownerOnly && <OwnerOnlyBadge />}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="caption">아직 함께 기록한 학생이 없어요.</p>
        )}
        <button type="button" className="btn btn-ghost pmeta-more" onClick={() => onAll('students', metaRole)}>
          <Users size={16} aria-hidden />
          학생 <span className="num">{students.length}</span>명 모두 보기
          <span className="caption">찾기 · 정렬 · CSV</span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </section>
    </>
  )
}

/** 시안 C 맨 아래: 내 기록도 보태기 (켜면 무엇이 공개되는지는 스위치가 먼저 묻는다) */
function ShareCard({ shareable, howToShare, plain = false }: { shareable: boolean; howToShare: string; plain?: boolean }) {
  const { activeSeason } = useApp()
  const on = shareable && activeSeason
  return (
    <section className={`${plain ? '' : 'card '}pshare-card`} aria-label="내 기록도 보태기">
      <div className="pshare-card-head">
        <span className="pall-icon" aria-hidden>
          <Users size={18} />
        </span>
        <span className="pall-text">
          <strong>내 기록도 보태기</strong>
          <span className="caption">{activeSeason?.name ?? '이 시즌'} · 시즌마다 따로 정해요</span>
        </span>
        {on && <StatsShareSwitch season={activeSeason} compact />}
      </div>
      <p className="pshare-card-desc">{on ? '이 시즌에 저장한 내 전투 기록(편성·승패·딜량)을 여러 사람의 공유 통계에 더해요.' : howToShare}</p>
      <dl className="pshare-what">
        <dt className="win-text">
          <Eye size={14} aria-hidden />
          공개
        </dt>
        <dd>여러 사람 기록을 합친 판수·승률</dd>
        <dt className="lose-text">
          <Lock size={14} aria-hidden />
          비공개
        </dt>
        <dd>누가 올렸는지 · Discord 이름 · 스크린샷</dd>
      </dl>
    </section>
  )
}

/** 학생을 누르면: 그 역할의 공유 지표·배치 순서·프로필 (PC 학생 리포트의 공유 통계 상세와 같은 조각) */
function StudentSheet({
  studentKey,
  data,
  role,
  rows,
  onClose,
}: {
  studentKey: string | null
  data: SharedStats | null
  role: Role
  rows: StudentRow[]
  onClose: () => void
}) {
  const { studentsByKey } = useApp()
  const stat = studentKey ? (rows.find((s) => s.key === studentKey && s.role === role) ?? null) : null
  const other = stat ? (rows.find((s) => s.key === stat.key && s.role !== role) ?? null) : null
  return (
    <Dialog open={!!stat && !!data} title={stat ? (studentsByKey.get(stat.key)?.name ?? `#${stat.key}`) : '학생'} onClose={onClose}>
      {stat && data && <SharedDetail seasonId={data.seasonId} stat={stat} other={other} />}
    </Dialog>
  )
}
