// 관리자 전용: 공식 시즌 만들기·고치기·보관, 별칭 프리셋, 공유 통계 재계산 예산 보기, 사람마다 공유 통계 반영 상한, 권한(관리자·전술분석가).
// 권한 목록에서 관리자로 정한 사람(과 설정의 주인)에게만 이 화면이 보이고, 서버도 저장할 때마다 목록을 다시 확인한다.
// 휴대폰(사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/10 C): 첫 화면은 "확인할 것"(예산 80% 넘음·내일로 미룬 시즌·기간 미정·다음 시즌 미등록)과
// 다섯 영역 바로가기. 영역을 누르면 그 영역 화면(뒤로가기 층). 의심 기여자 묶음은 처음엔 빼고 시작한다(사용자 결정).

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, CalendarClock, CalendarPlus, CalendarRange, CalendarX, ChevronRight, CircleCheck, Gauge, KeyRound, ListChecks, Pencil, RefreshCw, Save, Search, Table2, Tags, TriangleAlert, UserCog, UserMinus, UserPlus } from 'lucide-react'
import type { RosterStudent, ServerRegion } from '../../../shared/types'
import type { OfficialSeason, ShareLimitPerson, ShareLimitsReport, ShareRecordRow, StaffEntry, StaffReport, StatsBudgetReport } from '../../../core/sync/model'
import { gameDate } from '../../../core/sync/model'
import { TABLE_PAGE, usePagination } from '../lib/pagination'
import { useApp } from '../lib/store'
import { useViewMode } from '../lib/viewMode'
import { int, pct, regionLabel, seasonPeriod, shortDateTime } from '../lib/format'
import { ConfirmDialog, Dialog, EmptyState, Pager, Segmented, Spinner, StudentChip, TeamStrip, ToolbarPortal } from '../components/ui'
import { AliasChips } from '../components/AliasChips'
import { normalizeName } from '../../../shared/fuzzy'
import { clearAdminShareFocus, peekAdminShareFocus } from '../lib/nav'
import { isPhone, usePhone } from '../lib/phone'
import { useBackLayer } from '../lib/backLayers'
import { SubHead, useSubScreenScroll } from '../components/PhoneParts'

interface Form {
  id: string | null
  name: string
  startsOn: string
  endsOn: string
}

/** 'YYYY-MM-DD'에 하루 더하기 */
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

function status(s: OfficialSeason, today: string): { label: string; tone: string } {
  if (s.archived) return { label: '보관됨', tone: 'badge-neutral' }
  if (!s.startsOn && !s.endsOn) return { label: '기간 미정', tone: 'badge-warning' }
  if (s.startsOn && today < s.startsOn) return { label: '예정', tone: 'badge-defense' }
  if (s.endsOn && today > s.endsOn) return { label: '끝남', tone: 'badge-neutral' }
  return { label: '진행 중', tone: 'badge-win' }
}

/** 기간 미정은 맨 위, 그다음 시작일 늦은 순 */
const startKey = (d: string | null) => d ?? '9999-99-99'

const BUDGET_VIEWS = ['ledger', 'schedule'] as const
type AdminTab = 'seasons' | 'aliases' | 'budget' | 'share' | 'staff'
const ADMIN_TAB_LABEL: Record<AdminTab, string> = { seasons: '시즌', aliases: '별칭 프리셋', budget: '통계 예산', share: '공유 상한', staff: '권한' }

export function AdminPage() {
  const { cloud } = useApp()
  // 기여자 보기에서 "관리"로 넘어왔으면 공유 상한부터
  const [tab, setTab] = useState<AdminTab>(() => (peekAdminShareFocus() ? 'share' : 'seasons'))
  // 항목 전환은 도구 막대에 그대로 두고(바꿔도 포커스가 남는다), 항목마다의 찾기·필터·작업은 이 칸으로 넣는다
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  // 휴대폰: 첫 화면(확인할 것 + 영역) → 영역 화면. 기여자 보기에서 "관리"로 넘어왔으면 공유 상한부터
  const phone = usePhone()
  // (PC에서 열려 있던 화면을 좁혀 휴대폰이 되면 첫 화면부터)
  const [area, setArea] = useState<AdminTab | null>(() => (isPhone() && peekAdminShareFocus() ? 'share' : null))
  useBackLayer(phone && !!area, () => setArea(null))
  useSubScreenScroll(phone && area ? area : null)
  if (!window.api.cloud || !cloud?.isAdmin) {
    return (
      <EmptyState icon={<CalendarRange size={40} />} title="관리자만 쓸 수 있어요">
        관리자로 정해진 Discord 계정으로 로그인해 주세요. 관리자는 주인이 관리 화면의 "권한"에서 정해요.
      </EmptyState>
    )
  }
  if (phone) {
    if (!area) return <AdminPhoneHome onOpen={setArea} />
    return (
      <div className="page">
        <h1 className="visually-hidden">관리 · {ADMIN_TAB_LABEL[area]}</h1>
        <div className="pscreen psub">
          <SubHead title={ADMIN_TAB_LABEL[area]} sub="관리" onBack={() => setArea(null)} />
          <div className="toolbar padmin-toolbar">
            <div ref={setSlot} className="toolbar-slot" />
          </div>
          {area === 'seasons' ? (
            <SeasonAdmin toolbar={slot} />
          ) : area === 'aliases' ? (
            <AliasPresetAdmin toolbar={slot} />
          ) : area === 'budget' ? (
            <StatsBudgetAdmin toolbar={slot} />
          ) : area === 'share' ? (
            <ShareLimitAdmin toolbar={slot} />
          ) : (
            <StaffAdmin toolbar={slot} />
          )}
        </div>
      </div>
    )
  }
  const tabs = (
    <Segmented
      label="관리 항목"
      value={tab}
      options={[
        { value: 'seasons', label: ADMIN_TAB_LABEL.seasons, icon: <CalendarRange size={14} aria-hidden /> },
        { value: 'aliases', label: ADMIN_TAB_LABEL.aliases, icon: <Tags size={14} aria-hidden /> },
        { value: 'budget', label: ADMIN_TAB_LABEL.budget, icon: <Gauge size={14} aria-hidden /> },
        { value: 'share', label: ADMIN_TAB_LABEL.share, icon: <UserCog size={14} aria-hidden /> },
        { value: 'staff', label: ADMIN_TAB_LABEL.staff, icon: <KeyRound size={14} aria-hidden /> },
      ]}
      onChange={setTab}
    />
  )
  return (
    <div className={tab === 'aliases' || tab === 'share' ? 'page fill' : 'page'}>
      <h1 className="visually-hidden">관리 · {ADMIN_TAB_LABEL[tab]}</h1>
      <div className="toolbar">
        {tabs}
        <div ref={setSlot} className="toolbar-slot" />
      </div>
      {tab === 'seasons' ? (
        <SeasonAdmin toolbar={slot} />
      ) : tab === 'aliases' ? (
        <AliasPresetAdmin toolbar={slot} />
      ) : tab === 'budget' ? (
        <StatsBudgetAdmin toolbar={slot} />
      ) : tab === 'share' ? (
        <ShareLimitAdmin toolbar={slot} />
      ) : (
        <StaffAdmin toolbar={slot} />
      )}
    </div>
  )
}

const AREA_ICON: Record<AdminTab, ReactNode> = {
  seasons: <CalendarRange size={18} aria-hidden />,
  aliases: <Tags size={18} aria-hidden />,
  budget: <Gauge size={18} aria-hidden />,
  share: <UserCog size={18} aria-hidden />,
  staff: <KeyRound size={18} aria-hidden />,
}
const AREA_DESC: Record<AdminTab, string> = {
  seasons: '공식 시즌 만들기 · 기간 · 보관',
  aliases: '학생 찾기 기본 별칭',
  budget: '공유 통계 재계산 읽기 예산',
  share: '사람마다 반영 상한 · 빼기',
  staff: '관리자 · 전술분석가',
}

/** 휴대폰 관리 첫 화면: 지금 손봐야 할 것부터, 그 아래 영역 바로가기 */
/** 행 수를 만 단위로 짧게 (휴대폰 예산 카드) */
const man = (n: number) => (n >= 10_000 ? `${Math.round(n / 10_000).toLocaleString('ko-KR')}만` : n.toLocaleString('ko-KR'))

/** 오늘 쓴 양 한 줄 띠 (통계 예산): PC는 행 수 · 비율, 휴대폰(시안 10 C ③)은 큰 % · 만 단위 행 수 */
function UsageStrip({ id, title, spent, cap, phone, note, noteTitle }: { id: string; title: string; spent: number; cap: number; phone: boolean; note: string; noteTitle: string }) {
  const ratio = cap ? Math.min(1, spent / cap) : 0
  return (
    <section className="card usage-strip" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {phone ? (
        <p className="budget-value pbudget-value">
          <span className={`num pbudget-pct ${ratio >= 0.8 ? 'near' : ''}`}>{Math.round(ratio * 100)}%</span>
          <span className="num">
            {man(spent)} / {man(cap)} 행
          </span>
        </p>
      ) : (
        <p className="budget-value">
          <span className="num">{int(spent)}</span>
          <span className="caption">
            {' '}
            / <span className="num">{int(cap)}</span>행 · <span className="num">{pct(ratio)}</span>
          </span>
        </p>
      )}
      <div className={`winrate-bar budget-bar ${ratio >= (phone ? 0.8 : 0.9) ? 'near' : ''}`} aria-hidden>
        <div style={{ width: `${ratio * 100}%` }} />
      </div>
      <p className="caption" title={noteTitle}>
        {note}
      </p>
    </section>
  )
}

