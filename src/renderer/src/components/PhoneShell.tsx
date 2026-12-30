// 휴대폰 앱 틀 (사용자 결정 2026-10-21, 시안 "00 앱 틀 C 화면 이름 메뉴"): 아래 막대 없이 화면을 끝까지 내용에 쓴다.
// - 위쪽 막대: 화면 이름(누르면 모든 화면 메뉴) + 시즌 알약(시즌 화면에서만, 누르면 시즌 시트) + 당번 얼굴(components/DutyPhone.tsx)
// - 메뉴: 위쪽 막대 밑으로 펼쳐진다. 시즌 줄 · 기록 / 통계 / 관리 묶음(줄마다 한 줄 설명과 숫자: 확인 n, 조합 수, 학생 수, 보유) · 동기화 상태.
//   커뮤니티 링크와 버전은 설정 화면에 (시안 C에는 메뉴에 없다)
// - 가져오기: 오른쪽 아래 떠 있는 버튼 (가져오기 화면에서는 숨김)

import { useMemo, type ReactNode } from 'react'
import { CalendarDays, ChevronDown, ChevronUp, ImagePlus } from 'lucide-react'
import { compositionKey } from '../../../shared/stats'
import { useApp } from '../lib/store'
import { useOwned } from '../lib/owned'
import { useImportPending } from '../lib/importStatus'
import { seasonPeriod } from '../lib/format'
import { seasonPillLabel } from './SeasonTabs'
import { Dialog } from './ui'
import { DutyFace } from './DutyPhone'

export type PhoneNavItem = { id: string; label: string; icon: typeof ImagePlus; seasonal: boolean }

/** 메뉴 묶음과 줄 설명 */
const GROUPS: Array<{ title: string; ids: string[] }> = [
  { title: '기록', ids: ['import', 'defense'] },
  { title: '통계', ids: ['compositions', 'students', 'shared'] },
  { title: '관리', ids: ['roster', 'gacha', 'settings', 'admin'] },
]
const DESC: Record<string, string> = {
  import: '리포트 스크린샷 기록',
  defense: '상대·기록 · 매치업 찾기 · 뚫은 덱',
  compositions: '덱별 공격·방어 승률',
  students: '학생별 등장·승률',
  shared: '여러 사람 기록 합계',
  gacha: '한 명 뽑아 모집 대사 보기',
  admin: '시즌 · 별칭 · 예산 · 공유 상한 · 권한',
}

export function PhoneBar({
  title,
  seasonal,
  menuOpen,
  onMenu,
  onSeason,
}: {
  title: string
  seasonal: boolean
  menuOpen: boolean
  onMenu: () => void
  onSeason: () => void
}) {
  const { seasons, activeSeasonId, settings } = useApp()
  const active = seasons.find((s) => s.id === activeSeasonId) ?? null
  return (
    <header className="phone-bar">
      <button type="button" className="phone-switch" aria-haspopup="dialog" aria-expanded={menuOpen} aria-label={`${title}, 화면 메뉴`} onClick={onMenu}>
        <span className="phone-switch-title">{title}</span>
        <ChevronDown size={18} aria-hidden className={menuOpen ? 'chev open' : 'chev'} />
      </button>
      {seasonal && active && (
        <button type="button" className={`season-pill ${active.kind === 'legacy' ? '' : 'official'}`} aria-label={`시즌 ${active.name}, ${active.count}판. 바꾸기`} onClick={onSeason}>
          {active.current ? <span className="season-live" aria-hidden /> : <CalendarDays size={14} aria-hidden />}
          <span className="season-pill-name">{seasonPillLabel(active, settings.server)}</span>
          <span className="num season-pill-count">{active.count}</span>
          <ChevronDown size={14} aria-hidden />
        </button>
      )}
      <DutyFace />
    </header>
  )
}

