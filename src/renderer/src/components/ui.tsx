// 여러 화면에서 쓰는 작은 구성 요소들.

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsUpDown, CircleCheck, CircleHelp, CircleX, Heart, Info, LoaderCircle, Minus, Plus, Shield, Swords, X } from 'lucide-react'
import type { Outcome, Role, RosterStudent } from '../../../shared/types'
import { type ExpectedWL, expectedLevel } from '../../../shared/stats'
import { currentDataVersion, dataUrl } from '../../../preload/api'
import type { Rect } from '../../../engine/image'
import { REF_H, REF_W } from '../../../engine/layout'
import { outcomeLabel, pct, roleLabel } from '../lib/format'
import { useApp, type Toast, type VictoryToast } from '../lib/store'
import { PortraitCrop } from './PortraitCrop'
import { iconPath } from '../../../shared/roster'
import { useBackLayer } from '../lib/backLayers'
import { MomoTalk } from './MomoTalk'
import { RecapNotice } from './RecapNotice'

/**
 * 작은 정수 입력: 브라우저 기본 위아래 버튼 대신 옆에 −/+ 버튼 (누르기 쉽고 테마 색을 따른다).
 * 칸에 직접 적거나 위아래 화살표 키로도 바꿀 수 있다
 */
export function NumberStepper({ id, label, value, min, max, onChange }: { id: string; label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)))
  return (
    <span className="stepper">
      <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`${label} 줄이기`} disabled={value <= min} onClick={() => onChange(clamp(value - 1))}>
        <Minus size={14} aria-hidden />
      </button>
      <input
        id={id}
        className="input num"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(clamp(Number(e.target.value) || min))}
      />
      <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={`${label} 늘리기`} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}>
        <Plus size={14} aria-hidden />
      </button>
    </span>
  )
}

/** GitHub 마크 (Primer Octicons mark-github, MIT). lucide에는 브랜드 아이콘이 없어서 직접 넣는다 */
export function GitHubMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden focusable="false">
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner" role="status">
      <LoaderCircle size={16} aria-hidden className="spin" />
      {label && <span>{label}</span>}
    </span>
  )
}

export function RoleBadge({ role }: { role: Role }) {
  return (
    <span className={`badge badge-${role}`}>
      {role === 'attack' ? <Swords size={12} aria-hidden /> : <Shield size={12} aria-hidden />}
      {roleLabel[role]}
    </span>
  )
}

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  return <span className={`badge badge-${outcome}`}>{outcomeLabel[outcome]}</span>
}

/**
 * 지표 기준: 누구의 기록을, 누구 입장에서 센 숫자인지. 화면마다 도구 막대에 늘 보인다 (조합 통계·학생 리포트는 "편" 선택이 같은 일을 한다).
 * 자세한 설명은 옆의 물음표로
 */
export function ScopeBadge({ text, detail }: { text: string; detail: ReactNode }) {
  return (
    <span className="scope">
      <span className="badge badge-neutral scope-badge">기준 · {text}</span>
      <InfoTip label="기준">{detail}</InfoTip>
    </span>
  )
}

/**
 * 물음표 도움말: 설명이 필요한 머리글·필터·기준 옆의 작은 ? 버튼 (마우스를 올리면 뜨는 title 대신, 사용자 결정 2026-10-20).
 * 마우스를 올리면 잠깐 보이고, 누르면(키보드 포함) 고정된다. 바깥을 누르거나 Esc, 다른 곳으로 Tab하면 닫힌다.
 * 설명 카드는 popover(최상위 층)로 띄워 표의 스크롤 칸·대화상자에 잘리지 않고, 화면 읽기 프로그램에는 버튼의 설명으로 늘 읽힌다.
 * id를 주면 그 id로 카드를 만든다 (정렬 머리글 버튼도 같은 설명을 가리키게)
 */
