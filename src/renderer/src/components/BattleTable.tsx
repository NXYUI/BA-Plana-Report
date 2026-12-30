// 전투 기록 표: 시각 | 상대 | 내 편성 | 상대 편성 | 작업. 원본(정규화 패널) 보기, 수정(시즌·시각·상대 포함), 삭제 대화상자까지 함께.
// 대전 분석의 상대·기록 화면에서 쓴다. 열 폭은 내용대로 두고 남는 폭은 표 바깥(오른쪽)에 두며,
// 좁은 폭에서는 행마다 두 줄(시각·상대·작업 / 양쪽 편성)로 바뀐다 (app.css .battle-table).

import { useId, useMemo, useState, type ReactNode, type Ref } from 'react'
import { Eye, Pencil, Save, Trash2, TriangleAlert, UserRound } from 'lucide-react'
import type { BattleRecord, BattleSide } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { dataUrl } from '../../../preload/api'
import { TABLE_PAGE, usePagination } from '../lib/pagination'
import { useApp } from '../lib/store'
import { fromLocalInput, regionLabel, seasonPeriod, shortDateTime, toLocalInput } from '../lib/format'
import { battleTime } from '../../../shared/stats'
import { EXCLUDED, resolveLinks, targetOf } from '../../../shared/opponents'
import { type Draft, type DraftSide, toBattleSide } from '../lib/draft'
import { BattleEditor } from './BattleEditor'
import { ConfirmDialog, Dialog, InfoTip, OutcomeBadge, Pager, RoleBadge, Spinner, TeamStrip } from './ui'

const toDraftSide = (s: BattleSide): DraftSide => ({
  role: s.role,
  outcome: s.outcome,
  slots: s.slots.map((x) => ({
    studentKey: x.studentKey,
    damage: x.damage,
    status: x.studentKey ? 'ok' : 'empty',
    resolved: true,
    resolvedBy: null,
    damageResolved: true,
    candidates: [],
    variants: [],
    refConflict: false,
    ocrText: null,
    learn: false,
  })),
})

function SideSummary({ side, label, portrait }: { side: BattleSide; label: string; portrait: number }) {
  const keys = side.slots.map((s) => s.studentKey)
  return (
    <div className="battle-side">
      <span className="battle-side-label caption">{label}</span>
      <RoleBadge role={side.role} />
      <OutcomeBadge outcome={side.outcome} />
      <TeamStrip strikers={keys.slice(0, STRIKER_COUNT)} specials={keys.slice(STRIKER_COUNT)} size={portrait} />
    </div>
  )
}

/** 상대 칸 기본 표시: 연결한 상대 이름, 익명이라 뺀 전투, 미정 */
export function OpponentCell({ battle }: { battle: BattleRecord }) {
  const { opponents, battles } = useApp()
  const linked = useMemo(() => resolveLinks(opponents, battles).byBattle, [opponents, battles])
  const opponent = linked.get(battle.id)
  if (opponent)
    return (
      <span className="opponent-tag" title={opponent.name}>
        <UserRound size={12} aria-hidden />
        <span className="opponent-tag-name">{opponent.name}</span>
      </span>
    )
  if (opponents.excluded.includes(battle.id))
    return (
      <span className="opponent-tag muted">
        <UserRound size={12} aria-hidden />
        익명 · 뺌
      </span>
    )
  return (
    <span className="caption" aria-label="상대를 정하지 않음">
      –
    </span>
  )
}

/**
 * 전투 하나에 대한 동작: 원본 보기, 고치기(시즌·시각·상대 포함), 지우기. 대화상자까지 함께 (PC 표와 휴대폰 목록이 같이 쓴다).
 * 돌려준 dialogs를 그 화면 어딘가에 그린다
 */
