// 전투 한 건의 양쪽 편성·역할·승패·딜량을 확인하고 고치는 편집기. 가져오기와 기록 수정에서 함께 쓴다.

import { useState } from 'react'
import { ArrowRight, Check, Pencil, Shield, Swords, TriangleAlert } from 'lucide-react'
import type { Outcome, Role } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { iconRect } from '../../../engine/layout'
import { type Attention, type Draft, type DraftSlot, type SideName, needsDamage, needsStudent, setOutcome, setRole, updateSlot } from '../lib/draft'
import { useApp } from '../lib/store'
import { PanelCrop, Segmented, StudentIcon } from './ui'
import { StudentPicker, type PickerRequest } from './StudentPicker'
import { OpponentPicker } from './OpponentPicker'
import { OpponentHintNote } from './OpponentHintNote'
import type { OpponentHintView } from '../lib/opponentHintView'

function studentNote(s: DraftSlot): { text: string; warn: boolean } | null {
  if (needsStudent(s)) {
    if (s.refConflict) return { text: '기준 이미지와 아이콘 판정이 달라요', warn: true }
    if (s.status === 'variant') return { text: '이격 확인 필요', warn: true }
    return { text: '학생 확인 필요', warn: true }
  }
  if (s.resolvedBy === 'ocr') return { text: '이름 글자로 확인', warn: false }
  if (s.resolvedBy === 'user') return { text: '직접 확인', warn: false }
  return null
}

export const slotButtonId = (side: SideName, index: number) => `slot-${side}-${index}`
export const damageInputId = (side: SideName, index: number) => `dmg-${side}-${index}`
export const SIDES_CONFIRM_ID = 'sides-confirm'

/** 확인할 곳으로 초점 옮기기 */
export function focusAttention(a: Attention): void {
  const id = a.kind === 'sides' ? SIDES_CONFIRM_ID : a.kind === 'student' ? slotButtonId(a.side, a.index) : damageInputId(a.side, a.index)
  const el = document.getElementById(id)
  el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el?.focus({ preventScroll: true })
}

function SlotRow({
  panelUrl,
  side,
  index,
  slot,
  onPick,
  onAccept,
  onDamage,
}: {
  panelUrl: string | null
  side: SideName
  index: number
  slot: DraftSlot
  onPick: () => void
  onAccept: () => void
  onDamage: (v: number | null) => void
}) {
  const { studentsByKey } = useApp()
  const student = slot.studentKey ? studentsByKey.get(slot.studentKey) : undefined
  const studentWarn = needsStudent(slot)
  const damageWarn = needsDamage(slot)
  const note = studentNote(slot)
  const squad = index < STRIKER_COUNT ? 'STRIKER' : 'SPECIAL'
  return (
    <li className={`slot-row ${studentWarn || damageWarn ? 'attention' : ''}`}>
      <span className={`slot-index ${index < STRIKER_COUNT ? 'striker' : 'special'}`} title={squad}>
        <span className="visually-hidden">{squad} </span>
        {index + 1}
      </span>
      {panelUrl ? (
        <PanelCrop src={panelUrl} rect={iconRect(side, index)} size={40} alt={`스크린샷 ${index + 1}번 칸`} />
      ) : (
        <span className="panel-crop placeholder" />
      )}
      <ArrowRight size={14} aria-hidden className="muted" />
      <button
        id={slotButtonId(side, index)}
        type="button"
        className="slot-student"
        onClick={onPick}
        aria-label={`${index + 1}번 칸 학생 바꾸기 (현재: ${student?.name ?? '빈칸'}${studentWarn ? ', 확인 필요' : ''})`}
      >
        <StudentIcon student={student} size={40} />
        <span className="slot-student-text">
          <span className="slot-name">{student?.name ?? '빈칸'}</span>
          {note && (
            <span className={`slot-status ${note.warn ? 'warn' : ''}`}>
              {note.warn && <TriangleAlert size={12} aria-hidden />}
              {note.text}
            </span>
          )}
        </span>
        <Pencil size={14} aria-hidden className="slot-edit-icon" />
      </button>
      {(studentWarn || damageWarn) && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onAccept} disabled={studentWarn && !slot.studentKey}>
          <Check size={14} aria-hidden />
          맞아요
        </button>
      )}
      <span className="slot-damage-field">
        <label className="visually-hidden" htmlFor={damageInputId(side, index)}>
          {index + 1}번 칸 딜량
        </label>
        <input
          id={damageInputId(side, index)}
          className={`input num slot-damage ${damageWarn ? 'warn' : ''}`}
          inputMode="numeric"
          value={slot.damage ?? ''}
          placeholder="딜량"
          aria-invalid={damageWarn}
          aria-describedby={damageWarn ? `dmg-note-${side}-${index}` : undefined}
          onChange={(e) => {
            const v = e.target.value.replace(/[^\d]/g, '')
            onDamage(v ? Number(v) : null)
          }}
        />
        {damageWarn && (
          <span id={`dmg-note-${side}-${index}`} className="slot-status warn damage-note">
            <TriangleAlert size={12} aria-hidden />
            {slot.damage === null ? '숫자를 읽지 못했어요' : '숫자를 확인해 주세요'}
          </span>
        )}
      </span>
    </li>
  )
}

