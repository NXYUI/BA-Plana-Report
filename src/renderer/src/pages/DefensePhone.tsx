// 대전 분석 휴대폰 화면 (사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/04·06):
// - 상대·기록: 보기 전환 A(상대 목록 → 상대 화면) / C(상대 카드 → 시간순 타임라인). 상태·계산은 DefensePage의 OpponentsTab이 갖고
//   여기서는 그리기만 한다(폭을 바꿔도 고른 상대·검색어가 이어진다). 상대 화면·모든 전투 화면은 뒤로가기 층(lib/backLayers)
// - 내 방덱을 뚫은 덱: B(내 방덱 목록 → 상세 화면)
// 상대 이름·메모·연결은 이 기기에만 저장한다(서버 X).

import { useMemo, useState, type ReactNode } from 'react'
import { ArrowUpDown, Check, ChevronDown, ChevronRight, Crosshair, Image as ImageIcon, Images, Info, LayoutList, Lock, MoreHorizontal, Pencil, Search, Shield, SlidersHorizontal, Swords, TriangleAlert, UserPlus, Users, WalletCards } from 'lucide-react'
import type { BattleRecord } from '../../../shared/types'
import { battleTime, compositionKey } from '../../../shared/stats'
import { missingStudents, picksForOpponent, teamOf, type DefenseDeck, type MatchupDir, type OpponentSummary } from '../../../shared/defense'
import { useApp } from '../lib/store'
import { useOwned } from '../lib/owned'
import { useViewMode } from '../lib/viewMode'
import { usePageState } from '../lib/pageState'
import { useBackLayer } from '../lib/backLayers'
import { PHONE_PAGE, usePagination, type Paged } from '../lib/pagination'
import { battleFilterActive, type BattleFilter } from '../lib/battleFilter'
import { shortDateTime } from '../lib/format'
import { PhoneBattleList, PhoneSide } from '../components/PhoneBattles'
import { SubHead, useSubScreenScroll } from '../components/PhoneParts'
import { Dialog, InfoTip, Pager, Segmented, TeamStrip } from '../components/ui'

type OpponentView = 'all' | 'attack' | 'defense'
type OpponentSort = 'recent' | 'games' | 'changes' | 'name'
const SORT_LABEL: Record<OpponentSort, string> = { recent: '최근 순', games: '관측 많은 순', changes: '변경 많은 순', name: '이름순' }
const PHONE_OPPONENT_VIEWS = ['list', 'cards'] as const

const Team = ({ teamKey, size = 24 }: { teamKey: string; size?: number }) => <TeamStrip {...teamOf(teamKey)} size={size} />

/** OpponentsTab이 넘겨주는 상태·계산·동작 */
export interface OpponentsPhoneCtl {
  activeSeasonId: string
  summaries: OpponentSummary[]
  rows: OpponentSummary[]
  oppPaged: Paged<OpponentSummary>
  detail: OpponentSummary | null
  fights: BattleRecord[]
  fightsBeforeFilter: number
  seasonFights: BattleRecord[]
  unlinked: BattleRecord[]
  view: OpponentView
  setView: (v: OpponentView) => void
  query: string
  setQuery: (q: string) => void
  sort: OpponentSort
  setSort: (s: OpponentSort) => void
  filter: BattleFilter
  setFilter: (f: BattleFilter) => void
  onlyUnlinked: boolean
  setOnlyUnlinked: (v: boolean) => void
  select: (id: string | null) => void
  /** 전투에 연결한 상대 이름 (미정이면 null, 익명이라 뺐으면 "익명 · 뺌") */
  opponentName: (b: BattleRecord) => string | null
  /** 상대 고르기 시트 열기 (DefensePage가 시트를 그린다) */
  pickOpponent: (b: BattleRecord) => void
  linkedOpponentId: (b: BattleRecord) => string | null
  onEdit: (s: OpponentSummary) => void
  onNew: () => void
  onSortImages: () => void
  onCounter: (key: string, dir: MatchupDir, opponentId: string | null) => void
  /** PC 화면의 조각을 그대로 쓴다 (DefensePage 안에 있다) */
  filterBar: ReactNode
  picksFull: (s: OpponentSummary) => ReactNode
  defenseDecks: (s: OpponentSummary) => ReactNode
  anonNotice: (s: OpponentSummary) => ReactNode
  pendingNotice: ReactNode
}

const matchupOf = (ctl: OpponentsPhoneCtl) => (b: BattleRecord) =>
  ctl.onCounter(compositionKey(b.right), b.left.role === 'attack' ? 'beatDefense' : 'stopAttack', ctl.linkedOpponentId(b))

