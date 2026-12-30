// 당번 (사용자가 고른 시안: mockups/당번 (10-29)/고른 시안 - 사이드바 A, 고른 시안 - 전체 화면 B).
// - 사이드바: 메뉴와 바닥글 사이 빈 곳에 상반신이 서 있고 아래쪽은 바닥글 뒤로 흐려진다. 머리 위 말풍선, 당번을 누르면 다음 대사.
//   빈 곳이 모자라면(낮은 창) 그리지 않는다 (포커스도 받지 않는다).
// - 크게 보기: 화면 전체 프로필 포스터 (왼쪽 학생 정보·함께한 전술대항전, 오른쪽 상반신 + 큰 말풍선).
// 대사는 글자만 (음성 없음). 학생 데이터·일러스트는 공개 자료(미러 → SchaleDB)만 받는다.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Gift, Heart, Maximize2, Shuffle, X } from 'lucide-react'
import { switchDuty, usePortrait, useStudentBond, useDuty } from '../lib/duty'
import { PortraitCrop } from './PortraitCrop'
import { Dialog, EmptyState, Spinner } from './ui'
import { FavoriteButton } from './Favorite'
import { greetingKinds, pickLine, type StudentBond } from '../../../shared/bond'
import { shuffleDuty } from '../../../shared/duty'
import { bondRankInfo } from '../../../shared/bondRank'
import { useBondTallies } from './BondProfile'
import type { RosterStudent } from '../../../shared/types'
import { usePhone } from '../lib/phone'
import { creditBond } from '../lib/bond'
import { openGift, useGifts } from '../lib/gift'

/** 사이드바 빈 곳이 이보다 낮으면 당번을 그리지 않는다 (말풍선 + 얼굴이 들어갈 높이) */
const MIN_ROOM = 190
/** 말풍선 아래로 남겨 둘 높이 (얼굴이 가려지지 않게): 이를 넘는 긴 대사는 말풍선 안에서 스크롤 */
const FACE_ROOM = 150

/** 당번이 사라질 때(창을 낮춤, 크게 보기를 닫았는데 크게 버튼이 없음) 포커스를 보낼 곳: 지금 화면의 메뉴 */
const focusMenu = () => (document.querySelector('.sidebar .nav-item.active') as HTMLElement | null)?.focus()

/**
 * 지금 보여 줄 대사. 처음엔 들어올 때 대사(생일·기념일 먼저), 누르면 이어지는 대사 → 다른 로비 대사.
 * 눌러서 대사를 들으면 말 걸기 +1 (학생마다 하루 한 번, lib/bond.ts)
 */
export function useDutyLine(bond: StudentBond | null | undefined, key: string | null, date: string, first: 'greeting' | 'idle') {
  const [line, setLine] = useState<{ parts: string[]; i: number } | null>(null)
  useEffect(() => {
    const p = bond ? pickLine(bond, first === 'greeting' ? greetingKinds(bond.profile, new Date()) : ['idle', 'enter']) : null
    setLine(p ? { parts: p.parts, i: 0 } : null)
  }, [bond, key, date, first])
  const talk = () => {
    if (key) creditBond('talk', key, date)
  }
  const next = () => {
    talk()
    setLine((cur) => {
      if (cur && cur.i < cur.parts.length - 1) return { ...cur, i: cur.i + 1 }
      const p = pickLine(bond, ['idle', 'enter'], { avoid: cur?.parts.join('\n') })
      return p ? { parts: p.parts, i: 0 } : cur
    })
  }
  return { text: line ? line.parts[line.i] : null, more: !!line && line.i < line.parts.length - 1, next, talk }
}

const studentName = (s: RosterStudent) => s.name

