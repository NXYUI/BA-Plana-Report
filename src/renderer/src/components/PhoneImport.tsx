// 가져오기 휴대폰 화면 조각 (사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/01 A "한 장씩 넘기며 확인"):
// - ReviewRail: 위 상태 줄 (스크린샷 한 장 = 한 칸, 글자로 상태)
// - PhoneReviewEditor: "나 VS 상대" 한 줄(나 쪽 역할·승패를 누르면 상대는 저절로 반대, 시각·상대는 눌러서 시트) + 칸마다 한 줄
//   "번호 · 스크린샷 조각 → 학생 · 피해량". 확인할 칸만 노랗게 펼쳐 "다른 학생 · 맞아요". 학생을 누르면 학생 시트(StudentPicker 휴대폰 모양)
// - PhoneImportStart: 처음 화면 (찍을 화면 그림, 3단계, 읽지 못하는 화면, 저장할 시즌, 엄지 자리의 큰 버튼)
// 데이터 처리(인식·저장)는 ImportPage가 하고, 여기서는 그리기와 초안 고치기만 한다.

import { useState, type ReactNode } from 'react'
import { ArrowRight, Camera, Check, Clock, ImagePlus, Save, Shield, Swords, TriangleAlert, X } from 'lucide-react'
import { STRIKER_COUNT } from '../../../shared/constants'
import { EXCLUDED } from '../../../shared/opponents'
import { iconRect } from '../../../engine/layout'
import { type Attention, type Draft, type DraftSlot, type SideName, needsDamage, needsStudent, setOutcome, setRole, updateSlot } from '../lib/draft'
import { fromLocalInput, shortDateTime, toLocalInput } from '../lib/format'
import { useApp } from '../lib/store'
import { Dialog, PanelCrop, StudentIcon } from './ui'
import { SIDES_CONFIRM_ID, damageInputId, slotButtonId } from './BattleEditor'
import type { OpponentHintView } from '../lib/opponentHintView'
import { OpponentHintNote } from './OpponentHintNote'
import { StudentPicker, type PickerRequest } from './StudentPicker'
import { OpponentPicker } from './OpponentPicker'
import { DutyStand } from './DutyPhone'

export type RailTone = 'saved' | 'cur' | 'ready' | 'warn' | 'busy' | 'bad'

/** 위 상태 줄: 한 장 = 한 칸 (지금 보는 장은 진하게). 많으면 옆으로 밀린다 */
export function ReviewRail({ items, selectedId, onSelect }: { items: Array<{ id: string; text: string; tone: RailTone }>; selectedId: string | null; onSelect: (id: string) => void }) {
  return (
    <div className="prail" role="group" aria-label="가져온 스크린샷">
      {items.map((x, i) => {
        const cur = x.id === selectedId
        return (
          <button
            key={x.id}
            type="button"
            className={`prail-st ${cur ? 'cur' : x.tone}`}
            aria-current={cur || undefined}
            aria-label={`${i + 1}번째 스크린샷: ${x.text}`}
            onClick={() => onSelect(x.id)}
          >
            {x.tone === 'saved' && !cur && <Check size={12} strokeWidth={3} aria-hidden />}
            {x.text}
          </button>
        )
      })}
    </div>
  )
}

/** 확인할 곳의 이름 ("나 2번 칸", "역할·승패") */
export const attentionLabel = (a: Attention) => (a.kind === 'sides' ? '역할·승패' : `${a.side === 'left' ? '나' : '상대'} ${a.index + 1}번 칸`)

const ROLE_TEXT = { attack: '공격', defense: '방어' } as const
const OUTCOME_TEXT = { win: '승리', lose: '패배' } as const

function noteOf(s: DraftSlot): { text: string; warn: boolean } | null {
  if (needsStudent(s)) {
    if (s.refConflict) return { text: '기준 이미지와 아이콘 판정이 달라요', warn: true }
    if (s.status === 'variant') return { text: '이격 확인 필요', warn: true }
    return { text: '학생 확인 필요', warn: true }
  }
  if (s.resolvedBy === 'ocr') return { text: '이름 글자로 확인', warn: false }
  if (s.resolvedBy === 'user') return { text: '직접 확인', warn: false }
  return null
}