export function OpponentsPhone({ ctl }: { ctl: OpponentsPhoneCtl }) {
  const [style, setStyle] = useViewMode('phone:opponents', PHONE_OPPONENT_VIEWS)
  const [allOpen, setAllOpen] = usePageState(`defense:${ctl.activeSeasonId}:phone-all`, false)
  const [sortOpen, setSortOpen] = useState(false)
  // 카드 보기는 찾기 칸을 아이콘으로 접어 둔다 (누르면 펼침)
  const [findOpen, setFindOpen] = useState(false)
  // 뒤로가기: 상대 화면 → 목록, 모든 전투 → 목록
  useBackLayer(!!ctl.detail, () => ctl.select(null))
  useBackLayer(allOpen && !ctl.detail, () => setAllOpen(false))
  useSubScreenScroll(ctl.detail ? `opponent:${ctl.detail.opponent.id}` : allOpen ? 'all' : null)
  if (ctl.detail) return <PhoneOpponentScreen ctl={ctl} summary={ctl.detail} timeline={style === 'cards'} />
  if (allOpen) return <PhoneAllBattles ctl={ctl} onClose={() => setAllOpen(false)} />
  const counts = { attack: ctl.seasonFights.filter((b) => b.left.role === 'attack').length, defense: ctl.seasonFights.filter((b) => b.left.role === 'defense').length }
  const withImages = ctl.unlinked.filter((b) => b.image).length
  // "정리": 미정 전투만 보는 화면 (그 위에 이미지 보며 정리)
  const tidy = () => {
    ctl.setOnlyUnlinked(true)
    setAllOpen(true)
  }
  const viewSwitch = (
    <Segmented
      label="보기"
      value={style}
      options={[
        { value: 'list', label: '목록', icon: <LayoutList size={16} aria-hidden />, iconOnly: true },
        { value: 'cards', label: '카드', icon: <WalletCards size={16} aria-hidden />, iconOnly: true },
      ]}
      onChange={setStyle}
    />
  )
  const findInput = (
    <div className="input-with-icon phead-search">
      <Search size={16} aria-hidden />
      <input className="input" value={ctl.query} onChange={(e) => ctl.setQuery(e.target.value)} placeholder="상대 찾기 · 이름 또는 메모" aria-label="상대 찾기" />
    </div>
  )
  return (
    <div className="pscreen">
      {ctl.pendingNotice}
      {style === 'list' ? (
        <>
          {/* 시안 A: 찾기 칸 + 정렬 + 새 상대, 미정 배너, 모든 전투 줄, 상대 목록 */}
          <div className="phead">
            {findInput}
            <button type="button" className="btn btn-secondary btn-icon" aria-label={`정렬: ${SORT_LABEL[ctl.sort]}`} onClick={() => setSortOpen(true)}>
              <ArrowUpDown size={18} aria-hidden />
            </button>
            <button type="button" className="btn btn-secondary btn-icon" aria-label="새 상대" onClick={ctl.onNew}>
              <UserPlus size={18} aria-hidden />
            </button>
          </div>
          {ctl.unlinked.length > 0 && (
            <div className="ppending" role="group" aria-label="상대를 정하지 않은 전투">
              <TriangleAlert size={18} aria-hidden />
              <span className="ppending-txt">
                <strong>
                  상대를 정하지 않은 전투 <span className="num">{ctl.unlinked.length}</span>건
                </strong>
                {withImages > 0 && <span>이미지가 있는 {withImages}건은 보며 정리할 수 있어요</span>}
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={tidy}>
                정리
              </button>
            </div>
          )}
          <button
            type="button"
            className="card pall-row"
            onClick={() => {
              ctl.setOnlyUnlinked(false)
              setAllOpen(true)
            }}
          >
            <span className="pall-icon" aria-hidden>
              <LayoutList size={18} />
            </span>
            <span className="pall-text">
              <span className="strong">이 시즌 모든 전투</span>
              <span className="caption">
                <span className="num">{ctl.seasonFights.length}</span>판 · 내가 공격 <span className="num">{counts.attack}</span> · 내가 방어 <span className="num">{counts.defense}</span>
              </span>
            </span>
            <ChevronRight size={18} aria-hidden className="pall-chev" />
          </button>
          <div className="psec-head">
            <h2>
              상대 <span className="num">{ctl.rows.length}</span>
            </h2>
            <span className="caption">{SORT_LABEL[ctl.sort]}</span>
            <span className="psec-note caption">
              <Lock size={12} aria-hidden /> 이 기기에만 저장
            </span>
            {viewSwitch}
          </div>
        </>
      ) : (
        <>
          {/* 시안 C: 머리 한 줄(상대 n · 정렬 · 찾기·정렬·새 상대 아이콘), 미정 한 줄, 상대 카드 */}
          <div className="psec-head plh">
            <h2>
              상대 <span className="num">{ctl.rows.length}</span>
            </h2>
            <span className="caption">{SORT_LABEL[ctl.sort]}</span>
            <span className="plh-icons">
              <button type="button" className={`btn btn-ghost btn-icon ${findOpen || ctl.query ? 'is-active' : ''}`} aria-label="상대 찾기" aria-expanded={findOpen} onClick={() => setFindOpen(!findOpen)}>
                <Search size={18} aria-hidden />
              </button>
              <button type="button" className="btn btn-ghost btn-icon" aria-label={`정렬: ${SORT_LABEL[ctl.sort]}`} onClick={() => setSortOpen(true)}>
                <ArrowUpDown size={18} aria-hidden />
              </button>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="새 상대" onClick={ctl.onNew}>
                <UserPlus size={18} aria-hidden />
              </button>
            </span>
            {viewSwitch}
          </div>
          {(findOpen || ctl.query) && findInput}
          {ctl.unlinked.length > 0 && (
            <button type="button" className="ptodo" onClick={tidy}>
              <TriangleAlert size={14} aria-hidden />
              <span>
                상대 미정 전투 <strong className="num">{ctl.unlinked.length}건</strong>
                {withImages > 0 && <> · 이미지 {withImages}건</>}
              </span>
              <span className="ptodo-go">
                정리
                <ChevronRight size={14} aria-hidden />
              </span>
            </button>
          )}
        </>
      )}
      {ctl.rows.length ? (
        style === 'list' ? (
          <ul className="card prows" id="phone-opponents">
            {ctl.oppPaged.rows.map((s) => (
              <li key={s.opponent.id}>
                <OpponentRow summary={s} onOpen={() => ctl.select(s.opponent.id)} />
              </li>
            ))}
          </ul>
        ) : (
          <ul className="pcards" id="phone-opponents">
            {ctl.oppPaged.rows.map((s) => (
              <li key={s.opponent.id}>
                <OpponentCard
                  summary={s}
                  onOpen={() => ctl.select(s.opponent.id)}
                  onEdit={() => ctl.onEdit(s)}
                  onMatchup={(key) => ctl.onCounter(key, 'beatDefense', s.opponent.id)}
                />
              </li>
            ))}
          </ul>
        )
      ) : (
        <p className="caption">{ctl.summaries.length ? '찾는 상대가 없어요.' : '아직 상대가 없어요. 전투의 상대를 고르거나 "새 상대"로 이름을 적어 보세요.'}</p>
      )}
      <Pager {...ctl.oppPaged} label="상대 목록" targetId="phone-opponents" />

      <Dialog open={sortOpen} title="상대 정렬" onClose={() => setSortOpen(false)}>
        <div className="pchoices" role="radiogroup" aria-label="상대 정렬">
          {(Object.keys(SORT_LABEL) as OpponentSort[]).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={ctl.sort === s}
              className={`pchoice ${ctl.sort === s ? 'active' : ''}`}
              onClick={() => {
                ctl.setSort(s)
                setSortOpen(false)
              }}
            >
              {ctl.sort === s && <Check size={14} aria-hidden />}
              {SORT_LABEL[s]}
            </button>
          ))}
        </div>
      </Dialog>
    </div>
  )
}

