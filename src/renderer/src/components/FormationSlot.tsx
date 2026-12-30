// 편성 칸 하나 (매치업 찾기의 큰 칸 6개): 학생을 이름이나 별칭으로 찾아 넣는다 (자동 완성 콤보박스).
// STRIKER 칸에는 스트라이커만, SPECIAL 칸에는 스페셜만. 다른 칸에 있는 학생을 고르면 두 칸의 자리를 바꾼다(빈 칸이면 옮긴다).
// 별칭은 내 별칭 + 기본 별칭(store의 roster).
// 목록은 popover(맨 위 층)로 띄워 카드·대화상자에 잘리지 않게 하고, 입력 칸 아래(자리가 없으면 위)에 둔다.
// 키보드: ↓↑로 고르고 Enter로 넣는다(한글 조합 중의 키는 입력기에 맡긴다). 입력 칸의 Tab은 다음 칸(Shift+Tab은 앞 칸)으로:
// 목록이 열려 있으면 고른 후보를 넣고 가며, 학생이 든 칸이면 바꾸기로 열어 바로 입력할 수 있게 한다. 편성 끝이면 편성 밖으로.
// 첫 Esc는 목록만 닫고, 다음 Esc는 바꾸기를 그만둔다.
// 포커스가 칸 밖으로 나가면 고르지 않고 닫는다 (자동으로 넣지 않는다: 별칭이 여러 학생에 겹칠 때 엉뚱한 학생이 들어가지 않게).
// 학생이 든 칸: 누르면 바꾸기, 끌어서 같은 구분의 다른 칸에 놓으면 자리 바꾸기(useFormationDrag), Alt+←→로 옆 칸과 자리 바꾸기,
// Delete·Backspace로 빼기. 빼기 X는 칸이 넓을 때만 보이고(app.css @container fslot) Tab 순서에서 뺀다(Tab이 다음 칸으로 가게).
// 고르거나 빼거나 그만두면 포커스를 그 칸(얼굴 버튼이나 입력 칸)으로 돌려 놓는다.
// compact(휴대폰, 시안 05 B): 칸 이름은 줄 위에 한 번만(부모가 그린다), 그림을 줄이고 바꾸는 중에는 그 칸이 입력이 된다.
// 칸 순서는 [data-formation] 안의 .fslot 순서 (휴대폰은 STRIKER 줄과 SPECIAL 줄이 따로라 형제가 아니다).
// 후보 목록은 [data-combo-anchor]가 있으면 그 폭에 맞춘다 (좁은 칸 대신 편성 카드 폭).

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { X } from 'lucide-react'
import type { Squad } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { searchStudents } from '../../../shared/studentSearch'
import { useApp } from '../lib/store'
import { StudentIcon } from './ui'

export const SLOT_LABELS = ['STRIKER 1', 'STRIKER 2', 'STRIKER 3', 'STRIKER 4', 'SPECIAL 1', 'SPECIAL 2']
/** 두 칸이 같은 구분(STRIKER끼리, SPECIAL끼리)인가: 자리는 같은 구분 안에서만 바꾼다 */
export const sameSquad = (i: number, j: number) => i < STRIKER_COUNT === j < STRIKER_COUNT

/** 끌기 중인 칸과 놓을 칸, 시작한 곳(고스트의 첫 위치. 움직이는 동안은 ghostRef의 style만 바꾼다) */
export interface SlotDrag {
  from: number
  over: number | null
  x: number
  y: number
  touch: boolean
}

/** 옆 칸에 "바꾸기를 열어라"고 알리는 이벤트 (Tab으로 학생이 든 칸에 들어갈 때) */
const EDIT_EVENT = 'fslot-edit'
/** 포커스를 옮길 수 있는 것 (편성 끝에서 Tab으로 편성 밖으로 나갈 때) */
const TABBABLE = 'a[href], button, input, select, textarea, [tabindex]'
function focusOutside(group: Element, dir: 'next' | 'prev') {
  const all = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && !group.contains(el) && !el.closest('[inert]'),
  )
  const target =
    dir === 'next'
      ? all.find((el) => group.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      : all.filter((el) => group.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING).pop()
  target?.focus()
}