function PhoneSlot({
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
  const note = noteOf(slot)
  const striker = index < STRIKER_COUNT
  const who = side === 'left' ? '나' : '상대'
  return (
    <li className={`pslot ${studentWarn || damageWarn ? 'att' : ''}`}>
      <div className="pslot-main">
        <span className={`pslot-ix num ${striker ? '' : 'sp'}`}>
          <span className="visually-hidden">{striker ? 'STRIKER' : 'SPECIAL'} </span>
          {index + 1}
        </span>
        {panelUrl ? <PanelCrop src={panelUrl} rect={iconRect(side, index)} size={32} alt={`스크린샷 ${index + 1}번 칸`} /> : <span className="panel-crop placeholder pslot-crop" />}
        <ArrowRight size={14} aria-hidden className="pslot-to" />
        <button
          id={slotButtonId(side, index)}
          type="button"
          className="pslot-who"
          onClick={onPick}
          aria-label={`${who} ${index + 1}번 칸 학생 바꾸기 (지금: ${student?.name ?? '빈칸'}${studentWarn ? ', 확인 필요' : ''})`}
        >
          <StudentIcon student={student} size={32} />
          <span className="pslot-nm">
            <b>{student?.name ?? '빈칸'}</b>
            {note && !note.warn && <span className="pslot-ok">{note.text}</span>}
          </span>
        </button>
        <label className="visually-hidden" htmlFor={damageInputId(side, index)}>
          {who} {index + 1}번 칸 피해량
        </label>
        <input
          id={damageInputId(side, index)}
          className={`pslot-dmg num ${damageWarn ? 'warn' : ''}`}
          inputMode="numeric"
          value={slot.damage === null ? '' : slot.damage.toLocaleString('ko-KR')}
          placeholder="피해량"
          aria-invalid={damageWarn}
          onChange={(e) => {
            const v = e.target.value.replace(/[^\d]/g, '')
            onDamage(v ? Number(v) : null)
          }}
        />
      </div>
      {(studentWarn || damageWarn) && (
        <div className="pslot-fix">
          <span className="pslot-why">
            <TriangleAlert size={14} aria-hidden />
            {studentWarn ? note?.text : slot.damage === null ? '피해량을 읽지 못했어요' : '피해량 확인 필요'}
          </span>
          {studentWarn && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onPick}>
              다른 학생
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={onAccept} disabled={studentWarn && !slot.studentKey}>
            <Check size={14} aria-hidden />
            맞아요
          </button>
        </div>
      )}
    </li>
  )
}

/** 확인 화면 편집기 (휴대폰) */
export function PhoneReviewEditor({
  draft,
  panelUrl,
  onChange,
  readOnly = false,
  playedAt,
  playedAtSource,
  onPlayedAt,
  opponent,
}: {
  draft: Draft
  panelUrl: string | null
  onChange: (d: Draft) => void
  readOnly?: boolean
  playedAt: string | null
  playedAtSource?: string | null
  onPlayedAt: (iso: string | null) => void
  opponent: {
    seasonId: string | null
    value: string | null
    onChange: (id: string | null) => void
    hint?: OpponentHintView
    /** 새 상대를 만드는 동안 true (가져오기가 저장을 잠근다) */
    onAddingChange?: (adding: boolean) => void
  }
}) {
  const { studentsByKey, roster, opponents } = useApp()
  const [picker, setPicker] = useState<{ side: SideName; index: number; req: PickerRequest } | null>(null)
  const [timeOpen, setTimeOpen] = useState(false)
  const [oppOpen, setOppOpen] = useState(false)
  /** 상대 제안의 "다른 사람이면 새 상대로": 시트의 상대 칸에 읽은 닉네임을 채운다 (채우면 바로 비운다) */
  const [prefill, setPrefill] = useState<{ name: string } | null>(null)
  const closeOpp = () => {
    setOppOpen(false)
    setPrefill(null)
  }
  const left = draft.left
  const right = draft.right

  const openPicker = (side: SideName, index: number) => {
    const slot = draft[side].slots[index]
    const isVariant = slot.status === 'variant' && slot.variants.length > 0
    const base = slot.studentKey ? studentsByKey.get(slot.studentKey)?.baseName : undefined
    const squad = index < STRIKER_COUNT ? 'striker' : 'special'
    const sameBase = base ? roster.students.filter((s) => s.baseName === base && s.squad === squad).map((s) => s.key) : []
    const suggestions = isVariant ? slot.variants : slot.candidates.length ? slot.candidates.map((c) => c.key).slice(0, 6) : sameBase
    const note = noteOf(slot)
    setPicker({
      side,
      index,
      req: {
        title: `${side === 'left' ? '나' : '상대'} · ${index + 1}번 칸 학생`,
        squad,
        current: slot.studentKey,
        suggestions,
        suggestionLabel: isVariant || !slot.candidates.length ? `${base ?? ''} 이격` : '비슷한 후보',
        ocrText: slot.ocrText,
        crop: panelUrl ? { src: panelUrl, rect: iconRect(side, index) } : undefined,
        warn: note?.warn ? note.text : null,
      },
    })
  }

  const oppName =
    opponent.value === EXCLUDED ? '분석 제외' : opponent.value ? (opponents.opponents.find((o) => o.id === opponent.value)?.name ?? null) : null
  const hint = opponent.hint
  /** 제안 한 줄: 고를 상대(여럿이면 첫 상대 외 n), 없으면 읽은 닉네임으로 새 상대 */
  const suggested =
    hint?.kind !== 'hint' || hint.auto
      ? null
      : hint.picks.length
        ? `${hint.picks[0].name}${hint.picks.length > 1 ? ` 외 ${hint.picks.length - 1}` : ''}`
        : hint.read
          ? `새 상대 "${hint.read.name}"`
          : null
  const oppLine: ReactNode =
    hint?.kind === 'reading' ? (
      <span className="caption">닉네임 읽는 중…</span>
    ) : oppName ? (
      <>
        {hint?.kind === 'hint' && hint.auto && <span className="badge badge-win">자동</span>}
        <span className="pface-name">{oppName}</span>
      </>
    ) : suggested ? (
      <>
        <span className="badge badge-warning">제안</span>
        <span className="pface-name">{suggested}</span>
      </>
    ) : (
      <span className="pface-name">상대 고르기</span>
    )

  const side = (name: SideName) => {
    const d = draft[name]
    return (
      <section className="pslots-sec" aria-label={name === 'left' ? '나 (캡처한 본인)' : '상대'}>
        <div className="psec-head pslots-head">
          <h2>{name === 'left' ? '나' : '상대'}</h2>
          <span className="caption">
            {ROLE_TEXT[d.role]} · {OUTCOME_TEXT[d.outcome]}
          </span>
          {name === 'left' && <span className="caption pslots-dmg-h">피해량</span>}
        </div>
        <ol className="card pslots">
          {d.slots.map((slot, i) => (
            <PhoneSlot
              key={i}
              panelUrl={panelUrl}
              side={name}
              index={i}
              slot={slot}
              onPick={() => openPicker(name, i)}
              onAccept={() =>
                onChange(
                  updateSlot(draft, name, i, {
                    resolved: true,
                    resolvedBy: slot.resolved ? slot.resolvedBy : 'user',
                    damageResolved: true,
                    learn: slot.learn || !slot.resolved,
                  }),
                )
              }
              onDamage={(v) => onChange(updateSlot(draft, name, i, { damage: v, damageResolved: true }))}
            />
          ))}
        </ol>
      </section>
    )
  }

  return (
    <fieldset className="preview-editor" disabled={readOnly} aria-busy={readOnly || undefined}>
      <legend className="visually-hidden">전투 내용 확인</legend>
      {/* 나 VS 상대: 나 쪽 역할·승패를 누르면 바뀌고 상대는 저절로 반대 */}
      <div className={`card pface ${draft.sidesResolved ? '' : 'att'}`}>
        <div className="pface-half">
          <span className="pface-who">나</span>
          <span className="pface-badges">
            <button
              type="button"
              className={`badge pface-badge ${left.role === 'attack' ? 'badge-attack' : 'badge-defense'}`}
              aria-label={`내 역할 ${ROLE_TEXT[left.role]}, 누르면 ${left.role === 'attack' ? '방어' : '공격'}로 바꿔요`}
              onClick={() => onChange(setRole(draft, 'left', left.role === 'attack' ? 'defense' : 'attack'))}
            >
              {left.role === 'attack' ? <Swords size={14} aria-hidden /> : <Shield size={14} aria-hidden />}
              {ROLE_TEXT[left.role]}
            </button>
            <button
              type="button"
              className={`badge pface-badge ${left.outcome === 'win' ? 'badge-win' : 'badge-lose'}`}
              aria-label={`내 결과 ${OUTCOME_TEXT[left.outcome]}, 누르면 ${left.outcome === 'win' ? '패배' : '승리'}로 바꿔요`}
              onClick={() => onChange(setOutcome(draft, 'left', left.outcome === 'win' ? 'lose' : 'win'))}
            >
              {OUTCOME_TEXT[left.outcome]}
            </button>
          </span>
          <button type="button" className="pface-sub time" onClick={() => setTimeOpen(true)} aria-label={`전투 시각 ${playedAt ? shortDateTime(playedAt) : '없음'}, 바꾸기`}>
            <Clock size={14} aria-hidden className="muted" />
            <span className="num">{playedAt ? shortDateTime(playedAt) : '시각 정하기'}</span>
          </button>
        </div>
        <div className="pface-mid" aria-hidden>
          <span className="pface-vs">VS</span>
        </div>
        <div className="pface-half opp">
          <span className="pface-who">상대</span>
          <span className="pface-badges">
            <span className={`badge ${right.role === 'attack' ? 'badge-attack' : 'badge-defense'}`}>
              {right.role === 'attack' ? <Swords size={14} aria-hidden /> : <Shield size={14} aria-hidden />}
              {ROLE_TEXT[right.role]}
            </span>
            <span className={`badge ${right.outcome === 'win' ? 'badge-win' : 'badge-lose'}`}>{OUTCOME_TEXT[right.outcome]}</span>
          </span>
          <button type="button" className="pface-sub" onClick={() => setOppOpen(true)} aria-label={`상대 ${oppName ?? '정하지 않음'}, 바꾸기`}>
            {oppLine}
          </button>
        </div>
      </div>
      {!draft.sidesResolved && (
        <div className="notice warn pface-fix" role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>공격·방어나 승패를 확실히 읽지 못했어요. 맞는지 확인해 주세요.</span>
          <button id={SIDES_CONFIRM_ID} type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...draft, sidesResolved: true })}>
            <Check size={14} aria-hidden />
            맞아요
          </button>
        </div>
      )}
      {side('left')}
      {side('right')}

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
      <Dialog
        open={timeOpen}
        title="전투 시각"
        onClose={() => setTimeOpen(false)}
        footer={
          <button type="button" className="btn btn-primary pfilter-go" onClick={() => setTimeOpen(false)}>
            확인
          </button>
        }
      >
        <div className="pfilter-form">
          <input
            className="input"
            type="datetime-local"
            aria-label="전투 시각"
            value={toLocalInput(playedAt)}
            onChange={(e) => onPlayedAt(fromLocalInput(e.target.value))}
          />
          <p className="caption">
            {!playedAt ? '비워 두면 가져온 시각으로 정렬해요.' : playedAtSource === 'file' ? '스크린샷 파일 시각이에요. 다르면 고쳐 주세요.' : '직접 고친 시각이에요.'}
          </p>
        </div>
      </Dialog>
      <Dialog
        open={oppOpen}
        title="상대"
        onClose={closeOpp}
        footer={
          <button type="button" className="btn btn-primary pfilter-go" onClick={closeOpp}>
            확인
          </button>
        }
      >
        <div className="pfilter-form">
          <OpponentPicker
            seasonId={opponent.seasonId}
            value={opponent.value}
            onChange={opponent.onChange}
            disabled={readOnly}
            onAddingChange={opponent.onAddingChange}
            prefill={prefill}
            onPrefilled={() => setPrefill(null)}
          />
          {hint && hint.kind !== 'reading' && (
            <OpponentHintNote
              hint={hint}
              seasonId={opponent.seasonId}
              disabled={readOnly}
              onChange={opponent.onChange}
              onPrefill={(name) => setPrefill({ name })}
              onAddingChange={opponent.onAddingChange}
            />
          )}
          <p className="caption">상대 이름·메모는 이 기기에만 저장해요.</p>
        </div>
      </Dialog>
    </fieldset>
  )
}