/** 상대 줄의 판수: 공격(주황) · 방어(파랑), 0이면 흐리게 */
function Counts({ attack, defense }: { attack: number; defense: number }) {
  return (
    <span className="pcnts">
      <span className={`num ${attack ? 'atk' : 'zero'}`}>공격 {attack}</span>
      <span className={`num ${defense ? 'def' : 'zero'}`}>방어 {defense}</span>
    </span>
  )
}

/** 시안 A: 이름·시각 / 방덱(공덱) · 최근 편성 띠 · 내 공격·방어 판수 */
function OpponentRow({ summary: s, onOpen }: { summary: OpponentSummary; onOpen: () => void }) {
  const latest = s.observations[0]
  return (
    <button type="button" className="popp" onClick={onOpen}>
      <span className="popp-body">
        <span className="popp-top">
          <strong className="popp-name">{s.opponent.name}</strong>
          {s.lastSeen && <span className="caption num">{shortDateTime(s.lastSeen)}</span>}
        </span>
        <span className="popp-bottom">
          {latest ? (
            <>
              <span className="popp-kind">{latest.myRole === 'attack' ? '방덱' : '공덱'}</span>
              <Team teamKey={latest.theirKey} size={22} />
            </>
          ) : (
            <span className="caption">연결한 전투 없음</span>
          )}
          <Counts attack={s.attack.games} defense={s.defense.games} />
        </span>
      </span>
      <ChevronRight size={18} aria-hidden className="popp-chev" />
    </button>
  )
}

