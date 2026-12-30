// 매치업 찾기 (대전 분석): 편성을 넣으면 그 편성과 맞붙은 반대편 편성들의 성적 (사용자 결정 2026-10-20, 시안 B "편성 막대가 위에").
// - 방향: 방덱 → 뚫은 공덱(그 방덱을 공격한 덱의 공격 승률) / 공덱 → 막은 방덱(그 공덱을 막은 덱의 방어 승률)
// - 넣는 법: 큰 칸 6개에 이름·별칭으로(FormationSlot), 내 부대(저장해 둔 편성) 칩, 기록에 나온 덱에서 고르기.
//   칸끼리 끌어 놓거나(마우스, 손가락은 길게 눌러서) 다른 칸의 학생 이름을 고르거나 Alt+←→로 자리를 바꾼다
// - 결과: 내 편·상대 편 기록을 모두 써서(shared/defense.ts findMatchups) 같은 덱 / 배치만 다름 / 비슷한 덱(참고)으로 나눈다
// 숫자는 "찾은 덱" 입장의 승률이다 (대전 분석의 다른 탭처럼 내 입장이 아니다).
// 휴대폰(시안 05 B): 편성 카드 = 방향 · 부대 칩 한 줄(기록에서 고르기 포함) · STRIKER 4칸 줄 · SPECIAL 2칸 줄 · 지우기/부대 저장.
// 결과는 "같은 방덱 n판 · 그때 뚫은 비율" 한 줄 뒤에 큰 숫자 카드, 빈 구간은 이름과 "없음" 한 줄, 비슷한 덱(참고)은 접어 둔다.

import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, ChevronDown, ChevronRight, ChevronUp, Crosshair, List, ListPlus, Pencil, Save, Trash2 } from 'lucide-react'
import type { BattleRecord, Role } from '../../../shared/types'
import { battleTime, compositionKey, parseCompositionKey } from '../../../shared/stats'
import { type MatchTier, type MatchupDir, type MatchupRow, findMatchups, missingStudents, seenDecks, teamOf } from '../../../shared/defense'
import { SQUAD_LIMITS, type SquadPreset, filledCount, slotsKey } from '../../../shared/squads'
import { SLOT_COUNT, STRIKER_COUNT } from '../../../shared/constants'
import { useApp } from '../lib/store'
import { useOwned } from '../lib/owned'
import { usePageState } from '../lib/pageState'
import { PHONE_PAGE, TABLE_PAGE, usePagination } from '../lib/pagination'
import { pct, shortDateTime } from '../lib/format'
import { FormationSlot, SLOT_LABELS, sameSquad, useFormationDrag } from '../components/FormationSlot'
import { useMediaQuery } from '../lib/layout'
import { usePhone } from '../lib/phone'
import { ConfirmDialog, Dialog, InfoTip, OutcomeBadge, Pager, RoleBadge, Segmented, Spinner, StudentChip, StudentIcon, TeamStrip, ToolbarPortal, WinRateCell } from '../components/ui'

const EMPTY: Array<string | null> = [null, null, null, null, null, null]
/** 비교를 시작하는 학생 수: 빈칸은 "아무 학생"이 아니라 비교에서 빠지므로, 4명부터 비슷한 덱을 찾을 수 있다 */
const MIN_FILLED = 4