export function PhoneMenu({
  open,
  title,
  onClose,
  nav,
  current,
  onPick,
  syncText,
}: {
  open: boolean
  /** 지금 화면 이름 (메뉴 맨 위 줄이 위쪽 막대를 이어 받는다) */
  title: string
  onClose: () => void
  nav: PhoneNavItem[]
  current: string
  onPick: (id: string) => void
  /** 동기화 상태 한 줄 (웹에서 로그인 기능이 켜져 있을 때) */
  syncText: ReactNode
}) {
  const { seasons, activeSeasonId, setActiveSeasonId, settings, roster, seasonBattles } = useApp()
  const { owned } = useOwned()
  const pending = useImportPending()
  // 줄 끝 숫자: 이 시즌의 조합 수·학생 수 (가기 전에 상태를 본다)
  const counts = useMemo(() => {
    if (!open) return null
    const teams = new Set<string>()
    const students = new Set<string>()
    for (const b of seasonBattles)
      for (const side of [b.left, b.right]) {
        teams.add(compositionKey(side))
        for (const s of side.slots) if (s.studentKey) students.add(s.studentKey)
      }
    return { compositions: teams.size, students: students.size }
  }, [open, seasonBattles])
  const count = (id: string): ReactNode => {
    if (id === 'import' && pending > 0) return <span className="badge badge-warning">확인 {pending}</span>
    if (id === 'compositions' && counts?.compositions) return <span className="num phone-menu-n">{counts.compositions}</span>
    if (id === 'students' && counts?.students) return <span className="num phone-menu-n">{counts.students}</span>
    if (id === 'roster' && !roster.students.length) return <span className="badge badge-warning">동기화</span>
    return null
  }
  const desc = (id: string): ReactNode => {
    if (id === 'roster') return roster.students.length ? `보유 ${owned?.size ?? 0} / ${roster.students.length}` : '명부 동기화가 필요해요'
    if (id === 'settings') return syncText ?? '화면 · 인식 · 백업'
    return DESC[id]
  }
  return (
    <Dialog open={open} title="화면 메뉴" variant="drop" hideTitle onClose={onClose}>
      <div className="phone-menu-bar">
        <button type="button" className="phone-switch" aria-label={`${title}, 화면 메뉴 닫기`} onClick={onClose}>
          <span className="phone-switch-title">{title}</span>
          <ChevronUp size={18} aria-hidden className="chev" />
        </button>
      </div>
      <nav className="phone-menu" aria-label="주 메뉴">
        {seasons.length > 0 && (
          <section className="phone-menu-group" aria-label="시즌">
            <h3 className="phone-menu-label">시즌</h3>
            <div className="phone-menu-seasons" role="group" aria-label="시즌">
              {seasons.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`phone-season ${s.id === activeSeasonId ? 'active' : ''}`}
                  aria-pressed={s.id === activeSeasonId}
                  onClick={() => setActiveSeasonId(s.id)}
                >
                  <span className="phone-season-name">
                    {s.current && <span className="season-live" aria-hidden />}
                    {seasonPillLabel(s, settings.server)}
                  </span>
                  <span className="caption num">
                    {s.kind !== 'legacy' && !s.unknown && (s.startsOn || s.endsOn) ? `${seasonPeriod(s.startsOn, s.endsOn)} · ` : ''}
                    {s.count}판{s.id === activeSeasonId ? ' · 지금' : ''}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
        {GROUPS.map((g) => {
          const items = g.ids.map((id) => nav.find((n) => n.id === id)).filter((n): n is PhoneNavItem => !!n)
          if (!items.length) return null
          return (
            <section key={g.title} className="phone-menu-group" aria-label={g.title}>
              <h3 className="phone-menu-label">{g.title}</h3>
              <ul>
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className={`phone-menu-item ${current === n.id ? 'active' : ''}`}
                      aria-current={current === n.id ? 'page' : undefined}
                      onClick={() => onPick(n.id)}
                    >
                      <span className="phone-menu-icon" aria-hidden>
                        <n.icon size={18} />
                      </span>
                      <span className="phone-menu-text">
                        <span className="phone-menu-name">{n.label}</span>
                        <span className="phone-menu-desc">{desc(n.id)}</span>
                      </span>
                      {count(n.id)}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </nav>
    </Dialog>
  )
}

/** 어느 화면에서든 리포트 가져오기 (가져오기 화면에서는 그리지 않는다) */
export function ImportFab({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="phone-fab" onClick={onClick}>
      <ImagePlus size={20} aria-hidden />
      가져오기
    </button>
  )
}