export function InfoTip({ label, children, id: givenId }: { label: string; children: ReactNode; id?: string }) {
  const ownId = useId()
  const id = givenId ?? ownId
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(false)
  const [hover, setHover] = useState(false)
  const leaveTimer = useRef<number | undefined>(undefined)
  const open = pinned || hover
  const enter = () => {
    window.clearTimeout(leaveTimer.current)
    setHover(true)
  }
  // 버튼에서 카드로 옮겨 가는 동안 닫히지 않게 조금 기다린다
  const leave = () => {
    window.clearTimeout(leaveTimer.current)
    leaveTimer.current = window.setTimeout(() => setHover(false), 150)
  }
  useEffect(() => () => window.clearTimeout(leaveTimer.current), [])
  useLayoutEffect(() => {
    const p = pop.current
    const b = btn.current
    if (!p || !b || typeof p.showPopover !== 'function') return
    if (!open) {
      if (p.matches(':popover-open')) p.hidePopover()
      return
    }
    if (!p.matches(':popover-open')) p.showPopover()
    const place = () => {
      const r = b.getBoundingClientRect()
      const w = p.offsetWidth
      const h = p.offsetHeight
      const left = Math.max(8, Math.min(r.left - 12, window.innerWidth - w - 8))
      const below = r.bottom + 6
      const top = below + h > window.innerHeight - 8 && r.top - h - 6 >= 8 ? r.top - h - 6 : below
      p.style.left = `${left}px`
      p.style.top = `${top}px`
    }
    place()
    // 화면이 움직이면 버튼에서 떨어져 보이므로 닫는다 (카드 안 스크롤은 그대로)
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && p.contains(e.target)) return
      setPinned(false)
      setHover(false)
    }
    window.addEventListener('resize', place)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [open])
  // 고정된 동안 바깥을 누르면 닫는다
  useEffect(() => {
    if (!pinned) return
    const down = (e: PointerEvent) => {
      const t = e.target as Node
      if (!btn.current?.contains(t) && !pop.current?.contains(t)) setPinned(false)
    }
    document.addEventListener('pointerdown', down, true)
    return () => document.removeEventListener('pointerdown', down, true)
  }, [pinned])
  // 열려 있으면(마우스로 잠깐 연 것도) Esc로 닫는다. 대화상자 안이어도 Esc는 카드만 닫는다 (WCAG 1.4.13)
  useEffect(() => {
    if (!open) return
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      const refocus = pinned
      setPinned(false)
      setHover(false)
      if (refocus) btn.current?.focus()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [open, pinned])
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`info-tip ${open ? 'open' : ''}`}
        aria-label={`${label} 설명`}
        aria-expanded={pinned}
        aria-describedby={id}
        onClick={(e) => {
          // 정렬 머리글 안에서 눌러도 정렬하지 않는다
          e.stopPropagation()
          setPinned((v) => !v)
        }}
        onBlur={(e) => {
          if (e.relatedTarget && !pop.current?.contains(e.relatedTarget as Node)) {
            setPinned(false)
            setHover(false)
          }
        }}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        <CircleHelp size={14} aria-hidden />
      </button>
      <div ref={pop} id={id} popover="manual" role="tooltip" className="info-pop" onMouseEnter={enter} onMouseLeave={leave} onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </>
  )
}

/** 공유 통계에서 기록한 사람이 최소 인원보다 적어 운영자(사이트 주인) 기록만으로 보여 주는 줄 (worker/stats.ts). 설명은 화면 위 공유 통계 기준 물음표에 */
export function OwnerOnlyBadge() {
  return (
    <span className="badge badge-neutral">
      운영자 기록
    </span>
  )
}

/** 정식 버전(1.0) 전이라 앱 이름과 버전 옆에 붙인다 (사용자 결정 2026-10-19: 기록이 충분히 쌓이면 메이저 버전으로 올리며 뗀다) */
export function BetaBadge() {
  return (
    <span className="badge badge-beta" title="정식 출시 전 베타 버전이에요. 기록이 충분히 쌓이면 1.0으로 올려요.">
      BETA
    </span>
  )
}

/** 학생 아이콘. 명부에 없으면 이름 첫 글자 */
export function StudentIcon({ student, size = 32 }: { student: RosterStudent | undefined; size?: number }) {
  if (!student) {
    return (
      <span className="student-icon empty" style={{ width: size, height: size }} aria-label="비어 있음">
        –
      </span>
    )
  }
  return (
    <img
      className="student-icon"
      src={dataUrl(student.icons[0])}
      width={size}
      height={size}
      alt={student.name}
      title={student.name}
      loading="lazy"
      draggable={false}
    />
  )
}

