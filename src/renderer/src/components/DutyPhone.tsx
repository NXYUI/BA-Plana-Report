// 휴대폰 당번 (사용자가 고른 시안: mockups/휴대폰 당번 (10-29)/자리 A 위쪽 막대의 얼굴, 자리 C 가져오기 화면의 당번, 크게 보기 가).
// - 위쪽 막대 얼굴(DutyFace): 모든 화면 오른쪽 위. 앱을 열면 인사 말풍선이 잠깐(5초) 내려왔다가 접힌다
//   (가져오기 첫 화면에 당번이 서 있으면 그쪽이 인사한다). 얼굴을 누르면 말풍선이 열리고(다시 열 때마다 다음 대사),
//   말풍선에서 "크게"가 아닌 곳을 누르면 바로 닫힌다(사용자 요청). 바깥을 누르거나 Esc를 눌러도 닫힌다.
// - 가져오기 첫 화면(DutyStand): 안내와 큰 버튼 사이 빈 곳에 상반신 + 말풍선. "크게"는 얼굴을 가리지 않게 그림 밑(사용자 요청).
//   말풍선을 누르면 닫히고, 당번을 누르면 다음 대사로 다시 열린다. 빈 곳이 모자라면 그리지 않는다.
// 당번을 "보이지 않게" 했으면 둘 다 없다.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Gift, Maximize2 } from 'lucide-react'
import { dataUrl } from '../../../preload/api'
import { usePortrait, useStudentBond, useDuty } from '../lib/duty'
import { PortraitCrop } from './PortraitCrop'
import { CurrentDutyPoster, useDutyLine } from './Duty'
import { openGift, useGifts } from '../lib/gift'

/** 가져오기 빈 곳이 이보다 낮으면 서지 않는다 (상반신 100 + 사이 6 + "크게" 32) */
const STAND_ROOM = 138
/** 처음 인사 말풍선을 두는 시간 */
const GREET_MS = 5000

/** 이번 실행에서 인사를 했는가 (화면을 옮겨도, 가져오기에 다시 들어와도 다시 하지 않는다) */
let greeted = false
/** 떠 있는 말풍선들의 닫기: 하나가 열리면 다른 쪽은 닫는다 (위쪽 얼굴과 가져오기 당번이 함께 말하지 않게) */
const bubbles = new Set<() => void>()

/** 말풍선을 열고 닫는다: 처음 열 때는 지금 대사(인사), 다시 열 때마다 다음 대사. 열면 다른 말풍선은 닫힌다 */
function useBubble(line: { text: string | null; next: () => void; talk: () => void }) {
  const [open, setOpen] = useState(false)
  const seen = useRef(false)
  const hide = useRef(() => setOpen(false)).current
  useEffect(() => {
    bubbles.add(hide)
    return () => {
      bubbles.delete(hide)
    }
  }, [hide])
  const others = () => bubbles.forEach((h) => h !== hide && h())
  // 눌러서 열면 말 걸기 (다시 열 때마다 다음 대사, next가 말 걸기도 센다)
  const show = () => {
    if (seen.current) line.next()
    else line.talk()
    seen.current = true
    others()
    setOpen(true)
  }
  const greet = () => {
    seen.current = true
    others()
    setOpen(true)
  }
  return { open, show, hide, greet }
}

/** 가져오기 첫 화면에 당번이 설 만큼 빈 곳이 보이는가 (가져오기 화면은 다른 화면일 때도 숨긴 채 남아 있다) */
const standVisible = () => [...document.querySelectorAll('.pduty-stand')].some((el) => el.getBoundingClientRect().height >= STAND_ROOM)

