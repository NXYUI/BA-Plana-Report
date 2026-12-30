// 상대 고르기: 이 시즌에 직접 이름을 붙여 둔 상대를 이름으로 찾아 고르거나, 적은 이름으로 바로 새 상대를 만든다 (검색·자동완성 콤보박스).
// 상대 기록은 이 기기에만 남는다.
// 익명 상대는 한 상대로 묶지 않는다: 누구인지 알면 그 상대를, 모르면 "분석 제외"(EXCLUDED)를 고른다.
// 목록은 popover(맨 위 층)로 띄워 표의 스크롤 영역이나 대화상자 안에서도 잘리지 않고, 입력 칸 위치에 맞춰 놓는다.
// 대화상자 안에서도 쓰므로 오류는 토스트가 아니라 입력 칸 아래에 보여 준다 (토스트는 대화상자 뒤에 가려진다).
// 키보드: ↓↑로 고르고 Enter로 정한다(한글 조합 중 Enter는 무시), 첫 Esc는 목록만 닫는다(대화상자는 그대로).
// inline(휴대폰 상대 고르기 시트, 시안 04 C ③): 찾기 칸 아래에 후보 목록을 늘 펼쳐 둔다 (상대 · 새 상대 · 익명이라 빼기).
// 적은 이름과 같은 상대가 있으면 새로 만들지 않고, 다른 사람이면 구분할 말을 덧붙이라고 알린다 (같은 시즌에 같은 이름은 둘 수 없다).
// prefill: 읽은 닉네임 같은 이름을 찾기 칸에 채우고 커서를 끝에 둔다 (가져오기·상대 정리의 "다른 사람이면 새 상대로").

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search, UserPlus, UserX } from 'lucide-react'
import { useApp } from '../lib/store'
import { EXCLUDED, OPPONENT_LIMITS, isAnonymousName, nameKey, type Opponent } from '../../../shared/opponents'
import { Spinner } from './ui'

type Item = { kind: 'none' } | { kind: 'excluded' } | { kind: 'opponent'; opponent: Opponent } | { kind: 'add'; name: string }

/** 익명이라 상대 분석에서만 뺀 전투 (편성·승패는 통계에 그대로 쓴다) */
const EXCLUDED_LABEL = '분석 제외'

