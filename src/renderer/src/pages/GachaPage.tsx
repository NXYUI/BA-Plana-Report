// 학생 뽑기 (사용자가 고른 시안: mockups/학생 뽑기 (10-29)/A 슬롯 창).
// 가운데 창은 기본으로 물음표이고, 창 구석의 눈 단추를 누르면 학생 상반신이 한 프레임에 한 명씩 무작위로 바뀌는 게 보인다(GIF처럼).
// 창·버튼·Space로 멈추면 오른쪽에 성급·이름·학교·동아리·모집 대사.
// 누가 나올지는 멈추는 순간 무작위로 정한다: 창에 그려진 학생을 보고 골라 멈출 수 없게.
// 결과는 다시 뽑기, 공유 그림(PNG)으로 저장, 당번으로 세우기. 그림은 들어올 때 받아(처음 한 번 약 33MB) 창 크기로 잘라 둔다 (lib/slot.ts).
// 움직임을 줄이도록 설정했으면 눈 단추를 막고 물음표만 둔다 (한 프레임마다 바뀌는 그림은 깜빡임이 크다).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookUser, Eye, ImageDown, RefreshCw, Sparkles, UserCheck } from 'lucide-react'
import { useApp } from '../lib/store'
import { updateDuty, useDuty, useStudentBond } from '../lib/duty'
import { drawPortrait, loadPortrait, shareCard, slotFrame } from '../lib/slot'
import { downloadBytes, fileStamp } from '../lib/format'
import { pickLine } from '../../../shared/bond'
import type { RosterStudent } from '../../../shared/types'
import { currentDataVersion } from '../../../preload/api'
import { EmptyState, Segmented, isDialogOpen } from '../components/ui'
import { FavoriteButton } from '../components/Favorite'

/** 돌릴 그림 (창 크기의 절반 해상도로 잘라 둔 것, Id별). 화면을 떠나도 남겨 두어 다시 오면 바로 돈다 */
const frames = new Map<number, ImageBitmap>()
/** 받지 못한 그림 ("다시 받기"를 누르기 전까지 다시 묻지 않는다) */
const failed = new Set<number>()
/** 만드는 중인 그림 (화면을 빠르게 나갔다 들어와도 같은 그림을 두 번 만들지 않게) */
const making = new Map<number, Promise<void>>()
/** 위 캐시의 데이터 판: 백업을 복원하면 받아 둔 원본 그림이 지워지므로 모두 버리고 다시 받는다 */
let cacheVersion = -1

function resetIfRestored() {
  const v = currentDataVersion()
  if (v === cacheVersion) return
  cacheVersion = v
  for (const f of frames.values()) f.close()
  frames.clear()
  failed.clear()
  making.clear()
}

/** 그림 하나를 받아 창 크기로 잘라 둔다 (실패하면 failed) */
function makeFrame(id: number, version: number): Promise<void> {
  let job = making.get(id)
  if (!job) {
    job = (async () => {
      let full: ImageBitmap | null = null
      try {
        full = await loadPortrait(id)
        const frame = await slotFrame(full, id)
        // 그사이 복원했으면 버린다
        if (version !== cacheVersion) return frame.close()
        frames.get(id)?.close()
        frames.set(id, frame)
      } catch {
        if (version === cacheVersion) failed.add(id)
      } finally {
        full?.close()
        making.delete(id)
      }
    })()
    making.set(id, job)
  }
  return job
}

type Scope = 'all' | 'owned'

/** 지나가는 학생을 보여 줄지 (기본은 물음표). 화면을 떠났다 와도 앱을 다시 열 때까지 기억한다 */
let peekMemo = false

const REDUCE = '(prefers-reduced-motion: reduce)'

