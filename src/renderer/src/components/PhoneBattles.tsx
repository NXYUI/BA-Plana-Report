// 휴대폰 전투 목록 (대전 분석 상대·기록, 사용자 결정 2026-10-21 시안 04 A·C): 전투 하나 = 머리 줄(시각 · 상대 · …) + "나 / 상대" 두 줄.
// 줄마다 역할·승패를 한 배지로("공격 승"). 작업(매치업 찾기·원본·고치기·상대 바꾸기·지우기)은 …를 누르면 아래 시트로 (PC 표의 버튼 4개 대신).
// timeline(시안 C): 시간순 마디(점 · "내가 이김/짐" · 직전과 같은 방덱), 내가 공격한 판 사이에 상대 방덱이 바뀐 자리를 "방덱 바뀜 t1 → t2 사이"로.

import { useId, useState, type ReactNode } from 'react'
import { ChevronRight, Crosshair, Eye, Lock, MoreHorizontal, Pencil, Repeat, Trash2, TriangleAlert, UserRound } from 'lucide-react'
import type { BattleRecord, BattleSide } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { battleTime, compositionKey } from '../../../shared/stats'
import { PHONE_PAGE, usePagination } from '../lib/pagination'
import { shortDateTime } from '../lib/format'
import { OpponentCell, useBattleActions } from './BattleTable'
import { Dialog, Pager, TeamStrip } from './ui'

const ROLE = { attack: '공격', defense: '방어' } as const
const OUT = { win: '승', lose: '패' } as const

/** "나 / 상대" 한 줄: 누구 · 역할과 승패 한 배지 · 편성 띠 */
export function PhoneSide({ who, side, size = 24 }: { who: string; side: BattleSide; size?: number }) {
  const keys = side.slots.map((s) => s.studentKey)
  return (
    <div className="pside">
      <span className="pside-who">{who}</span>
      <span className={`badge ${side.role === 'attack' ? 'badge-attack' : 'badge-defense'}`}>
        {ROLE[side.role]} {OUT[side.outcome]}
      </span>
      <TeamStrip strikers={keys.slice(0, STRIKER_COUNT)} specials={keys.slice(STRIKER_COUNT)} size={size} />
    </div>
  )
}

