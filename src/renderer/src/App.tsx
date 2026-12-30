import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BookUser,
  CalendarCog,
  Cloud,
  CloudOff,
  ExternalLink,
  Globe,
  ImagePlus,
  Layers,
  MessagesSquare,
  RefreshCw,
  Settings,
  ShieldHalf,
  Sparkles,
  TriangleAlert,
  Users,
} from 'lucide-react'
import { useApp } from './lib/store'
import { onNavigate } from './lib/nav'
import { COMMUNITY_URL, PROJECT_URL } from '../../shared/constants'
import { SeasonSheet, SeasonTabs } from './components/SeasonTabs'
import { DutyCorner } from './components/Duty'
import { ImportFab, PhoneBar, PhoneMenu } from './components/PhoneShell'
import { usePhone, usePhoneAttribute } from './lib/phone'
import { handleBackPop, takeGuard } from './lib/backLayers'
import { BetaBadge, Dialog, GitHubMark, PageToasts, Spinner, isDialogOpen } from './components/ui'
import { restoreScroll } from './lib/pageState'
import { ImportPage } from './pages/ImportPage'
import { CompositionsPage } from './pages/CompositionsPage'
import { StudentsPage } from './pages/StudentsPage'
import { RosterPage } from './pages/RosterPage'
import { SettingsPage } from './pages/SettingsPage'
import { AdminPage } from './pages/AdminPage'
import { SharedStatsPage } from './pages/SharedStatsPage'
import { DefensePage } from './pages/DefensePage'
import { GachaPage } from './pages/GachaPage'
import { SeasonRecapDialog, useSeasonEndNotice } from './components/SeasonRecap'
import { useBondUpCards } from './lib/victory'
import { GiftDialog } from './components/GiftDialog'

type PageId = 'import' | 'compositions' | 'students' | 'defense' | 'shared' | 'roster' | 'gacha' | 'settings' | 'admin'
const PAGE_IDS: PageId[] = ['import', 'compositions', 'students', 'defense', 'shared', 'roster', 'gacha', 'settings', 'admin']

/**
 * 화면 이동 기록 (사용자 요청, 2026-10-20): 화면을 바꾸면 주소에 "#/화면" 하나만 남겨 웹의 뒤로·앞으로(데스크톱은 마우스 뒤로 버튼)가 된다.
 * 주소에는 화면 이름만 두고 상대 이름·검색어 같은 것은 넣지 않는다. 처음 열 때는 아는 화면 이름만 받는다
 */
const pageFromHash = (): PageId | null => {
  const m = /^#\/([a-z]+)$/.exec(window.location.hash)
  return m && (PAGE_IDS as string[]).includes(m[1]) ? (m[1] as PageId) : null
}
const hashOf = (p: PageId) => `#/${p}`
/** 화면마다 마지막 스크롤 (돌아왔을 때 이어서) */
const scrollOf = new Map<PageId, number>()
type NavItem = { id: PageId; label: string; icon: typeof ImagePlus; seasonal: boolean }

/** 권한 목록에서 관리자로 정한 계정(과 설정의 주인)에만 보인다 */
const ADMIN_NAV: NavItem = { id: 'admin', label: '관리', icon: CalendarCog, seasonal: false }

const NAV: NavItem[] = [
  { id: 'import', label: '가져오기', icon: ImagePlus, seasonal: true },
  { id: 'compositions', label: '조합 통계', icon: Layers, seasonal: true },
  { id: 'students', label: '학생 리포트', icon: Users, seasonal: true },
  // 상대별 방덱·카운터·내 방덱을 뚫은 덱 (내 기록만, 기기 안에서 계산)
  { id: 'defense', label: '대전 분석', icon: ShieldHalf, seasonal: true },
  // 여러 사람이 공유한 기록의 집계 (로그인 없이 누구나)
  { id: 'shared', label: '공유 통계', icon: Globe, seasonal: true },
  { id: 'roster', label: '학생 명부', icon: BookUser, seasonal: false },
  // 학생 한 명을 뽑아 모집 대사와 함께 (당번으로 세울 수 있다)
  { id: 'gacha', label: '학생 뽑기', icon: Sparkles, seasonal: false },
  { id: 'settings', label: '설정', icon: Settings, seasonal: false },
]

