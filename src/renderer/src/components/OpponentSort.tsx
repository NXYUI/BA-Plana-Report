// 상대 정리: 상대를 정하지 않은 내 전투 기록(공격·방어)을, 저장된 리포트 이미지의 상대 머리 부분(닉네임·대표 학생·배너)을
// 크게 보여 주며 상대에 연결한다.
// 1) 닉네임을 기기 안에서 OCR해 내가 붙인 상대 이름과 맞춰 본다(src/shared/nicknameMatch.ts). 이름과 프로필 그림이 모두 맞는 전투만
//    미리 골라 한 번에 연결하게 하고(되돌리기 가능), 이름만 맞거나 프로필이 다른 전투는 보여 주되 고르지 않는다.
// 2) 남은 기록은 프로필 그림이 비슷한 것끼리 묶어 하나씩(또는 묶음째) 연결한다. 묶음마다 비슷한 이름·닉네임 변경 의심(덱 비교)·
//    새 상대 이름을 제안하지만, 누구인지는 사용자가 정한다. 읽은 글자와 그림 비교 결과는 저장하지 않고 화면을 닫으면 버린다.
// 익명 상대는 프로필이 같아 보여 다른 사람이 한 묶음에 섞일 수 있다: 묶음의 일부만 연결하거나 빼면 남은 기록을 다 정할
// 때까지 그 묶음에 머문다. 모르는 익명은 "분석 제외"(EXCLUDED)로 뺀다.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Info, Link2, Undo2, UserPlus, UserX } from 'lucide-react'
import { useApp } from '../lib/store'
import { clearHeaderFeatures, headerFeatures } from '../lib/headerFeatures'
import { dataUrl } from '../../../preload/api'
import { HEADER_VIEW, PANEL_REF_W, groupSimilar, looksSameProfile, type HeaderFeatures } from '../../../shared/headerMatch'
import { teamOf } from '../../../shared/defense'
import { EXCLUDED, isAnonymousName, nameKey, resolveLinks, type LinkChange, type Opponent } from '../../../shared/opponents'
import { classifySort, matchNickname, type SortHint } from '../../../shared/nicknameMatch'
import { clearNicknameReads, readNickname } from '../lib/nicknameOcr'
import { battleTime, compositionKey } from '../../../shared/stats'
import type { BattleRecord } from '../../../shared/types'
import { shortDateTime } from '../lib/format'
import { Dialog, OutcomeBadge, RoleBadge, Spinner, TeamStrip } from './ui'
import { OpponentPicker } from './OpponentPicker'

/**
 * 저장된 패널 이미지에서 상대 머리 부분만 잘라 보여 준다. width는 최대 너비이고, 칸이 좁으면 비율을 지킨 채 줄어든다
 * (자르는 위치를 모두 비율로 잡는다)
 */
export function HeaderCrop({ image, width, alt }: { image: string; width: number; alt: string }) {
  return (
    <span className="header-crop" style={{ width, aspectRatio: `${HEADER_VIEW.w} / ${HEADER_VIEW.h}` }}>
      <img
        src={dataUrl(image)}
        alt={alt}
        draggable={false}
        style={{
          width: `${(PANEL_REF_W / HEADER_VIEW.w) * 100}%`,
          left: `${(-HEADER_VIEW.x / HEADER_VIEW.w) * 100}%`,
          top: `${(-HEADER_VIEW.y / HEADER_VIEW.h) * 100}%`,
        }}
      />
    </span>
  )
}

/**
 * 한 번에 비교할 최대 기록 수 (최신부터). 묶기는 기록끼리 모두 비교해 기록 수의 제곱만큼 걸리고 화면 스레드에서 돈다.
 * 한 시즌에 보통 수백 건이라 넉넉하고, 이보다 많으면 정리한 뒤 다시 열면 남은 기록을 이어서 묶는다
 */
export const SORT_LIMIT = 500

const recordLabel = (b: BattleRecord) => `${shortDateTime(battleTime(b))} ${b.left.role === 'attack' ? '공격' : '방어'} ${b.left.outcome === 'win' ? '승리' : '패배'}`