export function BattleEditor({
  draft,
  panelUrl,
  onChange,
  readOnly = false,
  opponent,
}: {
  draft: Draft
  panelUrl: string | null
  onChange: (d: Draft) => void
  /** 저장 중에는 고친 내용이 저장본과 어긋나지 않도록 잠근다 */
  readOnly?: boolean
  /** 상대 고르기 (내가 공격한 전투일 때만 보인다). 상대 기록은 이 기기에만 */
  opponent?: {
    seasonId: string | null
    value: string | null
    onChange: (id: string | null) => void
    /** 가져오기의 상대 제안 (닉네임·프로필, src/renderer/src/lib/opponentHintView.ts) */
    hint?: OpponentHintView
    /** 상대 칸에서 새 상대를 만드는 동안 true (가져오기가 저장을 잠근다) */
    onAddingChange?: (adding: boolean) => void
  }
}) {
  const [picker, setPicker] = useState<{ side: SideName; index: number; req: PickerRequest } | null>(null)
  /** 상대 제안의 "다른 사람이면 새 상대로": 상대 칸에 읽은 닉네임을 채운다 */
  const [prefill, setPrefill] = useState<{ name: string } | null>(null)
  const { studentsByKey, roster } = useApp()

  const openPicker = (side: SideName, index: number) => {
    const slot = draft[side].slots[index]
    const isVariant = slot.status === 'variant' && slot.variants.length > 0
    const base = slot.studentKey ? studentsByKey.get(slot.studentKey)?.baseName : undefined
    const squad = index < STRIKER_COUNT ? 'striker' : 'special'
    // 저장된 기록을 고칠 때처럼 인식 후보가 없으면, 지금 학생의 이격들을 먼저 보여 준다
    const sameBase = base ? roster.students.filter((s) => s.baseName === base && s.squad === squad).map((s) => s.key) : []
    const suggestions = isVariant ? slot.variants : slot.candidates.length ? slot.candidates.map((c) => c.key).slice(0, 6) : sameBase
    setPicker({
      side,
      index,
      req: {
        title: `${side === 'left' ? '왼쪽' : '오른쪽'} ${index + 1}번 칸 학생`,
        squad,
        current: slot.studentKey,
        suggestions,
        suggestionLabel: isVariant || !slot.candidates.length ? `${base ?? ''} 이격` : '비슷한 후보',
        ocrText: slot.ocrText,
        crop: panelUrl ? { src: panelUrl, rect: iconRect(side, index) } : undefined,
      },
    })
  }

  const sideCard = (side: SideName) => {
    const d = draft[side]
    const sideLabel = side === 'left' ? '왼쪽' : '오른쪽'
    return (
      <section className="side-card" aria-label={side === 'left' ? '왼쪽 (캡처한 본인)' : '오른쪽 (상대)'}>
        <header className="side-card-head">
          <h3>{side === 'left' ? '왼쪽 · 나' : '오른쪽 · 상대'}</h3>
          <Segmented<Role>
            label={`${sideLabel} 역할`}
            value={d.role}
            onChange={(r) => onChange(setRole(draft, side, r))}
            options={[
              { value: 'attack', label: '공격', icon: <Swords size={14} aria-hidden /> },
              { value: 'defense', label: '방어', icon: <Shield size={14} aria-hidden /> },
            ]}
          />
          <Segmented<Outcome>
            label={`${sideLabel} 결과`}
            value={d.outcome}
            onChange={(o) => onChange(setOutcome(draft, side, o))}
            options={[
              { value: 'win', label: '승리' },
              { value: 'lose', label: '패배' },
            ]}
          />
        </header>
        {side === 'right' && opponent && (
          <div className="side-card-opponent">
            <OpponentPicker
              seasonId={opponent.seasonId}
              value={opponent.value}
              onChange={opponent.onChange}
              disabled={readOnly}
              onAddingChange={opponent.onAddingChange}
              prefill={prefill}
              onPrefilled={() => setPrefill(null)}
            />
            {opponent.hint && (
              <OpponentHintNote
                hint={opponent.hint}
                seasonId={opponent.seasonId}
                disabled={readOnly}
                onChange={opponent.onChange}
                onPrefill={(name) => setPrefill({ name })}
                onAddingChange={opponent.onAddingChange}
              />
            )}
          </div>
        )}
        <ol className="slot-list">
          {d.slots.map((slot, i) => (
            <SlotRow
              key={i}
              panelUrl={panelUrl}
              side={side}
              index={i}
              slot={slot}
              onPick={() => openPicker(side, i)}
              onAccept={() =>
                onChange(
                  updateSlot(draft, side, i, {
                    resolved: true,
                    resolvedBy: slot.resolved ? slot.resolvedBy : 'user',
                    damageResolved: true,
                    // 학생을 직접 확인한 칸만 기준 이미지로 남긴다
                    learn: slot.learn || !slot.resolved,
                  }),
                )
              }
              onDamage={(v) => onChange(updateSlot(draft, side, i, { damage: v, damageResolved: true }))}
            />
          ))}
        </ol>
      </section>
    )
  }

  return (
    <fieldset className="battle-editor-wrap" disabled={readOnly} aria-busy={readOnly || undefined}>
      <legend className="visually-hidden">전투 내용 확인</legend>
      {!draft.sidesResolved && (
        <div className="notice warn sides-confirm" role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>공격/방어 아이콘이나 Win/Lose 글자를 확실히 읽지 못했어요. 아래 역할·결과가 맞는지 확인해 주세요.</span>
          <button id={SIDES_CONFIRM_ID} type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...draft, sidesResolved: true })}>
            <Check size={14} aria-hidden />
            맞아요
          </button>
        </div>
      )}
      <div className="battle-editor">
        {sideCard('left')}
        {sideCard('right')}
      </div>
      <StudentPicker
        request={readOnly ? null : (picker?.req ?? null)}
        onClose={() => setPicker(null)}
        onPick={(key) => {
          if (!picker) return
          onChange(
            updateSlot(draft, picker.side, picker.index, {
              studentKey: key,
              resolved: true,
              resolvedBy: 'user',
              status: key ? draft[picker.side].slots[picker.index].status : 'empty',
              learn: !!key,
              refConflict: false,
            }),
          )
          setPicker(null)
        }}
      />
    </fieldset>
  )
}