export function StudentChip({ studentKey, size = 28, showName = true }: { studentKey: string | null; size?: number; showName?: boolean }) {
  const { studentsByKey } = useApp()
  const s = studentKey ? studentsByKey.get(studentKey) : undefined
  return (
    <span className="student-chip">
      <StudentIcon student={s} size={size} />
      {showName && <span className="student-chip-name">{s?.name ?? (studentKey ? `#${studentKey}` : '빈칸')}</span>}
    </span>
  )
}

/** 조합 표시: 스트라이커 4명(순서대로) | 스페셜 2명. 아이콘만 보이므로 이름은 화면 낭독기용 글자로도 넣는다 */
export function TeamStrip({ strikers, specials, size = 28 }: { strikers: (string | null)[]; specials: (string | null)[]; size?: number }) {
  const { studentsByKey } = useApp()
  const key = (k: string | null) => (k === '-' ? null : k)
  const name = (k: string | null) => (key(k) ? (studentsByKey.get(key(k)!)?.name ?? '알 수 없음') : '빈칸')
  return (
    <span className="team-strip">
      <span className="visually-hidden">
        STRIKER {strikers.map(name).join(', ')} / SPECIAL {specials.map(name).join(', ')}
      </span>
      <span className="team-group" aria-hidden>
        {strikers.map((k, i) => (
          <StudentChip key={i} studentKey={key(k)} size={size} showName={false} />
        ))}
      </span>
      <span className="team-divider" aria-hidden />
      <span className="team-group" aria-hidden>
        {specials.map((k, i) => (
          <StudentChip key={i} studentKey={key(k)} size={size} showName={false} />
        ))}
      </span>
    </span>
  )
}