/** 처음 화면: 찍을 화면 그림 · 3단계 · 읽지 못하는 화면, 저장할 시즌, 엄지 자리의 큰 버튼 */
export function PhoneImportStart({
  targetName,
  notices,
  remaining,
  onResume,
  onPick,
}: {
  targetName: string
  notices: ReactNode
  /** 확인하다 나온 장 수 (있으면 "이어서 확인") */
  remaining: number
  onResume: () => void
  onPick: () => void
}) {
  return (
    <div className="pimp-start">
      <section className="card pimp-guide" aria-labelledby="pimp-guide-h">
        <div className="pimp-frame" aria-hidden>
          {/* 전투 리포트 모양 그림 (실제 스크린샷은 다른 사람 닉네임이 보여 쓰지 않는다) */}
          <span className="pimp-illust">
            <span className="pimp-illust-half win">
              <b>Win</b>
              <span className="pimp-bars">
                <i style={{ height: '62%' }} />
                <i style={{ height: '44%' }} />
                <i style={{ height: '56%' }} />
                <i style={{ height: '70%' }} />
                <i style={{ height: '6%' }} />
                <i style={{ height: '6%' }} />
              </span>
            </span>
            <span className="pimp-illust-vs">VS</span>
            <span className="pimp-illust-half lose">
              <b>Lose</b>
              <span className="pimp-bars">
                <i style={{ height: '22%' }} />
                <i style={{ height: '34%' }} />
                <i style={{ height: '18%' }} />
                <i style={{ height: '88%' }} />
                <i className="sp" style={{ height: '48%' }} />
                <i className="sp" style={{ height: '64%' }} />
              </span>
            </span>
          </span>
          <span className="pimp-tag">
            <Camera size={14} />이 화면을 찍어요
          </span>
        </div>
        <h2 id="pimp-guide-h">전투 리포트를 찍어 오세요</h2>
        <ol className="pimp-steps">
          <li>
            <b>1</b>
            <span>
              전술대항전 기록에서 <strong>전투 리포트 상세</strong>를 열어요
            </span>
          </li>
          <li>
            <b>2</b>
            <span>디스코드 오버레이를 끄고 화면을 캡처해요</span>
          </li>
          <li>
            <b>3</b>
            <span>
              여기서 여러 장을 한 번에 골라요
              <span className="caption">한 번에 50장까지 · 고른 순서대로 한 장씩 확인</span>
            </span>
          </li>
        </ol>
        <div className="pimp-bad">
          <span className="pimp-bad-h">이런 화면은 읽지 못해요</span>
          <span className="pimp-bad-i">
            <X size={14} aria-hidden />
            오버레이·알림이 리포트를 덮은 화면
          </span>
          <span className="pimp-bad-i">
            <X size={14} aria-hidden />
            리포트 목록 화면, 잘라 낸 일부
          </span>
        </div>
      </section>
      <div className="pimp-target">
        <Save size={14} aria-hidden className="muted" />
        <span className="pimp-target-k">저장할 시즌</span>
        <b>{targetName}</b>
        <span className="pimp-target-hint caption">위 알약에서 바꾸기</span>
      </div>
      {notices}
      {remaining > 0 && (
        <button type="button" className="btn btn-secondary pimp-resume" onClick={onResume}>
          이어서 확인 <span className="num">{remaining}</span>장
          <ArrowRight size={16} aria-hidden />
        </button>
      )}
      {/* 빈 곳에 당번이 선다 (모자라면 빈 칸) */}
      <DutyStand />
      <button type="button" className="btn btn-primary pimp-pick" onClick={onPick}>
        <ImagePlus size={20} aria-hidden />
        사진에서 스크린샷 고르기
      </button>
      <p className="caption pimp-pc">PC에서는 끌어 놓거나 Ctrl+V로 붙여넣어도 돼요</p>
    </div>
  )
}