export function App() {
  const { ready, loadError, reload, roster, cloud } = useApp()
  const [page, setPageState] = useState<PageId>(() => pageFromHash() ?? 'import')
  const [retrying, setRetrying] = useState(false)
  const pageRef = useRef(page)
  pageRef.current = page
  const mainRef = useRef<HTMLDivElement>(null)
  /** 기록 안에서의 순번 (뒤로·앞으로 중 어느 쪽인지 알려고) */
  const indexRef = useRef(0)
  /** 대화상자 때문에 되돌린 이동이 다시 불러오는 popstate는 건너뛴다 */
  const undoing = useRef(false)
  /** 사용자가 고른 화면 이동: 기록을 하나 남긴다 (뒤로가기로 되돌아올 때는 남기지 않는다) */
  const setPage = useCallback((p: PageId) => {
    if (p === pageRef.current) return
    scrollOf.set(pageRef.current, mainRef.current?.scrollTop ?? 0)
    indexRef.current++
    // 휴대폰에서 메뉴·시트가 열린 채 옮기면 그 뒤로가기 지킴이 칸을 새 화면 기록으로 쓴다 (lib/backLayers)
    if (takeGuard()) window.history.replaceState({ page: p, i: indexRef.current }, '', hashOf(p))
    else window.history.pushState({ page: p, i: indexRef.current }, '', hashOf(p))
    setPageState(p)
  }, [])
  useSeasonEndNotice()
  useBondUpCards()
  // 처음 연 화면을 기록의 시작으로
  useEffect(() => {
    window.history.replaceState({ page: pageRef.current, i: 0 }, '', hashOf(pageRef.current))
  }, [])
  // 뒤로·앞으로: 대화상자가 열려 있으면(저장 중일 수 있다) 화면을 바꾸지 않고 반대로 한 칸 되돌린다(앞으로 기록은 남는다)
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      // 휴대폰: 뒤로가기는 시트·대화상자·화면 안 상세부터 닫는다
      if (handleBackPop()) return
      const i = typeof (e.state as { i?: unknown } | null)?.i === 'number' ? ((e.state as { i: number }).i) : 0
      if (undoing.current) {
        undoing.current = false
        indexRef.current = i
        return
      }
      if (isDialogOpen()) {
        undoing.current = true
        window.history.go(i < indexRef.current ? 1 : -1)
        return
      }
      indexRef.current = i
      scrollOf.set(pageRef.current, mainRef.current?.scrollTop ?? 0)
      setPageState(pageFromHash() ?? 'import')
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  // 다른 화면이 화면 전환을 부탁할 때 (기여자 보기 → 관리)
  useEffect(() => onNavigate((p) => (PAGE_IDS as string[]).includes(p) && setPage(p as PageId)), [setPage])
  const nav = cloud?.isAdmin ? [...NAV.slice(0, -1), ADMIN_NAV, NAV[NAV.length - 1]] : NAV
  // 휴대폰(웹 900px 이하): 왼쪽 메뉴·시즌 줄 대신 위쪽 막대 + 화면 메뉴 + 시즌 시트 + 가져오기 버튼
  const phone = usePhone()
  usePhoneAttribute(phone)
  const [menuOpen, setMenuOpen] = useState(false)
  const [seasonOpen, setSeasonOpen] = useState(false)
  // 관리자 화면에 있다가 로그아웃하면 첫 화면으로
  const current = nav.find((n) => n.id === page) ?? nav[0]
  // 로그인할 수 없는 판(cloud 없음)에서 주소가 관리 화면이면 첫 화면으로 맞춘다. 로그인 확인 전에는 관리자인지 몰라 그대로 두고,
  // 관리자가 아니면 첫 화면을 보여 준다(위의 current)
  useEffect(() => {
    if (page === 'admin' && !window.api.cloud) {
      window.history.replaceState({ page: 'import', i: indexRef.current }, '', hashOf('import'))
      setPageState('import')
    }
  }, [page])
  // 돌아온 화면은 떠날 때의 스크롤에서 (화면 안의 창은 각 화면이 기억한다). 내용이 늦게 차도 그 높이가 되면 맞춘다
  useLayoutEffect(() => {
    if (mainRef.current) restoreScroll(mainRef.current, scrollOf.get(current.id) ?? 0)
  }, [current.id])

  if (loadError) {
    return (
      <div className="boot">
        <div className="boot-error" role="alert">
          <TriangleAlert size={32} aria-hidden />
          <h1>데이터를 불러오지 못했어요</h1>
          <p className="muted">{loadError}</p>
          <button
            type="button"
            className="btn btn-primary"
            disabled={retrying}
            onClick={() => {
              setRetrying(true)
              void reload().finally(() => setRetrying(false))
            }}
          >
            {retrying ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
            다시 시도
          </button>
        </div>
      </div>
    )
  }

  if (!ready) {
    return (
      <div className="boot">
        <Spinner label="불러오는 중" />
      </div>
    )
  }

  const syncLabel =
    cloud && cloud.status !== 'off'
      ? cloud.status === 'signed-out'
        ? `로그인 안 함 · ${window.api.platform === 'web' ? '이 브라우저' : '이 PC'}에만 저장`
        : cloud.status === 'syncing'
          ? '동기화 중…'
          : cloud.status === 'error'
            ? '동기화 실패 · 다시 시도할게요'
            : cloud.status === 'account-mismatch'
              ? '계정 확인이 필요해요'
              : `동기화됨${cloud.lastSyncedAt ? ` · ${new Date(cloud.lastSyncedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}` : ''}`
      : null
  const syncText =
    cloud && syncLabel ? (
      <>
        {cloud.status === 'signed-out' ? <CloudOff size={14} aria-hidden /> : <Cloud size={14} aria-hidden />}
        <span role="status">{syncLabel}</span>
      </>
    ) : null

  // 휴대폰과 PC가 같은 자리(첫째 = 위쪽 막대/왼쪽 메뉴, 둘째 = main)를 써서, 폭이 바뀌어도 화면(가져오기 대기열 등)이 다시 만들어지지 않는다
  return (
    <div className={`shell ${phone ? 'phone' : ''}`}>
      {phone ? (
        <PhoneBar title={current.label} seasonal={current.seasonal} menuOpen={menuOpen} onMenu={() => setMenuOpen((o) => !o)} onSeason={() => setSeasonOpen(true)} />
      ) : (
      <nav className="sidebar" aria-label="주 메뉴">
        <div className="brand">
          <span className="brand-name">
            <span className="brand-title">BA Plana Report</span>
            <BetaBadge />
          </span>
          <span className="caption">전술대항전 분석기</span>
        </div>
        <ul>
          {nav.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                className={`nav-item ${current.id === n.id ? 'active' : ''}`}
                aria-current={current.id === n.id ? 'page' : undefined}
                onClick={() => setPage(n.id)}
                title={n.label}
              >
                <n.icon size={18} aria-hidden />
                <span className="nav-label">{n.label}</span>
                {n.id === 'roster' && !roster.students.length && (
                  <>
                    <span className="nav-dot" aria-hidden />
                    <span className="visually-hidden">동기화 필요</span>
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
        {/* 당번: 메뉴와 바닥글 사이 빈 곳 (바로 다음 형제가 바닥글이어야 한다: 그림이 바닥글 뒤까지 내려간다) */}
        <DutyCorner />
        <div className="sidebar-footer">
          {COMMUNITY_URL && (
            <a className="sidebar-community" href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer" title="BA Plana Report Discord 서버 (새 창)">
              <MessagesSquare size={16} aria-hidden />
              <span className="sidebar-community-label">Discord 서버</span>
              <ExternalLink size={12} aria-hidden className="sidebar-community-ext" />
            </a>
          )}
          <a className="sidebar-community" href={PROJECT_URL} target="_blank" rel="noopener noreferrer" title="BA Plana Report GitHub: 내려받기·사용 안내 (새 창)">
            <GitHubMark size={16} />
            <span className="sidebar-community-label">GitHub</span>
            <ExternalLink size={12} aria-hidden className="sidebar-community-ext" />
          </a>
        {syncText && (
          <button type="button" className="sidebar-status" onClick={() => setPage('settings')} title={`${syncLabel} · 계정과 동기화 설정`}>
            {syncText}
          </button>
        )}
        </div>
      </nav>
      )}
      <main className="main">
        {!phone && current.seasonal && <SeasonTabs />}
        <div className={`main-content ${phone && current.id !== 'import' ? 'with-fab' : ''}`} ref={mainRef}>
          <ImportPage active={current.id === 'import'} />
          {current.id === 'compositions' && <CompositionsPage />}
          {current.id === 'students' && <StudentsPage />}
          {current.id === 'defense' && <DefensePage />}
          {current.id === 'shared' && <SharedStatsPage />}
          {current.id === 'roster' && <RosterPage />}
          {current.id === 'gacha' && <GachaPage />}
          {current.id === 'settings' && <SettingsPage />}
          {current.id === 'admin' && <AdminPage />}
        </div>
      </main>
      {phone && (
        <>
          {current.id !== 'import' && <ImportFab onClick={() => setPage('import')} />}
          <PhoneMenu
            open={menuOpen}
            title={current.label}
            onClose={() => setMenuOpen(false)}
            nav={nav}
            current={current.id}
            onPick={(id) => {
              setPage(id as PageId)
              setMenuOpen(false)
            }}
            syncText={syncText}
          />
          <SeasonSheet open={seasonOpen} onClose={() => setSeasonOpen(false)} />
        </>
      )}
      <PageToasts />
      <SeasonRecapDialog />
      <GiftDialog />
      <BetaNotice />
    </div>
  )
}

/** 이 브라우저에서 베타 안내를 봤는지 (사이트 저장소, 바뀌면 다시 보여 주려면 값을 올린다) */
const BETA_NOTICE_KEY = 'ba.betaNotice'
const BETA_NOTICE_VERSION = '1'

/**
 * 웹: 사이트에 처음 들어오면 한 번, 아직 베타라는 걸 알린다. 닫으면(확인·Esc·바깥) 이 브라우저에 기억한다.
 * 저장소가 막힌 브라우저(사생활 보호 창 등)에서는 기억하지 못해 열 때마다 보인다. 데스크톱 앱은 이름 옆 BETA 표시만
 */
function BetaNotice() {
  const [open, setOpen] = useState(() => {
    if (window.api.platform !== 'web') return false
    try {
      return localStorage.getItem(BETA_NOTICE_KEY) !== BETA_NOTICE_VERSION
    } catch {
      return true
    }
  })
  const close = () => {
    try {
      localStorage.setItem(BETA_NOTICE_KEY, BETA_NOTICE_VERSION)
    } catch {
      // 기억하지 못하면 다음에 다시 보일 뿐이다
    }
    setOpen(false)
  }
  return (
    <Dialog
      open={open}
      title="아직 베타 버전이에요"
      onClose={close}
      footer={
        <button type="button" className="btn btn-primary" onClick={close}>
          확인했어요
        </button>
      }
    >
      <div className="beta-notice">
        <p>BA Plana Report는 아직 베타(0.x) 버전이에요. 써 보시기 전에 아래를 알아 두세요.</p>
        <ul>
          <li>기능과 화면이 자주 바뀌고, 예상하지 못한 문제가 있을 수 있어요.</li>
          <li>공유 통계·기대 승률 같은 숫자는 기록이 쌓일수록 정확해져요. 지금은 참고로만 봐 주세요.</li>
          <li>
            기록은 이 브라우저에 저장돼요. <strong>설정 → 백업 파일 만들기</strong>로 가끔 백업해 두세요. Discord로 로그인하면 서버에도 저장돼요.
          </li>
          <li>
            문제를 발견하거나 의견이 있으면{' '}
            {COMMUNITY_URL ? (
              <a href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer">
                Discord 서버
              </a>
            ) : (
              <a href={PROJECT_URL} target="_blank" rel="noopener noreferrer">
                GitHub 저장소
              </a>
            )}
            로 알려 주세요.
          </li>
        </ul>
      </div>
    </Dialog>
  )
}