/**
 * 편성 칸끼리 끌어 놓기 (마우스·펜은 5px 움직이면, 손가락은 0.35초 길게 누른 뒤 시작한다. 그 전에 움직이면 화면 스크롤로 둔다).
 * 놓을 칸은 손가락·마우스 밑의 `.fslot[data-slot]`, Esc나 창을 떠나면, 끄는 동안 편성이 바뀌면(cancelDrag) 그만둔다.
 * 끌고 난 뒤 편성 칸에 오는 click은 창에서 먼저 잡아 버린다 (같은 칸에 놓았을 때 바꾸기를 열지 않게). 마우스는 곧바로 오는 그 click만,
 * 손가락은 늦게 오는 click이 있어 0.35초 동안.
 */
export function useFormationDrag(onDrop: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<SlotDrag | null>(null)
  /** 끄는 학생 그림: 움직일 때마다 다시 그리지 않고 위치만 옮긴다 */
  const ghostRef = useRef<HTMLDivElement>(null)
  const latest = useRef(onDrop)
  latest.current = onDrop
  const active = useRef(false)
  const suppressClick = useRef(false)
  const cancel = useRef<(() => void) | null>(null)
  useEffect(() => () => cancel.current?.(), [])

  const onPointerDown = useCallback((from: number, e: ReactPointerEvent<HTMLElement>) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return
    cancel.current?.()
    const touch = e.pointerType === 'touch'
    const id = e.pointerId
    const sx = e.clientX
    const sy = e.clientY
    let started = false
    let cur: SlotDrag = { from, over: null, x: sx, y: sy, touch }
    const hit = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.fslot[data-slot]')
      const to = el ? Number(el.dataset.slot) : NaN
      return Number.isInteger(to) && to !== from && sameSquad(from, to) ? to : null
    }
    const start = () => {
      started = true
      active.current = true
      suppressClick.current = true
      document.documentElement.classList.add('slot-dragging')
      setDrag(cur)
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return
      if (!started) {
        const dist = Math.hypot(ev.clientX - sx, ev.clientY - sy)
        // 손가락: 길게 누르기 전에 움직이면 스크롤이다
        if (touch) {
          if (dist > 8) finish(false)
          return
        }
        if (dist < 5) return
        start()
      }
      const ghost = ghostRef.current
      if (ghost) {
        ghost.style.left = `${ev.clientX}px`
        ghost.style.top = `${ev.clientY}px`
      }
      // 화면은 놓을 칸이 바뀔 때만 다시 그린다
      const over = hit(ev.clientX, ev.clientY)
      if (over !== cur.over) {
        cur = { ...cur, over, x: ev.clientX, y: ev.clientY }
        setDrag(cur)
      }
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === id) finish(true)
    }
    const stop = (ev: PointerEvent) => {
      if (ev.pointerId === id) finish(false)
    }
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !started) return
      ev.preventDefault()
      ev.stopPropagation()
      finish(false)
    }
    const leave = () => finish(false)
    const timer = touch ? window.setTimeout(start, 350) : 0
    function finish(drop: boolean) {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', leave)
      cancel.current = null
      active.current = false
      if (!started) return
      document.documentElement.classList.remove('slot-dragging')
      setDrag(null)
      if (drop && cur.over !== null) latest.current(from, cur.over)
      const eat = (ev: MouseEvent) => {
        if (!(ev.target instanceof Element && ev.target.closest('.fslot'))) return
        ev.preventDefault()
        ev.stopPropagation()
      }
      window.addEventListener('click', eat, true)
      window.setTimeout(
        () => {
          window.removeEventListener('click', eat, true)
          suppressClick.current = false
        },
        touch ? 350 : 0,
      )
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', leave)
    cancel.current = () => finish(false)
  }, [])

  /** 끌고 난 직후의 click이면 true (바꾸기를 열지 않는다) */
  const consumeClick = useCallback(() => suppressClick.current, [])
  /** 끄는 중이면 그만둔다 (끄는 동안 편성이 바뀌었을 때: 빠진 학생과 바꾸지 않게) */
  const cancelDrag = useCallback(() => cancel.current?.(), [])
  /** 손가락으로 끄는 동안 화면이 스크롤되지 않게 (touchmove는 미리 passive가 아닌 처리기로 걸어 둬야 막힌다) */
  const blockTouchScroll = useCallback((el: HTMLElement | null) => {
    if (!el) return
    el.addEventListener(
      'touchmove',
      (e) => {
        if (active.current) e.preventDefault()
      },
      { passive: false },
    )
  }, [])
  return { drag, ghostRef, onPointerDown, consumeClick, cancelDrag, blockTouchScroll }
}