export function useBattleActions() {
  const { seasons, settings, refreshData, refreshRoster, notify, opponents, setOpponents } = useApp()
  const [viewing, setViewing] = useState<BattleRecord | null>(null)
  const [editing, setEditing] = useState<{ record: BattleRecord; draft: Draft; seasonId: string; playedAt: string; opponentId: string | null } | null>(null)
  const [editSaving, setEditSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<BattleRecord | null>(null)

  const startEdit = (b: BattleRecord) => {
    setEditError(null)
    setEditing({
      record: b,
      seasonId: b.seasonId,
      playedAt: toLocalInput(b.playedAt),
      opponentId: targetOf(opponents, b.id),
      draft: { left: toDraftSide(b.left), right: toDraftSide(b.right), sidesResolved: true },
    })
  }

  const saveEdit = async () => {
    if (!editing || editSaving) return
    setEditSaving(true)
    setEditError(null)
    try {
      await window.api.updateBattle({
        ...editing.record,
        seasonId: editing.seasonId,
        // 고치지 않았으면 원래 값과 출처를 그대로 (입력 칸은 초 단위를 버리므로 칸 글자로 비교한다)
        ...(editing.playedAt === toLocalInput(editing.record.playedAt)
          ? { playedAt: editing.record.playedAt ?? null, playedAtSource: editing.record.playedAtSource }
          : { playedAt: fromLocalInput(editing.playedAt), playedAtSource: editing.playedAt ? ('manual' as const) : undefined }),
        left: toBattleSide(editing.draft.left),
        right: toBattleSide(editing.draft.right),
      })
      // 상대 연결: 바뀌었을 때만 (공격·방어 모두 연결한다. 시즌을 바꾸면 고르기에서 비워진다)
      const was = targetOf(opponents, editing.record.id)
      const want = editing.opponentId
      if (want !== was) setOpponents(await window.api.linkBattle(editing.record.id, want))
      // 학생을 바꾼 칸의 기준 이미지가 철회됐을 수 있으니 명부(인식 후보)도 다시 읽는다
      await Promise.all([refreshData(), refreshRoster()])
      setEditing(null)
      notify('기록을 고쳤어요.', 'success')
    } catch (e) {
      // 대화상자가 토스트를 가리므로 오류는 대화상자 안에 보여 준다
      setEditError(`고치지 못했어요: ${(e as Error).message}`)
    } finally {
      setEditSaving(false)
    }
  }

  const remove = async (b: BattleRecord) => {
    try {
      await window.api.deleteBattle(b.id)
      await Promise.all([refreshData(), refreshRoster()])
      notify('기록을 삭제했어요.', 'success')
    } catch (e) {
      notify(`삭제하지 못했어요: ${(e as Error).message}`, 'error')
    }
  }

  const dialogs = (
    <>
      <Dialog open={!!viewing} title="전투 리포트 원본" wide onClose={() => setViewing(null)}>
        {viewing?.image && <img className="full-image" src={dataUrl(viewing.image)} alt="저장된 전투 리포트" />}
      </Dialog>

      <Dialog
        open={!!editing}
        title="기록 수정"
        wide
        busy={editSaving}
        onClose={() => setEditing(null)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)} disabled={editSaving}>
              취소
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void saveEdit()} disabled={editSaving}>
              {editSaving ? <Spinner /> : <Save size={16} aria-hidden />}
              저장
            </button>
          </>
        }
      >
        {editing && (
          <div className="edit-battle">
            {editError && (
              <p className="notice warn" role="alert">
                <TriangleAlert size={14} aria-hidden />
                {editError}
              </p>
            )}
            <div className="field narrow-field">
              <label htmlFor="edit-season">시즌</label>
              <select
                id="edit-season"
                className="select"
                value={editing.seasonId}
                disabled={editSaving}
                // 상대는 시즌마다 따로라, 시즌을 바꾸면 고른 상대를 비운다
                onChange={(e) => setEditing({ ...editing, seasonId: e.target.value, opponentId: editing.opponentId === EXCLUDED ? EXCLUDED : null })}
              >
                {seasons
                  .filter((s) => !s.unknown || s.id === editing.record.seasonId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.kind === 'legacy' ? '이전 기록 · ' : s.region && s.region !== settings.server ? `${regionLabel[s.region]} · ` : ''}
                      {s.name}
                      {s.startsOn && s.endsOn ? ` (${seasonPeriod(s.startsOn, s.endsOn)})` : ''}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field narrow-field">
              <label htmlFor="edit-played-at">전투 시각</label>
              <input
                id="edit-played-at"
                className="input"
                type="datetime-local"
                value={editing.playedAt}
                disabled={editSaving}
                onChange={(e) => setEditing({ ...editing, playedAt: e.target.value })}
              />
              <p className="caption">비워 두면 가져온 시각({shortDateTime(editing.record.createdAt)})으로 정렬해요.</p>
            </div>
            <BattleEditor
              draft={editing.draft}
              panelUrl={editing.record.image ? dataUrl(editing.record.image) : null}
              onChange={(draft) => setEditing({ ...editing, draft })}
              readOnly={editSaving}
              opponent={{
                seasonId: editing.seasonId,
                value: editing.opponentId,
                // 새 상대 추가는 응답을 기다리므로, 그사이 닫거나 다른 칸을 고쳤으면 그 상태 위에만 반영한다
                onChange: (opponentId) => setEditing((cur) => (cur && cur.record.id === editing.record.id ? { ...cur, opponentId } : cur)),
              }}
            />
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={!!deleting}
        title="기록 삭제"
        danger
        confirmLabel="삭제"
        message="이 전투 기록을 삭제할까요? 되돌릴 수 없어요."
        onConfirm={() => deleting && void remove(deleting)}
        onClose={() => setDeleting(null)}
      />
    </>
  )
  return { view: (b: BattleRecord) => setViewing(b), edit: startEdit, askDelete: (b: BattleRecord) => setDeleting(b), dialogs }
}

export function BattleTable({
  rows,
  renderOpponent,
  extraActions,
  label = '전투 기록',
  portrait = 32,
  showOpponent = true,
  firstHeader = '시각',
  pageKey = null,
  resetKey = '',
  scrollRef,
}: {
  /** 보여 줄 전투 (이미 거르고 정렬한 것) */
  rows: BattleRecord[]
  /** 상대 칸 (기본은 이름 칩) */
  renderOpponent?: (b: BattleRecord) => ReactNode
  /** 작업 칸 앞쪽에 더 둘 버튼 */
  extraActions?: (b: BattleRecord) => ReactNode
  label?: string
  /** 초상 크기 (상대 목록 옆에 나란히 둘 때는 조금 작게) */
  portrait?: number
  /** 한 상대와의 전투만 보일 때는 상대 칸을 뺀다 */
  showOpponent?: boolean
  /** 첫 칸(시각) 머리글: 전투 수를 함께 보여 줄 때 */
  firstHeader?: ReactNode
  /** 쪽 번호를 화면 전환 너머로 기억할 이름 (없으면 이 표가 있는 동안만) */
  pageKey?: string | null
  /** 거르기·정렬 조건: 바뀌면 1쪽으로 (기록을 고치거나 지울 때는 쪽을 그대로 둔다) */
  resetKey?: string
  /** 표 칸이 안에서 스크롤할 때 그 위치를 기억할 ref (대전 분석의 나란히 배치) */
  scrollRef?: Ref<HTMLDivElement>
}) {
  const paged = usePagination(rows, TABLE_PAGE, resetKey, pageKey)
  const tableId = useId()
  const actions = useBattleActions()

  return (
    <>
      <div className="table-wrap battle-table-wrap" ref={scrollRef}>
        <table className="data battle-table" aria-label={label} id={tableId}>
          <thead>
            <tr>
              <th>{firstHeader}</th>
              {showOpponent && (
                <th>
                  상대
                  <InfoTip label="상대">
                    <p>상대 이름은 내가 직접 붙인 이름이에요. 이 기기에만 저장하고 서버로 보내지 않아요.</p>
                    <p>&quot;익명 · 뺌&quot;은 익명이라 상대 분석에서 뺀 전투예요. 편성·승패는 통계에 그대로 써요.</p>
                  </InfoTip>
                </th>
              )}
              <th className="bt-mine-head">내 편성</th>
              {/* 게임 리포트처럼 두 편성이 가운데 VS를 보고 마주 선다 (넓은 표에서만, 장식이라 화면 읽기에서는 뺀다) */}
              <th className="bt-vs" aria-hidden="true" />
              <th>상대 편성</th>
              <th>
                <span className="visually-hidden">작업</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((b) => (
              <tr key={b.id} className="battle-item" data-battle={b.id}>
                <td className="bt-time">
                  <span className="num bt-when" title={b.playedAt ? '전투 시각' : '전투 시각을 몰라 가져온 시각을 보여 줘요'}>
                    {shortDateTime(battleTime(b))}
                  </span>
                  {(!b.playedAt || b.playedAtSource === 'file') && <span className="time-source">{!b.playedAt ? '가져온 시각' : '파일 시각'}</span>}
                </td>
                {showOpponent && <td className="bt-opp">{renderOpponent ? renderOpponent(b) : <OpponentCell battle={b} />}</td>}
                <td className="bt-mine">
                  <SideSummary side={b.left} label="나" portrait={portrait} />
                </td>
                <td className="bt-vs" aria-hidden="true">
                  <span>VS</span>
                </td>
                <td className="bt-theirs">
                  <SideSummary side={b.right} label="상대" portrait={portrait} />
                </td>
                <td className="bt-actions">
                  <div className="battle-actions">
                    {extraActions?.(b)}
                    <button type="button" className="btn btn-ghost btn-icon" aria-label="원본 보기" title="원본 보기" disabled={!b.image} onClick={() => actions.view(b)}>
                      <Eye size={16} aria-hidden />
                    </button>
                    <button type="button" className="btn btn-ghost btn-icon" aria-label="수정" title="수정" onClick={() => actions.edit(b)}>
                      <Pencil size={16} aria-hidden />
                    </button>
                    <button type="button" className="btn btn-ghost btn-icon danger-text" aria-label="삭제" title="삭제" onClick={() => actions.askDelete(b)}>
                      <Trash2 size={16} aria-hidden />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager {...paged} label={label} targetId={tableId} />

      {actions.dialogs}
    </>
  )
}
