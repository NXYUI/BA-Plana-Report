// 시즌 탭: 전술대항전 시즌마다 기록과 통계를 나눈다.
// 공식 시즌은 관리자가 서버에서 정하므로 여기서는 고르기만 한다. 예전에 직접 만든 시즌(이전 기록)은 공식 시즌으로 옮기거나 지운다.
// 휴대폰은 시즌 줄 대신 위쪽 막대의 시즌 알약 → SeasonSheet (같은 동작)

import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowRightLeft, Check, ChevronRight, RefreshCw, Trash2, Trophy } from 'lucide-react'
import { useApp, type SeasonView } from '../lib/store'
import { regionLabel, seasonPeriod } from '../lib/format'
import { gameDate, seasonCovers } from '../../../core/sync/model'
import { battleTime } from '../../../shared/stats'
import { ConfirmDialog, Dialog, Spinner } from './ui'
import { openRecap } from '../lib/recap'

const tabLabel = (s: SeasonView, server: string) => (s.region && s.region !== server ? `${regionLabel[s.region]} · ${s.name}` : s.name)

/** 시즌 목록 새로고침, 이전 기록 지우기 (PC 시즌 줄과 휴대폰 시즌 시트가 같이 쓴다) */
function useSeasonActions() {
  const { refreshOfficial, refreshData, refreshRoster, notify } = useApp()
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    setRefreshing(true)
    try {
      const error = await refreshOfficial(true)
      if (error) notify(error, 'error')
    } finally {
      setRefreshing(false)
    }
  }
  const remove = async (id: string) => {
    try {
      await window.api.deleteSeason(id)
      await Promise.all([refreshData(), refreshRoster()])
      notify('이전 기록을 삭제했어요.', 'success')
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  return { refresh, refreshing, remove }
}

export function SeasonTabs() {
  const { seasons, official, officialError, activeSeasonId, setActiveSeasonId, settings } = useApp()
  const { refresh, refreshing, remove } = useSeasonActions()
  const [moving, setMoving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const active = seasons.find((s) => s.id === activeSeasonId) ?? null
  const firstLegacy = seasons.findIndex((s) => s.kind === 'legacy')

  // 탭 목록 키보드 이동 (좌우 화살표)
  const onTabKey = (e: KeyboardEvent, index: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const next = (index + (e.key === 'ArrowRight' ? 1 : -1) + seasons.length) % seasons.length
    setActiveSeasonId(seasons[next].id)
    tabRefs.current[next]?.focus()
  }

  return (
    <div className="season-bar">
      {seasons.length ? (
        <div className="season-tabs" role="tablist" aria-label="시즌">
          {seasons.map((s, i) => (
            <div key={s.id} className="season-tab-wrap">
              {i === firstLegacy && (
                <span className="season-sep" aria-hidden>
                  이전 기록
                </span>
              )}
              <button
                ref={(el) => {
                  tabRefs.current[i] = el
                }}
                type="button"
                role="tab"
                aria-selected={s.id === activeSeasonId}
                tabIndex={s.id === activeSeasonId ? 0 : -1}
                className={`season-tab ${s.id === activeSeasonId ? 'active' : ''} ${s.kind === 'legacy' ? 'legacy' : ''} ${s.archived || s.unknown ? 'dim' : ''}`}
                onClick={() => setActiveSeasonId(s.id)}
                onKeyDown={(e) => onTabKey(e, i)}
                title={s.kind === 'legacy' ? '예전에 직접 만든 시즌이에요' : s.unknown ? undefined : seasonPeriod(s.startsOn, s.endsOn)}
              >
                {s.current && <span className="season-live" aria-hidden />}
                {tabLabel(s, settings.server)}
                {s.current && <span className="visually-hidden">(진행 중)</span>}
                {s.kind === 'legacy' && <span className="visually-hidden">(이전 기록)</span>}
                <span className="num season-count">{s.count}</span>
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="season-empty caption" role="status">
          {!official
            ? '공식 시즌 목록을 아직 받지 못했어요. 인터넷에 연결한 뒤 새로고침해 주세요. 그동안 저장한 기록은 "임시 기록"에 모아 두고 나중에 옮길 수 있어요.'
            : '아직 등록된 시즌이 없어요. 저장한 기록은 "임시 기록"에 모아 두고, 시즌이 생기면 옮길 수 있어요.'}
        </p>
      )}
      <div className="season-actions">
        {active?.kind === 'official' && !active.unknown && (
          <span className="caption season-period">
            <span className="num">{seasonPeriod(active.startsOn, active.endsOn)}</span>
            {active.current ? ' · 진행 중' : active.archived ? ' · 보관됨' : ''}
          </span>
        )}
        {active?.unknown && <span className="caption season-period">시즌 목록을 새로고침하면 이름이 보여요</span>}
        {active?.kind === 'legacy' && (
          <>
            <button
              type="button"
              className="btn btn-secondary btn-sm btn-collapse"
              aria-label="공식 시즌으로 옮기기"
              onClick={() => setMoving(true)}
              disabled={!official?.seasons.some((s) => !s.archived)}
              title={official?.seasons.some((s) => !s.archived) ? undefined : '옮길 공식 시즌이 아직 없어요. 시즌이 생기면 옮길 수 있어요.'}
            >
              <ArrowRightLeft size={14} aria-hidden />
              <span className="label-long">공식 시즌으로 옮기기</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm danger-text"
              aria-label={`${active.name} 삭제`}
              title="이 이전 기록 삭제"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 size={16} aria-hidden />
            </button>
          </>
        )}
        {active && active.count > 0 && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openRecap(active.id)} title={active.current ? '이 시즌의 지금까지 결산' : '이 시즌의 결산'}>
            <Trophy size={14} aria-hidden />
            결산
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-icon btn-sm"
          aria-label="시즌 목록 새로고침"
          title={officialError ?? '시즌 목록 새로고침'}
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          {refreshing ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
        </button>
      </div>
      {active?.kind === 'legacy' && (
        <>
          <MoveDialog open={moving} from={active} onClose={() => setMoving(false)} />
          <ConfirmDialog
            open={confirmDelete}
            title="이전 기록 삭제"
            danger
            confirmLabel="삭제"
            message={
              <p>
                <strong>{active.name}</strong>의 기록 <strong className="num">{active.count}</strong>건을 삭제할까요? 되돌릴 수 없어요.
                <br />
                기록을 남기려면 삭제 대신 공식 시즌으로 옮겨 주세요.
              </p>
            }
            onConfirm={() => void remove(active.id)}
            onClose={() => setConfirmDelete(false)}
          />
        </>
      )}
    </div>
  )
}

/** 공식 시즌 바로 고르기 (휴대폰 공유 통계의 빈 화면): 고르면 앱의 지금 시즌이 바뀐다 */
export function OfficialSeasonPicker() {
  const { seasons, settings, setActiveSeasonId } = useApp()
  const list = seasons.filter((s) => s.kind === 'official' && !s.unknown)
  if (!list.length) return null
  return (
    <ul className="card season-choices" aria-label="공식 시즌">
      {list.map((s) => (
        <li key={s.id}>
          <button type="button" className="season-choice" onClick={() => setActiveSeasonId(s.id)}>
            <span className="season-choice-name">
              {s.current && <span className="season-live" aria-hidden />}
              {tabLabel(s, settings.server)}
              {s.current && <span className="badge badge-win">진행 중</span>}
              {s.archived && <span className="badge">보관됨</span>}
            </span>
            <span className="caption">
              {seasonPeriod(s.startsOn, s.endsOn)} · 내 기록 <span className="num">{s.count}</span>판
            </span>
            <ChevronRight size={18} aria-hidden className="season-choice-check" />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** 휴대폰 위쪽 막대의 시즌 알약 글자 (서버가 다르면 앞에 서버) */
export const seasonPillLabel = tabLabel

/**
 * 휴대폰: 시즌 알약을 누르면 나오는 시트. 공식 시즌 / 이전 기록으로 나눠 고르고(고르면 닫힌다), 이전 기록은 옮기기·지우기,
 * 맨 아래 시즌 목록 새로고침 (PC 시즌 줄과 같은 동작)
 */
export function SeasonSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { seasons, official, officialError, activeSeasonId, setActiveSeasonId, settings } = useApp()
  const { refresh, refreshing, remove } = useSeasonActions()
  const [moving, setMoving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const active = seasons.find((s) => s.id === activeSeasonId) ?? null
  const groups = [
    { title: '공식 시즌', list: seasons.filter((s) => s.kind !== 'legacy') },
    { title: '이전 기록', list: seasons.filter((s) => s.kind === 'legacy') },
  ].filter((g) => g.list.length)
  return (
    <>
      <Dialog open={open} title="시즌" onClose={onClose}>
        <div className="season-sheet">
          <p className="caption">기록을 저장하고 통계를 볼 시즌이에요.</p>
          {groups.map((g) => (
            <section key={g.title} className="season-sheet-group" aria-label={g.title}>
              <h3 className="season-sheet-label">{g.title}</h3>
              <ul className="season-choices">
                {g.list.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      className={`season-choice ${s.id === activeSeasonId ? 'active' : ''}`}
                      aria-pressed={s.id === activeSeasonId}
                      onClick={() => {
                        setActiveSeasonId(s.id)
                        onClose()
                      }}
                    >
                      <span className="season-choice-name">
                        {s.current && <span className="season-live" aria-hidden />}
                        {tabLabel(s, settings.server)}
                        {s.current && <span className="badge badge-win">진행 중</span>}
                        {s.archived && <span className="badge">보관됨</span>}
                      </span>
                      <span className="caption">
                        {s.kind === 'legacy' ? '예전에 직접 만든 기록' : s.unknown ? '시즌 목록을 새로고침하면 이름이 보여요' : seasonPeriod(s.startsOn, s.endsOn)}
                        {' · '}
                        <span className="num">{s.count}</span>판
                      </span>
                      {s.id === activeSeasonId && <Check size={18} aria-hidden className="season-choice-check" />}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {!seasons.length && (
            <p className="caption" role="status">
              {!official ? '공식 시즌 목록을 아직 받지 못했어요. 인터넷에 연결한 뒤 새로고침해 주세요.' : '아직 등록된 시즌이 없어요. 저장한 기록은 "임시 기록"에 모아 둬요.'}
            </p>
          )}
          <div className="season-sheet-actions">
            {active && active.count > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  onClose()
                  openRecap(active.id)
                }}
              >
                <Trophy size={16} aria-hidden />
                {active.name} 결산{active.current ? ' (지금까지)' : ''}
              </button>
            )}
            {active?.kind === 'legacy' && (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => setMoving(true)} disabled={!official?.seasons.some((s) => !s.archived)}>
                  <ArrowRightLeft size={16} aria-hidden />
                  {active.name} {active.count}판을 공식 시즌으로 옮기기
                </button>
                <button type="button" className="btn btn-ghost danger-text" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={16} aria-hidden />
                  {active.name} 삭제
                </button>
              </>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => void refresh()} disabled={refreshing}>
              {refreshing ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
              시즌 목록 새로고침
            </button>
            {officialError && <p className="caption">{officialError}</p>}
          </div>
        </div>
      </Dialog>
      {active?.kind === 'legacy' && (
        <>
          <MoveDialog open={moving} from={active} onClose={() => setMoving(false)} />
          <ConfirmDialog
            open={confirmDelete}
            title="이전 기록 삭제"
            danger
            confirmLabel="삭제"
            message={
              <p>
                <strong>{active.name}</strong>의 기록 <strong className="num">{active.count}</strong>건을 삭제할까요? 되돌릴 수 없어요.
                <br />
                기록을 남기려면 삭제 대신 공식 시즌으로 옮겨 주세요.
              </p>
            }
            onConfirm={() => void remove(active.id)}
            onClose={() => setConfirmDelete(false)}
          />
        </>
      )}
    </>
  )
}

/** 이전 기록의 전투를 모두 공식 시즌 하나로 옮긴다. 기본 선택은 기록을 저장한 날짜가 가장 많이 겹치는 시즌 */
function MoveDialog({ open, from, onClose }: { open: boolean; from: SeasonView; onClose: () => void }) {
  const { official, battles, settings, refreshData, setActiveSeasonId, notify } = useApp()
  const targets = useMemo(() => {
    const list = (official?.seasons ?? []).filter((s) => !s.archived)
    // 설정한 서버의 시즌을 먼저, 최신순
    const start = (d: string | null) => d ?? '9999-99-99'
    return [...list].sort((a, b) => (a.region === b.region ? start(b.startsOn).localeCompare(start(a.startsOn)) : a.region === settings.server ? -1 : 1))
  }, [official, settings.server])
  const guess = useMemo(() => {
    const days = battles.filter((b) => b.seasonId === from.id).map((b) => gameDate(Date.parse(battleTime(b))))
    let best: { id: string; n: number } | null = null
    for (const s of targets) {
      // 기간 미정 시즌은 날짜로 짐작하지 않는다
      if (s.region !== settings.server || (!s.startsOn && !s.endsOn)) continue
      const n = days.filter((d) => seasonCovers(s, d)).length
      if (n && (!best || n > best.n)) best = { id: s.id, n }
    }
    return best?.id ?? targets[0]?.id ?? ''
  }, [battles, from.id, targets, settings.server])
  const [picked, setPicked] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const target = picked ?? guess

  const close = () => {
    setPicked(null)
    onClose()
  }
  const move = async () => {
    const to = targets.find((s) => s.id === target)
    if (!to) return
    setBusy(true)
    try {
      const n = await window.api.moveSeasonBattles(from.id, to.id)
      await refreshData()
      setActiveSeasonId(to.id)
      notify(`${n}건을 ${to.name}(으)로 옮겼어요.`, 'success')
      close()
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="공식 시즌으로 옮기기"
      onClose={close}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={close} disabled={busy}>
            취소
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void move()} disabled={busy || !target}>
            {busy ? <Spinner /> : <ArrowRightLeft size={16} aria-hidden />}
            옮기기
          </button>
        </>
      }
    >
      <div className="dialog-stack">
        <p>
          <strong>{from.name}</strong>의 기록 <strong className="num">{from.count}</strong>건을 모두 이 시즌으로 옮겨요.
        </p>
        <div className="field">
          <label htmlFor="move-target">옮길 시즌</label>
          <select id="move-target" className="select" value={target} onChange={(e) => setPicked(e.target.value)} disabled={busy}>
            {targets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.region !== settings.server ? `${regionLabel[s.region]} · ` : ''}
                {s.name} ({seasonPeriod(s.startsOn, s.endsOn)})
              </option>
            ))}
          </select>
        </div>
        <p className="caption">일부만 다른 시즌으로 옮기려면, 옮긴 뒤 대전 분석의 전투 기록에서 하나씩 시즌을 바꿀 수 있어요.</p>
      </div>
    </Dialog>
  )
}