export function GachaPage() {
  const { roster, settings, notify } = useApp()
  const { duty } = useDuty()
  const [scope, setScope] = useState<Scope>('all')
  const [ready, setReady] = useState(frames.size)
  const [phase, setPhase] = useState<'spin' | 'result'>('spin')
  const [cur, setCur] = useState<RosterStudent | null>(null)
  const [saving, setSaving] = useState(false)
  /** "다시 받기"를 누를 때마다 오른다 */
  const [retry, setRetry] = useState(0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // 움직임 줄이기 (화면을 연 뒤에 바꿔도 따른다)
  const [still, setStill] = useState(() => window.matchMedia(REDUCE).matches)
  useEffect(() => {
    const m = window.matchMedia(REDUCE)
    const on = () => setStill(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  const [peek, setPeek] = useState(peekMemo)
  const show = peek && !still
  resetIfRestored()

  const released = useMemo(() => roster.students.filter((s) => s.released[settings.server]), [roster.students, settings.server])
  const ownedList = useMemo(() => {
    const owned = new Set(settings.owned ?? [])
    return released.filter((s) => owned.has(s.key))
  }, [released, settings.owned])
  const pool = scope === 'owned' && ownedList.length ? ownedList : released
  // 그림이 준비된 학생만 돈다 (받는 동안 늘어난다)
  const readyPool = useMemo(() => pool.filter((s) => frames.has(s.ids[0])), [pool, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  const readyRef = useRef(readyPool)
  readyRef.current = readyPool

  // 그림 받기: 열두 명씩 받아 창 크기로 잘라 둔다
  const version = currentDataVersion()
  useEffect(() => {
    let alive = true
    const todo = released.map((s) => s.ids[0]).filter((id) => !frames.has(id) && !failed.has(id))
    setReady(frames.size)
    void (async () => {
      for (let i = 0; i < todo.length && alive; i += 12) {
        const chunk = todo.slice(i, i + 12)
        const ok = await window.api.ensurePortraits(chunk).catch(() => [] as number[])
        await Promise.all(ok.map((id) => makeFrame(id, version)))
        if (version === cacheVersion) for (const id of chunk) if (!ok.includes(id)) failed.add(id)
        if (alive) setReady(frames.size)
      }
      if (alive) setReady(frames.size)
    })()
    return () => {
      alive = false
    }
  }, [released, version, retry])

  // 창의 실제 크기 (화면 배율까지) 에 맞춰 캔버스 크기
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const measure = () => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.round(c.clientWidth * dpr)
      const h = Math.round(c.clientHeight * dpr)
      if (c.width !== w || c.height !== h) {
        c.width = w
        c.height = h
      }
      setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(c)
    return () => ro.disconnect()
    // 명부가 빈 채로 들어왔다가 동기화되면 그때 캔버스가 생긴다
  }, [roster.students.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  // 돌리기: 눈 단추를 켰으면 한 프레임에 한 명씩 무작위로 (같은 학생이 두 프레임 이어지지 않게). 아니면 창을 비우고 물음표만
  useEffect(() => {
    if (phase !== 'spin') return
    const c = canvasRef.current
    if (!show) {
      c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
      return
    }
    let raf = 0
    let last = -1
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const list = readyRef.current
      const c = canvasRef.current
      const g = c?.getContext('2d')
      if (!list.length || !c || !g) return
      let i = Math.floor(Math.random() * list.length)
      if (list.length > 1 && i === last) i = (i + 1) % list.length
      last = i
      const frame = frames.get(list[i].ids[0])
      if (!frame) return
      g.clearRect(0, 0, c.width, c.height)
      g.drawImage(frame, 0, 0, c.width, c.height)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [phase, show])

  // 멈추면 원본 해상도로 다시 그린다 (창 크기가 바뀌어도)
  useEffect(() => {
    if (phase !== 'result' || !cur || !box) return
    let alive = true
    const id = cur.ids[0]
    void loadPortrait(id)
      .then((img) => {
        const c = canvasRef.current
        const g = c?.getContext('2d')
        if (alive && c && g) {
          g.clearRect(0, 0, c.width, c.height)
          g.imageSmoothingQuality = 'high'
          drawPortrait(g, img, id, c.width, c.height)
        }
        img.close()
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [phase, cur, box])

  const toggle = () => {
    if (phase === 'spin') {
      const list = readyRef.current
      if (!list.length) return
      // 멈추는 순간 무작위로 한 명 (창에 그려져 있던 학생과는 상관없다)
      const s = list[Math.floor(Math.random() * list.length)]
      // 원본 그림을 받을 때까지 그 학생의 작은 그림을 먼저 (앞 프레임의 학생이 남아 보이지 않게)
      const c = canvasRef.current
      const g = c?.getContext('2d')
      const frame = frames.get(s.ids[0])
      if (c && g && frame) {
        g.clearRect(0, 0, c.width, c.height)
        g.drawImage(frame, 0, 0, c.width, c.height)
      }
      setCur(s)
      setPhase('result')
    } else setPhase('spin')
  }
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  // Space로 멈추기·다시 (단추·입력 칸에 포커스가 있으면 그쪽이 받는다)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isDialogOpen()) return
      const t = e.target as HTMLElement | null
      if (t && t.closest('button, input, textarea, select, [contenteditable="true"], [role="radio"]')) return
      e.preventDefault()
      toggleRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const picked = phase === 'result' ? cur : null
  const bond = useStudentBond(picked?.ids ?? null)
  const join = useMemo(() => pickLine(bond, ['join'])?.parts.join(' ') ?? null, [bond])
  const p = bond?.profile ?? null
  const isDuty = !!picked && duty?.mode === 'fixed' && duty.key === picked.key

  const save = async () => {
    if (!picked) return
    setSaving(true)
    try {
      const font = getComputedStyle(document.body).fontFamily
      await document.fonts.load(`700 72px ${font}`).catch(() => undefined)
      const png = await shareCard({ id: picked.ids[0], name: picked.name, star: p?.star ?? null, school: p?.schoolName ?? null, club: p?.club ?? null, line: join }, font)
      downloadBytes(png, `BA-Plana-Report-학생뽑기-${picked.name.replace(/[\\/:*?"<>|]/g, '_')}-${fileStamp()}.png`, 'image/png')
    } catch (e) {
      notify(`그림을 만들지 못했어요: ${(e as Error).message}`, 'error')
    } finally {
      setSaving(false)
    }
  }
  const makeDuty = () => {
    if (!picked) return
    updateDuty({ mode: 'fixed', key: picked.key })
      .then(() => notify(`당번을 바꿨어요: ${picked.name}`, 'success'))
      .catch((e: unknown) => notify((e as Error).message, 'error'))
  }

  if (!roster.students.length)
    return (
      <div className="page">
        <h1 className="visually-hidden">학생 뽑기</h1>
        <EmptyState icon={<BookUser size={40} />} title="학생 명부가 비어 있어요">
          학생 명부 화면에서 명부를 동기화하면 뽑을 수 있어요.
        </EmptyState>
      </div>
    )

  const total = released.length
  const loading = ready < total && frames.size + failed.size < total
  // 하나도 받지 못하고 끝남 (인터넷이 끊김 등)
  const allFailed = !readyPool.length && !loading && total > 0
  return (
    <div className="page gacha">
      <div className="gacha-head">
        <h1>학생 뽑기</h1>
        <p className="muted">누가 나올지는 멈춰 봐야 알아요. 눈 단추를 누르면 한 프레임에 한 명씩 지나가는 학생이 보여요.</p>
        <span className="spacer" />
        <Segmented<Scope>
          label="뽑을 범위"
          value={scope}
          onChange={setScope}
          options={[
            { value: 'all', label: '모든 학생', count: released.length },
            { value: 'owned', label: '보유 학생', count: ownedList.length },
          ]}
        />
      </div>
      {scope === 'owned' && !ownedList.length && <p className="caption">학생 명부에서 보유 학생을 정하기 전에는 모든 학생 중에서 뽑아요.</p>}
      {/* is- 를 붙인다: 그냥 spin이면 앱 공용 .spin(빙글 도는 로딩 표시)이 창 전체를 돌린다 */}
      <div className={`gacha-stage is-${phase}`}>
        <div className="gacha-win-wrap">
          <button type="button" className="gacha-win" onClick={toggle} aria-label={phase === 'spin' ? '멈추기' : '다시 뽑기'}>
            <canvas ref={canvasRef} aria-hidden />
            {!readyPool.length ? (
              <span className="gacha-win-wait">{allFailed ? '그림을 받지 못했어요' : '그림을 받는 중이에요…'}</span>
            ) : (
              phase === 'spin' &&
              !show && (
                <span className="gacha-mystery" aria-hidden>
                  <span className="gacha-q">?</span>
                  <span className="gacha-q-text">멈추면 한 명이 나와요</span>
                </span>
              )
            )}
            {phase === 'result' && cur && readyPool.length > 0 && (
              <span className="gacha-win-name" aria-hidden>
                {cur.name}
              </span>
            )}
          </button>
          {/* 창(단추) 안에 단추를 넣을 수 없어 창 위에 겹쳐 둔다 */}
          {phase === 'spin' && readyPool.length > 0 && (
            <button
              type="button"
              className="gacha-peek"
              aria-label="지나가는 학생 보기"
              aria-pressed={show}
              disabled={still}
              title={still ? '기기에서 움직임 줄이기를 켜 두어 보여 주지 않아요' : show ? '물음표로 가리기' : '지나가는 학생 보기'}
              onClick={() => {
                peekMemo = !peek
                setPeek(!peek)
              }}
            >
              <Eye size={20} aria-hidden />
            </button>
          )}
        </div>
        <div className="gacha-side">
          {phase === 'spin' ? (
            <div className="gacha-ctrl">
              <p className="gacha-hint">
                창을 누르거나 <kbd>Space</kbd>로 멈춰요.
                <br />
                다시 누르면 처음부터 다시 돌아요.
              </p>
              {still && <p className="caption">기기에서 움직임 줄이기를 켜 두어 지나가는 학생은 보여 주지 않아요. 멈추면 똑같이 무작위로 한 명이 나와요.</p>}
              <div>
                <button type="button" className="btn btn-primary gacha-stop" onClick={toggle} disabled={!readyPool.length}>
                  <Sparkles size={18} aria-hidden />
                  멈추기
                  <kbd>Space</kbd>
                </button>
              </div>
              {failed.size > 0 && !loading && (
                <p className={allFailed ? 'notice warn' : 'caption'}>
                  {allFailed ? '학생 그림을 받지 못했어요. 인터넷 연결을 확인한 뒤 다시 받아 주세요.' : `그림 ${failed.size}장을 받지 못해 그 학생은 빼고 돌아요.`}{' '}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      failed.clear()
                      setRetry((n) => n + 1)
                    }}
                  >
                    <RefreshCw size={14} aria-hidden />
                    다시 받기
                  </button>
                </p>
              )}
              {loading && (
                <p className="caption gacha-progress">
                  그림 준비 중 <span className="num">{ready}</span>/<span className="num">{total}</span> · 준비된 학생 중에서 돌아요. 처음 한 번만 받아요(약 {Math.max(1, Math.round(total * 0.12))}MB).
                </p>
              )}
            </div>
          ) : (
            picked && (
              <div className="gacha-res">
                {p?.star ? (
                  <p className="gacha-star" aria-label={`처음 성급 ${p.star}성`}>
                    {'★'.repeat(p.star)}
                  </p>
                ) : null}
                <h2 className="gacha-name">{picked.name}</h2>
                {(p?.schoolName || p?.club) && (
                  <div className="duty-poster-tags">
                    {p?.schoolName && <span>{p.schoolName}</span>}
                    {p?.club && <span>{p.club}</span>}
                  </div>
                )}
                {join ? (
                  <p className="gacha-join">
                    <span className="duty-say-name">{picked.name}</span>
                    {join}
                  </p>
                ) : bond === undefined ? (
                  <p className="caption">대사를 받는 중이에요…</p>
                ) : null}
                <div className="gacha-acts">
                  <button type="button" className="btn btn-secondary" onClick={() => setPhase('spin')}>
                    <RefreshCw size={16} aria-hidden />
                    다시 뽑기
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => void save()} disabled={saving || bond === undefined}>
                    <ImageDown size={16} aria-hidden />
                    이미지로 저장
                  </button>
                  <FavoriteButton student={picked} />
                  <button type="button" className="btn btn-secondary" onClick={makeDuty} disabled={isDuty}>
                    <UserCheck size={16} aria-hidden />
                    {isDuty ? '지금 당번이에요' : '당번으로 세우기'}
                  </button>
                </div>
              </div>
            )
          )}
          <p className="visually-hidden" aria-live="polite">
            {picked ? `뽑은 학생: ${picked.name}.${join ? ` ${join}` : ''}` : ''}
          </p>
        </div>
      </div>
      <p className="caption">학생 그림·대사: SchaleDB · Blue Archive © NEXON Games</p>
    </div>
  )
}
