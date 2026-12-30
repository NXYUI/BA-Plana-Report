// 휴대폰 화면 공용 조각 (대전 분석·학생 리포트·공유 통계): 하위 화면의 뒤로 머리 줄, 하위 화면을 열고 닫을 때의 스크롤.

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'

/** 하위 화면(상대 화면·학생 상세 등) 머리 줄: 뒤로 · 제목(아래 한 줄 설명) · 오른쪽 작업 */
export function SubHead({ title, sub, onBack, action }: { title: string; sub?: ReactNode; onBack: () => void; action?: ReactNode }) {
  return (
    <div className="psub-head">
      <button type="button" className="btn btn-ghost btn-icon" aria-label="뒤로" onClick={onBack}>
        <ChevronLeft size={22} aria-hidden />
      </button>
      <div className="psub-title">
        <h2>{title}</h2>
        {sub && <p className="caption">{sub}</p>}
      </div>
      {action}
    </div>
  )
}

/**
 * 목록 → 하위 화면: 하위 화면은 맨 위부터 보이고 제목으로 포커스가 가며(화면 읽기 프로그램이 새 화면을 알린다),
 * 뒤로 돌아오면 목록을 보던 자리와 눌렀던 줄로 (screen: 열린 하위 화면 이름, 없으면 null). 스크롤은 앱의 본문(.main-content)이 한다.
 * 목록은 하위 화면이 열린 동안 사라지므로, 눌렀던 줄은 같은 모양(클래스)·같은 글자의 요소로 다시 찾는다
 */
type FocusMark = { selector: string; text: string }
/** 본문에서 마지막으로 포커스된 요소 (하위 화면이 열린 뒤에는 그 줄이 이미 사라져 있어서 미리 적어 둔다) */
let lastFocus: FocusMark | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    const a = e.target
    if (a instanceof HTMLElement && a.closest('.main-content') && a.classList.length)
      lastFocus = { selector: [...a.classList].map((c) => `.${CSS.escape(c)}`).join(''), text: a.textContent ?? '' }
  })
}

export function useSubScreenScroll(screen: string | null) {
  const saved = useRef<{ top: number; focus: FocusMark | null } | null>(null)
  useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>('.main-content')
    if (!el) return
    if (screen) {
      // 하위 화면끼리 옮길 때(다음 학생 등)는 처음 연 자리를 그대로 두고, 포커스도 옮기지 않는다
      if (saved.current === null) {
        saved.current = { top: el.scrollTop, focus: lastFocus }
        el.scrollTop = 0
        const title = el.querySelector<HTMLElement>('.psub-head h2')
        if (title) {
          title.tabIndex = -1
          title.focus({ preventScroll: true })
        }
      } else el.scrollTop = 0
    } else if (saved.current !== null) {
      const { top, focus } = saved.current
      saved.current = null
      el.scrollTop = top
      if (focus) [...el.querySelectorAll<HTMLElement>(focus.selector)].find((x) => x.textContent === focus.text)?.focus({ preventScroll: true })
    }
  }, [screen])
}

/** 화면 안 항목 전환 칩 줄 (대전 분석: 상대·기록 · 매치업 찾기 · 내 방덱을 뚫은 덱). 라디오 묶음이라 화면 읽기 프로그램에는 "n개 중 고름" */
export function ChipTabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: Array<{ value: T; label: string; count?: number }>
  onChange: (v: T) => void
}) {
  return (
    <div className="chips-row ptabs" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={`chip-btn ${value === o.value ? 'active' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}
          {o.count !== undefined && <span className="num chip-count">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}