function AdminPhoneHome({ onOpen }: { onOpen: (area: AdminTab) => void }) {
  const { official, aliasPresets, settings } = useApp()
  const api = window.api.cloud
  const [budget, setBudget] = useState<StatsBudgetReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const load = async () => {
    if (!api) return
    setLoading(true)
    setError(null)
    try {
      setBudget(await api.adminStatsBudget())
      setCheckedAt(new Date().toISOString())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const today = gameDate()
  const live = (official?.seasons ?? []).filter((s) => !s.archived && s.region === settings.server)
  const undated = live.filter((s) => !s.startsOn && !s.endsOn)
  const current = live.find((s) => status(s, today).label === '진행 중') ?? null
  const upcoming = live.filter((s) => s.startsOn && today < s.startsOn)
  const daysLeft = current?.endsOn ? Math.round((Date.parse(`${current.endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null
  const needNext = !!current && daysLeft !== null && daysLeft <= 7 && !upcoming.length && !undated.length
  const ratio = budget && budget.cap ? Math.min(1, budget.spent / budget.cap) : 0
  const held = budget?.seasons.filter((s) => s.state === 'held') ?? []

  const todos: Array<{ id: string; icon: ReactNode; title: ReactNode; body: ReactNode; area: AdminTab; action?: string }> = []
  if (budget && (ratio >= 0.8 || held.length)) {
    todos.push({
      id: 'budget',
      icon: <Gauge size={18} aria-hidden />,
      title: ratio >= 0.8 ? (
        <>
          통계 예산 <span className="num warn-text">{pct(ratio)}</span> 사용
        </>
      ) : (
        <>내일로 미룬 시즌 {held.length}개</>
      ),
      body: (
        <>
          <span className={`winrate-bar budget-bar ${ratio >= 0.9 ? 'near' : ''}`} aria-hidden>
            <span style={{ width: `${ratio * 100}%` }} />
          </span>
          <span className="caption num">
            {int(budget.spent)} / {int(budget.cap)}행{held.length > 0 && ` · ${held.map((s) => s.name ?? '목록에 없는 시즌').join(', ')} 내일로 미룸`}
          </span>
        </>
      ),
      area: 'budget',
    })
  }
  // 사이트 전체 쓰기가 상한에 가까우면 (닿으면 그날은 모두의 동기화 쓰기가 멈춘다)
  const writes = budget?.writes ?? null
  const writeRatio = writes && writes.cap ? Math.min(1, writes.spent / writes.cap) : 0
  if (writes && writeRatio >= 0.8) {
    todos.push({
      id: 'writes',
      icon: <Gauge size={18} aria-hidden />,
      title: (
        <>
          사이트 쓰기 <span className="num warn-text">{pct(writeRatio)}</span> 사용
        </>
      ),
      body: (
        <>
          <span className={`winrate-bar budget-bar ${writeRatio >= 0.9 ? 'near' : ''}`} aria-hidden>
            <span style={{ width: `${writeRatio * 100}%` }} />
          </span>
          <span className="caption num">
            {int(writes.spent)} / {int(writes.cap)}행 · 닿으면 그날은 동기화 쓰기가 멈춰요
          </span>
        </>
      ),
      area: 'budget',
    })
  }
  if (undated.length) {
    todos.push({
      id: 'undated',
      icon: <CalendarX size={18} aria-hidden />,
      title: <>기간 미정 시즌 {undated.length}개</>,
      body: <span className="caption">{undated.map((s) => s.name).join(', ')} · 기간이 없으면 가져온 기록이 이 시즌으로 자동 분류되지 않아요</span>,
      area: 'seasons',
      action: '기간 정하기',
    })
  }
  if (needNext && current) {
    todos.push({
      id: 'next',
      icon: <CalendarPlus size={18} aria-hidden />,
      title: <>다음 시즌이 아직 없어요</>,
      body: (
        <span className="caption">
          {current.name}이 {seasonPeriod(null, current.endsOn)}에 끝나요 · <span className="num">{daysLeft}</span>일 남음
        </span>
      ),
      area: 'seasons',
      action: '시즌 추가',
    })
  }

  const areas: Array<{ id: AdminTab; value: ReactNode }> = [
    {
      id: 'seasons',
      value: (
        <>
          <span className="num">{live.length}</span>개{current && <> · 진행 중 {current.name}</>}
        </>
      ),
    },
    {
      id: 'aliases',
      value: (
        <>
          <span className="num">{Object.keys(aliasPresets?.presets ?? {}).length}</span>명
        </>
      ),
    },
    { id: 'budget', value: budget ? <span className={`num ${ratio >= 0.8 ? 'warn-text' : ''}`}>{pct(ratio)}</span> : null },
    { id: 'share', value: null },
    { id: 'staff', value: null },
  ]

  return (
    <div className="page">
      <h1 className="visually-hidden">관리</h1>
      <div className="pscreen">
        <div className="psec-head">
          <h2>
            확인할 것 <span className={`badge ${todos.length ? 'badge-warning' : budget ? 'badge-win' : 'badge-neutral'}`}>{todos.length}</span>
          </h2>
          <span className="caption">{checkedAt ? `${shortDateTime(checkedAt)}에 확인` : loading ? '확인하는 중' : ''}</span>
          <button type="button" className="btn btn-ghost btn-icon padmin-reload" aria-label="다시 확인" onClick={() => void load()} disabled={loading}>
            {loading ? <Spinner /> : <RefreshCw size={18} aria-hidden />}
          </button>
        </div>
        {error && (
          <p className="notice warn" role="alert">
            <TriangleAlert size={14} aria-hidden />
            {error}
          </p>
        )}
        {todos.length ? (
          <ul className="card padmin-todos" aria-label="확인할 것">
            {todos.map((d) => (
              <li key={d.id}>
                <button type="button" className="padmin-todo" onClick={() => onOpen(d.area)}>
                  <span className="padmin-icon warn" aria-hidden>
                    {d.icon}
                  </span>
                  <span className="padmin-text">
                    <strong>{d.title}</strong>
                    {d.body}
                  </span>
                  {d.action ? <span className="btn btn-secondary btn-sm padmin-action">{d.action}</span> : <ChevronRight size={16} aria-hidden className="muted" />}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          // 예산을 확인한 뒤에만 "없어요" (받지 못했으면 위의 오류가 대신)
          budget &&
          !error && (
            <p className="card padmin-clear">
              <CircleCheck size={16} aria-hidden />
              지금은 확인할 것이 없어요.
            </p>
          )
        )}
        <div className="psec-head">
          <h2>영역</h2>
        </div>
        <ul className="card padmin-areas" aria-label="관리 영역">
          {areas.map((a) => (
            <li key={a.id}>
              <button type="button" className="padmin-area" onClick={() => onOpen(a.id)}>
                <span className="padmin-icon" aria-hidden>
                  {AREA_ICON[a.id]}
                </span>
                <span className="padmin-text">
                  <strong>{ADMIN_TAB_LABEL[a.id]}</strong>
                  <span className="caption">{AREA_DESC[a.id]}</span>
                </span>
                {a.value && <span className="padmin-value">{a.value}</span>}
                <ChevronRight size={16} aria-hidden className="muted" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** 시즌 통계 상태: 글자가 뜻을 담고 색은 보조 */
const BUDGET_STATE: Record<StatsBudgetReport['seasons'][number]['state'], { label: string; tone: string }> = {
  idle: { label: '최신', tone: 'badge-win' },
  waiting: { label: '간격 대기', tone: 'badge-neutral' },
  recomputing: { label: '가림 · 다시 계산 대기', tone: 'badge-warning' },
  held: { label: '내일로 미룸', tone: 'badge-lose' },
  frozen: { label: '고정', tone: 'badge-defense' },
}

/** 손볼 일이 있는 시즌이 위로: 미룸 → 가림 → 간격 대기 → 최신 → 고정, 같으면 최근에 계산한 것부터 */
const STATE_ORDER = ['held', 'recomputing', 'waiting', 'idle', 'frozen'] as const
const bySeasonState = (a: StatsBudgetReport['seasons'][number], b: StatsBudgetReport['seasons'][number]) =>
  STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || (b.builtAt ?? '').localeCompare(a.builtAt ?? '')

const intervalLabel = (minutes: number) =>
  minutes < 60 ? `${minutes}분` : minutes < 24 * 60 ? `${(minutes / 60).toFixed(minutes < 600 ? 1 : 0)}시간` : `${(minutes / 1440).toFixed(1)}일`

/** 공유 통계 재계산 예산: 오늘 쓴 양과 시즌마다의 상태. 무료 플랜 한도에 닿기 전에 알아차리려고 */
function StatsBudgetAdmin({ toolbar }: { toolbar: HTMLElement | null }) {
  const api = window.api.cloud
  const [report, setReport] = useState<StatsBudgetReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = async () => {
    if (!api) return
    setLoading(true)
    setError(null)
    try {
      setReport(await api.adminStatsBudget())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const [view, setView] = useViewMode('admin-budget', BUDGET_VIEWS)
  const phone = usePhone()
  const nextLabel = (s: StatsBudgetReport['seasons'][number]) => {
    if (s.state === 'held') return '다음 날(UTC)'
    if (!s.nextAt) return '–'
    return Date.parse(s.nextAt) <= Date.now() ? '다음 예약 작업 (10분 안)' : shortDateTime(s.nextAt)
  }

  return (
    <>
      <ToolbarPortal slot={toolbar}>
        <Segmented
          label="예산 보기"
          value={view}
          options={[
            { value: 'ledger', label: '장부', icon: <Table2 size={14} aria-hidden /> },
            { value: 'schedule', label: '다음 계산', icon: <CalendarClock size={14} aria-hidden /> },
          ]}
          onChange={setView}
        />
        <div className="toolbar-actions">
          <span
            className="status-note"
            title={'공유 통계 재계산은 하루(UTC) 읽기 예산 안에서만 해요. 예산에 자주 닿거나 "내일로 미룸"이 보이면 Workers 유료 플랜을 고려할 때예요.'}
          >
            예산은 매일 오전 9시(한국 시간)에 다시 차요
          </span>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="예산 새로고침" title="예산 새로고침" onClick={() => void load()} disabled={loading}>
            {loading ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
        </div>
      </ToolbarPortal>

      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}

      {!report ? (
        loading ? <Spinner label="예산을 받는 중" /> : null
      ) : (
        <>
          {/* 오늘 쓴 양은 한 줄 띠로 (자세한 한도 설명은 끝에 작게): 재계산 읽기, 사이트 전체 쓰기 */}
          <UsageStrip
            id="budget-today"
            title="오늘 쓴 재계산 읽기"
            spent={report.spent}
            cap={report.cap}
            phone={phone}
            note={`다시 차는 시각 ${shortDateTime(report.resetsAt)} · D1 무료 한도 하루 500만 행`}
            noteTitle="무료 플랜의 D1 읽기 한도는 하루 500만 행이고, 나머지는 동기화·로그인 몫이에요."
          />
          {report.writes && (
            <UsageStrip
              id="budget-writes"
              title="오늘 쓴 동기화 쓰기"
              spent={report.writes.spent}
              cap={report.writes.cap}
              phone={phone}
              note={`동기화·공유 동의·상대 기록 금고를 합친 수 · 상한에 닿으면 이 쓰기만 멈춰요 · D1 무료 한도 하루 10만 행`}
              noteTitle="상한(write_caps)은 D1 무료 한도보다 낮게 두어, 상한에 닿아도 로그인·세션·공유 통계 계산은 계속돼요. 유료 플랜이면 write_caps를 올려요."
            />
          )}

          {!report.seasons.length ? (
            <EmptyState icon={<Gauge size={40} />} title="아직 공유 통계가 있는 시즌이 없어요">
              누군가 시즌 공유를 켜면 여기에 나와요.
            </EmptyState>
          ) : view === 'schedule' ? (
            <BudgetSchedule report={report} nextLabel={nextLabel} />
          ) : phone ? (
            // 휴대폰 장부: 시즌 하나 = 세 줄 (이름·상태 / 숫자 / 시각), 손볼 일이 있는 시즌부터
            <>
            {report.cap > 0 && report.spent / report.cap >= 0.8 && (
              <p className="notice warn">
                <TriangleAlert size={14} aria-hidden />
                예산에 자주 닿거나 &quot;내일로 미룸&quot;이 보이면 Workers 유료 플랜을 고려할 때예요.
              </p>
            )}
            <div className="psec-head">
              <h2>시즌</h2>
              <span className="caption">
                <span className="num">{report.seasons.length}</span> · 손볼 것부터
              </span>
            </div>
            <ul className="card pbudget" aria-label="시즌 장부">
              {[...report.seasons].sort(bySeasonState).map((s) => (
                <li key={s.id} className={`pbudget-row ${s.state}`}>
                  <span className="pbudget-head">
                    <strong>
                      {s.name ?? '목록에 없는 시즌'}
                      {s.region && <span className="caption"> · {regionLabel[s.region as ServerRegion] ?? s.region}</span>}
                    </strong>
                    <span className={`badge ${BUDGET_STATE[s.state].tone}`}>{BUDGET_STATE[s.state].label}</span>
                  </span>
                  <span className="caption">
                    공유 전투 <strong className="num">{int(s.battles)}</strong> · 한 번 <strong className="num">{s.lastRows === null ? '–' : `${int(s.lastRows)}행`}</strong>
                    {s.state !== 'frozen' && <> · 간격 {intervalLabel(s.intervalMinutes)}</>}
                  </span>
                  <span className="caption">
                    마지막 {s.builtAt ? shortDateTime(s.builtAt) : '–'} · 다음 {nextLabel(s)}
                  </span>
                </li>
              ))}
            </ul>
            </>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>
                      시즌 <span className="num th-count">{report.seasons.length}</span>
                    </th>
                    <th>상태</th>
                    <th className="right">공유 전투</th>
                    <th className="right">한 번 계산</th>
                    <th className="right">간격</th>
                    <th>마지막 계산</th>
                    <th>다음 계산</th>
                  </tr>
                </thead>
                <tbody>
                  {[...report.seasons].sort(bySeasonState).map((s) => (
                    <tr key={s.id}>
                      <td>
                        {s.name ?? '목록에 없는 시즌'}
                        {s.region && <span className="caption"> · {regionLabel[s.region as ServerRegion] ?? s.region}</span>}
                      </td>
                      <td>
                        <span className={`badge ${BUDGET_STATE[s.state].tone}`} title={BUDGET_STATE_HELP[s.state]}>
                          {BUDGET_STATE[s.state].label}
                        </span>
                      </td>
                      <td className="right num">{int(s.battles)}</td>
                      <td className="right num">{s.lastRows === null ? '–' : `${int(s.lastRows)}행`}</td>
                      <td className="right num">{s.state === 'frozen' ? '–' : intervalLabel(s.intervalMinutes)}</td>
                      <td>{s.builtAt ? shortDateTime(s.builtAt) : '–'}</td>
                      <td>{nextLabel(s)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  )
}

type BudgetSeason = StatsBudgetReport['seasons'][number]
/** 상태마다 무슨 뜻인지 (worker/stats.ts의 예약 작업 규칙) */
const BUDGET_STATE_HELP: Record<BudgetSeason['state'], string> = {
  idle: '바뀐 기록이 없어 다시 계산하지 않아요.',
  waiting: '새 기록이 있어요. 직전 계산 비용에 맞춘 간격(최소 10분)이 지나면 다시 계산해요.',
  recomputing: '공유를 끄거나 공유한 전투가 빠져서, 빠져야 할 기록이 남은 결과가 나가지 않게 다시 계산될 때까지 공개 결과를 가렸어요.',
  held: '오늘 예산에 못 들어 다음 날(UTC)로 미뤘어요.',
  frozen: '시즌이 끝나(보관 또는 종료일 + 3일) 마지막 결과로 고정했어요.',
}

/** 다음 계산 보기: 언제 어떤 시즌을 다시 계산하는지 순서대로, 고른 시즌의 비용은 옆에 */
function BudgetSchedule({ report, nextLabel }: { report: StatsBudgetReport; nextLabel: (s: BudgetSeason) => string }) {
  const [pick, setPick] = useState<string | null>(null)
  const when = (s: BudgetSeason) =>
    s.state === 'held' ? Date.parse(report.resetsAt) : s.state === 'recomputing' ? 0 : s.nextAt ? Date.parse(s.nextAt) : Number.POSITIVE_INFINITY
  const planned = report.seasons.filter((s) => Number.isFinite(when(s))).sort((a, b) => when(a) - when(b))
  const resting = report.seasons.filter((s) => !Number.isFinite(when(s)))
  // 고른 게 없으면 다음에 계산할 시즌, 그것도 없으면 손볼 일이 있는 순서(장부와 같은 정렬)의 첫 시즌
  const sel = report.seasons.find((s) => s.id === pick) ?? planned[0] ?? [...report.seasons].sort(bySeasonState)[0]
  const share = sel.lastRows !== null && report.cap ? sel.lastRows / report.cap : null
  return (
    <div className="md-layout schedule">
      <section className="card md-list" aria-label="다음 계산 순서">
        <div className="md-list-head">
          <span className="strong">
            다음 계산 <span className="num th-count">{planned.length}</span>
          </span>
          <span className="caption">예약 작업은 10분마다</span>
        </div>
        <ol className="md-items">
          {planned.map((s) => (
            <li key={s.id}>
              <button type="button" className="md-item schedule-item" aria-pressed={s.id === sel.id} aria-controls="budget-detail" onClick={() => setPick(s.id)}>
                <span className="strong">{nextLabel(s)}</span>
                <span>
                  {s.name ?? '목록에 없는 시즌'}
                  {s.region && <span className="caption"> · {regionLabel[s.region as ServerRegion] ?? s.region}</span>}
                </span>
                <span className={`badge ${BUDGET_STATE[s.state].tone}`}>{BUDGET_STATE[s.state].label}</span>
              </button>
            </li>
          ))}
        </ol>
        {!planned.length && <p className="caption md-empty">지금은 다시 계산할 시즌이 없어요.</p>}
        {resting.length > 0 && (
          <details className="schedule-rest">
            <summary className="caption">
              계산 안 함 <span className="num">{resting.length}</span> (최신·고정)
            </summary>
            <ul className="md-items">
              {resting.map((s) => (
                <li key={s.id}>
                  <button type="button" className="md-item schedule-item" aria-pressed={s.id === sel.id} aria-controls="budget-detail" onClick={() => setPick(s.id)}>
                    <span>{s.name ?? '목록에 없는 시즌'}</span>
                    <span className={`badge ${BUDGET_STATE[s.state].tone}`}>{BUDGET_STATE[s.state].label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <section id="budget-detail" className="card md-detail" aria-label={`${sel.name ?? '시즌'} 계산 비용`}>
        <div className="md-detail-head">
          <h2>
            {sel.name ?? '목록에 없는 시즌'}
            {sel.region && <span className="caption"> · {regionLabel[sel.region as ServerRegion] ?? sel.region}</span>}
          </h2>
          <span className={`badge ${BUDGET_STATE[sel.state].tone}`}>{BUDGET_STATE[sel.state].label}</span>
        </div>
        <dl className="kv-list">
          <dt>공유 전투</dt>
          <dd className="num">{int(sel.battles)}</dd>
          <dt>한 번 계산</dt>
          <dd className="num">
            {sel.lastRows === null ? '–' : `${int(sel.lastRows)}행`}
            {share !== null && <span className="caption"> (하루 예산의 {pct(share)})</span>}
          </dd>
          <dt>간격</dt>
          <dd>{sel.state === 'frozen' ? '–' : intervalLabel(sel.intervalMinutes)}</dd>
          <dt>마지막 계산</dt>
          <dd className="num">{sel.builtAt ? shortDateTime(sel.builtAt) : '–'}</dd>
          <dt>다음 계산</dt>
          <dd>{nextLabel(sel)}</dd>
        </dl>
        <p className="caption">{BUDGET_STATE_HELP[sel.state]}</p>
      </section>
    </div>
  )
}

function SeasonAdmin({ toolbar }: { toolbar: HTMLElement | null }) {
  const { official, officialError, refreshOfficial, settings, cloud, notify } = useApp()
  const api = window.api.cloud
  const [region, setRegion] = useState<ServerRegion>(settings.server)
  const [form, setForm] = useState<Form | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [archiving, setArchiving] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const today = gameDate()

  const refresh = async () => {
    setRefreshing(true)
    try {
      const error = await refreshOfficial(true)
      if (error) notify(error, 'error')
    } finally {
      setRefreshing(false)
    }
  }
  // 다른 관리자가 바꿨을 수 있으니 화면을 열 때마다 새로 받는다 (실패하면 위에 안내가 뜬다)
  useEffect(() => {
    void refreshOfficial(true)
  }, [refreshOfficial])

  const list = useMemo(
    () => (official?.seasons ?? []).filter((s) => s.region === region).sort((a, b) => startKey(b.startsOn).localeCompare(startKey(a.startsOn))),
    [official, region],
  )
  // 보관한 시즌은 기본으로 숨긴다 (되돌릴 때만 켜서 본다)
  const archivedCount = list.filter((s) => s.archived).length
  const visible = showArchived ? list : list.filter((s) => !s.archived)

  if (!api || !cloud?.isAdmin) {
    return (
      <EmptyState icon={<CalendarRange size={40} />} title="관리자만 쓸 수 있어요">
        관리자로 정해진 Discord 계정으로 로그인해 주세요. 관리자는 주인이 관리 화면의 "권한"에서 정해요.
      </EmptyState>
    )
  }

  const openNew = () => {
    // 새 시즌은 보통 직전 시즌 다음 날 시작한다 (직전 시즌 종료일이 정해져 있을 때만 미리 채움. 비워 두면 미정)
    const last = list.find((s) => !s.archived && s.endsOn)
    const start = last?.endsOn && last.endsOn >= today ? nextDay(last.endsOn) : ''
    setForm({ id: null, name: '', startsOn: start, endsOn: '' })
    setFormError(null)
  }
  const openEdit = (s: OfficialSeason) => {
    setForm({ id: s.id, name: s.name, startsOn: s.startsOn ?? '', endsOn: s.endsOn ?? '' })
    setFormError(null)
  }

  const save = async () => {
    if (!form) return
    if (!form.name.trim()) return setFormError('시즌 이름을 적어 주세요.')
    if (form.startsOn && form.endsOn && form.startsOn > form.endsOn) return setFormError('종료일이 시작일보다 빨라요.')
    setSaving(true)
    setFormError(null)
    try {
      const saved = await api.adminSaveSeason(
        { region, name: form.name.trim(), startsOn: form.startsOn || null, endsOn: form.endsOn || null },
        form.id ?? undefined,
      )
      await refreshOfficial(true)
      notify(form.id ? `${saved.name} 시즌을 고쳤어요.` : `${saved.name} 시즌을 만들었어요.`, 'success')
      setForm(null)
    } catch (e) {
      setFormError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const toggleArchive = async (s: OfficialSeason) => {
    setArchiving(s.id)
    try {
      await api.adminArchiveSeason(s.id, !s.archived)
      await refreshOfficial(true)
      notify(s.archived ? `${s.name} 시즌을 다시 보이게 했어요.` : `${s.name} 시즌을 보관했어요. 기록이 없는 사용자에게는 더 이상 보이지 않아요.`, 'success')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setArchiving(null)
    }
  }

  return (
    <>
      <ToolbarPortal slot={toolbar}>
        <Segmented
          label="서버"
          value={region}
          options={[
            { value: 'global', label: '글로벌 (한국 포함)' },
            { value: 'jp', label: '일본' },
          ]}
          onChange={setRegion}
        />
        {archivedCount > 0 && (
          <label className="check">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            보관한 시즌도 보기 <span className="num caption">{archivedCount}</span>
          </label>
        )}
        <div className="toolbar-actions">
          <button type="button" className="btn btn-ghost btn-icon" aria-label="목록 새로고침" title="목록 새로고침" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            title="공식 시즌은 모든 사용자에게 똑같이 보여요. 기간이 겹치지 않게 만들어 주세요. 삭제는 없고, 잘못 만든 시즌은 보관해요."
            onClick={openNew}
          >
            <CalendarPlus size={16} aria-hidden />새 시즌
          </button>
        </div>
      </ToolbarPortal>

      {officialError && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {officialError}
        </p>
      )}

      {!list.length ? (
        <EmptyState icon={<CalendarRange size={40} />} title={`${regionLabel[region]} 서버에 등록된 시즌이 없어요`}>
          새 시즌을 만들면 이 서버를 고른 사용자 모두에게 바로 보여요.
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>
                  시즌 <span className="num th-count">{visible.length}</span>
                </th>
                <th>기간 (게임 서버 날짜)</th>
                <th>상태</th>
                <th className="right">작업</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => {
                const st = status(s, today)
                return (
                  <tr key={s.id} className={s.archived ? 'muted' : undefined}>
                    <td>{s.name}</td>
                    <td className="num">{seasonPeriod(s.startsOn, s.endsOn)}</td>
                    <td>
                      <span className={`badge ${st.tone}`}>{st.label}</span>
                    </td>
                    <td className="right">
                      <span className="row-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(s)} disabled={!!archiving}>
                          <Pencil size={14} aria-hidden />
                          고치기
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void toggleArchive(s)} disabled={!!archiving}>
                          {archiving === s.id ? <Spinner /> : s.archived ? <ArchiveRestore size={14} aria-hidden /> : <Archive size={14} aria-hidden />}
                          {s.archived ? '되돌리기' : '보관'}
                        </button>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && <p className="table-empty muted">보관하지 않은 시즌이 없어요. "보관한 시즌도 보기"를 켜면 보여요.</p>}
        </div>
      )}

      <Dialog
        open={!!form}
        title={form?.id ? '시즌 고치기' : `새 시즌 (${regionLabel[region]})`}
        busy={saving}
        onClose={() => setForm(null)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setForm(null)} disabled={saving}>
              취소
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>
              {saving ? <Spinner /> : <Save size={16} aria-hidden />}
              {form?.id ? '저장' : '만들기'}
            </button>
          </>
        }
      >
        {form && (
          <form
            className="dialog-stack"
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <div className="field">
              <label htmlFor="season-name">이름</label>
              <input
                id="season-name"
                className="input"
                value={form.name}
                maxLength={40}
                autoFocus
                placeholder="예: 2026년 10월 시즌"
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                disabled={saving}
              />
            </div>
            <div className="admin-season-dates">
              <div className="field">
                <label htmlFor="season-start">시작일 (비우면 미정)</label>
                <input
                  id="season-start"
                  type="date"
                  className="input"
                  value={form.startsOn}
                  onChange={(e) => setForm({ ...form, startsOn: e.target.value })}
                  disabled={saving}
                />
              </div>
              <div className="field">
                <label htmlFor="season-end">종료일 (이 날까지 포함, 비우면 미정)</label>
                <input
                  id="season-end"
                  type="date"
                  className="input"
                  value={form.endsOn}
                  min={form.startsOn || undefined}
                  onChange={(e) => setForm({ ...form, endsOn: e.target.value })}
                  disabled={saving}
                />
              </div>
            </div>
            {(form.startsOn || form.endsOn) && (
              <button type="button" className="btn btn-ghost btn-sm dialog-stack-start" onClick={() => setForm({ ...form, startsOn: '', endsOn: '' })} disabled={saving}>
                <CalendarX size={14} aria-hidden />
                기간 비우기 (미정으로)
              </button>
            )}
            <p className="caption">
              일정이 아직 정해지지 않았으면 날짜를 비워 두세요(기간 미정). 기간이 맞는 시즌이 없을 때는 기간 미정 시즌이 진행 중으로 잡혀요. 날짜는 게임
              서버 시간(UTC+9) 기준이고, 서버(지역)는 만든 뒤에 바꿀 수 없어요.
            </p>
            {formError && (
              <p className="notice warn" role="alert">
                <TriangleAlert size={14} aria-hidden />
                {formError}
              </p>
            )}
            {/* Enter로 제출 */}
            <button type="submit" hidden />
          </form>
        )}
      </Dialog>
    </>
  )
}

/**
 * 별칭 프리셋: 학생마다 기본 별칭을 정한다. 모든 사용자의 학생 찾기에 쓰이고(인식에는 쓰지 않는다),
 * 사용자가 그 학생의 별칭을 고치면 그 사용자에게는 고친 목록이 쓰인다
 */
function AliasPresetAdmin({ toolbar }: { toolbar: HTMLElement | null }) {
  const { roster, aliasPresets, refreshAliasPresets, notify } = useApp()
  const api = window.api.cloud!
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'set' | 'unset'>('all')
  const [pick, setPick] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const presets = aliasPresets?.presets ?? {}

  useEffect(() => {
    void refreshAliasPresets(true)
  }, [refreshAliasPresets])

  const setCount = roster.students.filter((s) => (presets[s.key] ?? []).length > 0).length
  const rows = useMemo(() => {
    const q = normalizeName(query.trim())
    return roster.students.filter((s) => {
      const preset = presets[s.key] ?? []
      if (filter === 'set' && !preset.length) return false
      if (filter === 'unset' && preset.length) return false
      return !q || [s.name, ...preset].some((n) => normalizeName(n).includes(q))
    })
  }, [roster, presets, query, filter])
  const sel = rows.find((s) => s.key === pick) ?? rows[0] ?? null

  const save = async (key: string, aliases: string[]) => {
    try {
      await api.adminSaveAliasPreset(key, aliases)
      const error = await refreshAliasPresets(true)
      if (error) notify(error, 'error')
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  const refresh = async () => {
    setRefreshing(true)
    try {
      const error = await refreshAliasPresets(true)
      if (error) notify(error, 'error')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <>
      <ToolbarPortal slot={toolbar}>
        {roster.students.length > 0 && (
          <>
            <div className="field toolbar-search">
              <label htmlFor="preset-search" className="visually-hidden">
                학생 찾기
              </label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input id="preset-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 기본 별칭" />
              </div>
            </div>
            <Segmented
              label="기본 별칭"
              value={filter}
              options={[
                { value: 'all', label: `전체 ${roster.students.length}` },
                { value: 'set', label: `있음 ${setCount}` },
                { value: 'unset', label: `없음 ${roster.students.length - setCount}` },
              ]}
              onChange={setFilter}
            />
          </>
        )}
        <div className="toolbar-actions">
          <span
            className="status-note"
            title="별칭을 저장하면 바로 서버에 반영돼요. 다른 사용자의 앱은 열 때나 10분 넘게 쉬었다 돌아올 때 새 목록을 받아요(서버 캐시 최대 1분)."
          >
            배포 필요 없음
            {aliasPresets && (
              <>
                {' '}
                · 버전 <span className="num">{aliasPresets.version}</span>
                {aliasPresets.fetchedAt && <> · {shortDateTime(aliasPresets.fetchedAt)} 받음</>}
              </>
            )}
          </span>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="프리셋 새로고침" title="프리셋 새로고침" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
        </div>
      </ToolbarPortal>

      {!roster.students.length ? (
        <EmptyState icon={<Tags size={40} />} title="학생 명부가 비어 있어요">
          학생 명부 화면에서 먼저 동기화해 주세요.
        </EmptyState>
      ) : (
        <div className="md-layout">
          <section className="card md-list" aria-label="학생 목록">
            <div className="md-list-head">
              <span className="strong">
                학생 <span className="num th-count">{rows.length}</span>
              </span>
              <span className="caption">기본 별칭</span>
            </div>
            <ul className="md-items">
              {rows.map((s) => (
                <li key={s.key}>
                  <button type="button" className="md-item compact" aria-pressed={s.key === sel?.key} aria-controls="preset-editor" onClick={() => setPick(s.key)}>
                    <StudentChip studentKey={s.key} size={32} />
                    <span className="num caption">{(presets[s.key] ?? []).length || '–'}</span>
                  </button>
                </li>
              ))}
            </ul>
            {!rows.length && <p className="caption md-empty">조건에 맞는 학생이 없어요.</p>}
          </section>
          {sel && <PresetEditor key={sel.key} student={sel} presets={presets} students={roster.students} onSave={(a) => save(sel.key, a)} />}
        </div>
      )}
    </>
  )
}

/** 한 학생의 기본 별칭을 고친다: 칩, 한 번에 붙여넣기, 다른 학생과 겹침, 검색 미리보기 */
function PresetEditor({
  student,
  presets,
  students,
  onSave,
}: {
  student: RosterStudent
  presets: Record<string, string[]>
  students: RosterStudent[]
  onSave: (aliases: string[]) => Promise<void>
}) {
  const [paste, setPaste] = useState('')
  const [probe, setProbe] = useState('')
  // 칩 편집과 붙여넣기가 같은 목록을 저장한다: 한쪽이 끝나기 전에 다른 쪽이 옛 목록을 기준으로 저장하면 서로 덮어쓴다
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mine = presets[student.key] ?? []
  const saveLocked = async (next: string[]) => {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    try {
      await onSave(next)
      return true
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  // 이름이나 다른 학생의 기본 별칭과 똑같으면, 찾을 때 두 학생이 함께 나온다
  const clashes = mine
    .map((a) => {
      const n = normalizeName(a)
      const others = students.filter((o) => o.key !== student.key && [o.name, ...(presets[o.key] ?? [])].some((x) => normalizeName(x) === n))
      return { alias: a, others }
    })
    .filter((c) => c.others.length)
  const pasted = [...new Set(paste.split(/[,\n]/).map((x) => x.trim()).filter(Boolean))].filter((x) => !mine.some((m) => normalizeName(m) === normalizeName(x)))
  const q = normalizeName(probe.trim())
  const found = q ? students.filter((s) => [s.name, ...(presets[s.key] ?? [])].some((n) => normalizeName(n).includes(q))) : []
  return (
    <section id="preset-editor" className="card md-detail" aria-label={`${student.name} 기본 별칭`}>
      <div className="preset-head">
        <StudentChip studentKey={student.key} size={72} showName={false} />
        <div className="stack-tight">
          <h2>{student.name}</h2>
          <span className="caption">
            {student.squad === 'special' ? 'SPECIAL' : 'STRIKER'} · 기본 별칭 <span className="num">{mine.length}</span>개
          </span>
        </div>
      </div>
      <div className="stack-tight">
        <h3>기본 별칭</h3>
        <div className="alias-editor large">
          <AliasChips id={`preset-${student.key}`} name={student.name} aliases={mine} disabled={busy} onSave={async (next) => void (await saveLocked(next))} />
        </div>
        {clashes.map((c) => (
          <p key={c.alias} className="notice warn" role="status">
            <TriangleAlert size={14} aria-hidden />"{c.alias}"는 {c.others.map((o) => o.name).join(', ')}의 이름이나 기본 별칭과 같아요. 찾으면 함께 나와요.
          </p>
        ))}
      </div>
      <div className="stack-tight">
        <label htmlFor="preset-paste">
          <h3>한 번에 붙여넣기</h3>
        </label>
        <textarea id="preset-paste" className="input preset-paste" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="쉼표나 줄바꿈으로 나눠 여러 개" />
        <div className="row-actions">
          <span className="caption">{pasted.length ? `새 별칭 ${pasted.length}개: ${pasted.join(', ')}` : '이미 있는 별칭은 빼고 더해요.'}</span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!pasted.length || busy}
            onClick={async () => {
              if (await saveLocked([...mine, ...pasted])) setPaste('')
            }}
          >
            더하기
          </button>
        </div>
      </div>
      <div className="stack-tight">
        <label htmlFor="preset-probe">
          <h3>검색 미리보기</h3>
        </label>
        <input id="preset-probe" className="input" value={probe} onChange={(e) => setProbe(e.target.value)} placeholder="찾을 말 · 예: 무호" />
        {q && (
          <div className="probe-result" role="status">
            {found.length ? (
              <>
                <span className="caption">찾으면 {found.length}명:</span>
                {found.slice(0, 8).map((s) => (
                  <StudentChip key={s.key} studentKey={s.key} size={24} />
                ))}
                {found.length > 8 && <span className="caption">외 {found.length - 8}명</span>}
              </>
            ) : (
              <span className="caption">찾는 학생이 없어요.</span>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

type ShareFilter = 'all' | 'role' | 'custom' | 'excluded'
/** 상한 한 칸의 입력: 따르기(역할이면 무제한, 아니면 기본) / 무제한 / 직접 */
interface CapDraft {
  mode: 'follow' | 'unlimited' | 'number'
  value: string
}
const draftOf = (v: number | null): CapDraft => (v === null ? { mode: 'follow', value: '' } : v === 0 ? { mode: 'unlimited', value: '' } : { mode: 'number', value: String(v) })
/** 입력을 서버 값으로: 따르기 null, 무제한 0, 직접은 1~max 정수. 틀리면 undefined */
const capValue = (d: CapDraft, max: number): number | null | undefined => {
  if (d.mode === 'follow') return null
  if (d.mode === 'unlimited') return 0
  const n = Number(d.value)
  return d.value.trim() && Number.isInteger(n) && n >= 1 && n <= max ? n : undefined
}
/** 실제로 적용되는 상한: 관리자 지정 > 전술분석가(무제한) > 기본. 0은 무제한 */
const effectiveCap = (cap: number | null, role: boolean, def: number) => (cap !== null ? cap : role ? 0 : def)
const capText = (v: number, unit: string) => (v === 0 ? '무제한' : `${int(v)}${unit}`)
const hasCustom = (p: ShareLimitPerson) => p.teamCap !== null || p.battleCap !== null

/** 공유 상한: 지금 공유 중인 사람마다 공유 통계에 반영하는 상한 (관리자 지정 > 전술분석가 > 기본) */
function ShareLimitAdmin({ toolbar }: { toolbar: HTMLElement | null }) {
  const api = window.api.cloud
  const [report, setReport] = useState<ShareLimitsReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ShareFilter>('all')
  // 기여자 보기에서 "관리"로 넘어온 사람을 고른 채로 연다
  const [pick, setPick] = useState<string | null>(() => peekAdminShareFocus())
  useEffect(() => clearAdminShareFocus(), [])
  const load = async () => {
    if (!api) return
    setLoading(true)
    setError(null)
    try {
      setReport(await api.adminShareLimits())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const people = useMemo(() => report?.people ?? [], [report])
  const roleCount = people.filter((p) => p.analyst).length
  const customCount = people.filter(hasCustom).length
  const excludedCount = people.filter(isModerated).length
  const rows = useMemo(() => {
    const q = query.trim().replace(/^#/, '').toLowerCase()
    const pass = (p: ShareLimitPerson) => (filter === 'role' ? p.analyst : filter === 'custom' ? hasCustom(p) : filter === 'excluded' ? isModerated(p) : true)
    return people.filter((p) => pass(p) && (!q || p.code.includes(q)))
  }, [people, query, filter])
  const sel = rows.find((p) => p.id === pick) ?? rows[0] ?? null
  const replace = (p: ShareLimitPerson) => setReport((r) => r && { ...r, people: r.people.map((x) => (x.id === p.id ? p : x)) })
  // 사람이 많아져도 목록이 끝없이 길지 않게 나눠 본다 (찾기·거르기가 바뀌면 1쪽, 고른 사람은 전체 목록에서 찾는다)
  const paged = usePagination(rows, TABLE_PAGE, `${query}|${filter}`, 'admin:share-page', !!report)

  return (
    <>
      <ToolbarPortal slot={toolbar}>
        {people.length > 0 && (
          <>
            <div className="field toolbar-search">
              <label htmlFor="share-search" className="visually-hidden">
                사람 찾기
              </label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input id="share-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="사람 찾기 · 코드" />
              </div>
            </div>
            <Segmented
              label="보기"
              value={filter}
              options={[
                { value: 'all', label: `전체 ${people.length}` },
                { value: 'role', label: `전술분석가 ${roleCount}` },
                { value: 'custom', label: `지정 ${customCount}` },
                { value: 'excluded', label: `뺌 ${excludedCount}` },
              ]}
              onChange={setFilter}
            />
          </>
        )}
        <div className="toolbar-actions">
          {report && (
            <span
              className="status-note"
              title="관리자 지정 > 전술분석가(무제한) > 기본 순으로 정해요. 바꾸면 다음 집계 때 반영돼요. 상한을 바꾸는 것만으로는 끝나서 고정된 시즌을 다시 계산하지 않지만, 그 시즌을 다른 까닭(공유 끄기·삭제)으로 다시 계산하면 그때의 상한이 쓰여요."
            >
              기본 같은 조합 <span className="num">{report.defaults.teamCap}</span>판 · 시즌 <span className="num">{int(report.defaults.battleCap)}</span>판
            </span>
          )}
          <button type="button" className="btn btn-ghost btn-icon" aria-label="새로고침" title="새로고침" onClick={() => void load()} disabled={loading}>
            {loading ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
        </div>
      </ToolbarPortal>

      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}
      {!report ? (
        loading && <p className="caption">불러오는 중…</p>
      ) : !people.length ? (
        <EmptyState icon={<UserCog size={40} />} title="지금 공유 중인 사람이 없어요">
          공유 통계를 켠 사람이 생기면 여기서 사람마다 반영 상한을 정할 수 있어요.
        </EmptyState>
      ) : (
        <div className="md-layout">
          <section className="card md-list" aria-label="공유 중인 사람">
            <div className="md-list-head">
              <span className="strong">
                사람 <span className="num th-count">{rows.length}</span>
              </span>
              <span className="caption">같은 조합 · 시즌 전체</span>
            </div>
            <ul className="md-items" id="share-people">
              {paged.rows.map((p) => (
                <li key={p.id}>
                  <button type="button" className="md-item compact" aria-pressed={p.id === sel?.id} aria-controls="share-editor" onClick={() => setPick(p.id)}>
                    <span className="share-item-name">
                      <span className="strong num">#{p.code}</span>
                      {p.analyst && <span className="badge badge-win">전술분석가</span>}
                      {hasCustom(p) && <span className="badge badge-defense">지정</span>}
                      {isModerated(p) && <span className="badge badge-lose">뺌</span>}
                    </span>
                    <span className="num caption">
                      {capText(effectiveCap(p.teamCap, p.analyst, report.defaults.teamCap), '')} · {capText(effectiveCap(p.battleCap, p.analyst, report.defaults.battleCap), '')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!rows.length && <p className="caption md-empty">조건에 맞는 사람이 없어요.</p>}
            <Pager {...paged} label="공유 중인 사람" targetId="share-people" />
          </section>
          {sel && <ShareLimitEditor key={sel.id} person={sel} report={report} onSaved={replace} />}
        </div>
      )}
    </>
  )
}

/** 한 사람의 반영 상한: 두 칸마다 따르기 / 무제한 / 직접 */
function ShareLimitEditor({ person, report, onSaved }: { person: ShareLimitPerson; report: ShareLimitsReport; onSaved: (p: ShareLimitPerson) => void }) {
  const api = window.api.cloud
  const { notify } = useApp()
  const [team, setTeam] = useState(() => draftOf(person.teamCap))
  const [battle, setBattle] = useState(() => draftOf(person.battleCap))
  const [busy, setBusy] = useState<'save' | null>(null)
  // 서버의 지정이 바뀌면(저장, 새로고침에서 다른 관리자의 변경) 입력을 그 값으로 맞춘다
  useEffect(() => {
    setTeam(draftOf(person.teamCap))
    setBattle(draftOf(person.battleCap))
  }, [person.teamCap, person.battleCap])
  const teamValue = capValue(team, report.max)
  const battleValue = capValue(battle, report.max)
  const invalid = teamValue === undefined || battleValue === undefined
  const changed = teamValue !== person.teamCap || battleValue !== person.battleCap
  const run = async (what: NonNullable<typeof busy>, job: () => Promise<ShareLimitPerson>, done: string) => {
    setBusy(what)
    try {
      onSaved(await job())
      notify(done, 'success')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }
  const save = (caps: { teamCap: number | null; battleCap: number | null }) => {
    if (api) void run('save', () => api.adminSaveShareLimit(person.id, caps), '저장했어요. 다음 집계 때 반영돼요.')
  }

  return (
    <section id="share-editor" className="card md-detail" aria-label={`#${person.code} 반영 상한`}>
      <div className="md-head">
        <div className="stack-tight">
          <h2 className="share-name num">#{person.code}</h2>
          <span className="caption">
            공유 중인 시즌 <span className="num">{person.seasons}</span>개{person.updatedAt && <> · {shortDateTime(person.updatedAt)}에 지정</>}
          </span>
        </div>
        <dl className="kpis">
          <div>
            <dt>같은 조합</dt>
            <dd className="num">{capText(effectiveCap(person.teamCap, person.analyst, report.defaults.teamCap), '판')}</dd>
          </div>
          <div>
            <dt>시즌 전체</dt>
            <dd className="num">{capText(effectiveCap(person.battleCap, person.analyst, report.defaults.battleCap), '판')}</dd>
          </div>
        </dl>
      </div>

      <p className="share-analyst">
        {person.analyst ? (
          <>
            <span className="badge badge-win">전술분석가</span> 지정하지 않은 상한은 무제한이에요.
          </>
        ) : (
          <>
            <span className="badge badge-neutral">일반</span> 지정하지 않은 상한은 기본값이에요.
          </>
        )}{' '}
        <span className="caption">전술분석가는 "권한"에서 Discord ID로 정해요.</span>
      </p>

      <CapField
        id="team"
        title="같은 조합 판수"
        hint="한 사람의 같은 역할·같은 편성은 이만큼까지만 반영해요. 넘으면 승수도 같은 비율로 줄여요."
        unit="판"
        def={report.defaults.teamCap}
        role={person.analyst}
        max={report.max}
        draft={team}
        onChange={setTeam}
      />
      <CapField
        id="battle"
        title="시즌 전체 전투 수"
        hint="한 사람이 한 시즌에 공유한 전투가 이보다 많으면 그 사람의 기록 전체를 같은 비율로 줄여 반영해요."
        unit="판"
        def={report.defaults.battleCap}
        role={person.analyst}
        max={report.max}
        draft={battle}
        onChange={setBattle}
      />

      <div className="row-actions">
        <span className="caption">관리자 지정 &gt; 전술분석가(무제한) &gt; 기본 순이에요. 상한을 바꾸는 것만으로는 끝나서 고정된 시즌을 다시 계산하지 않아요.</span>
        <span className="target-actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={!!busy || !hasCustom(person)} onClick={() => save({ teamCap: null, battleCap: null })}>
            지정 지우기
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!!busy || invalid || !changed}
            onClick={() => {
              if (!invalid) save({ teamCap: teamValue, battleCap: battleValue })
            }}
          >
            {busy === 'save' ? <Spinner /> : <Save size={14} aria-hidden />}
            저장
          </button>
        </span>
      </div>

      <ShareModeration person={person} onSaved={onSaved} />
    </section>
  )
}

/** 상한 한 칸: 따르기 / 무제한 / 직접(숫자) */
function CapField({
  id,
  title,
  hint,
  unit,
  def,
  role,
  max,
  draft,
  onChange,
}: {
  id: string
  title: string
  hint: string
  unit: string
  def: number
  role: boolean
  max: number
  draft: CapDraft
  onChange: (d: CapDraft) => void
}) {
  const bad = draft.mode === 'number' && capValue(draft, max) === undefined
  return (
    <fieldset className="stack-tight">
      <legend className="cap-legend">
        <h3>{title}</h3>
      </legend>
      <div className="cap-row">
        <Segmented
          label={title}
          value={draft.mode}
          options={[
            { value: 'follow', label: role ? '전술분석가 · 무제한' : `기본 · ${int(def)}${unit}` },
            { value: 'unlimited', label: '무제한' },
            { value: 'number', label: '직접' },
          ]}
          onChange={(mode) => onChange({ mode, value: mode === 'number' && !draft.value ? String(def) : draft.value })}
        />
        {draft.mode === 'number' && (
          <span className="cap-number">
            <label htmlFor={`cap-${id}`} className="visually-hidden">
              {title} ({unit})
            </label>
            <input
              id={`cap-${id}`}
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={max}
              step={1}
              value={draft.value}
              aria-invalid={bad}
              aria-describedby={`cap-${id}-hint`}
              onChange={(e) => onChange({ mode: 'number', value: e.target.value })}
            />
            <span aria-hidden>{unit}</span>
          </span>
        )}
      </div>
      <span id={`cap-${id}-hint`} className={bad ? 'caption danger-text' : 'caption'}>
        {bad ? `1~${int(max)} 사이의 정수를 넣어 주세요. 제한을 없애려면 "무제한"을 골라 주세요.` : hint}
      </span>
    </fieldset>
  )
}

/** 'YYYY-MM-DDTHH:mm' (이 기기 시간대, datetime-local 입력칸 값) */
const localInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const EXCLUDED_LABEL: Record<NonNullable<ShareRecordRow['excluded']>, string> = { all: '뺌 · 모두', after: '뺌 · 이후', record: '뺌 · 골라서' }
const isModerated = (p: ShareLimitPerson) => p.excludeAll || p.excludeAfter !== null || p.excludedRecords > 0

/**
 * 공유 통계에서 빼기 (테러 대응): 이 사람의 기록 모두 / 이 시각 이후에 서버에 올라오거나 고친 기록 / 골라서.
 * 기록은 그 사람의 기기와 서버에 그대로 남고 집계에서만 빠진다. 기록 목록은 누를 때만 받는다 (필요할 때만 남의 기록을 본다)
 */
function ShareModeration({ person, onSaved }: { person: ShareLimitPerson; onSaved: (p: ShareLimitPerson) => void }) {
  const api = window.api.cloud
  const { notify } = useApp()
  const [busy, setBusy] = useState(false)
  const [after, setAfter] = useState(() => localInput(person.excludeAfter))
  useEffect(() => setAfter(localInput(person.excludeAfter)), [person.excludeAfter])
  const [rows, setRows] = useState<ShareRecordRow[] | null>(null)
  const [next, setNext] = useState<number | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const afterMs = after ? new Date(after).getTime() : null
  const currentAfter = person.excludeAfter ? Date.parse(person.excludeAfter) : null

  const loadRows = async (more: boolean) => {
    if (!api) return
    setLoading(true)
    try {
      const page = await api.adminShareRecords(person.id, more ? next : null)
      setRows((cur) => (more && cur ? [...cur, ...page.rows] : page.rows))
      setNext(page.next)
      if (page.total !== null) setTotal(page.total)
      if (!more) setPicked(new Set())
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setLoading(false)
    }
  }
  // 조치를 바꾸면 목록의 상태도 다시 받는다 (열어 둔 경우만)
  const run = async (job: () => Promise<ShareLimitPerson>, done: string) => {
    setBusy(true)
    try {
      onSaved(await job())
      notify(done, 'success')
      if (rows) await loadRows(false)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const setRule = (excludeAll: boolean, excludeAfter: number | null) => {
    if (api) void run(() => api.adminSaveModeration(person.id, { excludeAll, excludeAfter }), '바꿨어요. 공개 결과를 가리고 다시 계산해요.')
  }
  const pick = (what: 'exclude' | 'include') => {
    if (!api || !picked.size) return
    void run(() => api.adminPickRecords(person.id, { [what]: [...picked] }), what === 'exclude' ? '고른 기록을 뺐어요.' : '고른 기록을 되돌렸어요.')
  }
  const toggle = (id: string) =>
    setPicked((cur) => {
      const nextSet = new Set(cur)
      if (nextSet.has(id)) nextSet.delete(id)
      else nextSet.add(id)
      return nextSet
    })

  return (
    <div className="stack-tight moderation">
      <h3>공유 통계에서 빼기</h3>
      <p className="caption">
        조작이 의심되는 기록을 공유 통계 집계에서 빼요. 기록은 이 사람의 기기와 서버에 그대로 남아요. 바꾸면 공개 결과를 바로 가리고 다시 계산해요.
      </p>
      <label className="check">
        <input type="checkbox" checked={person.excludeAll} disabled={busy} onChange={(e) => setRule(e.target.checked, currentAfter)} />이 사람의 기록 모두 빼기
      </label>
      <div className="cap-row">
        <label htmlFor="mod-after">이 시각 이후에 올라오거나 고친 기록 빼기</label>
        <input id="mod-after" className="input" type="datetime-local" value={after} disabled={busy} onChange={(e) => setAfter(e.target.value)} />
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || afterMs === null || Number.isNaN(afterMs) || afterMs === currentAfter} onClick={() => setRule(person.excludeAll, afterMs)}>
          적용
        </button>
        {currentAfter !== null && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setRule(person.excludeAll, null)}>
            해제
          </button>
        )}
      </div>
      {person.excludeAfter && <span className="caption">{shortDateTime(person.excludeAfter)} 이후에 올라오거나 고친 기록을 빼는 중이에요.</span>}

      {!rows ? (
        <div>
          <button type="button" className="btn btn-secondary btn-sm" disabled={loading} onClick={() => void loadRows(false)}>
            {loading ? <Spinner /> : <ListChecks size={14} aria-hidden />}
            기록 보고 골라서 빼기{person.excludedRecords > 0 && ` (지금 ${person.excludedRecords}건 뺌)`}
          </button>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="data share-records">
              <thead>
                <tr>
                  <th>
                    <span className="visually-hidden">고르기</span>
                  </th>
                  <th>
                    올라온 시각 <span className="num th-count">{total ?? rows.length}</span>
                  </th>
                  <th>시즌</th>
                  <th>이 사람 편성</th>
                  <th>상대 편성</th>
                  <th>공유 통계</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const when = r.writtenAt ? shortDateTime(r.writtenAt) : '이 기능 이전'
                  return (
                    <tr key={r.id} className={r.excluded ? 'muted' : ''}>
                      <td>
                        <input type="checkbox" className="pick-check" aria-label={`${when} 기록 고르기`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} />
                      </td>
                      <td className="num">{when}</td>
                      <td>
                        <span className="season-cell" title={r.seasonName ?? undefined}>
                          {r.seasonName ?? '–'}
                        </span>
                      </td>
                      <td>
                        <span className="share-record-side">
                          <span className={`badge badge-${r.left.role}`}>
                            {r.left.role === 'attack' ? '공격' : '방어'} · {r.left.outcome === 'win' ? '승' : '패'}
                          </span>
                          <TeamStrip strikers={r.left.team.slice(0, 4)} specials={r.left.team.slice(4, 6)} size={22} />
                        </span>
                      </td>
                      <td>
                        <TeamStrip strikers={r.right.team.slice(0, 4)} specials={r.right.team.slice(4, 6)} size={22} />
                      </td>
                      <td>{r.excluded ? <span className="badge badge-lose">{EXCLUDED_LABEL[r.excluded]}</span> : <span className="caption">반영</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {!rows.length && <p className="caption">공유 중인 시즌의 전투가 없어요.</p>}
          <div className="row-actions">
            <span className="caption">
              고른 기록 <span className="num">{picked.size}</span>건 · 되돌려도 '모두 빼기'나 '이 시각 이후'에 걸린 기록은 계속 빠져요.
            </span>
            <span className="target-actions">
              {next !== null && (
                <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void loadRows(true)}>
                  {loading && <Spinner />}더 보기
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !picked.size} onClick={() => pick('include')}>
                되돌리기
              </button>
              <button type="button" className="btn btn-danger btn-sm" disabled={busy || !picked.size} onClick={() => pick('exclude')}>
                고른 기록 빼기
              </button>
            </span>
          </div>
        </>
      )}
    </div>
  )
}

interface StaffForm {
  /** 고치는 중이면 그 사람의 Discord ID (바꿀 수 없다) */
  editing: string | null
  discordId: string
  memo: string
  admin: boolean
  analyst: boolean
}
const STAFF_ID = /^\d{5,25}$/

/**
 * 권한: 관리자·전술분석가를 Discord ID로 정한다 (Discord 서버 역할은 보지 않는다).
 * 주인은 설정에 고정되어 언제나 관리자다. 관리자를 넣고 빼는 것은 주인만, 전술분석가는 관리자 누구나
 */
function StaffAdmin({ toolbar }: { toolbar: HTMLElement | null }) {
  const api = window.api.cloud
  const { notify } = useApp()
  const [report, setReport] = useState<StaffReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<StaffForm | null>(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<StaffEntry | null>(null)
  const load = async () => {
    if (!api) return
    setLoading(true)
    setError(null)
    try {
      setReport(await api.adminStaff())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const canAdmins = report?.canManageAdmins ?? false
  const people = report?.people ?? []
  const openNew = () => setForm({ editing: null, discordId: '', memo: '', admin: false, analyst: true })
  const openEdit = (p: StaffEntry) => setForm({ editing: p.ref, discordId: '', memo: p.memo ?? '', admin: p.admin, analyst: p.analyst })
  const idOk = !!form && (!!form.editing || STAFF_ID.test(form.discordId.trim()))
  // 새 사람은 관리자·전술분석가 중 하나는 있어야 한다 (고칠 때 둘 다 끄면 목록에서 뺀다)
  const canSave = idOk && !!form && (!!form.editing || form.admin || form.analyst)
  const save = async () => {
    if (!api || !form || !canSave) return
    setSaving(true)
    const entry = { admin: form.admin, analyst: form.analyst, memo: form.memo.trim() || null }
    try {
      setReport(form.editing ? await api.adminSaveStaff(form.editing, entry) : await api.adminAddStaff(form.discordId.trim(), entry))
      notify(form.admin || form.analyst ? '저장했어요. 다음 요청부터 적용돼요.' : '권한이 없어져 목록에서 뺐어요.', 'success')
      setForm(null)
    } catch (e) {
      notify((e as Error).message, 'error')
      // 그사이 다른 관리자가 넣거나 뺐을 수 있다 (409·404): 목록을 다시 받아 맞춘다
      void load()
    } finally {
      setSaving(false)
    }
  }
  const remove = async (p: StaffEntry) => {
    if (!api) return
    try {
      setReport(await api.adminRemoveStaff(p.ref))
      notify('목록에서 뺐어요.', 'success')
    } catch (e) {
      notify((e as Error).message, 'error')
      void load()
    }
  }
  const editingOwner = !!form?.editing && people.some((p) => p.ref === form.editing && p.owner)
  const editingCode = form?.editing ? people.find((p) => p.ref === form.editing)?.code : null

  return (
    <>
      <ToolbarPortal slot={toolbar}>
        <div className="toolbar-actions">
          <span
            className="status-note"
            title="Discord ID를 넣으면 서버가 바로 되돌릴 수 없는 값으로 바꿔 저장해요. 목록에는 이름·ID 대신 코드와 메모만 보여요. 아직 로그인하지 않은 사람도 미리 넣을 수 있어요."
          >
            {canAdmins ? '주인 · 관리자와 전술분석가를 정할 수 있어요' : '관리자 · 전술분석가를 정할 수 있어요 (관리자는 주인만)'}
          </span>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="새로고침" title="새로고침" onClick={() => void load()} disabled={loading}>
            {loading ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
          <button type="button" className="btn btn-primary" onClick={openNew} disabled={!report}>
            <UserPlus size={16} aria-hidden />
            사람 추가
          </button>
        </div>
      </ToolbarPortal>

      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}
      {report && (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>
                  사람 <span className="num th-count">{people.length}</span>
                </th>
                <th>권한</th>
                <th className="right">작업</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => {
                const locked = p.admin && !p.owner && !canAdmins
                return (
                  <tr key={p.ref}>
                    <td>
                      <span className="stack-tight">
                        <span className="strong">{p.memo ?? '메모 없음'}</span>
                        <span className="caption num">#{p.code}</span>
                      </span>
                    </td>
                    <td>
                      <span className="share-item-name">
                        {p.owner && <span className="badge badge-attack">주인</span>}
                        {p.admin && !p.owner && <span className="badge badge-defense">관리자</span>}
                        {p.analyst && <span className="badge badge-win">전술분석가</span>}
                      </span>
                    </td>
                    <td className="right">
                      <span className="row-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(p)} disabled={locked} title={locked ? '관리자는 주인만 바꿀 수 있어요' : undefined}>
                          <Pencil size={14} aria-hidden />
                          고치기
                        </button>
                        {!p.owner && (
                          <button type="button" className="btn btn-ghost btn-sm danger-text" onClick={() => setRemoving(p)} disabled={locked} title={locked ? '관리자는 주인만 뺄 수 있어요' : undefined}>
                            <UserMinus size={14} aria-hidden />
                            빼기
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!people.length && <p className="table-empty muted">아직 아무도 없어요. 주인은 설정(OWNER_DISCORD_IDS)에서 정해요.</p>}
        </div>
      )}

      <Dialog
        open={!!form}
        title={form?.editing ? '권한 고치기' : '사람 추가'}
        busy={saving}
        onClose={() => setForm(null)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setForm(null)} disabled={saving}>
              취소
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving || !canSave}>
              {saving ? <Spinner /> : <Save size={16} aria-hidden />}
              저장
            </button>
          </>
        }
      >
        {form && (
          <div className="dialog-stack">
            {form.editing ? (
              <p className="caption">
                <span className="num">#{editingCode}</span> · Discord ID는 저장하지 않아 다시 보여 줄 수 없어요.
              </p>
            ) : (
              <div className="field">
                <label htmlFor="staff-id">Discord ID</label>
                <input
                  id="staff-id"
                  className="input"
                  inputMode="numeric"
                  autoComplete="off"
                  value={form.discordId}
                  disabled={saving}
                  aria-invalid={!!form.discordId && !idOk}
                  aria-describedby="staff-id-hint"
                  onChange={(e) => setForm({ ...form, discordId: e.target.value.replace(/\s/g, '') })}
                  placeholder="예: 123456789012345678"
                />
                <span id="staff-id-hint" className={form.discordId && !idOk ? 'caption danger-text' : 'caption'}>
                  {form.discordId && !idOk
                    ? '숫자 5~25자리예요.'
                    : 'Discord에서 사용자를 우클릭 → ID 복사 (설정 → 고급 → 개발자 모드). 저장하면 되돌릴 수 없는 값으로 바뀌어요.'}
                </span>
              </div>
            )}
            <div className="field">
              <label htmlFor="staff-memo">역할·메모</label>
              <input
                id="staff-memo"
                className="input"
                maxLength={60}
                value={form.memo}
                disabled={saving}
                onChange={(e) => setForm({ ...form, memo: e.target.value })}
                placeholder="예: 시즌 담당, 분석가 2"
                aria-describedby="staff-memo-hint"
              />
              <span id="staff-memo-hint" className="caption">
                실명이나 Discord 이름 대신 역할을 적어 주세요.
              </span>
            </div>
            <label className="check" title={!canAdmins ? '관리자는 주인만 정할 수 있어요' : editingOwner ? '주인은 언제나 관리자예요' : undefined}>
              <input type="checkbox" checked={form.admin} disabled={saving || !canAdmins || editingOwner} onChange={(e) => setForm({ ...form, admin: e.target.checked })} />
              관리자 <span className="caption">(시즌·별칭·공유 관리. 주인만 정해요)</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={form.analyst} disabled={saving} onChange={(e) => setForm({ ...form, analyst: e.target.checked })} />
              전술분석가 <span className="caption">(공유 통계에 상한 없이 반영)</span>
            </label>
            {!form.admin && !form.analyst && <p className="caption">{form.editing ? '둘 다 끄면 목록에서 빠져요.' : '관리자나 전술분석가 중 하나는 골라 주세요.'}</p>}
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={!!removing}
        title="목록에서 뺄까요?"
        message={removing ? `${removing.memo ?? `#${removing.code}`}의 ${removing.admin ? '관리자' : ''}${removing.admin && removing.analyst ? '·' : ''}${removing.analyst ? '전술분석가' : ''} 권한이 바로 없어져요.` : ''}
        confirmLabel="빼기"
        danger
        onConfirm={() => {
          if (removing) void remove(removing)
          setRemoving(null)
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  )
}