/** 조합 이름 목록 (펼쳐 보기용) */
export function TeamNames({ strikers, specials }: { strikers: (string | null)[]; specials: (string | null)[] }) {
  const key = (k: string | null) => (k === '-' ? null : k)
  return (
    <div className="team-names">
      <div>
        <span className="team-names-label striker">STRIKER</span>
        <ol className="team-names-list">
          {strikers.map((k, i) => (
            <li key={i}>
              <StudentChip studentKey={key(k)} size={24} />
            </li>
          ))}
        </ol>
      </div>
      <div>
        <span className="team-names-label special">SPECIAL</span>
        <ul className="team-names-list">
          {specials.map((k, i) => (
            <li key={i}>
              <StudentChip studentKey={key(k)} size={24} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** 승률 셀: 숫자가 의미를 담고, 막대는 보조. 판수가 기준보다 적으면 글자로도 알린다 */
export function WinRateCell({ wins, games, minGames }: { wins: number; games: number; minGames: number }) {
  const rate = games ? wins / games : null
  const low = games > 0 && games < minGames
  return (
    <div className={`winrate ${low ? 'low-sample' : ''}`}>
      <div className="winrate-top">
        <span className="num winrate-value">{pct(rate)}</span>
        <span className="num winrate-count">
          {wins}/{games}
          {low && <span className="low-sample-tag"> · 적음</span>}
        </span>
      </div>
      <div className="winrate-bar" aria-hidden>
        <div style={{ width: `${(rate ?? 0) * 100}%` }} />
      </div>
    </div>
  )
}

/** 기대 승률을 셀 수 없을 때 (화면 읽기 프로그램용 문장) */
export const EXPECTED_NONE = '이 조합이 만난 상대를 이 시즌 다른 조합이 만난 기록이 없거나 편성에 빈 칸이 있어 기대 승률을 셀 수 없어요'

/** 승률 머리글 물음표에 넣는 기대 승률 읽는 법 (ExpectedRate의 기호 견본) */
export function ExpectedLegend() {
  return (
    <ul>
      <li>
        <span className="legend-chip">기대 40%</span> 이 조합이 만난 상대를 이 시즌 다른 조합들이 만났을 때 이긴 비율
      </li>
      <li>
        <span className="legend-chip up">+12%p</span> 같은 상대를 만난 다른 조합들보다 잘 싸움 · <span className="legend-chip down">−8%p</span> 못 싸움
      </li>
      <li>
        <span className="legend-chip">(+9%p)</span> 상대를 다른 판에서 만난 기록이 적어 참고만
      </li>
      <li>
        <span className="legend-chip">· 3/5판</span> 기대를 셀 수 있었던 판끼리만 비교
      </li>
      <li>
        <span className="legend-chip">기대 –</span> 비교할 판이 없음 (상대를 다른 조합이 만난 적이 없거나 편성에 빈 칸)
      </li>
    </ul>
  )
}

/**
 * 승률 셀 아래 한 줄: 같은 상대를 만난 다른 조합들의 성적으로 센 기대 승률과 실제와의 차이 (shared/stats.ts expectationOf).
 * 차이는 기대를 셀 수 있었던 판끼리 비교하고, 그 판이 전체보다 적으면 "3/5판"처럼 보인다.
 * 근거가 적으면(expectedLevel weak) 차이를 괄호로 흐리게 (색만으로 알리지 않는다).
 * 읽는 법은 승률 머리글의 물음표(ExpectedLegend)에, 칸에는 마우스 설명을 달지 않는다 (화면 읽기 프로그램에는 숨긴 문장)
 */
export function ExpectedRate({ e, games, minGames }: { e: ExpectedWL; games: number; minGames: number }) {
  if (!games) return null
  const level = expectedLevel(e, minGames)
  if (level === 'none') {
    return (
      <div className="expected-line">
        <span aria-hidden>기대 –</span>
        <span className="visually-hidden">{EXPECTED_NONE}</span>
      </div>
    )
  }
  const expected = Math.round((e.expected / e.games) * 100)
  const gap = Math.round(((e.wins - e.expected) / e.games) * 100)
  const partial = e.games < games
  const gapText = `${gap > 0 ? '+' : gap < 0 ? '−' : '±'}${Math.abs(gap)}%p`
  const sentence = [
    `기대 승률 ${expected}%: 이 조합이 만난 상대를 이 시즌 다른 조합들이 만났을 때 이긴 비율이에요.`,
    partial ? `${games}판 중 기대를 셀 수 있었던 ${e.games}판 기준이에요.` : '',
    `같은 판에서 실제로는 ${pct(e.wins / e.games)} 이겨 기대보다 ${gap > 0 ? `${gap}%p 높아요` : gap < 0 ? `${-gap}%p 낮아요` : '차이가 없어요'}.`,
    level === 'weak' ? `상대들을 다른 판에서 만난 기록이 적어 참고만 하세요.` : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className="expected-line">
      <span aria-hidden>
        기대 {expected}%{partial && <span className="num"> · {e.games}/{games}판</span>}
      </span>
      <span aria-hidden className={`num expected-gap ${level === 'weak' ? 'weak' : gap > 0 ? 'up' : gap < 0 ? 'down' : ''}`}>
        {level === 'weak' ? `(${gapText})` : gapText}
      </span>
      <span className="visually-hidden">{sentence}</span>
    </div>
  )
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon" aria-hidden>
        {icon}
      </div>
      <h2>{title}</h2>
      {children && <div className="muted">{children}</div>}
    </div>
  )
}

/**
 * 열린 대화상자 차례 (나중에 연 것이 위). 알림은 맨 위 대화상자 안에만, 대화상자가 없으면 페이지에만 그린다:
 * 모달 뒤의 알림은 가려지거나 반투명 배경 너머로 겹쳐 보이고, 화면 읽기 프로그램에도 닿지 않는다(바깥은 inert)
 */
let dialogStack: string[] = []
const stackListeners = new Set<() => void>()
const setStack = (next: string[]) => {
  dialogStack = next
  for (const l of stackListeners) l()
}
const subscribeStack = (l: () => void) => {
  stackListeners.add(l)
  return () => stackListeners.delete(l)
}
const topDialog = () => dialogStack[dialogStack.length - 1] ?? null
function useTopDialog(): string | null {
  return useSyncExternalStore(subscribeStack, topDialog, topDialog)
}

/** 대화상자가 하나라도 열려 있나 (뒤로가기를 막을 때) */
export const isDialogOpen = () => dialogStack.length > 0

/** 페이지의 알림 자리 (App). 대화상자가 열려 있으면 그 안에 그린다 */
export function PageToasts() {
  return useTopDialog() === null ? <Toasts page /> : null
}

/** 네이티브 <dialog>: 포커스 가두기·Esc 닫기·포커스 복귀를 브라우저가 처리한다 */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
  full,
  busy = false,
  variant,
  hideTitle,
  headerAction,
  icon,
  badge,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  /** 화면 전체 (당번 크게 보기). 본문 여백 없이, 스크롤은 내용이 정한다 */
  full?: boolean
  /** 저장 중처럼 닫으면 안 될 때: Esc·바깥 클릭·닫기 버튼을 막는다 */
  busy?: boolean
  /** 휴대폰: 보통은 아래에 붙는 시트, "drop"은 위쪽 막대 밑으로 펼쳐지는 메뉴 */
  variant?: 'drop'
  /** 머리 줄 없이 (제목은 화면 읽기 프로그램에만) */
  hideTitle?: boolean
  /** 머리 줄의 닫기 버튼 앞 작업 (예: 학생 시트의 "빈칸으로") */
  headerAction?: ReactNode
  /** 제목 앞 아이콘, 제목 뒤 표시 (시즌 결산의 시즌 이름) */
  icon?: ReactNode
  badge?: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const top = useTopDialog()
  // 열린 동안 대화상자 차례에 올린다 (알림을 맨 위 대화상자에 그리려고)
  useEffect(() => {
    if (!open) return
    setStack([...dialogStack, titleId])
    return () => setStack(dialogStack.filter((x) => x !== titleId))
  }, [open, titleId])
  const close = () => {
    if (!busy) onClose()
  }
  // 휴대폰: 뒤로가기 한 번이 이 대화상자를 닫는다 (저장 중이면 닫지 않는다)
  useBackLayer(open, onClose, busy)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? 'modal-wide' : ''} ${full ? 'modal-full' : ''} ${variant === 'drop' ? 'modal-drop' : ''}`}
      aria-labelledby={titleId}
      aria-busy={busy || undefined}
      onCancel={(e) => {
        e.preventDefault()
        // Esc는 맨 위 대화상자에서만 닫는다: 안쪽 대화상자(예: 근거 전투 안의 고치기)의 cancel이 React 이벤트로 바깥까지 올라와도 바깥은 닫지 않는다
        if (e.target === ref.current) close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      {open && (
        <div className="modal-inner">
          {hideTitle ? (
            <h2 id={titleId} className="visually-hidden">
              {title}
            </h2>
          ) : (
            <header className="modal-header">
              {icon || badge ? (
                <div className="modal-title-row">
                  {icon}
                  <h2 id={titleId}>{title}</h2>
                  {badge}
                </div>
              ) : (
                <h2 id={titleId}>{title}</h2>
              )}
              {headerAction}
              <button type="button" className="btn btn-ghost btn-icon" aria-label="닫기" onClick={close} disabled={busy}>
                <X size={18} aria-hidden />
              </button>
            </header>
          )}
          <div className="modal-body">{children}</div>
          {footer && <footer className="modal-footer">{footer}</footer>}
        </div>
      )}
      {/* 알림은 맨 위 대화상자 안에 (페이지의 알림은 모달 뒤에 가려진다) */}
      {open && top === titleId && <Toasts />}
    </dialog>
  )
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onClose,
  waitFor = false,
}: {
  open: boolean
  title: string
  message: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm: () => unknown
  onClose: () => void
  /** 작업이 끝날 때까지 열어 둔다 (진행 표시, 닫기·취소 막음). 휴대폰의 지우기·복원처럼 시트가 닫히면 진행이 안 보이는 곳 */
  waitFor?: boolean
}) {
  const [working, setWorking] = useState(false)
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      busy={working}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={working}>
            취소
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={working}
            onClick={async () => {
              const r = onConfirm()
              if (waitFor && r instanceof Promise) {
                setWorking(true)
                try {
                  await r
                } finally {
                  setWorking(false)
                }
              }
              onClose()
            }}
          >
            {working && <Spinner />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div>{message}</div>
    </Dialog>
  )
}

/**
 * 알림 자리 (오른쪽 아래): 보통 알림·승리 카드. 화면(page)에서는 위에 시즌 결산 알림, 맨 아래 모모톡 창도
 * (대화상자 안의 알림은 클릭이 지나가므로 둘은 대화상자를 닫으면 다시 보인다)
 */
export function Toasts({ page = false }: { page?: boolean }) {
  const { toasts, dismissToast } = useApp()
  return (
    <div className="toasts" aria-live="polite">
      {page && <RecapNotice />}
      {toasts.map((t) =>
        t.victory ? (
          <VictoryCard key={t.id} toast={t} victory={t.victory} onClose={() => dismissToast(t.id)} />
        ) : (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'success' ? <CircleCheck size={16} aria-hidden /> : t.kind === 'error' ? <CircleX size={16} aria-hidden /> : <Info size={16} aria-hidden />}
          <span>{t.text}</span>
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="알림 닫기" onClick={() => dismissToast(t.id)}>
            <X size={14} aria-hidden />
          </button>
        </div>
        ),
      )}
      {page && <MomoTalk />}
    </div>
  )
}

/**
 * 이긴 판 저장 알림의 학생 카드 (시안 mockups/대사 연결 (10-29)/승리 B 알림 카드). 띄운 지 7초 뒤 닫히고,
 * 마우스를 올리거나 포커스가 있으면 기다렸다가 떠난 뒤 2초 더 둔다. 대화상자 안에서는 다른 알림처럼 클릭이 지나간다(app.css)
 */
function VictoryCard({ toast, victory, onClose }: { toast: Toast; victory: VictoryToast; onClose: () => void }) {
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  const hold = hover || focus
  const released = useRef(0)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (hold) return
    const wait = Math.max(victory.at + 7000 - Date.now(), released.current ? released.current + 2000 - Date.now() : 0, 0)
    const t = window.setTimeout(() => close.current(), wait)
    return () => window.clearTimeout(t)
  }, [hold, victory.at])
  const leave = (set: (v: boolean) => void) => {
    released.current = Date.now()
    set(false)
  }
  return (
    <div
      className={`toast toast-victory ${victory.bondUp ? 'toast-bond' : ''}`}
      role="status"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => leave(setHover)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) leave(setFocus)
      }}
    >
      <div className="victory-face" aria-hidden>
        {victory.portrait && victory.dataVersion === currentDataVersion() ? (
          <PortraitCrop id={victory.id} face={44} fx={0.5} fy={0.42} />
        ) : (
          <img src={dataUrl(iconPath(victory.id))} alt="" width={64} height={64} draggable={false} />
        )}
      </div>
      <div className="victory-body">
        <p className="victory-top">
          <b>{victory.name}</b>
          {victory.club && <span>{victory.club}</span>}
          {victory.bondUp ? (
            <span className="badge badge-bond">
              <Heart size={11} aria-hidden fill="currentColor" />
              인연 랭크 {victory.bondUp.from} → {victory.bondUp.to}
            </span>
          ) : (
            <span className="badge badge-win">승리</span>
          )}
        </p>
        <p className="victory-line">{victory.line}</p>
        <p className="victory-saved">
          <CircleCheck size={14} aria-hidden />
          {toast.text}
        </p>
      </div>
      <button type="button" className="btn btn-ghost btn-icon btn-sm victory-close" aria-label="알림 닫기" onClick={onClose}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}

/**
 * 긴 목록의 쪽 넘기기 (표·카드 아래, lib/pagination.ts). 한 쪽뿐이면 그리지 않는다.
 * 넘기면 목록 머리(targetId)로 스크롤하고 포커스를 옮겨, 키보드·화면 읽기 프로그램도 새 쪽의 처음부터 읽는다
 */
export function Pager({
  page,
  pages,
  total,
  size,
  setPage,
  label,
  targetId,
}: {
  page: number
  pages: number
  total: number
  size: number
  setPage: (page: number) => void
  label: string
  targetId?: string
}) {
  if (pages <= 1) return null
  const go = (p: number) => {
    setPage(p)
    if (!targetId) return
    requestAnimationFrame(() => {
      const el = document.getElementById(targetId)
      if (!el) return
      el.scrollIntoView({ block: 'start' })
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
      el.focus({ preventScroll: true })
    })
  }
  const from = page * size + 1
  const to = Math.min(total, (page + 1) * size)
  return (
    <nav className="pager" aria-label={`${label} 쪽`}>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => go(page - 1)} disabled={page === 0} aria-label={`${label} 이전 쪽`}>
        <ChevronLeft size={14} aria-hidden />
        이전
      </button>
      <span className="pager-status num" aria-live="polite">
        {from}–{to} <span className="caption">/ {total}</span>
      </span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => go(page + 1)} disabled={page >= pages - 1} aria-label={`${label} 다음 쪽`}>
        다음
        <ChevronRight size={14} aria-hidden />
      </button>
    </nav>
  )
}

/** 표 머리글 정렬 상태 */
export type SortDir = 'asc' | 'desc'
export function SortHeader<K extends string>({
  label,
  sortKey,
  current,
  dir,
  onSort,
  right,
  hint,
  className = '',
}: {
  label: string
  sortKey: K
  current: K
  dir: SortDir
  onSort: (k: K) => void
  right?: boolean
  /** 칸에 더할 클래스 (예: 좁은 칸) */
  className?: string
  /** 머리글 옆 물음표로 보이는 설명 (정렬 버튼의 설명으로도 읽힌다) */
  hint?: ReactNode
}) {
  const active = current === sortKey
  const hintId = useId()
  return (
    <th className={`sortable ${right ? 'right' : ''} ${className}`} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'} onClick={() => onSort(sortKey)}>
      <button type="button" className="th-button" aria-describedby={hint ? hintId : undefined}>
        {label}
        <span className="sort-indicator" aria-hidden>
          {active ? dir === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} /> : <ChevronsUpDown size={14} />}
        </span>
      </button>
      {hint && (
        <InfoTip label={label} id={hintId}>
          {hint}
        </InfoTip>
      )}
    </th>
  )
}

/**
 * 항목을 바꾸는 화면(대전 분석·관리)의 도구 막대: 보기 전환은 막대에 그대로 두고(바꿔도 새로 그려지지 않아 포커스가 남는다),
 * 항목마다의 찾기·필터·작업은 막대 안 .toolbar-slot으로 넣는다. slot이 아직 없으면(첫 렌더) 아무것도 그리지 않는다
 */
export function ToolbarPortal({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return slot ? createPortal(children, slot) : null
}

/** 정규화 패널 이미지의 일부를 CSS 배경으로 잘라 보여 준다 */
export function PanelCrop({ src, rect, size, alt }: { src: string; rect: Rect; size: number; alt: string }) {
  const scale = size / rect.w
  return (
    <span
      role="img"
      aria-label={alt}
      className="panel-crop"
      style={{
        width: size,
        height: Math.round(rect.h * scale),
        backgroundImage: `url("${src}")`,
        backgroundSize: `${REF_W * scale}px ${REF_H * scale}px`,
        backgroundPosition: `${-rect.x * scale}px ${-rect.y * scale}px`,
      }}
    />
  )
}

/** 라디오 그룹: 그룹에는 Tab 한 번으로 들어가고, 안에서는 방향키로 옮긴다 (WAI-ARIA radio group) */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  /** iconOnly: 아이콘만 보이고 이름은 화면 읽기 프로그램과 title로 (좁은 도구 막대의 배치 전환 등). count: 이름 옆 작은 숫자 */
  options: Array<{ value: T; label: string; icon?: ReactNode; iconOnly?: boolean; count?: number }>
  onChange: (v: T) => void
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const onKey = (e: KeyboardEvent, i: number) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!delta) return
    e.preventDefault()
    const next = (i + delta + options.length) % options.length
    onChange(options[next].value)
    refs.current[next]?.focus()
  }
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          className={`segmented-item ${o.iconOnly ? 'icon-only' : ''} ${value === o.value ? `active ${o.value}` : ''}`}
          title={o.iconOnly ? o.label : undefined}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {o.icon}
          {o.iconOnly ? <span className="visually-hidden">{o.label}</span> : o.label}
          {o.count !== undefined && <span className="num segmented-count">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}