/** 위쪽 막대의 당번 얼굴과 말풍선 (components/PhoneShell.tsx PhoneBar) */
export function DutyFace() {
  const { student, date, duty } = useDuty()
  const id = student?.ids[0] ?? null
  const bond = useStudentBond(student?.ids ?? null)
  const portrait = usePortrait(id)
  const line = useDutyLine(bond, student?.key ?? null, date, 'greeting')
  const bubble = useBubble(line)
  const gifts = useGifts()
  const [poster, setPoster] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const faceRef = useRef<HTMLButtonElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const on = !!student && id !== null && duty?.mode !== 'off'

  // 앱을 열면 한 번 인사. 가져오기 첫 화면에 당번이 설 수 있으면 그 당번이 인사한다
  // (그 당번이 늦게 서면 서면서 이 말풍선을 닫는다: useBubble)
  useEffect(() => {
    if (!on || greeted || !line.text) return
    const t = window.setTimeout(() => {
      if (greeted || standVisible()) return
      greeted = true
      bubble.greet()
      timer.current = window.setTimeout(bubble.hide, GREET_MS)
    }, 400)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, line.text])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  // 바깥을 누르거나 Esc로 닫는다
  useEffect(() => {
    if (!bubble.open) return
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) bubble.hide()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 말풍선 안("크게")에 포커스가 있었으면 얼굴로 돌려준다 (말풍선이 사라져 포커스를 잃지 않게)
      if (ref.current?.contains(document.activeElement)) faceRef.current?.focus()
      bubble.hide()
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('keydown', key)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubble.open])

  if (!on || !student || id === null) return null
  const club = bond?.profile.club ?? null
  const toggle = () => {
    window.clearTimeout(timer.current)
    if (bubble.open) bubble.hide()
    else bubble.show()
  }
  return (
    <div ref={ref} className="pduty">
      <button ref={faceRef} type="button" className="pduty-face" aria-expanded={bubble.open} aria-controls="pduty-pop" aria-label={`당번 ${student.name}: ${bubble.open ? '말풍선 닫기' : '말풍선 열기'}`} onClick={toggle}>
        {portrait === true ? <PortraitCrop id={id} face={0.52} fx={0.5} fy={0.47} /> : <img src={dataUrl(student.icons[0])} alt="" width={38} height={38} draggable={false} />}
      </button>
      {bubble.open && line.text && (
        // 말풍선에서 "크게"가 아닌 곳을 누르면 닫힌다 (키보드는 얼굴 단추·Esc로 닫는다)
        <div id="pduty-pop" className="duty-say pduty-pop" onClick={bubble.hide}>
          <span className="duty-say-name">
            {student.name}
            {club && <small>{club}</small>}
          </span>
          <span className="pduty-pop-text" aria-live="polite">
            {line.text}
          </span>
          <span className="pduty-pop-acts">
            {/* 선물 상자 (시안 선물 C, 휴대폰은 얼굴 말풍선에) */}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={(e) => {
                e.stopPropagation()
                faceRef.current?.focus()
                bubble.hide()
                openGift()
              }}
            >
              <Gift size={13} aria-hidden />
              선물 <span className="num">{gifts.available}</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={(e) => {
                e.stopPropagation()
                // 크게 보기를 닫으면 포커스가 얼굴로 돌아오게 먼저 옮겨 둔다 (이 단추는 말풍선과 함께 사라진다)
                faceRef.current?.focus()
                bubble.hide()
                setPoster(true)
              }}
            >
              <Maximize2 size={13} aria-hidden />
              크게
            </button>
          </span>
        </div>
      )}
      <CurrentDutyPoster open={poster} onClose={() => setPoster(false)} />
    </div>
  )
}

/** 가져오기 첫 화면의 빈 곳에 서는 당번 (components/PhoneImport.tsx PhoneImportStart의 빈 칸 자리) */
export function DutyStand() {
  const { student, date, duty } = useDuty()
  const id = student?.ids[0] ?? null
  const bond = useStudentBond(student?.ids ?? null)
  const portrait = usePortrait(id)
  const line = useDutyLine(bond, student?.key ?? null, date, 'greeting')
  const bubble = useBubble(line)
  const [poster, setPoster] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setRoom(Math.round(el.getBoundingClientRect().height))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const show = !!student && id !== null && duty?.mode !== 'off' && portrait === true && room >= STAND_ROOM
  // 이번 실행에서 처음 서면 말풍선을 열어 인사 (위쪽 얼굴의 말풍선은 닫힌다). 다시 들어오면 조용히 서 있고, 누르면 말한다
  useEffect(() => {
    if (!show || greeted) return
    greeted = true
    bubble.greet()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  const club = bond?.profile.club ?? null
  return (
    <div ref={ref} className="pimp-spacer pduty-stand">
      {show && student && id !== null && (
        <>
          {bubble.open && line.text && (
            <p className="duty-say pduty-stand-say" onClick={bubble.hide}>
              <span className="duty-say-name">
                {student.name}
                {club && <small>{club}</small>}
              </span>
              <span aria-live="polite">{line.text}</span>
            </p>
          )}
          <div className="pduty-stand-col">
            <button type="button" className="pduty-stand-figure" onClick={bubble.open ? bubble.hide : bubble.show} aria-label={`당번 ${student.name}: ${bubble.open ? '말풍선 닫기' : '다음 대사'}`}>
              <PortraitCrop id={id} face={54} fx={0.5} fy={46} />
            </button>
            <button type="button" className="btn btn-secondary btn-sm pduty-stand-max" onClick={() => setPoster(true)}>
              <Maximize2 size={13} aria-hidden />
              크게
            </button>
          </div>
        </>
      )}
      {student && <CurrentDutyPoster open={poster} onClose={() => setPoster(false)} />}
    </div>
  )
}