export function FormationSlot({
  index,
  squad,
  value,
  onChange,
  placed,
  onSwap,
  drag,
  compact = false,
}: {
  /** 칸 번호 0~5 (SLOT_LABELS) */
  index: number
  squad: Squad
  value: string | null
  onChange: (key: string | null) => void
  /** 다른 칸에 넣은 학생 → 그 칸 번호 (고르면 자리를 바꾼다) */
  placed: ReadonlyMap<string, number>
  /** 이 칸과 j 칸의 학생을 바꾼다 (j가 비었으면 옮긴다) */
  onSwap: (j: number) => void
  /** 끌어 놓기 (MatchupTab의 useFormationDrag) */
  drag: { state: SlotDrag | null; onPointerDown: (from: number, e: ReactPointerEvent<HTMLElement>) => void; consumeClick: () => boolean }
  /** 휴대폰 칸 (칸 이름 없이, 작은 그림) */
  compact?: boolean
}) {
  const label = SLOT_LABELS[index]
  const { roster, studentsByKey, settings } = useApp()
  const id = useId()
  const listId = `${id}-list`
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const faceRef = useRef<HTMLButtonElement>(null)
  const removeRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  /** 다음에 그린 뒤 포커스를 둘 곳 (누른 버튼이 사라져도 포커스가 칸에 남게, Tab이면 다음·앞 칸으로) */
  const focusNext = useRef<'face' | 'input' | 'next' | 'prev' | null>(null)
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const student = value ? studentsByKey.get(value) : undefined
  const exclude = useMemo(() => (value ? new Set([value]) : undefined), [value])
  const results = useMemo(
    () => searchStudents(roster.students, query, { squad, server: settings.server, exclude, limit: 8 }),
    [roster.students, query, squad, settings.server, exclude],
  )
  const showList = open && query.trim().length > 0

  const place = useCallback(() => {
    const input = inputRef.current
    const ul = listRef.current
    if (!input || !ul) return
    const r = input.getBoundingClientRect()
    const box = rootRef.current?.closest('[data-combo-anchor]')?.getBoundingClientRect()
    const vv = window.visualViewport
    const viewTop = vv?.offsetTop ?? 0
    const viewBottom = viewTop + (vv?.height ?? window.innerHeight)
    const below = viewBottom - r.bottom - 8
    const above = r.top - viewTop - 8
    const want = Math.min(ul.scrollHeight, 320)
    const down = below >= want || below >= above
    const room = Math.max(120, Math.min(320, down ? below : above))
    const width = box ? box.width : Math.max(r.width, 260)
    ul.style.maxHeight = `${room}px`
    ul.style.top = `${down ? r.bottom + 4 : Math.max(viewTop + 8, r.top - 4 - Math.min(want, room))}px`
    ul.style.left = `${box ? box.left : Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`
    ul.style.minWidth = `${width}px`
  }, [])

  useLayoutEffect(() => {
    const ul = listRef.current
    if (!ul) return
    const canPopover = typeof ul.showPopover === 'function'
    if (showList) {
      if (canPopover && !ul.matches(':popover-open')) ul.showPopover()
      place()
      const onMove = () => place()
      window.addEventListener('scroll', onMove, true)
      window.addEventListener('resize', onMove)
      return () => {
        window.removeEventListener('scroll', onMove, true)
        window.removeEventListener('resize', onMove)
      }
    }
    if (canPopover && ul.matches(':popover-open')) ul.hidePopover()
    return undefined
  }, [showList, place, results.length])

  // 바꾸기를 시작하면 입력 칸에, 고르거나 빼면 그 칸에(Tab이면 다음·앞 칸에) 포커스
  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])
  /** 다음(앞) 칸으로: 학생이 든 칸은 바꾸기로 열어 입력 칸에, 빈 칸은 입력 칸에. 편성 끝이면 편성 밖의 다음(앞) 것으로 */
  const moveFocus = (dir: 'next' | 'prev') => {
    const root = rootRef.current
    if (!root) return
    const group = root.closest('[data-formation]') ?? root.parentElement
    const all = group ? [...group.querySelectorAll('.fslot')] : []
    const sib = all[all.indexOf(root) + (dir === 'next' ? 1 : -1)]
    if (sib) {
      // 학생이 든 칸은 그 칸에 바꾸기를 열라고 알린다 (click을 쓰지 않는다: 끈 직후의 click은 버려진다)
      if (sib.querySelector('.fslot-face')) sib.dispatchEvent(new Event(EDIT_EVENT))
      else sib.querySelector<HTMLElement>('.fslot-input')?.focus()
    } else if (group) focusOutside(group, dir)
  }
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const open = () => setEditing(true)
    root.addEventListener(EDIT_EVENT, open)
    return () => root.removeEventListener(EDIT_EVENT, open)
  }, [])
  useEffect(() => {
    const next = focusNext.current
    if (!next) return
    focusNext.current = null
    if (next === 'face') faceRef.current?.focus()
    else if (next === 'input') inputRef.current?.focus()
    else moveFocus(next)
  })

  const stop = () => {
    setOpen(false)
    setQuery('')
    setActive(0)
    setEditing(false)
  }
  /** 후보 고르기: 다른 칸에 있는 학생이면 자리 바꾸기 */
  const choose = (key: string | undefined, then: 'face' | 'next' | 'prev') => {
    if (!key) return
    const other = placed.get(key)
    if (other !== undefined) onSwap(other)
    else onChange(key)
    stop()
    focusNext.current = then
  }
  const remove = () => {
    onChange(null)
    stop()
    focusNext.current = 'input'
  }
  const optionId = (i: number) => `${id}-opt-${i}`
  // ↑↓로 고른 후보가 목록 밖이면 보이게
  useEffect(() => {
    if (showList) document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, showList])
  const name = student?.name ?? (value ? `#${value}` : '')
  const dragState = drag.state
  const dragRole = dragState?.from === index ? 'source' : dragState?.over === index ? 'target' : undefined
  const iconSize = compact ? (squad === 'special' ? 40 : 44) : 56

  return (
    <div
      ref={rootRef}
      data-slot={index}
      data-drag={dragRole}
      className={`fslot ${squad} ${value && !editing ? 'filled' : 'empty'}${compact ? ' compact' : ''}${editing ? ' editing' : ''}`}
      onBlur={(e) => {
        // 입력 칸·빼기 버튼에서 칸 밖으로 나갈 때만 닫는다 (칸 안의 빼기 버튼으로 옮기는 건 그대로)
        const from = e.target as Element
        if (from !== inputRef.current && from !== removeRef.current) return
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        stop()
      }}
    >
      {!compact && <span className="fslot-label">{label}</span>}
      {value && !editing ? (
        <>
          <button
            ref={faceRef}
            type="button"
            className="fslot-face"
            aria-label={`${label}: ${name}. 눌러서 바꾸기`}
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Delete"
            onPointerDown={(e) => drag.onPointerDown(index, e)}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => {
              if (!drag.consumeClick()) setEditing(true)
            }}
            onKeyDown={(e) => {
              if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                // 구분의 끝이어도 기본 동작(브라우저 뒤로·앞으로 가기)은 막는다
                e.preventDefault()
                const j = index + (e.key === 'ArrowLeft' ? -1 : 1)
                if (j < 0 || j >= SLOT_LABELS.length || !sameSquad(index, j)) return
                onSwap(j)
                // 학생을 따라 포커스도 옆 칸으로
                const sib = e.key === 'ArrowLeft' ? rootRef.current?.previousElementSibling : rootRef.current?.nextElementSibling
                requestAnimationFrame(() => sib?.querySelector<HTMLElement>('.fslot-face, .fslot-input')?.focus())
              } else if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault()
                remove()
              }
            }}
          >
            <StudentIcon student={student} size={iconSize} />
            <span className="fslot-name">{name}</span>
            {!student && <span className="caption">명부에 없음</span>}
          </button>
          <button type="button" tabIndex={-1} className="btn btn-ghost btn-icon fslot-clear" aria-label={`${label}에서 ${name} 빼기`} title="빼기" onClick={remove}>
            <X size={14} aria-hidden />
          </button>
        </>
      ) : (
        <>
          <span className="fslot-ph" aria-hidden>
            {student ? <StudentIcon student={student} size={iconSize} /> : '+'}
          </span>
          <input
            ref={inputRef}
            className="input fslot-input"
            role="combobox"
            aria-label={`${label} 학생 (이름이나 별칭)`}
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && results[active] ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={30}
            placeholder="이름·별칭"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
              setActive(0)
            }}
            onKeyDown={(e) => {
              // 한글 조합 중의 키(방향키·Enter·Esc)는 입력기에 맡긴다
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setOpen(true)
                setActive((a) => Math.min(a + 1, Math.max(results.length - 1, 0)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                if (showList) choose(results[active]?.student.key, 'face')
              } else if (e.key === 'Tab') {
                // 다음(앞) 칸으로: 목록이 열려 있으면 고른 후보를 넣고 간다. 적다 만 글자나 바꾸기는 그만둔다
                e.preventDefault()
                const dir = e.shiftKey ? 'prev' : 'next'
                if (showList && results[active]) choose(results[active].student.key, dir)
                else if (editing || query) {
                  stop()
                  focusNext.current = dir
                } else moveFocus(dir)
              } else if (e.key === 'Escape') {
                // 첫 Esc는 목록만, 목록이 없으면 바꾸기를 그만둔다 (대화상자 안이어도 칸만)
                if (showList) {
                  e.preventDefault()
                  e.stopPropagation()
                  setOpen(false)
                } else if (editing) {
                  e.preventDefault()
                  e.stopPropagation()
                  stop()
                  if (value) focusNext.current = 'face'
                }
              }
            }}
          />
          {value && (
            // 바꾸는 중에도 뺄 수 있다 (좁은 칸에서는 X 대신 이것만, 휴대폰 칸은 모서리 X). 누를 때 입력 칸의 포커스를 빼앗지 않는다
            <button
              ref={removeRef}
              type="button"
              className={compact ? 'btn btn-ghost btn-icon fslot-remove compact' : 'btn btn-ghost btn-sm fslot-remove'}
              aria-label={`${label}에서 ${name} 빼기`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={remove}
            >
              <X size={14} aria-hidden />
              {!compact && '빼기'}
            </button>
          )}
        </>
      )}
      <ul ref={listRef} id={listId} role="listbox" aria-label={`${label} 후보`} className="combo-list slot-list" popover="manual" hidden={!showList}>
        {results.map((m, i) => {
          const other = placed.get(m.student.key)
          return (
            <li key={m.student.key} role="presentation">
              <div
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={`combo-option slot-option${i === active ? ' active' : ''}`}
                // 누를 때 입력 칸의 포커스를 빼앗지 않는다 (빼앗으면 blur로 목록이 먼저 닫힌다)
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(m.student.key, 'face')}
              >
                <StudentIcon student={m.student} size={28} />
                <span className="combo-label">{m.student.name}</span>
                {other !== undefined ? (
                  <span className="slot-why slot-swap">
                    {value ? '자리 바꾸기' : '옮기기'} · {SLOT_LABELS[other]}
                  </span>
                ) : (
                  m.via === 'alias' && <span className="slot-why caption">별칭 &quot;{m.alias}&quot;</span>
                )}
              </div>
            </li>
          )
        })}
        {!results.length && <li className="combo-empty caption">맞는 학생이 없어요. {squad === 'striker' ? 'STRIKER' : 'SPECIAL'} 칸에는 {squad === 'striker' ? 'STRIKER' : 'SPECIAL'} 학생만 넣어요.</li>}
      </ul>
    </div>
  )
}