/** 사이드바의 당번 (App.tsx: 메뉴와 바닥글 사이) */
export function DutyCorner() {
  const { student, date, duty, candidates } = useDuty()
  const id = student?.ids[0] ?? null
  const bond = useStudentBond(student?.ids ?? null)
  const portrait = usePortrait(id)
  const line = useDutyLine(bond, student?.key ?? null, date, 'greeting')
  const [open, setOpen] = useState(false)
  const gifts = useGifts()
  const ref = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<{ h: number; overhang: number } | null>(null)

  // 빈 높이와, 바닥글 아래 끝까지의 거리 (그림이 바닥글 뒤로 내려가는 만큼)
  useLayoutEffect(() => {
    const el = ref.current
    const footer = el?.nextElementSibling as HTMLElement | null
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      const overhang = footer ? Math.max(0, footer.getBoundingClientRect().bottom - r.bottom) : 0
      setRoom((cur) => (cur && cur.h === Math.round(r.height) && cur.overhang === Math.round(overhang) ? cur : { h: Math.round(r.height), overhang: Math.round(overhang) }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (footer) ro.observe(footer)
    return () => ro.disconnect()
  }, [])

  const show = !!student && id !== null && portrait === true && !!room && room.h >= MIN_ROOM
  const club = bond?.profile.club ?? null
  // 당번 안에 포커스가 있었는데 사라지면 메뉴로 옮긴다 (포커스가 문서 처음으로 가지 않게)
  const focusedInside = useRef(false)
  useLayoutEffect(() => {
    if (!show && focusedInside.current) {
      focusedInside.current = false
      focusMenu()
    }
  }, [show])
  return (
    <div
      ref={ref}
      className={`duty-corner ${show ? 'on' : ''}`}
      style={{ ['--duty-overhang' as string]: `${room?.overhang ?? 0}px` }}
      onFocus={() => {
        focusedInside.current = true
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusedInside.current = false
      }}
    >
      {show && (
        <>
          {line.text && (
            <p className="duty-say" aria-live="polite">
              <span className="duty-say-name">
                {studentName(student)}
                {club && <small>{club}</small>}
              </span>
              <span className="duty-say-text" style={{ maxHeight: Math.max(40, (room?.h ?? 0) - FACE_ROOM) }}>
                {line.text}
              </span>
            </p>
          )}
          {/* 말풍선 아래부터 바닥글 아래 끝까지: 얼굴은 위에서 일정한 자리 */}
          <div className="duty-stage">
            <button type="button" className="duty-figure" onClick={line.next} aria-label={`당번 ${studentName(student)}: 다음 대사`}>
              <PortraitCrop id={id} face={84} fx={0.5} fy={74} />
            </button>
            <button type="button" className="duty-max" onClick={() => setOpen(true)} title="당번 크게 보기">
              <Maximize2 size={13} aria-hidden />
              크게
            </button>
            {/* 선물 상자 (시안 mockups/인연 올리기 (10-29)/선물 C): 아무 학생에게 */}
            <button type="button" className="duty-gift" onClick={() => openGift()} aria-label={`선물하기, 남은 선물 ${gifts.available}개`}>
              <Gift size={13} aria-hidden />
              선물 <span className="num">{gifts.available}</span>
            </button>
          </div>
        </>
      )}
      {student && id !== null && (
        <DutyPoster
          open={open}
          onClose={() => {
            setOpen(false)
            // 크게 버튼이 그사이 사라졌으면(창을 낮춤) 대화상자가 포커스를 돌려줄 곳이 없다
            requestAnimationFrame(() => {
              if (!document.activeElement || document.activeElement === document.body) focusMenu()
            })
          }}
          student={student}
          id={id}
          bond={bond}
          date={date}
          canShuffle={duty?.mode === 'random' && candidates.length > 1}
          onShuffle={() => {
            const s = shuffleDuty(candidates, student.key)
            if (s) switchDuty(s.key, date)
          }}
        />
      )}
    </div>
  )
}

/** 크게 보기: 화면 전체 프로필 포스터 */
export function DutyPoster({
  open,
  onClose,
  student,
  id,
  bond,
  date,
  canShuffle,
  onShuffle,
}: {
  open: boolean
  onClose: () => void
  student: RosterStudent
  id: number
  bond: StudentBond | null | undefined
  date: string
  canShuffle: boolean
  onShuffle: () => void
}) {
  const portrait = usePortrait(open ? id : null)
  const line = useDutyLine(open ? bond : null, student.key, date, 'idle')
  // 함께한 판·승과 인연 랭크 (모든 시즌, 내 편: src/shared/bondRank.ts)
  const tallies = useBondTallies()
  const stats = open ? tallies.get(student.key) : undefined
  const rank = bondRankInfo(stats?.points ?? 0)
  const p = bond?.profile ?? null
  const fullName = [p?.familyName && p.personalName ? `${p.familyName} ${p.personalName}` : null, p?.schoolYear].filter(Boolean).join(' · ')
  const rate = stats && stats.games ? Math.round((stats.wins / stats.games) * 100) : null
  const phone = usePhone()
  const art = (
    <div className="duty-poster-art" aria-hidden>
      {/* 휴대폰은 위쪽 칸에 상반신, PC는 오른쪽 가득 */}
      {portrait && (phone ? <PortraitCrop id={id} face={0.21} fx={0.5} fy={0.25} /> : <PortraitCrop id={id} face={0.235} fx={0.56} fy={0.3} />)}
    </div>
  )
  const info = (
    <section className="duty-poster-info">
      <span className="duty-chip">당번</span>
      <div>
        <p className="duty-poster-name">{studentName(student)}</p>
        {fullName && <p className="duty-poster-full">{fullName}</p>}
      </div>
      {(p?.schoolName || p?.club) && (
        <div className="duty-poster-tags">
          {p?.schoolName && <span>{p.schoolName}</span>}
          {p?.club && <span>{p.club}</span>}
        </div>
      )}
      {(p?.birthday || p?.hobby) && (
        <dl className="duty-poster-dl">
          {p?.birthday && (
            <>
              <dt>생일</dt>
              <dd>{p.birthday}</dd>
            </>
          )}
          {p?.hobby && (
            <>
              <dt>취미</dt>
              <dd>{p.hobby}</dd>
            </>
          )}
        </dl>
      )}
      {p?.intro && <p className="duty-poster-intro">{p.intro}</p>}
      {bond === undefined && <p className="caption">학생 정보를 받는 중이에요…</p>}
      <div>
        <h3 className="duty-poster-sub">선생님과 함께한 전술대항전</h3>
        <div className="duty-poster-stats">
          <div className="duty-stat">
            <b className="key-num">{stats?.games ?? 0}</b>
            <span>출전</span>
          </div>
          <div className="duty-stat">
            <b className="key-num">{rate === null ? '–' : `${rate}%`}</b>
            <span>승률{stats?.games ? ` (${stats.wins}승 ${stats.games - stats.wins}패)` : ''}</span>
          </div>
          <div className="duty-stat">
            <b className="key-num bond-rank">
              <Heart size={20} aria-hidden fill="currentColor" />
              {rank.rank}
            </b>
            <span>인연 랭크</span>
          </div>
        </div>
      </div>
    </section>
  )
  const say = line.text && (
    <button type="button" className="duty-poster-say" onClick={line.next}>
      <span className="duty-say-name">
        {studentName(student)}
        {p?.club && <small>{p.club}</small>}
      </span>
      <span className="duty-poster-say-text" aria-live="polite">
        {line.text}
      </span>
      <span className="duty-poster-next">
        {line.more ? '누르면 이어서' : '누르면 다음 대사'}
        <ChevronDown size={14} aria-hidden />
      </span>
    </button>
  )
  const actions = (
    <div className="duty-poster-actions">
      <FavoriteButton student={student} size={phone ? 'md' : 'sm'} />
      {canShuffle && (
        <button type="button" className={`btn btn-secondary ${phone ? '' : 'btn-sm'}`} onClick={onShuffle}>
          <Shuffle size={16} aria-hidden />
          당번 바꾸기
        </button>
      )}
      <button type="button" className={`btn btn-secondary ${phone ? '' : 'btn-sm'}`} onClick={onClose}>
        <X size={16} aria-hidden />
        닫기
      </button>
    </div>
  )
  return (
    <Dialog open={open} title={`당번 ${studentName(student)}`} onClose={onClose} hideTitle full>
      {phone ? (
        // 휴대폰 (사용자가 고른 시안: mockups/휴대폰 당번 (10-29)/크게 보기 가): 위쪽 상반신에 큰 말풍선이 걸치고, 아래로 밀면 정보. 단추는 아래 고정
        <div className="duty-poster phone">
          <div className="duty-pposter-scroll">
            {art}
            {say}
            {info}
          </div>
          <button type="button" className="duty-pposter-x" aria-label="닫기" onClick={onClose}>
            <X size={20} aria-hidden />
          </button>
          {actions}
        </div>
      ) : (
        <div className="duty-poster">
          {art}
          {info}
          {say}
          {actions}
        </div>
      )}
    </Dialog>
  )
}

/** 지금 당번의 크게 보기 (휴대폰 당번 components/DutyPhone.tsx가 연다) */
export function CurrentDutyPoster({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { student, date, duty, candidates } = useDuty()
  const id = student?.ids[0] ?? null
  const bond = useStudentBond(student?.ids ?? null)
  if (!student || id === null) return null
  return (
    <DutyPoster
      open={open}
      onClose={onClose}
      student={student}
      id={id}
      bond={bond}
      date={date}
      canShuffle={duty?.mode === 'random' && candidates.length > 1}
      onShuffle={() => {
        const s = shuffleDuty(candidates, student.key)
        if (s) switchDuty(s.key, date)
      }}
    />
  )
}

/**
 * 빈 화면·읽는 중에 서는 당번 (시안 mockups/대사 연결 (10-29)/대기·빈 화면 B): 얼굴 + 로비 대사 한 줄.
 * 당번을 끄거나 그림·대사가 아직 없으면 null (부르는 쪽이 원래 아이콘을 그린다). 대사는 그 화면이 열린 동안 그대로
 */
function useDutyArt(): { id: number; name: string; line: string } | null {
  const { student, duty } = useDuty()
  const id = student?.ids[0] ?? null
  const bond = useStudentBond(student?.ids ?? null)
  const portrait = usePortrait(id)
  const line = useMemo(() => pickLine(bond, ['idle', 'enter'], { single: true })?.parts.join(' ') ?? null, [bond])
  if (!student || id === null || duty?.mode === 'off' || portrait !== true || !line) return null
  return { id, name: studentName(student), line }
}

function DutyBust({ art }: { art: { id: number; name: string; line: string } }) {
  return (
    <>
      <div className="duty-bust" aria-hidden>
        <PortraitCrop id={art.id} face={0.37} fx={0.5} fy={0.36} />
      </div>
      <p className="duty-bust-say">
        <span className="duty-say-name">{art.name}</span>
        {art.line}
      </p>
    </>
  )
}

/** 기록이 없을 때의 안내: 아이콘 자리에 당번 (당번이 없으면 원래 빈 화면) */
export function DutyEmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  const art = useDutyArt()
  if (!art)
    return (
      <EmptyState icon={icon} title={title}>
        {children}
      </EmptyState>
    )
  return (
    <div className="empty-state duty-empty">
      <DutyBust art={art} />
      <h2>{title}</h2>
      {children && <div className="muted">{children}</div>}
    </div>
  )
}

/** 스크린샷을 읽는 중: 당번 + 진행 표시 (당번이 없으면 진행 표시만) */
export function DutyWaiting({ label }: { label: string }) {
  const art = useDutyArt()
  if (!art) return <Spinner label={label} />
  return (
    <div className="duty-waiting">
      <DutyBust art={art} />
      <Spinner label={label} />
    </div>
  )
}