/** 방금 한 일 (되돌리기): 묶음 하나를 연결·뺌, 또는 자동 분류 한 번 */
type Last = { kind: 'group'; ids: string[]; index: number; excluded: boolean } | { kind: 'auto'; changes: LinkChange[] }

/** 자동 분류 목록에 넣는 경우 (나머지는 묶음 화면의 제안으로) */
const AUTO_KINDS = new Set(['confirmed', 'nameOnly', 'conflict'])
const REASON: Record<string, { label: string; tone: string }> = {
  confirmed: { label: '이름·프로필 일치', tone: 'badge-win' },
  nameOnly: { label: '이름만 일치 · 비교할 프로필 없음', tone: 'badge-neutral' },
  conflict: { label: '이름은 같지만 프로필이 달라요', tone: 'badge-warning' },
}

export function OpponentSortDialog({ open, battles, seasonId, onClose }: { open: boolean; battles: BattleRecord[]; seasonId: string; onClose: () => void }) {
  const { opponents, setOpponents, battles: allBattles } = useApp()
  const withImage = useMemo(() => battles.filter((b) => b.image), [battles])
  /** 연 순간의 원본 있는 기록 (최신 먼저). 연결해 목록에서 빠져도 묶음 순서가 흔들리지 않게 이것으로 묶는다 */
  const [snapshot, setSnapshot] = useState<BattleRecord[]>([])
  const [features, setFeatures] = useState<Map<string, HeaderFeatures | null> | null>(null)
  const [progress, setProgress] = useState(0)
  /** 닉네임을 읽고 상대 이름·프로필과 맞춰 본 결과 (전투 → 제안). 화면을 닫으면 버린다 */
  const [hints, setHints] = useState<Map<string, SortHint> | null>(null)
  const [readProgress, setReadProgress] = useState(0)
  /** 자동 분류 목록에서 연결할 전투 (이름·프로필이 모두 맞는 것만 처음부터 골라 둔다) */
  const [autoOn, setAutoOn] = useState<Set<string>>(new Set())
  /** 자동 분류를 보는 중인지, 묶음을 정리하는 중인지. 묶음은 자동 분류를 끝낸 순간 남은 기록으로 묶는다 */
  const [phase, setPhase] = useState<'auto' | 'groups'>('auto')
  const [groupIds, setGroupIds] = useState<string[] | null>(null)
  const [index, setIndex] = useState(0)
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [target, setTarget] = useState<string | null>(null)
  /** 크게 보여 줄 기록 (정하지 않으면 묶음의 첫 기록) */
  const [viewId, setViewId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** 새 상대를 만드는 중: 연결·이동을 잠근다 */
  const [adding, setAdding] = useState(false)
  /** 제안의 "다른 사람이면 새 상대로": "이 묶음의 상대" 칸에 읽은 닉네임을 채운다 */
  const [prefill, setPrefill] = useState<{ name: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [linked, setLinked] = useState(0)
  /** 이번에 익명이라 뺀 기록 수 */
  const [skipped, setSkipped] = useState(0)
  /** 화면 읽기 프로그램에 알릴 마지막 결과 (늘 있는 status 영역으로 읽힌다) */
  const [status, setStatus] = useState('')
  /** 방금 한 일 (되돌리기). 이 화면은 다른 화면을 막는 대화상자라, 다음에 무엇이든 연결하면 바뀐다 */
  const [last, setLast] = useState<Last | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  /** 사용자가 묶음을 옮겼을 때만 제목으로 포커스를 옮긴다 (처음 열 때는 대화상자 기본 포커스) */
  const moved = useRef(false)
  const locked = busy || adding

  // 열 때마다: 이미지를 비교해 묶음을 만들고, 닉네임을 읽어 상대 이름·프로필과 맞춰 본다 (모두 이 화면을 여는 동안만 쓴다)
  useEffect(() => {
    if (!open) return
    let alive = true
    const list = [...withImage].sort((a, b) => battleTime(b).localeCompare(battleTime(a))).slice(0, SORT_LIMIT)
    setSnapshot(list)
    setFeatures(null)
    setHints(null)
    setProgress(0)
    setReadProgress(0)
    setPhase('auto')
    setGroupIds(null)
    setIndex(0)
    setLinked(0)
    setSkipped(0)
    setLast(null)
    setStatus('')
    void (async () => {
      const map = new Map<string, HeaderFeatures | null>()
      for (const [i, b] of list.entries()) {
        map.set(b.id, await headerFeatures(b.image!))
        if (!alive) return
        setProgress(i + 1)
      }
      if (!alive) return
      setFeatures(map)
      // 이 시즌 상대마다 연결된 전투 이미지의 프로필 특징 (상대마다 최근 6장)
      const seasonOpponents = opponents.opponents.filter((o) => o.seasonId === seasonId && !isAnonymousName(o.name))
      const { byBattle } = resolveLinks(opponents, allBattles)
      const profiles = new Map<string, HeaderFeatures[]>()
      for (const b of [...allBattles].sort((x, y) => battleTime(y).localeCompare(battleTime(x)))) {
        const o = byBattle.get(b.id)
        if (!o || o.seasonId !== seasonId || !b.image || isAnonymousName(o.name)) continue
        const have = profiles.get(o.id) ?? []
        if (have.length >= 6) continue
        const f = await headerFeatures(b.image)
        if (!alive) return
        if (f) profiles.set(o.id, [...have, f])
      }
      const withImages = new Set([...profiles].filter(([, v]) => v.length).map(([k]) => k))
      // 닉네임 OCR (차례로, 기기 안에서만)
      const out = new Map<string, SortHint>()
      for (const [i, b] of list.entries()) {
        const reads = await readNickname(b.image!)
        if (!alive) return
        setReadProgress(i + 1)
        const match = matchNickname(reads ? [reads.mixed, reads.kor] : [], seasonOpponents)
        const f = map.get(b.id)
        const like = f ? seasonOpponents.filter((o) => (profiles.get(o.id) ?? []).some((g) => looksSameProfile(f, g))) : []
        out.set(b.id, classifySort(match, like, withImages))
      }
      if (!alive) return
      setHints(out)
      setAutoOn(new Set([...out].filter(([, h]) => h.kind === 'confirmed').map(([id]) => id)))
      if (![...out.values()].some((h) => AUTO_KINDS.has(h.kind))) {
        setGroupIds(list.map((b) => b.id))
        setPhase('groups')
      }
    })()
    return () => {
      alive = false
      // 비교에 쓴 특징과 읽은 글자는 이 화면을 닫으면 버린다
      clearHeaderFeatures()
      clearNicknameReads()
    }
    // 연 순간의 목록으로 묶는다 (연결하면 목록에서 빠지지만 묶음 순서는 그대로 둔다)
  }, [open])

  const byId = useMemo(() => new Map(battles.map((b) => [b.id, b])), [battles])
  // 큰 묶음부터 (같은 크기면 최신 기록이 있는 묶음부터)
  const groups = useMemo(() => (features && groupIds ? groupSimilar(groupIds, features).sort((a, b) => b.length - a.length) : []), [features, groupIds])
  const group = (groups[index] ?? []).filter((id) => byId.has(id))
  const noImage = battles.filter((b) => !b.image)
  /** 연 뒤에 연결하지 않고 넘긴(뺐거나 건너뛴) 원본 있는 기록 */
  const left = snapshot.filter((b) => byId.has(b.id)).length
  const ready = !!features && !!hints
  const done = ready && phase === 'groups' && index >= groups.length
  const shownId = viewId && group.includes(viewId) ? viewId : group[0]
  const shown = shownId ? byId.get(shownId) : undefined
  const picked = group.filter((id) => !excluded.has(id))
  /** 자동 분류 목록: 상대별로, 아직 연결하지 않은 전투만 */
  const autoGroups = useMemo(() => {
    const out = new Map<string, { opponent: Opponent; items: Array<{ battle: BattleRecord; hint: SortHint }> }>()
    if (!hints) return []
    for (const b of snapshot) {
      const h = hints.get(b.id)
      if (!h || !AUTO_KINDS.has(h.kind) || !byId.has(b.id) || !('opponent' in h)) continue
      const g = out.get(h.opponent.id) ?? { opponent: h.opponent, items: [] }
      g.items.push({ battle: b, hint: h })
      out.set(h.opponent.id, g)
    }
    return [...out.values()].sort((a, b) => b.items.length - a.items.length)
  }, [hints, snapshot, byId])
  const autoPicked = autoGroups.flatMap((g) => g.items.filter((x) => autoOn.has(x.battle.id)).map((x) => ({ battle: x.battle, opponent: g.opponent })))

  /** 고른 상대·뺀 기록·크게 볼 기록을 비운다 (묶음을 옮기거나, 묶음의 일부를 정해 남은 기록을 이어서 정할 때) */
  const resetPicks = () => {
    setTarget(null)
    setPrefill(null)
    setExcluded(new Set())
    setViewId(null)
    setError(null)
  }
  // 묶음을 옮기면 비우고, 옮긴 것이 사용자면 제목으로 포커스를 옮긴다
  useEffect(() => {
    resetPicks()
    if (moved.current) {
      moved.current = false
      requestAnimationFrame(() => headingRef.current?.focus())
    }
  }, [index, phase])

  const go = (next: number) => {
    moved.current = true
    setIndex(next)
  }
  /** 자동 분류를 끝내고 남은 기록으로 묶음을 만든다 */
  const toGroups = (excludeIds: Set<string> = new Set()) => {
    moved.current = true
    setGroupIds(snapshot.filter((b) => byId.has(b.id) && !excludeIds.has(b.id)).map((b) => b.id))
    setIndex(0)
    setPhase('groups')
  }

  const applyAuto = async () => {
    if (!autoPicked.length) return
    const changes: LinkChange[] = autoPicked.map((x) => ({ battleId: x.battle.id, target: x.opponent.id, expect: null }))
    setBusy(true)
    setError(null)
    try {
      const res = await window.api.applyLinks(changes)
      setOpponents(res.file)
      setLinked((n) => n + res.applied.length)
      // 실제로 바꾼 전투만 되돌리기 대상으로 (건너뛴 전투의 원래 연결은 건드리지 않는다)
      const done = new Set(res.applied)
      setLast(done.size ? { kind: 'auto', changes: changes.filter((c) => done.has(c.battleId)) } : null)
      setStatus(`${res.applied.length}건을 닉네임으로 찾은 상대에 연결했어요.${res.skipped ? ` 그사이 바뀐 ${res.skipped}건은 그대로 뒀어요.` : ''}`)
      toGroups(new Set(changes.map((c) => c.battleId)))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const linkGroup = async () => {
    if (!target || !picked.length) return
    const ids = picked
    const out = target === EXCLUDED
    setBusy(true)
    setError(null)
    try {
      setOpponents(await window.api.linkBattles(ids, target))
      const name = opponents.opponents.find((o) => o.id === target)?.name ?? '고른 상대'
      if (out) setSkipped((n) => n + ids.length)
      else setLinked((n) => n + ids.length)
      setLast({ kind: 'group', ids, index, excluded: out })
      const rest = group.length - ids.length
      setStatus(
        `${ids.length}건을 ${out ? '익명이라 상대 분석에서 뺐어요' : `${name}에게 연결했어요`}.${rest ? ` 이 묶음에 남은 ${rest}건도 정해 주세요.` : ''}`,
      )
      // 묶음에 정하지 않은 기록이 남았으면 (다른 사람이 섞였을 수 있다) 그 묶음에 머문다
      if (rest) {
        resetPicks()
        requestAnimationFrame(() => headingRef.current?.focus())
      } else go(index + 1)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    if (!last) return
    setBusy(true)
    setError(null)
    try {
      if (last.kind === 'auto') {
        // 그사이 바뀐 전투는 건드리지 않는다 (이 화면 안에서는 다음 연결을 하면 되돌리기가 사라지므로 보통 모두 되돌아간다)
        const res = await window.api.applyLinks(last.changes.map((c) => ({ battleId: c.battleId, target: c.expect, expect: c.target })))
        setOpponents(res.file)
        setLinked((n) => n - res.applied.length)
        setStatus(`닉네임으로 연결한 ${res.applied.length}건을 되돌렸어요.${res.skipped ? ` 그사이 바뀌거나 지워진 ${res.skipped}건은 그대로 뒀어요.` : ''}`)
        setAutoOn(new Set(res.applied))
        moved.current = true
        setPhase('auto')
      } else {
        setOpponents(await window.api.linkBattles(last.ids, null))
        if (last.excluded) setSkipped((n) => n - last.ids.length)
        else setLinked((n) => n - last.ids.length)
        setStatus(`방금 ${last.excluded ? '뺀' : '연결한'} ${last.ids.length}건을 되돌렸어요.`)
        if (last.index === index) resetPicks()
        else go(last.index)
      }
      setLast(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  /** 이 시즌에 이 이름의 상대가 이미 있다 (같은 시즌에 같은 이름은 둘 수 없다) */
  const nameTaken = (name: string) => opponents.opponents.some((o) => o.seasonId === seasonId && nameKey(o.name) === nameKey(name))

  /** 읽은 닉네임으로 새 상대를 만들어 이 묶음의 상대로 고른다 */
  const addFromRead = async (name: string) => {
    setAdding(true)
    setError(null)
    try {
      const res = await window.api.saveOpponent({ seasonId, name })
      setOpponents(res.file)
      setTarget(res.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setAdding(false)
    }
  }

  const undoButton = last && (
    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void undo()} disabled={locked}>
      <Undo2 size={14} aria-hidden />
      {last.kind === 'auto' ? `닉네임으로 연결한 ${last.changes.length}건 되돌리기` : `방금 ${last.excluded ? '뺀 것' : '연결'} 되돌리기`}
    </button>
  )
  const nav = (
    <div className="sort-nav">
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => go(Math.max(0, Math.min(index, groups.length) - 1))} disabled={index === 0 || locked}>
        <ChevronLeft size={14} aria-hidden />
        이전
      </button>
      {undoButton}
      {!done && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => go(index + 1)} disabled={locked}>
          건너뛰기
          <ChevronRight size={14} aria-hidden />
        </button>
      )}
    </div>
  )
  const hint = shownId ? hints?.get(shownId) : undefined

  return (
    <Dialog open={open} title="이미지 보며 상대 정리" wide busy={busy} onClose={onClose}>
      <div className="sort-dialog">
        <p className="caption">
          저장된 리포트의 상대 프로필 부분을 보여 주고, 닉네임은 이 기기 안에서 글자로 읽어 내가 붙인 상대 이름과 맞춰 봐요. 프로필 그림(대표 학생·플레이트)이
          비슷한 기록은 한 묶음으로 보여 줘요. 읽은 글자와 그림 비교 결과는 이 화면을 닫으면 버리고 저장하거나 보내지 않아요. 내가 만든 상대 이름과 연결만 이
          기기(와 백업)에 남아요. 되돌리기는 이 화면을 닫거나 다음에 연결하기 전까지 할 수 있어요.
        </p>
        <p className="caption">
          익명 상대는 프로필이 같아 보여 다른 사람이 한 묶음에 섞일 수 있어요. 아는 사람끼리 체크해 그 상대에 연결하고, 모르는 익명은 "분석 제외"로 빼
          주세요(상대 분석에서만 빼고 편성·승패는 통계에 그대로 써요). 앱은 익명이 누구인지 짐작하지 않아요.
        </p>
        {withImage.length > SORT_LIMIT && (
          <p className="caption">
            원본이 있는 기록 {withImage.length}건 중 최근 {SORT_LIMIT}건만 비교해요. 정리하고 다시 열면 남은 기록을 이어서 보여 줘요.
          </p>
        )}
        <p className="visually-hidden" role="status" aria-atomic="true">
          {status}
        </p>
        {!features ? (
          <Spinner label={`이미지 비교 중 ${progress}/${snapshot.length || withImage.length}`} />
        ) : !hints ? (
          <Spinner label={`닉네임 읽는 중 ${readProgress}/${snapshot.length}`} />
        ) : phase === 'auto' ? (
          <section className="auto-sort" aria-labelledby="auto-sort-head">
            <h3 id="auto-sort-head" ref={headingRef} tabIndex={-1} className="sort-heading">
              닉네임으로 찾은 상대
            </h3>
            <p className="caption">
              닉네임이 내가 붙인 상대 이름과 같은 전투예요. 이름과 프로필이 모두 맞는 것만 골라 뒀어요. 이름만 맞거나 프로필이 다른 전투는 확인하고 직접
              체크해 주세요.
            </p>
            {autoGroups.map((g) => (
              <div key={g.opponent.id} className="auto-group">
                <h4 className="auto-group-head">
                  {g.opponent.name} <span className="num caption">{g.items.length}건</span>
                </h4>
                <ul className="sort-list" aria-label={`${g.opponent.name}로 찾은 전투`}>
                  {g.items.map(({ battle: b, hint: h }) => {
                    const on = autoOn.has(b.id)
                    const reason = REASON[h.kind]
                    return (
                      <li key={b.id} className={on ? '' : 'off'}>
                        <label className="check-label">
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={locked}
                            onChange={() =>
                              setAutoOn((cur) => {
                                const next = new Set(cur)
                                if (next.has(b.id)) next.delete(b.id)
                                else next.add(b.id)
                                return next
                              })
                            }
                          />
                          <span className="visually-hidden">
                            {recordLabel(b)} 기록을 {g.opponent.name}에게 연결
                          </span>
                        </label>
                        <HeaderCrop image={b.image!} width={220} alt="" />
                        <span className="sort-meta">
                          <span className="num caption">{shortDateTime(battleTime(b))}</span>
                          <span className="sort-badges">
                            <RoleBadge role={b.left.role} />
                            <OutcomeBadge outcome={b.left.outcome} />
                            <span className={`badge ${reason.tone}`}>{reason.label}</span>
                          </span>
                        </span>
                        <TeamStrip {...teamOf(compositionKey(b.right))} size={22} />
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
            <div className="sort-assign">
              <button type="button" className="btn btn-ghost" onClick={() => toGroups()} disabled={locked}>
                연결하지 않고 묶음 정리로
              </button>
              {undoButton}
              <button type="button" className="btn btn-primary" onClick={() => void applyAuto()} disabled={locked || !autoPicked.length}>
                {busy ? <Spinner /> : <Link2 size={16} aria-hidden />}
                {autoPicked.length}건 연결
              </button>
            </div>
            {error && (
              <p className="notice warn" role="alert">
                {error}
              </p>
            )}
          </section>
        ) : done ? (
          <div className="sort-done">
            <h3 ref={headingRef} tabIndex={-1} className="sort-heading">
              모든 묶음을 봤어요
            </h3>
            <p>
              이번에 <strong className="num">{linked}</strong>건을 연결했어요.
              {skipped > 0 && ` 익명이라 뺀 기록은 ${skipped}건이에요.`}
              {left > 0 && ` 빼거나 건너뛴 ${left}건은 연결하지 않은 채 남아 있어요. 다시 열면 남은 기록만 묶어 보여 줘요.`}
              {noImage.length > 0 && ` 원본 이미지가 없는 ${noImage.length}건은 대전 분석 전투 기록의 상대 칸에서 직접 골라 주세요.`}
            </p>
            {nav}
            <button type="button" className="btn btn-primary" onClick={onClose} disabled={busy}>
              닫기
            </button>
            {error && (
              <p className="notice warn" role="alert">
                {error}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="sort-head">
              <h3 ref={headingRef} tabIndex={-1} className="sort-heading">
                묶음 <span className="num">{index + 1}</span>/<span className="num">{groups.length}</span>
              </h3>
              <span className="caption">
                이 묶음 <span className="num">{group.length}</span>건
                {linked > 0 && (
                  <>
                    {' '}
                    · 지금까지 <span className="num">{linked}</span>건 연결
                  </>
                )}
                {skipped > 0 && (
                  <>
                    {' '}
                    · <span className="num">{skipped}</span>건 뺌
                  </>
                )}
              </span>
            </div>
            {nav}
            <div className="sort-body">
              {shown ? (
                <HeaderCrop image={shown.image!} width={520} alt={`${recordLabel(shown)} 기록의 상대 프로필`} />
              ) : (
                <p className="caption">이 묶음은 모두 연결했어요. 건너뛰기로 다음 묶음으로 가세요.</p>
              )}
              <ul className="sort-list" aria-label="이 묶음의 전투 기록">
                {group.map((id) => {
                  const b = byId.get(id)!
                  const on = !excluded.has(id)
                  const label = recordLabel(b)
                  return (
                    <li key={id} className={on ? '' : 'off'}>
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={locked}
                          onChange={() =>
                            setExcluded((cur) => {
                              const next = new Set(cur)
                              if (next.has(id)) next.delete(id)
                              else next.add(id)
                              return next
                            })
                          }
                        />
                        <span className="visually-hidden">{label} 기록을 연결에 포함</span>
                      </label>
                      <button
                        type="button"
                        className="crop-button"
                        aria-pressed={id === shownId}
                        aria-label={`${label} 기록의 프로필을 위에 크게 보기`}
                        onClick={() => setViewId(id)}
                      >
                        <HeaderCrop image={b.image!} width={220} alt="" />
                      </button>
                      <span className="sort-meta">
                        <span className="num caption">{shortDateTime(battleTime(b))}</span>
                        <span className="sort-badges">
                          <RoleBadge role={b.left.role} />
                          <OutcomeBadge outcome={b.left.outcome} />
                        </span>
                      </span>
                      <TeamStrip {...teamOf(compositionKey(b.right))} size={22} />
                    </li>
                  )
                })}
              </ul>
            </div>
            {shown && hint && (
              <SortHintBox
                hint={hint}
                battle={shown}
                disabled={locked}
                nameTaken={nameTaken}
                onPick={setTarget}
                onAdd={(name) => void addFromRead(name)}
                onPrefill={(name) => setPrefill({ name })}
              />
            )}
            <div className="sort-assign">
              <OpponentPicker
                seasonId={seasonId}
                value={target}
                onChange={setTarget}
                disabled={busy}
                label="이 묶음의 상대"
                onAddingChange={setAdding}
                prefill={prefill}
                onPrefilled={() => setPrefill(null)}
              />
              <button type="button" className="btn btn-primary" onClick={() => void linkGroup()} disabled={!target || locked || !picked.length}>
                {busy ? <Spinner /> : target === EXCLUDED ? <UserX size={16} aria-hidden /> : <Link2 size={16} aria-hidden />}
                {picked.length}건 {target === EXCLUDED ? '빼기' : '연결'}
              </button>
            </div>
            {error && (
              <p className="notice warn" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}

/**
 * 묶음 화면의 제안: 닉네임·프로필로 찾은 상대 후보를 눌러 "이 묶음의 상대"로 고른다 (고르기만 하고 연결은 사용자가 한다).
 * 후보를 제안할 때도 읽은 닉네임으로 새 상대를 고를 수 있다. 같은 이름의 상대가 있으면 "이 묶음의 상대" 칸에 이름을 채워
 * 구분할 말을 덧붙이게 한다 (같은 시즌에 같은 이름은 둘 수 없다)
 */
function SortHintBox({
  hint,
  battle,
  disabled,
  nameTaken,
  onPick,
  onAdd,
  onPrefill,
}: {
  hint: SortHint
  battle: BattleRecord
  disabled: boolean
  nameTaken: (name: string) => boolean
  onPick: (id: string) => void
  onAdd: (name: string) => void
  onPrefill: (name: string) => void
}) {
  const pick = (o: Opponent) => (
    <button key={o.id} type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => onPick(o.id)}>
      {o.name}로 고르기
    </button>
  )
  /** 읽은 닉네임으로 새 상대 (같은 이름이 있거나 오독일 수 있는 비슷한 이름이면 칸에 채우기만) */
  const fromRead = (name: string | null, confirm = false) =>
    !name ? null : nameTaken(name) || confirm ? (
      <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => onPrefill(name)}>
        <UserPlus size={14} aria-hidden />
        {nameTaken(name) ? '다른 사람이면 새 상대로' : '이름 확인하고 새 상대로'}
      </button>
    ) : (
      <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => onAdd(name)}>
        <UserPlus size={14} aria-hidden />
        새 상대 "{name}"로 고르기
      </button>
    )
  switch (hint.kind) {
    case 'confirmed':
    case 'nameOnly':
    case 'conflict':
      return (
        <div className="notice sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>
              닉네임이 <strong>{hint.opponent.name}</strong>와 같아요.
              {hint.kind === 'conflict' && ' 다만 프로필(대표 학생·플레이트)이 그 상대의 다른 기록과 달라요. 같은 이름의 다른 사람일 수 있어요.'}
              {hint.kind === 'nameOnly' && ' 그 상대에 비교할 프로필 기록이 없어 이름만 맞춰 봤어요.'}
            </p>
            <div className="sort-hint-actions">
              {pick(hint.opponent)}
              {fromRead(hint.read)}
            </div>
          </div>
        </div>
      )
    case 'ambiguous':
      return (
        <div className="notice sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>같은 이름의 상대가 여럿이에요. 이미지를 보고 골라 주세요.</p>
            <div className="sort-hint-actions">
              {hint.opponents.map(pick)}
              {fromRead(hint.read)}
            </div>
          </div>
        </div>
      )
    case 'near':
      return (
        <div className="notice sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>닉네임이 이 상대와 비슷해요 (글자를 잘못 읽었을 수 있어요).</p>
            <div className="sort-hint-actions">
              {hint.opponents.map(pick)}
              {fromRead(hint.read, true)}
            </div>
          </div>
        </div>
      )
    case 'renamed':
      return (
        <div className="notice warn sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>
              닉네임이 맞는 상대는 없지만 프로필(대표 학생·플레이트)이 비슷한 상대가 있어요. 닉네임을 바꿨을 수 있어요. 같은 그림을 쓰는 다른 사람도 많으니 덱을
              보고 정해 주세요.
            </p>
            {hint.opponents.map((o) => (
              <DeckCompare key={o.id} battle={battle} opponent={o} action={pick(o)} />
            ))}
            {hint.read && <div className="sort-hint-actions">{fromRead(hint.read)}</div>}
          </div>
        </div>
      )
    case 'new':
      return (
        <div className="notice sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>
              읽은 닉네임 <strong>{hint.name}</strong>와 같은 상대가 없어요.
            </p>
            <div className="sort-hint-actions">{fromRead(hint.name)}</div>
          </div>
        </div>
      )
    case 'anonymous':
      return (
        <div className="notice sort-hint" role="note">
          <Info size={14} aria-hidden />
          <div>
            <p>익명이에요. 누구인지 알면 그 상대를 고르고, 모르면 "분석 제외"를 골라 주세요.</p>
            <div className="sort-hint-actions">
              <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={() => onPick(EXCLUDED)}>
                <UserX size={14} aria-hidden />
                익명으로 빼기
              </button>
            </div>
          </div>
        </div>
      )
    case 'none':
      return null
  }
}

/** 닉네임 변경 의심: 이 전투의 상대 덱과, 의심 상대가 같은 쪽(방덱/공덱)으로 써 온 최근 덱 (서로 다른 3종, 시각과 함께) */
function DeckCompare({ battle, opponent, action }: { battle: BattleRecord; opponent: Opponent; action: ReactNode }) {
  const { battles, opponents } = useApp()
  const role = battle.left.role
  const side = role === 'attack' ? '방덱' : '공덱'
  const theirs = useMemo(() => {
    const { byBattle } = resolveLinks(opponents, battles)
    const seen = new Set<string>()
    const out: Array<{ key: string; time: string }> = []
    for (const b of [...battles].sort((x, y) => battleTime(y).localeCompare(battleTime(x)))) {
      if (byBattle.get(b.id)?.id !== opponent.id || b.left.role !== role) continue
      const key = compositionKey(b.right)
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ key, time: battleTime(b) })
      if (out.length >= 3) break
    }
    return out
  }, [battles, opponents, opponent, role])
  const mine = compositionKey(battle.right)
  return (
    <div className="deck-compare">
      <div className="deck-compare-head">
        <strong>{opponent.name}</strong>
        {action}
      </div>
      <div className="deck-compare-row">
        <span className="obs-label">이 전투 {side}</span>
        <TeamStrip {...teamOf(mine)} size={22} />
      </div>
      {theirs.length ? (
        theirs.map((d) => (
          <div key={d.key} className="deck-compare-row">
            <span className="obs-label">{d.key === mine ? `같은 ${side}` : `써 온 ${side}`}</span>
            <TeamStrip {...teamOf(d.key)} size={22} />
            <span className="num caption">{shortDateTime(d.time)}</span>
          </div>
        ))
      ) : (
        <p className="caption">이 상대가 {side}으로 쓴 기록은 아직 없어요.</p>
      )}
    </div>
  )
}