export function PhoneBattleList({
  rows,
  label,
  showOpponent = true,
  opponentOf,
  onPickOpponent,
  matchup,
  pageKey = null,
  resetKey = '',
  timeline = false,
}: {
  rows: BattleRecord[]
  label: string
  showOpponent?: boolean
  /** 머리 줄·작업 시트에 보일 상대 이름 (없으면 OpponentCell) */
  opponentOf?: (b: BattleRecord) => string | null
  /** 상대 고르기 시트 열기 (머리 줄의 상대를 눌러도, 작업 시트의 "상대 바꾸기"로도) */
  onPickOpponent?: (b: BattleRecord) => void
  /** 작업 시트 맨 위: 매치업 찾기로 (공격 판은 상대 방덱을 뚫은 공덱, 방어 판은 상대 공덱을 막은 방덱) */
  matchup?: (b: BattleRecord) => void
  pageKey?: string | null
  resetKey?: string
  /** 시간순 마디와 상대 방덱이 바뀐 자리 (한 상대와의 전투만 볼 때) */
  timeline?: boolean
}) {
  const paged = usePagination(rows, PHONE_PAGE, resetKey, pageKey)
  const listId = useId()
  const actions = useBattleActions()
  const [menu, setMenu] = useState<BattleRecord | null>(null)
  // 작업 시트를 닫고 다음 대화상자를 연다 (시트 위에 겹치지 않게)
  const then = (f: (b: BattleRecord) => void) => () => {
    const b = menu
    setMenu(null)
    if (b) f(b)
  }
  const when = (b: BattleRecord) => shortDateTime(battleTime(b))
  const name = (b: BattleRecord) => (opponentOf ? opponentOf(b) : null)
  const more = (b: BattleRecord) => (
    <button type="button" className="btn btn-ghost btn-icon pbattle-more" aria-label={`${when(b)} 전투 작업`} onClick={() => setMenu(b)}>
      <MoreHorizontal size={18} aria-hidden />
    </button>
  )
  const opponentLabel = (b: BattleRecord): ReactNode => {
    const n = name(b)
    const inner = n ? (
      <span className="pbattle-opp-name">{n}</span>
    ) : opponentOf ? (
      <span className="pbattle-opp-none">
        <TriangleAlert size={12} aria-hidden />
        상대 미정
      </span>
    ) : (
      <OpponentCell battle={b} />
    )
    return onPickOpponent ? (
      <button type="button" className="pbattle-opp" onClick={() => onPickOpponent(b)} aria-label={`${when(b)} 전투의 상대: ${n ?? '미정'}, 고르기`}>
        {inner}
      </button>
    ) : (
      <span className="pbattle-opp">{inner}</span>
    )
  }

  // 시간순 마디: 내가 공격한 판끼리 상대 방덱을 비교 (최신이 위)
  const attackKeys = paged.rows.map((b) => (b.left.role === 'attack' ? compositionKey(b.right) : null))
  const nextAttack = (i: number) => {
    for (let j = i + 1; j < paged.rows.length; j++) if (attackKeys[j]) return j
    return -1
  }

  return (
    <>
      {timeline ? (
        <ol className="ptl" id={listId} aria-label={label}>
          {paged.rows.map((b, i) => {
            const j = attackKeys[i] ? nextAttack(i) : -1
            const same = j >= 0 && attackKeys[j] === attackKeys[i]
            const changed = j >= 0 && !same
            return (
              <li key={b.id} data-battle={b.id}>
                <div className="ptl-node">
                  <span className={`ptl-dot ${b.left.outcome === 'win' ? '' : 'lost'}`} aria-hidden />
                  <div className="ptl-head">
                    <span className="num pbattle-when">{when(b)}</span>
                    <span className={`ptl-res ${b.left.outcome === 'win' ? 'w' : 'l'}`}>{b.left.outcome === 'win' ? '내가 이김' : '내가 짐'}</span>
                    {same && <span className="caption">· 직전과 같은 방덱</span>}
                    {more(b)}
                  </div>
                  <div className="ptl-lines">
                    <PhoneSide who="나" side={b.left} />
                    <PhoneSide who="상대" side={b.right} />
                  </div>
                </div>
                {changed && (
                  <p className="ptl-change">
                    <span className="ptl-cdot" aria-hidden>
                      <Repeat size={12} />
                    </span>
                    <strong>방덱 바뀜</strong>
                    <span className="caption num">
                      {when(paged.rows[j])} → {when(b)} 사이
                    </span>
                  </p>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <ol className="card pbattles" id={listId} aria-label={label}>
          {paged.rows.map((b) => (
            <li key={b.id} className="pbattle" data-battle={b.id}>
              <div className="pbattle-head">
                <span className="num pbattle-when">{when(b)}</span>
                {(!b.playedAt || b.playedAtSource === 'file') && <span className="time-source">{!b.playedAt ? '가져온 시각' : '파일 시각'}</span>}
                {showOpponent && opponentLabel(b)}
                {more(b)}
              </div>
              <PhoneSide who="나" side={b.left} />
              <PhoneSide who="상대" side={b.right} />
            </li>
          ))}
        </ol>
      )}
      <Pager {...paged} label={label} targetId={listId} />

      <Dialog
        open={!!menu}
        title={menu ? `${when(menu)} 전투` : '전투'}
        headerAction={menu && name(menu) ? <span className="caption">{name(menu)}</span> : undefined}
        onClose={() => setMenu(null)}
      >
        {menu && (
          <div className="paction-sheet">
            <div className="pmini">
              <PhoneSide who="나" side={menu.left} />
              <PhoneSide who="상대" side={menu.right} />
            </div>
            <ul className="card pacts">
              {matchup && (
                <li>
                  <button type="button" className="paction first" onClick={then(matchup)}>
                    <span className="paction-ic" aria-hidden>
                      <Crosshair size={18} />
                    </span>
                    <span className="paction-text">
                      <span className="paction-name">{menu.left.role === 'attack' ? '이 방덱을 뚫은 공덱 찾기' : '이 공덱을 막은 방덱 찾기'}</span>
                      <span className="caption">매치업 찾기로 열고, 끝나면 {name(menu) ?? '이 화면'}로 돌아와요</span>
                    </span>
                    <ChevronRight size={16} aria-hidden className="paction-chev" />
                  </button>
                </li>
              )}
              <li>
                <button type="button" className="paction" disabled={!menu.image} onClick={then(actions.view)}>
                  <span className="paction-ic" aria-hidden>
                    <Eye size={18} />
                  </span>
                  <span className="paction-text">
                    <span className="paction-name">원본 보기</span>
                    <span className="caption">{menu.image ? '저장한 리포트 스크린샷' : '원본 그림이 없는 기록이에요'}</span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="paction-chev" />
                </button>
              </li>
              <li>
                <button type="button" className="paction" onClick={then(actions.edit)}>
                  <span className="paction-ic" aria-hidden>
                    <Pencil size={18} />
                  </span>
                  <span className="paction-text">
                    <span className="paction-name">고치기</span>
                    <span className="caption">시즌 · 전투 시각 · 편성 · 상대</span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="paction-chev" />
                </button>
              </li>
              {onPickOpponent && (
                <li>
                  <button type="button" className="paction" onClick={then(onPickOpponent)}>
                    <span className="paction-ic" aria-hidden>
                      <UserRound size={18} />
                    </span>
                    <span className="paction-text">
                      <span className="paction-name">상대 바꾸기</span>
                      <span className="caption">
                        지금 {name(menu) ?? '미정'} · <Lock size={11} aria-hidden /> 이름은 이 기기에만
                      </span>
                    </span>
                    <ChevronRight size={16} aria-hidden className="paction-chev" />
                  </button>
                </li>
              )}
              <li>
                <button type="button" className="paction danger" onClick={then(actions.askDelete)}>
                  <span className="paction-ic" aria-hidden>
                    <Trash2 size={18} />
                  </span>
                  <span className="paction-text">
                    <span className="paction-name">지우기</span>
                    <span className="caption">되돌릴 수 없어요 · 한 번 더 물어봐요</span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
        )}
      </Dialog>
      {actions.dialogs}
    </>
  )
}
