// 학생 고르기 대화상자. 이격 확인이 필요하면 같은 학생의 이격을 맨 위에 보여 준다.
// 휴대폰(시안 01 A ③): 아래 시트 — 스크린샷 조각 → 지금 학생 · 이름 글자 비교, 찾기, 후보 4열 격자(고른 학생은 체크), 머리에 "빈칸으로".

import { useMemo, useState } from 'react'
import { ArrowRight, Check, Search, TriangleAlert } from 'lucide-react'
import type { RosterStudent, Squad } from '../../../shared/types'
import { normalizeName } from '../../../shared/fuzzy'
import { useApp } from '../lib/store'
import type { Rect } from '../../../engine/image'
import { Dialog, PanelCrop, StudentIcon } from './ui'
import { usePhone } from '../lib/phone'

export interface PickerRequest {
  title: string
  squad: Squad
  current: string | null
  /** 맨 위에 따로 보여 줄 후보 (이격 또는 점수 상위) */
  suggestions: string[]
  suggestionLabel: string
  /** 스크린샷에서 잘라 낸 초상화 (비교용) */
  crop?: { src: string; rect: Rect }
  ocrText?: string | null
  /** 확인이 필요한 까닭 (휴대폰 시트의 비교 칸에 노란 배지로) */
  warn?: string | null
}

function matches(s: RosterStudent, q: string): boolean {
  if (!q) return true
  const n = normalizeName(q)
  return [s.name, s.baseName, ...s.aliases].some((x) => normalizeName(x).includes(n))
}

export function StudentPicker({
  request,
  onPick,
  onClose,
}: {
  request: PickerRequest | null
  onPick: (key: string | null) => void
  onClose: () => void
}) {
  const { roster, settings, studentsByKey } = useApp()
  const phone = usePhone()
  const [query, setQuery] = useState('')
  const pool = useMemo(
    () =>
      roster.students.filter(
        (s) => s.squad === request?.squad && (settings.server === 'jp' ? s.released.jp : s.released.global),
      ),
    [roster, request?.squad, settings.server],
  )
  const filtered = pool.filter((s) => matches(s, query.trim()))
  const suggestions = (request?.suggestions ?? []).map((k) => studentsByKey.get(k)).filter((s): s is RosterStudent => !!s)

  const pick = (key: string | null) => {
    onPick(key)
    setQuery('')
  }

  const grid = (list: RosterStudent[]) => (
    <div className="picker-grid">
      {list.map((s) => (
        <button
          key={s.key}
          type="button"
          className={`picker-item ${s.key === request?.current ? 'current' : ''}`}
          onClick={() => pick(s.key)}
          aria-pressed={s.key === request?.current}
        >
          <StudentIcon student={s} size={56} />
          <span className="picker-name">{s.name}</span>
        </button>
      ))}
    </div>
  )

  if (phone) {
    const current = request?.current ? studentsByKey.get(request.current) : undefined
    const tiles = (list: RosterStudent[]) => (
      <div className="ptiles">
        {list.map((s) => {
          const on = s.key === request?.current
          return (
            <button key={s.key} type="button" className={`ptile ${on ? 'on' : ''}`} onClick={() => pick(s.key)} aria-pressed={on}>
              {on && (
                <span className="ptile-check" aria-hidden>
                  <Check size={12} strokeWidth={3} />
                </span>
              )}
              <StudentIcon student={s} size={56} />
              <span className="ptile-name">{s.name}</span>
            </button>
          )
        })}
      </div>
    )
    return (
      <Dialog
        open={!!request}
        title={request?.title ?? ''}
        onClose={() => {
          setQuery('')
          onClose()
        }}
        headerAction={
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => pick(null)}>
            빈칸으로
          </button>
        }
      >
        {request && (
          <div className="ppicker">
            <div className="ppicker-cmp">
              {request.crop && (
                <figure>
                  <PanelCrop src={request.crop.src} rect={request.crop.rect} size={64} alt="스크린샷의 초상화" />
                  <figcaption>스크린샷</figcaption>
                </figure>
              )}
              <ArrowRight size={18} aria-hidden className="muted" />
              <figure>
                <StudentIcon student={current} size={64} />
                <figcaption>지금</figcaption>
              </figure>
              <div className="ppicker-ocr">
                {request.ocrText ? (
                  <>
                    <span className="caption">이름 글자</span>
                    <b>{request.ocrText}</b>
                  </>
                ) : (
                  <b>{current?.name ?? '빈칸'}</b>
                )}
                {request.warn && (
                  <span className="badge badge-warning">
                    <TriangleAlert size={12} aria-hidden />
                    {request.warn}
                  </span>
                )}
              </div>
            </div>
            <div className="input-with-icon psearch">
              <Search size={16} aria-hidden />
              <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="이름이나 별칭 · 예: 호시노, 수영복" aria-label="이름이나 별칭으로 찾기" />
            </div>
            {!query && suggestions.length > 0 && (
              <section className="ppicker-group" aria-label={request.suggestionLabel}>
                <h3>
                  {request.suggestionLabel} <span className="caption">스크린샷과 같은 얼굴을 골라 주세요</span>
                </h3>
                {tiles(suggestions)}
              </section>
            )}
            <section className="ppicker-group" aria-label={`${request.squad === 'striker' ? 'STRIKER' : 'SPECIAL'} 전체`}>
              <h3>
                {request.squad === 'striker' ? 'STRIKER' : 'SPECIAL'} 전체 <span className="caption num">{filtered.length}</span>
              </h3>
              {filtered.length ? tiles(filtered) : <p className="caption">찾는 학생이 없어요.</p>}
            </section>
          </div>
        )}
      </Dialog>
    )
  }

  return (
    <Dialog
      open={!!request}
      title={request?.title ?? ''}
      wide
      onClose={() => {
        setQuery('')
        onClose()
      }}
      footer={
        <button type="button" className="btn btn-secondary" onClick={() => pick(null)}>
          빈칸으로 두기
        </button>
      }
    >
      {request && (
        <div className="picker">
          <div className="picker-head">
            {request.crop && (
              <figure className="picker-crop">
                <PanelCrop src={request.crop.src} rect={request.crop.rect} size={72} alt="스크린샷의 초상화" />
                <figcaption className="caption">스크린샷</figcaption>
              </figure>
            )}
            <div className="picker-search field">
              <label htmlFor="picker-search">이름이나 별칭으로 찾기</label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input
                  id="picker-search"
                  className="input"
                  value={query}
                  autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="예: 호시노, 수영복"
                />
              </div>
              {request.ocrText && <p className="caption">스크린샷 이름 글자: {request.ocrText}</p>}
            </div>
          </div>
          {!query && suggestions.length > 0 && (
            <section>
              <h3 className="picker-section-title">{request.suggestionLabel}</h3>
              {grid(suggestions)}
            </section>
          )}
          <section>
            <h3 className="picker-section-title">
              {request.squad === 'striker' ? 'STRIKER' : 'SPECIAL'} 전체 <span className="num muted">{filtered.length}</span>
            </h3>
            {filtered.length ? grid(filtered) : <p className="muted">찾는 학생이 없어요.</p>}
          </section>
        </div>
      )}
    </Dialog>
  )
}