/** 시안 C: 이름·시각·… / 최근 방덱(폭 가득) / 내 공격·방어 승패 / 이 방덱 매치업 찾기 · 기록 n */
function OpponentCard({ summary: s, onOpen, onEdit, onMatchup }: { summary: OpponentSummary; onOpen: () => void; onEdit: () => void; onMatchup: (defenseKey: string) => void }) {
  const lastDefense = s.attack.observations[0]
  const latest = lastDefense ?? s.observations[0]
  // 최근 방덱을 몇 판째 쓰는지 (같은 편성이 이어진 판)
  const streak = lastDefense ? s.attack.observations.findIndex((o) => o.theirKey !== lastDefense.theirKey) : -1
  const run = lastDefense ? (streak < 0 ? s.attack.observations.length : streak) : 0
  const since = lastDefense ? s.attack.observations[run - 1] : null
  return (
    <article className="card pcard" aria-label={s.opponent.name}>
      <div className="pcard-head">
        <strong className="pcard-name">{s.opponent.name}</strong>
        {s.lastSeen && <span className="caption num">{shortDateTime(s.lastSeen)}</span>}
        <button type="button" className="btn btn-ghost btn-icon pcard-more" aria-label={`${s.opponent.name} 고치기·합치기·지우기`} onClick={onEdit}>
          <MoreHorizontal size={18} aria-hidden />
        </button>
      </div>
      {latest ? (
        <>
          <p className="pcard-kind">
            <span className={`badge ${latest.myRole === 'attack' ? 'badge-defense' : 'badge-attack'}`}>{latest.myRole === 'attack' ? '방덱' : '공덱'}</span>
            <strong>{latest.myRole === 'attack' ? '최근 방덱' : '최근 공덱'}</strong>
            <span className="caption num">
              {since && run > 1 ? `${shortDateTime(since.time).split(' ')[0]}부터 ${run}판째` : shortDateTime(latest.time)}
              {latest.myRole === 'attack' && s.attack.games > 1 && ` · 바뀜 ${s.attack.changes}번`}
            </span>
          </p>
          <span className="fluid-team pcard-team">
            <Team teamKey={latest.theirKey} size={52} />
          </span>
        </>
      ) : (
        <p className="caption">연결한 전투가 아직 없어요.</p>
      )}
      <div className="pcard-st">
        <div>
          <span className="caption">내 공격</span>
          <span className="num pcard-v">
            {s.attack.wins}
            <small>승</small>
            {s.attack.games - s.attack.wins}
            <small>패</small>
          </span>
        </div>
        <div>
          <span className="caption">내 방어</span>
          <span className="num pcard-v">
            {s.defense.wins}
            <small>승</small>
            {s.defense.games - s.defense.wins}
            <small>패</small>
          </span>
        </div>
      </div>
      <div className="pcard-acts">
        {lastDefense && (
          <button type="button" className="btn btn-primary" onClick={() => onMatchup(lastDefense.theirKey)}>
            <Crosshair size={16} aria-hidden />이 방덱 매치업 찾기
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={onOpen}>
          기록 <span className="num">{s.games}</span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </div>
    </article>
  )
}

/** 볼 판(A: 세그먼트 + 거르기 / C: 칩 + 거르기 칩). 상대 화면·모든 전투 화면 공통 */
function FightControls({ ctl, counts, chips = false }: { ctl: OpponentsPhoneCtl; counts: { all: number; attack: number; defense: number }; chips?: boolean }) {
  const [filterOpen, setFilterOpen] = useState(false)
  const active = battleFilterActive(ctl.filter)
  return (
    <>
      {chips ? (
        <div className="chips-row" role="group" aria-label="볼 판">
          {(
            [
              ['all', '전체', null, counts.all],
              ['attack', '내가 공격', <Swords key="a" size={14} aria-hidden />, counts.attack],
              ['defense', '내가 방어', <Shield key="d" size={14} aria-hidden />, counts.defense],
            ] as const
          ).map(([v, l, icon, n]) => (
            <button key={v} type="button" role="radio" aria-checked={ctl.view === v} className={`chip-btn ${ctl.view === v ? 'active' : ''}`} onClick={() => ctl.setView(v)}>
              {icon}
              {l} <span className="num chip-count">{n}</span>
            </button>
          ))}
          <button type="button" className={`chip-btn ${active ? 'active' : ''}`} onClick={() => setFilterOpen(true)}>
            <SlidersHorizontal size={14} aria-hidden />
            거르기
          </button>
        </div>
      ) : (
        <div className="pfight-controls">
          <Segmented
            label="볼 판"
            value={ctl.view}
            options={[
              { value: 'all', label: '전체', count: counts.all },
              { value: 'attack', label: '내가 공격', count: counts.attack },
              { value: 'defense', label: '내가 방어', count: counts.defense },
            ]}
            onChange={ctl.setView}
          />
          <button type="button" className={`btn btn-secondary btn-icon ${active ? 'is-active' : ''}`} aria-label={active ? '전투 거르기 (조건 있음)' : '전투 거르기'} onClick={() => setFilterOpen(true)}>
            <SlidersHorizontal size={18} aria-hidden />
            {active && <span className="dot-badge" aria-hidden />}
          </button>
        </div>
      )}
      {active && (
        <p className="caption pfilter-note">
          거르기 조건이 있어요 · <span className="num">{ctl.fightsBeforeFilter}</span>건 중 <span className="num">{ctl.fights.length}</span>건
        </p>
      )}
      <Dialog
        open={filterOpen}
        title="전투 거르기"
        onClose={() => setFilterOpen(false)}
        footer={
          <button type="button" className="btn btn-primary pfilter-go" onClick={() => setFilterOpen(false)}>
            전투 <span className="num">{ctl.fights.length}</span>건 보기
          </button>
        }
      >
        <div className="pfilter-sheet">{ctl.filterBar}</div>
      </Dialog>
    </>
  )
}

function viewCounts(fights: BattleRecord[]) {
  return { all: fights.length, attack: fights.filter((b) => b.left.role === 'attack').length, defense: fights.filter((b) => b.left.role === 'defense').length }
}

/** 승패 세 칸: 내가 공격 · 내가 방어 · 방덱 바뀜 */
function OpponentKpis({ summary }: { summary: OpponentSummary }) {
  const { attack, defense } = summary
  return (
    <dl className="pkpis">
      <div>
        <dt>내가 공격</dt>
        <dd>
          <span className="num">{attack.wins}</span>
          <small>승</small>
          <span className="num">{attack.games - attack.wins}</span>
          <small>패</small>
        </dd>
      </div>
      <div>
        <dt>내가 방어</dt>
        <dd>
          <span className="num">{defense.wins}</span>
          <small>승</small>
          <span className="num">{defense.games - defense.wins}</span>
          <small>패</small>
        </dd>
      </div>
      <div>
        <dt>
          방덱 바뀜{attack.orderUncertain && attack.games > 1 && <span className="qualifier"> 추정</span>}
        </dt>
        <dd>
          <span className="num">{attack.games > 1 ? attack.changes : '–'}</span>
          <small>번</small>
        </dd>
      </div>
    </dl>
  )
}

/**
 * 상대 화면. A: 한 카드 안에 승패 → 최근 방덱 → 이 상대에게 쓸 덱 1·2위 → 나를 공격한 공덱(펼침), 그 아래 볼 판·전투.
 * C(카드 보기에서 왔으면): 승패 카드, 쓸 덱 1위 카드, 볼 판 칩, 시간순 타임라인(방덱 바뀐 자리)
 */
function PhoneOpponentScreen({ ctl, summary, timeline }: { ctl: OpponentsPhoneCtl; summary: OpponentSummary; timeline: boolean }) {
  const { seasonBattles } = useApp()
  const { attack, defense } = summary
  const lastDefense = attack.observations[0]
  const opponentFights = useMemo(() => {
    const ids = new Set(summary.observations.map((o) => o.battle.id))
    return seasonBattles.filter((b) => ids.has(b.id))
  }, [summary, seasonBattles])
  const [decksOpen, setDecksOpen] = useState(false)
  const lastRun = lastDefense ? attack.observations.filter((o) => o.theirKey === lastDefense.theirKey).length : 0
  const first = summary.observations[summary.observations.length - 1]
  const list = ctl.fights.length ? (
    <PhoneBattleList
      rows={ctl.fights}
      label={`${summary.opponent.name}와의 전투`}
      showOpponent={false}
      opponentOf={() => summary.opponent.name}
      onPickOpponent={ctl.pickOpponent}
      matchup={matchupOf(ctl)}
      pageKey={`defense:${ctl.activeSeasonId}:phone-opp-fights`}
      resetKey={`${summary.opponent.id}|${ctl.view}|${JSON.stringify(ctl.filter)}`}
      timeline={timeline}
    />
  ) : (
    <p className="caption">이 상대와 이 조건에 맞는 전투가 없어요.</p>
  )
  return (
    <div className="pscreen psub">
      <SubHead
        title={summary.opponent.name}
        sub={timeline ? [summary.opponent.note, first ? `${shortDateTime(first.time).split(' ')[0]}부터 ${summary.games}판` : null].filter(Boolean).join(' · ') || undefined : summary.opponent.note ? `메모 · ${summary.opponent.note}` : undefined}
        onBack={() => ctl.select(null)}
        action={
          <button type="button" className="btn btn-ghost btn-icon" aria-label="상대 고치기" onClick={() => ctl.onEdit(summary)}>
            <Pencil size={18} aria-hidden />
          </button>
        }
      />
      {ctl.anonNotice(summary)}
      {summary.games === 0 && <p className="notice">이 상대에게 연결한 전투가 아직 없어요. 상대를 정하지 않은 전투에서 이 상대를 고르면 연결돼요.</p>}
      {timeline ? (
        <>
          <div className="card">
            <OpponentKpis summary={summary} />
          </div>
          {attack.games > 0 && <PhonePicks summary={summary} full={ctl.picksFull(summary)} top1 />}
          <FightControls ctl={ctl} counts={viewCounts(opponentFights)} chips />
          {list}
        </>
      ) : (
        <>
          <section className="card psum" aria-label={`${summary.opponent.name} 요약`}>
            <OpponentKpis summary={summary} />
            {lastDefense && (
              <div className="psum-blk">
                <p className="psum-h">
                  <span className="badge badge-defense">방덱</span>
                  <strong>최근 방덱</strong>
                  <span className="caption num">
                    {shortDateTime(lastDefense.time)} · 이 방덱 {lastRun}판
                  </span>
                </p>
                <button type="button" className="psum-team" aria-label="이 방덱을 뚫은 공덱 찾기" onClick={() => ctl.onCounter(lastDefense.theirKey, 'beatDefense', summary.opponent.id)}>
                  <Team teamKey={lastDefense.theirKey} size={32} />
                  <span className="caption psum-team-go">
                    매치업
                    <ChevronRight size={14} aria-hidden />
                  </span>
                </button>
              </div>
            )}
            {attack.games > 0 && <PhonePicks summary={summary} full={ctl.picksFull(summary)} />}
            {defense.games > 0 && (
              <div className="psum-blk">
                <button type="button" className="psum-fold" aria-expanded={decksOpen} onClick={() => setDecksOpen(!decksOpen)}>
                  <span className="badge badge-attack">공덱</span>
                  <strong>나를 공격한 공덱 {new Set(defense.observations.map((o) => o.theirKey)).size}종</strong>
                  <span className="caption">내 방어</span>
                  <span className="num strong">
                    {defense.wins}/{defense.games}
                  </span>
                  <ChevronDown size={16} aria-hidden className={decksOpen ? 'chev open' : 'chev'} />
                </button>
                {decksOpen && ctl.defenseDecks(summary)}
              </div>
            )}
          </section>
          <FightControls ctl={ctl} counts={viewCounts(opponentFights)} />
          {list}
        </>
      )}
    </div>
  )
}

/** 이 상대에게 쓸 덱: 1·2위(A 요약 카드 안) 또는 1위 카드(C), "모두 보기"는 PC와 같은 자세한 목록을 시트로 */
function PhonePicks({ summary, full, top1 = false }: { summary: OpponentSummary; full: ReactNode; top1?: boolean }) {
  const { seasonBattles } = useApp()
  const { owned } = useOwned()
  const [open, setOpen] = useState(false)
  const picks = useMemo(() => picksForOpponent(summary.attack.observations, seasonBattles), [summary, seasonBattles])
  const usable = picks.filter((p) => p.coverage > 0).filter((p) => !owned || missingStudents(p.key, owned).length === 0)
  const decks = new Set(summary.attack.observations.map((o) => o.theirKey)).size
  const sheet = (
    <Dialog open={open} title="이 상대에게 쓸 덱" onClose={() => setOpen(false)}>
      {full}
    </Dialog>
  )
  if (top1) {
    const p = usable[0]
    return (
      <section className="card ppick1" aria-label="이 상대에게 쓸 덱">
        <button type="button" className="ppick1-h" onClick={() => setOpen(true)}>
          <strong>이 상대에게 쓸 덱</strong>
          <span className="caption">1위 · 점수, 승률 아님</span>
          <span className="ppick1-more">
            <span className="num">{usable.length}</span>개
            <ChevronRight size={14} aria-hidden />
          </span>
        </button>
        {p ? (
          <div className="ppick1-r">
            <Team teamKey={p.key} size={24} />
            <span className="caption num">
              근거 {p.battles}판 {p.wins}승
            </span>
            <span className="ppick-score num">
              <strong>{Math.round(p.index * 100)}</strong>
              <small>/100</small>
            </span>
          </div>
        ) : (
          <p className="caption">이 시즌에 이 상대의 방덱을 상대로 한 기록{owned ? '(보유 학생으로 짤 수 있는 덱)' : ''}이 아직 없어요.</p>
        )}
        {sheet}
      </section>
    )
  }
  return (
    <div className="psum-blk">
      <div className="psum-h">
        <strong>이 상대에게 쓸 덱</strong>
        <span className="caption">점수 · 승률 아님</span>
        <button type="button" className="btn btn-ghost btn-sm psum-scope" onClick={() => setOpen(true)}>
          {owned ? '이 시즌 · 보유만' : '이 시즌'}
          <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      {usable.length ? (
        <ol className="ppicks-list">
          {usable.slice(0, 2).map((p, i) => (
            <li key={p.key}>
              <span className="num ppick-rank">{i + 1}</span>
              <Team teamKey={p.key} size={24} />
              <span className="ppick-score num">
                <strong>{Math.round(p.index * 100)}</strong>
                <small>/100</small>
              </span>
              <span className="caption num ppick-ev">
                근거 {p.battles}판 {p.wins}승 {p.battles - p.wins}패 · 검증 {p.perDeck.filter((d) => d.games > 0).length}/{decks}종
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="caption">이 시즌에 이 상대의 방덱과 똑같은 방덱을 상대로 한 기록{owned ? '(보유 학생으로 짤 수 있는 덱)' : ''}이 아직 없어요.</p>
      )}
      {sheet}
    </div>
  )
}

/** 모든 전투 (또는 상대 미정만): 상대는 머리 줄을 눌러 "상대 고르기" 시트에서 (미정이면 다음 미정 전투로 이어서) */
function PhoneAllBattles({ ctl, onClose }: { ctl: OpponentsPhoneCtl; onClose: () => void }) {
  return (
    <div className="pscreen psub">
      <SubHead
        title={ctl.onlyUnlinked ? `상대 미정 ${ctl.unlinked.length}` : '이 시즌 모든 전투'}
        sub={
          ctl.onlyUnlinked ? undefined : (
            <>
              <span className="num">{ctl.seasonFights.length}</span>판 · 상대 미정 <span className="num">{ctl.unlinked.length}</span>
            </>
          )
        }
        onBack={onClose}
      />
      <div className="chips-row" role="group" aria-label="상대">
        <button type="button" className={`chip-btn ${!ctl.onlyUnlinked ? 'active' : ''}`} aria-pressed={!ctl.onlyUnlinked} onClick={() => ctl.setOnlyUnlinked(false)}>
          <Users size={14} aria-hidden />
          모든 상대
        </button>
        <button type="button" className={`chip-btn warn ${ctl.onlyUnlinked ? 'active' : ''}`} aria-pressed={ctl.onlyUnlinked} onClick={() => ctl.setOnlyUnlinked(true)}>
          <TriangleAlert size={14} aria-hidden />
          상대 미정 <span className="num chip-count">{ctl.unlinked.length}</span>
        </button>
        {ctl.unlinked.some((b) => b.image) && (
          <button type="button" className="chip-btn" onClick={ctl.onSortImages}>
            <Images size={14} aria-hidden />
            이미지 보며 상대 정리 <span className="num chip-count">{ctl.unlinked.filter((b) => b.image).length}</span>
          </button>
        )}
      </div>
      <FightControls ctl={ctl} counts={viewCounts(ctl.seasonFights)} />
      {ctl.fights.length ? (
        <PhoneBattleList
          rows={ctl.fights}
          label="이 시즌 전투 기록"
          opponentOf={ctl.opponentName}
          onPickOpponent={ctl.pickOpponent}
          matchup={matchupOf(ctl)}
          pageKey={`defense:${ctl.activeSeasonId}:phone-fights`}
          resetKey={`${ctl.view}|${ctl.onlyUnlinked}|${JSON.stringify(ctl.filter)}`}
        />
      ) : (
        <p className="caption">
          {battleFilterActive(ctl.filter) && ctl.fightsBeforeFilter > 0
            ? '거르기 조건에 맞는 전투가 없어요.'
            : ctl.onlyUnlinked
              ? '상대를 정하지 않은 전투가 없어요.'
              : '이 시즌에 저장한 전투가 아직 없어요. 가져오기에서 스크린샷을 저장해 보세요.'}
        </p>
      )}
    </div>
  )
}

/**
 * 상대 고르기 시트 (시안 04 C ③): 전투 두 줄 · 원본 보기, 상대 고르기(찾기·새 상대·익명이라 빼기), 이 기기에만 저장 안내,
 * 아래 "건너뛰기 · 다음 전투"로 미정 전투를 한 판씩 이어서 고른다
 */
export function OpponentPickSheet({
  battle,
  queue,
  picker,
  onView,
  onMove,
  onClose,
}: {
  battle: BattleRecord | null
  /** 이어서 고를 전투들 (미정 전투). 없으면 이 전투 하나만 */
  queue: BattleRecord[]
  picker: (b: BattleRecord) => ReactNode
  onView: (b: BattleRecord) => void
  onMove: (b: BattleRecord | null) => void
  onClose: () => void
}) {
  const at = battle ? queue.findIndex((b) => b.id === battle.id) : -1
  const next = at >= 0 ? (queue[at + 1] ?? null) : null
  return (
    <Dialog
      open={!!battle}
      title="상대 고르기"
      headerAction={
        battle ? (
          <span className="caption num">
            {shortDateTime(battleTime(battle))}
            {at >= 0 && ` · ${at + 1}/${queue.length}`}
          </span>
        ) : undefined
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={() => (next ? onMove(next) : onClose())}>
            {next ? '건너뛰기' : '닫기'}
          </button>
          <button type="button" className="btn btn-primary pfilter-go" onClick={() => (next ? onMove(next) : onClose())}>
            {next ? '다음 전투' : '마치기'}
            <ChevronRight size={16} aria-hidden />
          </button>
        </>
      }
    >
      {battle && (
        <div className="pfilter-form">
          <div className="pmini prow-mini">
            <div className="pmini-lines">
              <PhoneSide who="나" side={battle.left} size={22} />
              <PhoneSide who="상대" side={battle.right} size={22} />
            </div>
            {battle.image && (
              <button type="button" className="btn btn-secondary btn-icon pmini-thumb" aria-label="원본 보기" onClick={() => onView(battle)}>
                <ImageIcon size={18} aria-hidden />
              </button>
            )}
          </div>
          {picker(battle)}
          <p className="caption plock">
            <Lock size={12} aria-hidden /> 상대 이름과 연결은 이 기기에만 저장해요. 서버로 보내지 않아요.
          </p>
        </div>
      )}
    </Dialog>
  )
}

// ── 내 방덱을 뚫은 덱 (시안 06 B) ─────────────────────
type DeckSort = 'rate' | 'games'
const DECK_SORT: Record<DeckSort, string> = { rate: '승률 낮은 순', games: '판수 많은 순' }
/** 휴대폰 큰 승률은 정수 % (시안) */
const pct0 = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`)

/** 승률 막대 (판수가 적으면 흐리게) */
const RateBar = ({ wins, games, low }: { wins: number; games: number; low: boolean }) => (
  <span className={`pbar ${low ? 'muted' : ''}`} aria-hidden>
    <i style={{ width: `${games ? (wins / games) * 100 : 0}%` }} />
  </span>
)

export function BreakersPhone({ decks }: { decks: DefenseDeck[] }) {
  const { settings, activeSeasonId } = useApp()
  const [pick, setPick] = usePageState<string | null>(activeSeasonId ? `defense:${activeSeasonId}:phone-breaker` : null, null)
  const [sort, setSort] = usePageState<DeckSort>('defense:phone-breaker-sort', 'rate')
  const deck = decks.find((d) => d.key === pick) ?? null
  useBackLayer(!!deck, () => setPick(null))
  useSubScreenScroll(deck ? `deck:${deck.key}` : null)
  const total = decks.reduce((a, d) => ({ games: a.games + d.games, wins: a.wins + d.wins }), { games: 0, wins: 0 })
  // 방덱 이름은 판수 많은 순 번호 (정렬을 바꿔도 그대로)
  const names = useMemo(() => new Map(decks.map((d, i) => [d.key, `방덱 ${i + 1}`])), [decks])
  const sorted = useMemo(
    () => [...decks].sort((a, b) => (sort === 'rate' ? a.wins / a.games - b.wins / b.games || b.games - a.games : b.games - a.games)),
    [decks, sort],
  )
  if (deck) return <BreakerDetail deck={deck} name={names.get(deck.key) ?? '방덱'} onBack={() => setPick(null)} minGames={settings.minGames} />
  const next: DeckSort = sort === 'rate' ? 'games' : 'rate'
  return (
    <div className="pscreen">
      <dl className="card pkpis">
        <div>
          <dt>이 시즌 방어 승률</dt>
          <dd>
            <span className="num">{pct0(total.games ? total.wins / total.games : null)}</span>
            <small className="num">
              {total.wins}/{total.games}
            </small>
          </dd>
        </div>
        <div>
          <dt>뚫린 판</dt>
          <dd className="num">{total.games - total.wins}</dd>
        </div>
        <div>
          <dt>내 방덱</dt>
          <dd className="num">{decks.length}</dd>
        </div>
      </dl>
      <div className="psec-head">
        <h2>
          내 방덱 <span className="num">{decks.length}</span>
        </h2>
        <span className="caption">내 입장</span>
        <button type="button" className="btn btn-ghost btn-sm psort-btn" aria-label={`정렬: ${DECK_SORT[sort]}. 눌러서 ${DECK_SORT[next]}으로`} onClick={() => setSort(next)}>
          <ArrowUpDown size={14} aria-hidden />
          {DECK_SORT[sort]}
        </button>
      </div>
      <ul className="card pdecks">
        {sorted.map((d) => {
          const lost = d.games - d.wins
          const low = d.games < settings.minGames
          return (
            <li key={d.key}>
              <button type="button" className="pdr" onClick={() => setPick(d.key)}>
                <span className="pdr-body">
                  <span className="pdr-t1">
                    <Team teamKey={d.key} size={32} />
                    <span className="pdr-name">{names.get(d.key)}</span>
                  </span>
                  <span className="pdr-t2">
                    <span className="num pdr-v">{pct0(d.games ? d.wins / d.games : null)}</span>
                    <span className="num pdr-ev">
                      {d.wins}/{d.games}
                      {low && <span className="plow"> 적음</span>}
                    </span>
                    <RateBar wins={d.wins} games={d.games} low={low} />
                    <span className={`num pdr-lost ${lost ? '' : 'none'}`}>{lost ? `${lost}판 뚫림` : '다 막음'}</span>
                  </span>
                </span>
                <ChevronRight size={18} aria-hidden className="pdr-chev" />
              </button>
            </li>
          )
        })}
      </ul>
      <p className="caption pfoot-note">
        <Info size={14} aria-hidden />
        <span>
          방어 승률은 그 방덱으로 막은 비율이에요. 최소 판수({settings.minGames}판)보다 적으면 &quot;적음&quot;, 막대도 흐리게.
        </span>
      </p>
    </div>
  )
}

function BreakerDetail({ deck, name, onBack, minGames }: { deck: DefenseDeck; name: string; onBack: () => void; minGames: number }) {
  // 판수가 적은 공덱은 아래로 따로 (1위가 2판짜리 100%가 되지 않게)
  const solid = deck.attackers.filter((a) => a.games >= minGames)
  const thin = deck.attackers.filter((a) => a.games < minGames)
  const rows = [...solid, ...thin]
  const paged = usePagination(rows, PHONE_PAGE, deck.key)
  const lost = deck.games - deck.wins
  return (
    <div className="pscreen psub">
      <SubHead
        title={name}
        sub={
          <>
            내 방덱 · 이 시즌 방어 <span className="num">{deck.games}</span>판
          </>
        }
        onBack={onBack}
      />
      <div className="card pdeck-head">
        <span className="fluid-team">
          <Team teamKey={deck.key} size={52} />
        </span>
        <dl className="pkpis">
          <div>
            <dt>내 방어 승률</dt>
            <dd>
              <span className="num">{pct0(deck.games ? deck.wins / deck.games : null)}</span>
              <small className="num">
                {deck.wins}/{deck.games}
              </small>
            </dd>
          </div>
          <div>
            <dt>뚫린 판</dt>
            <dd className={`num ${lost ? 'lose-text' : ''}`}>{lost}</dd>
          </div>
          <div>
            <dt>만난 공덱</dt>
            <dd className="num">{deck.attackers.length}</dd>
          </div>
        </dl>
      </div>
      <div className="psec-head">
        <h2>뚫은 공덱 순위</h2>
        <span className="caption">그쪽 승률 = 내가 뚫린 비율</span>
        <InfoTip label="그쪽 승률">이 방덱과 만난 판 중 공격한 쪽이 이긴 비율이에요. 위에 있을수록 이 방덱을 잘 뚫었어요.</InfoTip>
      </div>
      <ol className="card pranks" id="phone-breakers">
        {paged.rows.map((a, i) => {
          const rank = paged.page * paged.size + i
          const low = a.games < minGames
          return (
            <li key={a.key}>
              {rank === solid.length && thin.length > 0 && (
                <p className="plow-h">
                  판수가 적은 공덱 · {minGames}판 미만
                </p>
              )}
              <div className="prk">
                <span className={`num prk-n ${rank === 0 && !low ? 'first' : ''}`}>{rank + 1}</span>
                <span className="prk-mid">
                  <Team teamKey={a.key} size={22} />
                  <span className="caption num">
                    마지막 {shortDateTime(a.lastSeen)} · {a.wins ? `${a.wins}판 뚫림` : '다 막음'}
                  </span>
                </span>
                <span className="prk-rt">
                  <span className="num prk-v">{pct0(a.games ? a.wins / a.games : null)}</span>
                  <span className="num prk-ev">
                    {a.wins}/{a.games}
                    {low && <span className="plow"> 적음</span>}
                  </span>
                </span>
              </div>
            </li>
          )
        })}
      </ol>
      <Pager {...paged} label="공격덱" targetId="phone-breakers" />
    </div>
  )
}