export function OpponentPicker({
  seasonId,
  value,
  onChange,
  disabled = false,
  label = '상대',
  hideLabel = false,
  onAddingChange,
  inline = false,
  prefill = null,
  onPrefilled,
}: {
  seasonId: string | null
  value: string | null
  onChange: (id: string | null) => void
  disabled?: boolean
  label?: string
  /** 표 안처럼 머리글이 이름을 알려 줄 때: 라벨은 화면 낭독기에만 */
  hideLabel?: boolean
  /** 새 상대를 만드는 동안 true (부모가 연결·이동을 잠글 수 있게) */
  onAddingChange?: (adding: boolean) => void
  /** 찾기 칸 아래에 후보를 늘 펼쳐 둔다 (휴대폰 시트) */
  inline?: boolean
  /** 이 이름을 찾기 칸에 채워 이어 적게 한다. 새 객체를 줄 때마다 다시 채운다 */
  prefill?: { name: string } | null
  /** 채웠다 (부모는 prefill을 비워 읽은 이름을 들고 있지 않는다) */
  onPrefilled?: () => void
}) {
  const { opponents, setOpponents } = useApp()
  const id = useId()
  const inputId = `${id}-input`
  const listId = `${id}-list`
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [openState, setOpen] = useState(false)
  const open = inline || openState
  /** 입력 중인 검색어 (null이면 고른 값의 이름을 보여 준다) */
  const [query, setQuery] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 채운 뒤 찾기 칸에 포커스를 주고 커서를 끝에 둘 차례 */
  const [caret, setCaret] = useState(0)

  useEffect(() => {
    if (!prefill || disabled) return
    setQuery(prefill.name.slice(0, OPPONENT_LIMITS.name))
    setOpen(true)
    setActive(0)
    setError(null)
    setCaret((n) => n + 1)
    onPrefilled?.()
    // 채우기는 부모가 새 prefill을 줄 때만 (잠김이 풀렸다고 다시 채우지 않는다)
  }, [prefill])
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!caret || !input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [caret])

  const list = useMemo(
    // 이 규칙 전에 만든 "익명" 상대는 고르지 않게 한다 (지금 연결된 값이면 그대로 보여 준다)
    () =>
      opponents.opponents
        .filter((o) => o.seasonId === seasonId && (!isAnonymousName(o.name) || o.id === value))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    [opponents, seasonId, value],
  )
  const selectedLabel = value === null ? '' : value === EXCLUDED ? EXCLUDED_LABEL : (list.find((o) => o.id === value)?.name ?? '')
  const typed = query?.trim() ?? ''
  const key = nameKey(typed)
  /** 적은 이름과 같은 상대가 이미 있다 (다른 사람이면 구분할 말을 덧붙여야 새로 만들 수 있다) */
  const sameName = !!key && list.some((o) => nameKey(o.name) === key)
  const sameNameNote = '같은 이름의 상대가 있어요. 다른 사람이면 이름 뒤에 구분할 말을 덧붙여 새로 만들어요.'
  const items = useMemo<Item[]>(() => {
    const matches = list.filter((o) => !key || nameKey(o.name).includes(key))
    const out: Item[] = []
    const add = key && !isAnonymousName(typed) && !list.some((o) => nameKey(o.name) === key)
    if (inline) {
      // 펼친 목록: 상대 → 새 상대 → 익명이라 빼기 (정해 둔 전투면 맨 끝에 "정하지 않음으로")
      for (const o of matches) out.push({ kind: 'opponent', opponent: o })
      if (add) out.push({ kind: 'add', name: typed.slice(0, OPPONENT_LIMITS.name) })
      out.push({ kind: 'excluded' })
      if (value !== null) out.push({ kind: 'none' })
      return out
    }
    if (!key) out.push({ kind: 'none' }, { kind: 'excluded' })
    else if (isAnonymousName(typed)) out.push({ kind: 'excluded' })
    for (const o of matches) out.push({ kind: 'opponent', opponent: o })
    // 적은 이름과 똑같은 상대가 없으면 그 이름으로 새 상대 (익명은 이름으로 쓰지 않는다)
    if (add) out.push({ kind: 'add', name: typed.slice(0, OPPONENT_LIMITS.name) })
    return out
  }, [list, key, typed, inline, value])

  const place = useCallback(() => {
    const input = inputRef.current
    const ul = listRef.current
    if (!input || !ul) return
    const r = input.getBoundingClientRect()
    // 휴대폰 키보드가 올라오면 보이는 영역(visual viewport)이 줄어든다: 그 안에 들어가게 위·아래와 높이를 정한다
    const vv = window.visualViewport
    const viewTop = vv?.offsetTop ?? 0
    const viewBottom = viewTop + (vv?.height ?? window.innerHeight)
    const below = viewBottom - r.bottom - 8
    const above = r.top - viewTop - 8
    const want = Math.min(ul.scrollHeight, 300)
    const down = below >= want || below >= above
    const room = Math.max(120, Math.min(300, down ? below : above))
    ul.style.maxHeight = `${room}px`
    const top = down ? r.bottom + 4 : Math.max(viewTop + 8, r.top - 4 - Math.min(want, room))
    ul.style.top = `${top}px`
    ul.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 220) - 8))}px`
    ul.style.minWidth = `${Math.max(r.width, 220)}px`
  }, [])

  // 목록을 맨 위 층에 띄우고 입력 칸 아래(자리가 없으면 위)에 둔다. 스크롤·창 크기가 바뀌면 따라간다
  useLayoutEffect(() => {
    const ul = listRef.current
    if (!ul || inline) return
    const canPopover = typeof ul.showPopover === 'function'
    if (open) {
      if (canPopover && !ul.matches(':popover-open')) ul.showPopover()
      place()
      const onMove = () => place()
      window.addEventListener('scroll', onMove, true)
      window.addEventListener('resize', onMove)
      window.visualViewport?.addEventListener('resize', onMove)
      window.visualViewport?.addEventListener('scroll', onMove)
      return () => {
        window.removeEventListener('scroll', onMove, true)
        window.removeEventListener('resize', onMove)
        window.visualViewport?.removeEventListener('resize', onMove)
        window.visualViewport?.removeEventListener('scroll', onMove)
      }
    }
    if (canPopover && ul.matches(':popover-open')) ul.hidePopover()
    return undefined
  }, [open, place, items.length, sameName, inline])

  // 고른 항목이 보이게 목록을 스크롤한다
  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  if (!seasonId) return null

  const close = () => {
    setOpen(false)
    setQuery(null)
    setActive(0)
  }
  const choose = async (item: Item | undefined) => {
    if (!item || busy) return
    setError(null)
    if (item.kind === 'none') onChange(null)
    else if (item.kind === 'excluded') onChange(EXCLUDED)
    else if (item.kind === 'opponent') onChange(item.opponent.id)
    else {
      setBusy(true)
      onAddingChange?.(true)
      try {
        const res = await window.api.saveOpponent({ seasonId, name: item.name })
        setOpponents(res.file)
        onChange(res.id)
      } catch (e) {
        setError((e as Error).message)
        setBusy(false)
        onAddingChange?.(false)
        return
      }
      setBusy(false)
      onAddingChange?.(false)
    }
    if (inline) {
      setQuery(null)
      return
    }
    close()
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const optionId = (i: number) => `${id}-opt-${i}`
  const labelOf = (item: Item) =>
    item.kind === 'none' ? '정하지 않음' : item.kind === 'excluded' ? EXCLUDED_LABEL : item.kind === 'opponent' ? item.opponent.name : `새 상대로 추가: ${item.name}`
  const isSelected = (item: Item) =>
    (item.kind === 'none' && value === null) || (item.kind === 'excluded' && value === EXCLUDED) || (item.kind === 'opponent' && item.opponent.id === value)
  const firstOpponent = items.findIndex((x) => x.kind === 'opponent')

  if (inline)
    return (
      <div className="opp-inline">
        <div className="input-with-icon psearch">
          <Search size={16} aria-hidden />
          <input
            id={inputId}
            ref={inputRef}
            className="input"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={items[active] ? optionId(active) : undefined}
            aria-label={label}
            aria-describedby={sameName ? `${id}-same` : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={OPPONENT_LIMITS.name}
            placeholder="상대 이름으로 찾기 · 없으면 새로 만들어요"
            value={query ?? ''}
            disabled={disabled || busy}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
              setError(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActive((a) => Math.min(a + 1, items.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActive((a) => Math.max(a - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                void choose(items[active])
              }
            }}
          />
          {busy && <Spinner />}
        </div>
        <ul id={listId} role="listbox" aria-label={label} className="card opp-cands">
          {items.map((item, i) => {
            const sub =
              item.kind === 'add' ? '이름은 나중에 고칠 수 있어요' : item.kind === 'excluded' ? '편성·승패는 통계에 그대로, 상대 분석에서만 빼요' : item.kind === 'none' ? '이 전투의 상대 연결을 풀어요' : null
            return (
              <li key={item.kind === 'opponent' ? item.opponent.id : item.kind} role="presentation">
                <div
                  id={optionId(i)}
                  data-index={i}
                  role="option"
                  aria-selected={isSelected(item)}
                  className={`opp-cand${isSelected(item) ? ' on' : ''}${item.kind === 'excluded' || item.kind === 'none' ? ' muted' : ''}${i === active ? ' active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void choose(item)}
                >
                  <span className="opp-av" aria-hidden>
                    {item.kind === 'opponent' ? item.opponent.name.slice(0, 1) : item.kind === 'add' ? <UserPlus size={14} /> : <UserX size={14} />}
                  </span>
                  <span className="opp-cand-text">
                    <span className="opp-cand-t">{item.kind === 'add' ? `새 상대 "${item.name}"` : item.kind === 'excluded' ? '익명이라 빼기' : item.kind === 'none' ? '정하지 않음으로' : item.opponent.name}</span>
                    {sub && <span className="caption">{sub}</span>}
                  </span>
                  {isSelected(item) && <Check size={18} aria-hidden className="opp-cand-check" />}
                </div>
              </li>
            )
          })}
        </ul>
        {sameName && (
          <p id={`${id}-same`} className="caption">
            {sameNameNote}
          </p>
        )}
        {error && (
          <p id={`${id}-error`} className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    )

  return (
    <div className={`opponent-picker${hideLabel ? ' compact' : ''}`}>
      <label htmlFor={inputId} className={hideLabel ? 'visually-hidden' : undefined}>
        {label}
      </label>
      <div className="combo">
        <input
          id={inputId}
          ref={inputRef}
          className="input input-sm combo-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && items[active] ? optionId(active) : undefined}
          aria-invalid={!!error}
          aria-describedby={[error && `${id}-error`, sameName && `${id}-same`].filter(Boolean).join(' ') || undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={OPPONENT_LIMITS.name}
          placeholder={value === null ? (hideLabel ? '상대 고르기' : '정하지 않음 · 이름으로 찾기') : undefined}
          value={query ?? selectedLabel}
          disabled={disabled || busy}
          onFocus={(e) => e.currentTarget.select()}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
            setActive(0)
            setError(null)
          }}
          onBlur={() => {
            // 목록 항목은 누를 때 포커스를 가져가지 않으므로, 포커스가 나가면 고르지 않고 닫는다
            if (!busy) close()
          }}
          onKeyDown={(e) => {
            // 한글 조합 중의 키(방향키·Enter·Esc)는 입력기에 맡긴다
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              if (!open) setOpen(true)
              else setActive((a) => Math.min(a + 1, items.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(a - 1, 0))
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (open) void choose(items[active])
              else setOpen(true)
            } else if (e.key === 'Escape') {
              if (open || query !== null) {
                e.preventDefault()
                e.stopPropagation()
                close()
              }
            } else if (e.key === 'Tab') close()
          }}
        />
        {busy ? <Spinner /> : <ChevronDown size={14} className="combo-chevron" aria-hidden />}
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="combo-list" popover="manual" hidden={!open}>
        {items.map((item, i) => (
          <li key={item.kind === 'opponent' ? item.opponent.id : item.kind} role="presentation">
            {i === firstOpponent && !key && <p className="combo-group">이 시즌의 상대</p>}
            <div
              id={optionId(i)}
              data-index={i}
              role="option"
              aria-selected={isSelected(item)}
              className={`combo-option${i === active ? ' active' : ''}${item.kind === 'add' ? ' add' : ''}`}
              // 누를 때 입력 칸의 포커스를 빼앗지 않는다 (빼앗으면 blur로 목록이 먼저 닫힌다)
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => void choose(item)}
            >
              {item.kind === 'add' ? <UserPlus size={14} aria-hidden /> : item.kind === 'excluded' ? <UserX size={14} aria-hidden /> : <span className="combo-check" aria-hidden>{isSelected(item) && <Check size={14} />}</span>}
              <span className="combo-label">{labelOf(item)}</span>
            </div>
          </li>
        ))}
        {!items.length && <li className="combo-empty caption">맞는 상대가 없어요.</li>}
        {sameName && (
          <li id={`${id}-same`} className="combo-empty caption">
            {sameNameNote}
          </li>
        )}
      </ul>
      {error && (
        <p id={`${id}-error`} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