/** 조합 키 → 6칸 (스페셜은 키에서 정렬된 순서) */
export function slotsFromKey(key: string): Array<string | null> {
  const { strikers, specials } = parseCompositionKey(key)
  const pad = (xs: string[], n: number) => Array.from({ length: n }, (_, i) => (xs[i] && xs[i] !== '-' ? xs[i] : null))
  return [...pad(strikers, STRIKER_COUNT), ...pad(specials, SLOT_COUNT - STRIKER_COUNT)]
}
/** 휴대폰 큰 승률은 정수 % (시안) */
const pct0 = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`)
const sameSlots = (a: ReadonlyArray<string | null>, b: ReadonlyArray<string | null>) => a.length === b.length && a.every((x, i) => x === b[i])

/** 방향마다 쓰는 말 */
const WORDS: Record<MatchupDir, { target: string; result: string; rate: string; mine: string; theirs: string }> = {
  beatDefense: { target: '방덱', result: '공덱', rate: '뚫은 비율', mine: '내 공격', theirs: '상대 공격' },
  stopAttack: { target: '공덱', result: '방덱', rate: '막은 비율', mine: '내 방어', theirs: '상대 방어' },
}
/** 부대 역할로 정하는 방향: 공격 부대는 "막은 방덱", 방어 부대는 "뚫은 공덱" (바꿀 수 있다) */
const dirOfRole = (role: Role): MatchupDir => (role === 'attack' ? 'stopAttack' : 'beatDefense')
const roleOfDir = (dir: MatchupDir): Role => (dir === 'stopAttack' ? 'attack' : 'defense')

const tiers = (dir: MatchupDir): Array<{ tier: MatchTier; title: string; desc: string }> => {
  const t = WORDS[dir].target
  return [
    { tier: 'exact', title: `같은 ${t}`, desc: `스트라이커 순서까지 같은 ${t}과 맞붙은 기록이에요.` },
    { tier: 'sameMembers', title: '같은 학생, 스트라이커 배치만 다름', desc: `학생은 같고 앞뒤 순서가 다른 ${t}이에요. 배치에 따라 결과가 달라질 수 있어요.` },
    { tier: 'similar', title: `비슷한 ${t} (참고)`, desc: `학생 4~5명이 같은 ${t}이에요. 다른 학생이 있어 그대로 통한다고 볼 수는 없어요.` },
  ]
}

export function MatchupTab({
  toolbar,
  incoming,
  consumeIncoming,
  onBack,
}: {
  toolbar: HTMLElement | null
  /** 다른 화면에서 넘겨준 편성 (상대·기록 줄의 "이 방덱을 뚫은 공덱 찾기" / "이 공덱을 막은 방덱 찾기") */
  incoming: { key: string; dir: MatchupDir } | null
  consumeIncoming: () => void
  onBack: (() => void) | null
}) {
  const { seasonBattles, settings, squads, squadsError, setSquads, notify, studentsByKey } = useApp()
  const { owned } = useOwned()
  // 넣은 편성·방향·고른 부대는 화면을 오가도 기억한다 (편성은 시즌과 상관없다)
  const [dir, setDir] = usePageState<MatchupDir>('matchup:dir', 'beatDefense')
  const [slots, setSlots] = usePageState<Array<string | null>>('matchup:slots', EMPTY)
  const [squadId, setSquadId] = usePageState<string | null>('matchup:squad', null)
  const [ownedOnly, setOwnedOnly] = useState(true)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState<'new' | 'edit' | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [seenOpen, setSeenOpen] = useState(false)
  // 휴대폰: 고른 부대의 작업 시트, 비슷한 덱(참고) 펼침
  const [squadMenu, setSquadMenu] = useState(false)
  const [similarOpen, setSimilarOpen] = useState(false)

  useEffect(() => {
    if (!incoming) return
    setSlots(slotsFromKey(incoming.key))
    setDir(incoming.dir)
    setSquadId(null)
    consumeIncoming()
  }, [incoming, setSlots, setDir, setSquadId, consumeIncoming])

  const squad = squads.squads.find((s) => s.id === squadId) ?? null
  const dirty = !!squad && !sameSlots(squad.slots, slots)
  const filled = filledCount(slots)
  const key = slotsKey(slots)
  const result = useMemo(() => (filled >= MIN_FILLED ? findMatchups(seasonBattles, key, dir) : null), [seasonBattles, key, dir, filled])
  const words = WORDS[dir]
  const usable = (r: MatchupRow) => !ownedOnly || !owned || missingStudents(r.key, owned).length === 0
  const toggle = (id: string) =>
    setExpanded((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const setSlot = (i: number, k: string | null) => setSlots((cur) => cur.map((x, j) => (j === i ? k : x)))
  // 자리 바꾸기 (같은 구분끼리, 한쪽이 비었으면 옮기기). 화면 읽기 프로그램에는 바뀐 칸을 알린다
  const [announce, setAnnounce] = useState('')
  const swap = (i: number, j: number) => {
    if (i === j || !sameSquad(i, j) || (!slots[i] && !slots[j])) return
    const who = (k: string | null) => (k ? (studentsByKey.get(k)?.name ?? '명부에 없는 학생') : '')
    const [a, b] = [who(slots[i]), who(slots[j])]
    setSlots((cur) => cur.map((x, k) => (k === i ? cur[j] : k === j ? cur[i] : x)))
    // 같은 알림이 이어지면 읽어 주지 않으므로 학생 이름까지 넣고, 그래도 같으면 끝을 살짝 바꾼다
    const msg = [a && `${a}: ${SLOT_LABELS[j]}로`, b && `${b}: ${SLOT_LABELS[i]}로`].filter(Boolean).join(', ') + ' 옮겼어요.'
    setAnnounce((prev) => (prev === msg ? `${msg}\u00a0` : msg))
  }
  const dnd = useFormationDrag(swap)
  // 끄는 동안 편성이 바뀌면(Delete로 빼기, 부대 불러오기 등) 끌기를 그만둔다
  useEffect(() => dnd.cancelDrag(), [slots, dnd.cancelDrag])
  const coarse = useMediaQuery('(pointer: coarse)')
  // 휴대폰(시안 05 B): 결과는 카드, 편성 카드가 화면 위로 지나가면 위에 편성 띠를 붙여 둔다("편성 고치기"로 돌아감)
  const phone = usePhone()
  const topRef = useRef<HTMLElement>(null)
  const [topHidden, setTopHidden] = useState(false)
  useEffect(() => {
    const el = topRef.current
    if (!phone || !el) return setTopHidden(false)
    const io = new IntersectionObserver(([e]) => setTopHidden(!e.isIntersecting), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [phone])
  const loadSquad = (s: SquadPreset) => {
    setSlots([...s.slots])
    setDir(dirOfRole(s.role))
    setSquadId(s.id)
  }
  const clear = () => {
    setSlots(EMPTY)
    setSquadId(null)
  }
  const storage = `${window.api.platform === 'web' ? '이 브라우저' : '이 PC'}에 저장 · 로그인하면 계정과 동기화돼요`

  const exact = result?.exact ?? []
  const exactGames = exact.reduce((n, r) => n + r.games, 0)
  const exactWins = exact.reduce((n, r) => n + r.wins, 0)
  const exactLow = exactGames > 0 && exactGames < settings.minGames
  // 세 구간에서 보여 주는 덱 (보유 필터를 지난 것, 같은 덱이 여러 구간에 나오면 한 번)
  const shown = result ? new Set([...result.exact, ...result.sameMembers, ...result.similar].filter(usable).map((r) => r.key)).size : 0
  const anyRows = !!result && (result.exact.length > 0 || result.sameMembers.length > 0 || result.similar.length > 0)
  const slotAt = (i: number) => (
    <FormationSlot
      key={SLOT_LABELS[i]}
      index={i}
      squad={i < STRIKER_COUNT ? 'striker' : 'special'}
      value={slots[i]}
      onChange={(k) => setSlot(i, k)}
      placed={new Map(slots.flatMap((k, j) => (k !== null && j !== i ? [[k, j] as const] : [])))}
      onSwap={(j) => swap(i, j)}
      drag={{ state: dnd.drag, onPointerDown: dnd.onPointerDown, consumeClick: dnd.consumeClick }}
      compact={phone}
    />
  )
  const dirSegment = (
    <Segmented
      label="찾을 방향"
      value={dir}
      options={[
        { value: 'beatDefense', label: '방덱 → 뚫은 공덱' },
        { value: 'stopAttack', label: '공덱 → 막은 방덱' },
      ]}
      onChange={(d) => setDir(d)}
    />
  )
  const dragGhost =
    dnd.drag &&
    slots[dnd.drag.from] &&
    createPortal(
      <div ref={dnd.ghostRef} className={`slot-ghost${dnd.drag.touch ? ' touch' : ''}`} style={{ left: dnd.drag.x, top: dnd.drag.y }} aria-hidden>
        <StudentIcon student={studentsByKey.get(slots[dnd.drag.from] ?? '')} size={56} />
      </div>,
      document.body,
    )
  // 휴대폰 구간 이름 (짧게)
  const phoneTitle = (tier: MatchTier) => (tier === 'exact' ? `같은 ${words.target}` : tier === 'sameMembers' ? '배치만 다름' : `비슷한 ${words.target} (참고)`)
  const hiddenNote = (n: number) => (n ? `보유 학생이 모자란 덱 ${n}개 숨김` : '없음')

  return (
    <>
      <ToolbarPortal slot={phone ? null : toolbar}>
        <span className="tool-group">
          <label className="check-label">
            <input type="checkbox" checked={!!owned && ownedOnly} disabled={!owned} onChange={(e) => setOwnedOnly(e.target.checked)} />
            보유 학생으로 짤 수 있는 덱만
            {!owned && <span className="caption"> (학생 명부에서 보유 학생을 체크하면 쓸 수 있어요)</span>}
          </label>
          <InfoTip label="매치업 순서">판수가 적은 100%보다 표본이 큰 높은 승률이 위에 오도록 정렬해요.</InfoTip>
        </span>
      </ToolbarPortal>

      {/* 높이 0인 자리에 붙어 있다가 편성 카드가 지나가면 띠를 보인다 (나타날 때 아래 내용이 밀리지 않게) */}
      {phone && (
        <div className="matchup-mini-wrap">
          {topHidden && filled > 0 && (
            <div className="matchup-mini" role="region" aria-label={`찾는 ${words.target}`}>
              <TeamStrip strikers={slots.slice(0, STRIKER_COUNT)} specials={slots.slice(STRIKER_COUNT)} size={24} />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => topRef.current?.scrollIntoView({ block: 'start' })}>
                편성 고치기
                <ChevronUp size={14} aria-hidden />
              </button>
            </div>
          )}
        </div>
      )}
      {phone && onBack && (
        <button type="button" className="btn btn-ghost btn-sm pmx-back" onClick={onBack}>
          <ArrowLeft size={14} aria-hidden />
          상대로 돌아가기
        </button>
      )}
      {phone ? (
        <section ref={topRef} className="card pmx-top" aria-label="찾을 편성">
          {dirSegment}
          <div className="chips-row pmx-squads" role="group" aria-label="내 부대">
            {squads.squads.map((s) => (
              <button key={s.id} type="button" className={`chip-btn ${s.id === squadId ? 'active' : ''}`} aria-pressed={s.id === squadId} onClick={() => loadSquad(s)}>
                <span className={`badge pmx-role ${s.role === 'attack' ? 'badge-attack' : 'badge-defense'}`}>{s.role === 'attack' ? '공격' : '방어'}</span>
                {s.name}
              </button>
            ))}
            <button type="button" className="chip-btn" onClick={() => setSeenOpen(true)}>
              <List size={14} aria-hidden />
              기록에서 고르기
            </button>
          </div>
          {squadsError && (
            <p className="notice warn" role="alert">
              {squadsError}
            </p>
          )}
          <div ref={dnd.blockTouchScroll} className="pmx-form" role="group" aria-label={`찾을 ${words.target} (STRIKER 4 · SPECIAL 2)`} data-formation data-combo-anchor>
            <div className="pmx-row">
              <span className="pmx-rl striker" aria-hidden>
                STRIKER 1 · 2 · 3 · 4
              </span>
              <div className="pmx-grid">{[0, 1, 2, 3].map(slotAt)}</div>
            </div>
            <div className="pmx-row">
              <span className="pmx-rl special" aria-hidden>
                SPECIAL 1 · 2
              </span>
              <div className="pmx-grid two">{[4, 5].map(slotAt)}</div>
            </div>
          </div>
          <p className="visually-hidden" aria-live="polite">
            {announce}
          </p>
          {dragGhost}
          <div className="pmx-foot">
            <span className="caption">
              {filled < MIN_FILLED ? `${MIN_FILLED}명 이상 넣으면 찾아요 · 빈칸은 비교에서 빠져요` : coarse ? '길게 눌러 끌면 자리 바꾸기' : '끌어 놓으면 자리 바꾸기'}
            </span>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!filled} onClick={clear}>
              지우기
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!squad && (!filled || squads.squads.length >= SQUAD_LIMITS.create)}
              onClick={() => (squad ? setSquadMenu(true) : setSaving('new'))}
            >
              <Save size={14} aria-hidden />
              부대 저장
            </button>
          </div>
        </section>
      ) : (
      <section ref={topRef} className="card matchup-top" aria-label="찾을 편성">
        <div className="matchup-bar">
          {dirSegment}
          <div className="squad-chips" role="group" aria-label="내 부대">
            <span className="squad-chips-label">
              내 부대
              <InfoTip label="내 부대">
                <p>자주 쓰는 공덱·방덱을 이름을 붙여 저장해 두고 눌러서 불러와요. 공격 부대는 "막은 방덱", 방어 부대는 "뚫은 공덱"으로 찾아요.</p>
                <p>{storage}. 다른 사람에게는 보이지 않아요.</p>
              </InfoTip>
            </span>
            {squads.squads.map((s) => (
              <button key={s.id} type="button" className="squad-chip" aria-pressed={s.id === squadId} onClick={() => loadSquad(s)}>
                <RoleBadge role={s.role} />
                <span className="squad-chip-name">{s.name}</span>
              </button>
            ))}
            {!squads.squads.length && <span className="caption">아직 없어요</span>}
          </div>
          <div className="matchup-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSeenOpen(true)}>
              <ListPlus size={14} aria-hidden />
              기록에 나온 {words.target}에서 고르기
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!filled} onClick={clear}>
              지우기
            </button>
          </div>
        </div>
        {squadsError && (
          <p className="notice warn" role="alert">
            {squadsError}
          </p>
        )}
        <div ref={dnd.blockTouchScroll} className="formation" role="group" aria-label={`찾을 ${words.target} (STRIKER 4 · SPECIAL 2)`} data-formation>
          {SLOT_LABELS.map((_, i) => slotAt(i))}
        </div>
        <p className="visually-hidden" aria-live="polite">
          {announce}
        </p>
        {dragGhost}
        <div className="matchup-foot">
          <p className="caption">
            {filled < MIN_FILLED
              ? `학생을 ${MIN_FILLED}명 이상 넣으면 찾아요. 빈칸은 "아무 학생"이 아니라 비교에서 빠져요.`
              : filled < SLOT_COUNT
                ? `${filled}명만 넣었어요. 빈칸은 비교에서 빠지므로 주로 "비슷한 ${words.target}"에서 찾아요.`
                : `스트라이커는 순서대로, 스페셜은 순서 없이 비교해요.`}
            {filled >= 2 && (coarse ? ' 학생을 길게 눌러 끌면 다른 칸과 자리가 바뀌어요.' : ' 학생을 끌어 다른 칸에 놓으면 자리가 바뀌어요.')}
          </p>
          <div className="matchup-actions">
            {squad ? (
              <>
                {dirty && (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={!filled} onClick={() => setSaving('edit')}>
                    <Save size={14} aria-hidden />
                    고친 편성을 &quot;{squad.name}&quot;에 저장
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSaving('edit')}>
                  <Pencil size={14} aria-hidden />
                  이름·역할 바꾸기
                </button>
                <button type="button" className="btn btn-ghost btn-sm danger-text" onClick={() => setDeleting(true)}>
                  <Trash2 size={14} aria-hidden />
                  부대 지우기
                </button>
              </>
            ) : null}
            <button type="button" className="btn btn-secondary btn-sm" disabled={!filled || squads.squads.length >= SQUAD_LIMITS.create} onClick={() => setSaving('new')}>
              <Save size={14} aria-hidden />새 부대로 저장
            </button>
          </div>
        </div>
      </section>
      )}

      {result && phone && (
        <>
          <div className="pmx-sum">
            <span className="pmx-sum-label">
              같은 {words.target} <span className="num">{exactGames}</span>판
            </span>
            <span className="caption pmx-sum-rate">그때 {words.rate}</span>
            <b className="num pmx-sum-v">{pct0(exactGames ? exactWins / exactGames : null)}</b>
            <span className="num pmx-sum-ev">
              {exactWins}/{exactGames}
            </span>
            {exactLow && <span className="badge badge-neutral">적음</span>}
          </div>
          {owned && (
            <div className="chips-row">
              <button type="button" className={`chip-btn ${ownedOnly ? 'active' : ''}`} aria-pressed={ownedOnly} onClick={() => setOwnedOnly((v) => !v)}>
                {ownedOnly && <Check size={14} aria-hidden />}
                보유 학생으로 짤 수 있는 덱만
              </button>
            </div>
          )}
          {!anyRows ? (
            <section className="card matchup-none" aria-label="찾은 결과">
              <p>
                이 시즌 기록에 넣은 {words.target}과 맞붙은 {words.result}이 없어요.
              </p>
              <p className="caption">학생 4~5명이 같은 {words.target}까지 찾아봤어요. 내 편·상대 편 기록을 모두 써요.</p>
            </section>
          ) : (
            <>
              {(['exact', 'sameMembers'] as const).map((tier) => {
                const list = result[tier].filter(usable)
                if (!list.length) return null
                return (
                  <section key={tier} className="pmx-tier" aria-labelledby={`pmx-${tier}`}>
                    <div className="psec-head">
                      <h2 id={`pmx-${tier}`}>{phoneTitle(tier)}</h2>
                      <span className="caption">
                        {dir === 'beatDefense' ? '뚫은 공덱' : '막은 방덱'} <span className="num">{list.length}</span>
                      </span>
                      {tier === 'sameMembers' && <InfoTip label="배치만 다름">{tiers(dir)[1].desc}</InfoTip>}
                    </div>
                    <MatchupCards rows={list} tier={tier} dir={dir} owned={owned} minGames={settings.minGames} expanded={expanded} toggle={toggle} />
                  </section>
                )
              })}
              <ul className="card pmx-lines" aria-label="나머지 구간">
                {(['exact', 'sameMembers'] as const).map((tier) =>
                  result[tier].filter(usable).length ? null : (
                    <li key={tier} className="pmx-line">
                      <span className="pmx-line-t">{phoneTitle(tier)}</span>
                      <span className="caption">{hiddenNote(result[tier].length)}</span>
                    </li>
                  ),
                )}
                <li>
                  {result.similar.filter(usable).length ? (
                    <button type="button" className="pmx-line" aria-expanded={similarOpen} aria-controls="pmx-similar" onClick={() => setSimilarOpen((v) => !v)}>
                      <span className="pmx-line-t">{phoneTitle('similar')}</span>
                      <span className="badge badge-primary num">{result.similar.filter(usable).length}</span>
                      <ChevronDown size={16} aria-hidden className={similarOpen ? 'chev open' : 'chev'} />
                    </button>
                  ) : (
                    <span className="pmx-line">
                      <span className="pmx-line-t">{phoneTitle('similar')}</span>
                      <span className="caption">{hiddenNote(result.similar.length)}</span>
                    </span>
                  )}
                </li>
              </ul>
              {similarOpen && result.similar.filter(usable).length > 0 && (
                <section id="pmx-similar" className="pmx-tier" aria-label={phoneTitle('similar')}>
                  <p className="caption">{tiers(dir)[2].desc}</p>
                  <MatchupCards rows={result.similar.filter(usable)} tier="similar" dir={dir} owned={owned} minGames={settings.minGames} expanded={expanded} toggle={toggle} />
                </section>
              )}
            </>
          )}
        </>
      )}

      {result && !phone && (
        <>
          <dl className="card kpis matchup-kpis">
            <div>
              <dt>같은 {words.target}과 맞붙은 판</dt>
              <dd className="num">{exactGames}</dd>
            </div>
            <div>
              <dt>그때 {words.rate}</dt>
              <dd className="num">
                {pct(exactGames ? exactWins / exactGames : null)}{' '}
                <span className="evidence">
                  {exactWins}/{exactGames}
                  {exactLow && <span className="low-sample-tag"> · 적음</span>}
                </span>
              </dd>
            </div>
            <div>
              <dt>세 구간에서 찾은 {words.result}</dt>
              <dd className="num">{shown}</dd>
            </div>
            {onBack && (
              <div className="target-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
                  <ArrowLeft size={14} aria-hidden />
                  상대로 돌아가기
                </button>
              </div>
            )}
          </dl>
          {!anyRows ? (
            // 세 구간 모두 비면 한 장으로
            <section className="card matchup-none" aria-label="찾은 결과">
              <p>
                이 시즌 기록에 넣은 {words.target}과 맞붙은 {words.result}이 없어요.
              </p>
              <p className="caption">학생 4~5명이 같은 {words.target}까지 찾아봤어요. 내 편·상대 편 기록을 모두 써요.</p>
            </section>
          ) : (
            tiers(dir).map(({ tier, title, desc }) => {
              const rows = result[tier]
              const list = rows.filter(usable)
              // 빈 구간은 구간 이름과 개수만 한 줄로 (보유 필터로 숨긴 덱이 있으면 그 안내는 남긴다)
              if (!list.length)
                return (
                  <section key={tier} className="tier-empty" aria-labelledby={`mx-${tier}`}>
                    <h2 id={`mx-${tier}`}>{title}</h2>
                    <span className="caption">{rows.length ? `보유 학생이 모자란 덱 ${rows.length}개를 숨겼어요. 위의 선택을 풀면 볼 수 있어요.` : '없음'}</span>
                  </section>
                )
              return (
                <section key={tier} className={`card defense-section tier-${tier}`} aria-labelledby={`mx-${tier}`}>
                  <h2 id={`mx-${tier}`}>
                    {title} <span className="caption">{desc}</span>
                  </h2>
                  <MatchupTable rows={list} tier={tier} dir={dir} owned={owned} minGames={settings.minGames} expanded={expanded} toggle={toggle} />
                </section>
              )
            })
          )}
        </>
      )}
      {!result && !seasonBattles.length && (
        <p className="caption matchup-empty">
          <Crosshair size={14} aria-hidden /> 이 시즌에 저장한 전투가 아직 없어요. 전투를 저장하면 넣은 편성과 맞붙은 기록을 찾아요.
        </p>
      )}

      {saving && (
        <SquadDialog
          mode={saving}
          squad={saving === 'edit' ? squad : null}
          slots={slots}
          defaultRole={roleOfDir(dir)}
          onClose={() => setSaving(null)}
          onSaved={(file, id, name) => {
            setSquads(file)
            setSquadId(id)
            setSaving(null)
            notify(`"${name}" 부대를 저장했어요.`, 'success')
          }}
        />
      )}
      <Dialog open={squadMenu && !!squad} title={squad ? `"${squad.name}" 부대` : '부대'} onClose={() => setSquadMenu(false)}>
        <ul className="card pacts">
          <li>
            <button
              type="button"
              className="paction first"
              onClick={() => {
                setSquadMenu(false)
                setSaving('edit')
              }}
            >
              <span className="paction-ic" aria-hidden>
                <Pencil size={18} />
              </span>
              <span className="paction-text">
                <span className="paction-name">{dirty ? '고친 편성을 이 부대에 저장' : '이 부대 고치기'}</span>
                <span className="caption">{dirty ? '이름·역할도 같이 고칠 수 있어요' : '이름 · 역할'}</span>
              </span>
              <ChevronRight size={16} aria-hidden className="paction-chev" />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="paction"
              disabled={!filled || squads.squads.length >= SQUAD_LIMITS.create}
              onClick={() => {
                setSquadMenu(false)
                setSaving('new')
              }}
            >
              <span className="paction-ic" aria-hidden>
                <Save size={18} />
              </span>
              <span className="paction-text">
                <span className="paction-name">새 부대로 저장</span>
                <span className="caption">지금 편성을 다른 이름으로</span>
              </span>
              <ChevronRight size={16} aria-hidden className="paction-chev" />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="paction danger"
              onClick={() => {
                setSquadMenu(false)
                setDeleting(true)
              }}
            >
              <span className="paction-ic" aria-hidden>
                <Trash2 size={18} />
              </span>
              <span className="paction-text">
                <span className="paction-name">부대 지우기</span>
                <span className="caption">편성 기록·통계는 그대로예요</span>
              </span>
            </button>
          </li>
        </ul>
      </Dialog>
      <ConfirmDialog
        open={deleting && !!squad}
        title="부대 지우기"
        message={squad ? `"${squad.name}" 부대를 지울까요? 편성 기록·통계는 그대로예요.${window.api.cloud ? ' 로그인한 다른 기기에서도 지워져요.' : ''}` : ''}
        confirmLabel="지우기"
        danger
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          if (!squad) return
          try {
            setSquads(await window.api.deleteSquad(squad.id))
            setSquadId(null)
            notify(`"${squad.name}" 부대를 지웠어요.`, 'success')
          } catch (e) {
            notify(e instanceof Error ? e.message : String(e), 'error')
          }
          setDeleting(false)
        }}
      />
      <SeenDecksDialog
        open={seenOpen}
        dir={dir}
        battles={seasonBattles}
        onClose={() => setSeenOpen(false)}
        onPick={(k) => {
          setSlots(slotsFromKey(k))
          setSquadId(null)
          setSeenOpen(false)
        }}
      />
    </>
  )
}

/** 부대로 저장: 새로 만들기, 또는 고른 부대의 이름·역할·편성 고치기 */
function SquadDialog({
  mode,
  squad,
  slots,
  defaultRole,
  onClose,
  onSaved,
}: {
  mode: 'new' | 'edit'
  squad: SquadPreset | null
  slots: Array<string | null>
  defaultRole: Role
  onClose: () => void
  onSaved: (file: Awaited<ReturnType<typeof window.api.saveSquad>>['file'], id: string, name: string) => void
}) {
  const [name, setName] = useState(squad?.name ?? '')
  const [role, setRole] = useState<Role>(squad?.role ?? defaultRole)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameId = useId()
  const save = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const r = await window.api.saveSquad({ id: mode === 'edit' ? squad?.id : undefined, name, role, slots })
      onSaved(r.file, r.id, name.trim())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      title={mode === 'new' ? '새 부대로 저장' : `"${squad?.name ?? ''}" 고치기`}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            취소
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || !name.trim()}>
            {busy && <Spinner />}
            저장
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <fieldset className="squad-form" disabled={busy}>
          <div className="field">
            <label htmlFor={nameId}>이름</label>
            <input id={nameId} className="input" value={name} maxLength={SQUAD_LIMITS.name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="예: 메인 공덱" />
          </div>
          <div className="field">
            <span className="field-label">역할</span>
            <Segmented
              label="역할"
              value={role}
              options={[
                { value: 'attack', label: '공격' },
                { value: 'defense', label: '방어' },
              ]}
              onChange={setRole}
            />
          </div>
          <div className="field">
            <span className="field-label">편성</span>
            <TeamStrip strikers={slots.slice(0, STRIKER_COUNT)} specials={slots.slice(STRIKER_COUNT)} size={36} />
          </div>
          <p className="caption">{window.api.platform === 'web' ? '이 브라우저' : '이 PC'}에 저장하고, 로그인하면 계정과 동기화해요(이름·역할·편성만, 다른 사람에게 보이지 않아요).</p>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </fieldset>
      </form>
    </Dialog>
  )
}

/** 기록에 나온 덱에서 고르기: 그 역할로 나온 편성(내 편·상대 편 모두), 나온 횟수 많은 순 */
function SeenDecksDialog({ open, dir, battles, onClose, onPick }: { open: boolean; dir: MatchupDir; battles: BattleRecord[]; onClose: () => void; onPick: (key: string) => void }) {
  const role = dir === 'beatDefense' ? 'defense' : 'attack'
  const decks = useMemo(() => (open ? seenDecks(battles, role) : []), [open, battles, role])
  const word = WORDS[dir].target
  return (
    <Dialog open={open} title={`이 시즌 기록에 나온 ${word}`} wide onClose={onClose}>
      {decks.length ? (
        <ul className="faced-grid">
          {decks.map((d) => (
            <li key={d.key}>
              <button type="button" className="faced-card" onClick={() => onPick(d.key)}>
                <span className="fluid-team">
                  <TeamStrip {...teamOf(d.key)} size={26} />
                </span>
                <span className="caption">
                  나온 <span className="num">{d.games}</span>번 · 내 편 <span className="num">{d.mine}</span> · 상대 편 <span className="num">{d.theirs}</span> · 마지막 {shortDateTime(d.lastSeen)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="caption">이 시즌 기록에 나온 {word}이 아직 없어요.</p>
      )}
    </Dialog>
  )
}

/** 결과 표: 찾은 덱, 기록(펼치면 근거 전투), 찾은 덱 입장의 승률, 근거(내 편·상대 편), (같은 학생), 마지막, 보유 */
function MatchupTable({
  rows,
  tier,
  dir,
  owned,
  minGames,
  expanded,
  toggle,
}: {
  rows: MatchupRow[]
  tier: MatchTier
  dir: MatchupDir
  owned: Set<string> | null
  minGames: number
  expanded: Set<string>
  toggle: (id: string) => void
}) {
  const words = WORDS[dir]
  const showCommon = tier === 'similar'
  const cols = 6 + (showCommon ? 1 : 0)
  const paged = usePagination(rows, TABLE_PAGE, `${tier}:${dir}:${rows.length}:${rows[0]?.key ?? ''}:${rows[rows.length - 1]?.key ?? ''}`)
  const tableId = useId()
  return (
    <>
      <div className="table-wrap">
        <table className="data counter-table" id={tableId}>
          <thead>
            <tr>
              <th>
                {words.result} <span className="num th-count">{rows.length}</span>
              </th>
              <th>기록</th>
              <th>
                {words.rate}
                <InfoTip label={words.rate}>
                  {dir === 'beatDefense'
                    ? '이 공덱이 넣은 방덱(과 같은 구간의 방덱)을 공격해 이긴 비율이에요. 내 편·상대 편 기록을 모두 써요.'
                    : '이 방덱이 넣은 공덱(과 같은 구간의 공덱)의 공격을 막은 비율이에요. 내 편·상대 편 기록을 모두 써요.'}
                </InfoTip>
              </th>
              <th>근거</th>
              {showCommon && <th className="right">같은 학생</th>}
              <th>마지막</th>
              <th>보유</th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((r) => {
              const missing = owned ? missingStudents(r.key, owned) : []
              const rowId = `${dir}:${tier}:${r.key}`
              const open = expanded.has(rowId)
              const panelId = `mx-${dir}-${tier}-${r.key.replace(/[^0-9a-z]/gi, '_')}`
              return (
                <Fragment key={rowId}>
                  <tr className={open ? 'selected' : ''}>
                    <td>
                      <TeamStrip {...teamOf(r.key)} size={32} />
                    </td>
                    <td>
                      <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} aria-controls={panelId} onClick={() => toggle(rowId)}>
                        <ChevronDown size={14} aria-hidden className={open ? 'chev open' : 'chev'} />
                        <span className="num">{r.battles.length}</span>건
                      </button>
                    </td>
                    <td className="rate-cell">
                      <WinRateCell wins={r.wins} games={r.games} minGames={minGames} />
                    </td>
                    <td className="caption nowrap">
                      {words.mine} <span className="num">{r.mine}</span> · {words.theirs} <span className="num">{r.theirs}</span>
                    </td>
                    {showCommon && <td className="right num">{`${r.commonMin === r.commonMax ? r.commonMin : `${r.commonMin}~${r.commonMax}`}/6`}</td>}
                    <td className="num">{shortDateTime(r.lastSeen)}</td>
                    <td>
                      {!owned ? (
                        <span className="caption">–</span>
                      ) : missing.length ? (
                        <span className="missing-list" aria-label={`보유하지 않은 학생 ${missing.length}명`}>
                          {missing.map((k) => (
                            <StudentChip key={k} studentKey={k} size={20} showName={false} />
                          ))}
                        </span>
                      ) : (
                        <span className="caption">가능</span>
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr className="counter-sources">
                      <td colSpan={cols} id={panelId}>
                        <ul className="source-list" aria-label="이 성적의 근거가 된 전투">
                          {r.battles.map((b) => {
                            const atk = b.left.role === 'attack' ? b.left : b.right
                            const def = atk === b.left ? b.right : b.left
                            const [res, target] = dir === 'beatDefense' ? [atk, def] : [def, atk]
                            return (
                              <li key={b.id}>
                                <span className="num caption">{shortDateTime(battleTime(b))}</span>
                                <span className="obs-label">{res === b.left ? words.mine : words.theirs}</span>
                                <OutcomeBadge outcome={res.outcome} />
                                <span className="obs-label">맞붙은 {words.target}</span>
                                <TeamStrip {...teamOf(compositionKey(target))} size={22} />
                              </li>
                            )
                          })}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <Pager {...paged} label={words.result} targetId={tableId} />
    </>
  )
}

/**
 * 휴대폰 결과 카드 (시안 05 B): 편성이 폭을 채우고, 그 아래 한 줄에 큰 승률 · 승/판 · 보유 여부 · 근거(내 편 · 상대 편).
 * 숫자 줄을 누르면 근거 전투가 카드 안에서 펼쳐진다 (PC 표와 같은 펼침 상태를 쓴다)
 */
function MatchupCards({
  rows,
  tier,
  dir,
  owned,
  minGames,
  expanded,
  toggle,
}: {
  rows: MatchupRow[]
  tier: MatchTier
  dir: MatchupDir
  owned: Set<string> | null
  minGames: number
  expanded: Set<string>
  toggle: (id: string) => void
}) {
  const words = WORDS[dir]
  const { studentsByKey } = useApp()
  const paged = usePagination(rows, PHONE_PAGE, `${tier}:${dir}:${rows.length}:${rows[0]?.key ?? ''}:${rows[rows.length - 1]?.key ?? ''}`)
  const listId = useId()
  return (
    <>
      <ul className="card pmx-cards" id={listId} aria-label={`${words.result} ${rows.length}`}>
        {paged.rows.map((r) => {
          const missing = owned ? missingStudents(r.key, owned) : []
          const rowId = `${dir}:${tier}:${r.key}`
          const open = expanded.has(rowId)
          const panelId = `pmx-${dir}-${tier}-${r.key.replace(/[^0-9a-z]/gi, '_')}`
          const low = r.games > 0 && r.games < minGames
          const first = missing[0] ? (studentsByKey.get(missing[0])?.name ?? '학생') : ''
          return (
            <li key={rowId} className={`pmx-card ${open ? 'open' : ''}`}>
              <span className="fluid-team">
                <TeamStrip {...teamOf(r.key)} size={52} />
              </span>
              <button type="button" className="pmx-card-top" aria-expanded={open} aria-controls={panelId} onClick={() => toggle(rowId)}>
                <span className="pmx-rate num">{pct0(r.games ? r.wins / r.games : null)}</span>
                <span className="pmx-ev num">
                  {r.wins}/{r.games}
                </span>
                {owned &&
                  (missing.length ? (
                    <span className="badge badge-warning">
                      {first} 없음{missing.length > 1 ? ` 외 ${missing.length - 1}` : ''}
                    </span>
                  ) : (
                    <span className="badge badge-win">보유 가능</span>
                  ))}
                {low && <span className="badge badge-neutral">적음</span>}
                <span className="caption pmx-why">
                  내 <span className="num">{r.mine}</span> · 상대 <span className="num">{r.theirs}</span>
                  {tier === 'similar' && (
                    <>
                      {' '}
                      · 같은 학생 <span className="num">{r.commonMin === r.commonMax ? r.commonMin : `${r.commonMin}~${r.commonMax}`}</span>/6
                    </>
                  )}
                </span>
                <ChevronDown size={16} aria-hidden className={open ? 'chev open' : 'chev'} />
              </button>
              {open && (
                <ul id={panelId} className="source-list pmx-sources" aria-label={`근거 전투 ${r.battles.length}건`}>
                  {r.battles.map((b) => {
                    const atk = b.left.role === 'attack' ? b.left : b.right
                    const def = atk === b.left ? b.right : b.left
                    const [res, target] = dir === 'beatDefense' ? [atk, def] : [def, atk]
                    return (
                      <li key={b.id}>
                        <span className="num caption">{shortDateTime(battleTime(b))}</span>
                        <span className="obs-label">{res === b.left ? words.mine : words.theirs}</span>
                        <OutcomeBadge outcome={res.outcome} />
                        <TeamStrip {...teamOf(compositionKey(target))} size={20} />
                      </li>
                    )
                  })}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      <Pager {...paged} label={words.result} targetId={listId} />
    </>
  )
}
