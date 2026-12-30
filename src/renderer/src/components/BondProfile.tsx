// 학생 리포트의 프로필 카드와 인연 랭크 (사용자가 고른 시안: mockups/프로필·인연 (10-29)/A 학생 칸 맨 위 프로필 + C 카드 보기를 학생 앨범으로).
// 인연 랭크는 모든 시즌의 내 편 기록과 전투 밖 출처(당번 근무·말 걸기·선물·생일 축하, src/shared/bondLog.ts)로 센다.
// 화면에는 인연 랭크 숫자만 보인다 (사용자 결정 2026-10-30). 프로필 글은 student-bond.json (SchaleDB).

import { useMemo } from 'react'
import { Cake, Gift, Heart } from 'lucide-react'
import { useApp } from '../lib/store'
import { usePortraits, useStudentBond, useToday } from '../lib/duty'
import { celebrate, openGift, useGifts } from '../lib/gift'
import { PortraitCrop } from './PortraitCrop'
import { StudentChip } from './ui'
import { bondRankInfo, bondTallies, type BondTally } from '../../../shared/bondRank'
import { bondExtras, type BondLog } from '../../../shared/bondLog'
import { isBirthday } from '../../../shared/bond'
import type { RosterStudent } from '../../../shared/types'
import { pct } from '../lib/format'

/** 전투 목록·인연 기록마다 한 번만 센다 (학생 칸·표·앨범·당번 포스터가 같은 결과를 쓴다) */
const tallyCache = new WeakMap<readonly unknown[], WeakMap<BondLog, Map<string, BondTally>>>()

/** 학생 키 → 함께한 판·승(모든 시즌, 내 편)과 인연 점수(전투 + 전투 밖) */
export function useBondTallies(): Map<string, BondTally> {
  const { battles, bondLog } = useApp()
  return useMemo(() => {
    let byLog = tallyCache.get(battles)
    if (!byLog) {
      byLog = new WeakMap()
      tallyCache.set(battles, byLog)
    }
    let t = byLog.get(bondLog)
    if (!t) {
      t = bondTallies(battles, bondExtras(bondLog))
      byLog.set(bondLog, t)
    }
    return t
  }, [battles, bondLog])
}

/** 표·앨범의 작은 표시: ♥ 랭크 (한 번도 함께하지 않았으면 –) */
export function BondRankBadge({ tally, size = 13 }: { tally: BondTally | undefined; size?: number }) {
  const { rank } = bondRankInfo(tally?.points ?? 0)
  if (!rank) return <span className="caption">–</span>
  return (
    <span className="bond-rank" aria-label={`인연 랭크 ${rank}`}>
      <Heart size={size} aria-hidden fill="currentColor" />
      <span className="num">{rank}</span>
    </span>
  )
}

/**
 * 인연 랭크 상자 (시안 mockups/인연 올리기 (10-29)/선물 A): 랭크 숫자만, 그 아래 선물하기(창을 이 학생으로 연다)와
 * 생일이면 생일 축하하기 (+10, 해마다 한 번)
 */
export function BondRankBox({ tally, student, birthday = false, compact = false }: { tally: BondTally | undefined; student: RosterStudent; birthday?: boolean; compact?: boolean }) {
  const { rank } = bondRankInfo(tally?.points ?? 0)
  const { bondLog, notify } = useApp()
  const gifts = useGifts()
  const today = useToday()
  const celebrated = !!bondLog.days.find((d) => d.date === today)?.birthday.includes(student.key)
  return (
    <div className={`bond-box ${compact ? 'compact' : ''}`}>
      <div className="bond-box-top">
        <span className="bond-rank big">
          <Heart size={compact ? 18 : 22} aria-hidden fill="currentColor" />
          <span className="num">{rank}</span>
        </span>
        <span className="bond-box-label">인연 랭크</span>
      </div>
      <div className="bond-box-acts">
        {birthday && !celebrated && (
          <button type="button" className="btn btn-sm gift-cake" onClick={() => void celebrate(student, today, notify)}>
            <Cake size={14} aria-hidden />
            생일 축하하기
          </button>
        )}
        <button type="button" className="btn btn-sm gift-open" onClick={() => openGift(student.key)}>
          <Gift size={14} aria-hidden />
          선물하기
        </button>
        <span className="caption">
          남은 선물 <b className="num">{gifts.available}</b>
          {gifts.freeToday ? ' · 오늘 무료 1' : ''}
        </span>
      </div>
    </div>
  )
}

/** 학생 칸 맨 위의 프로필 (시안 A): 얼굴, 이름·학년·나이, 학교·동아리, 생일·취미·성우·일러스트, 소개(접기), 인연 랭크 */
export function StudentProfileCard({ student, tally }: { student: RosterStudent; tally: BondTally | undefined }) {
  const bond = useStudentBond(student.ids)
  const p = bond?.profile ?? null
  const sub = [p?.familyName && p.personalName ? `${p.familyName} ${p.personalName}` : null, p?.schoolYear, p?.age].filter(Boolean).join(' · ')
  const facts: Array<[string, string | null | undefined]> = [
    ['생일', p?.birthday],
    ['취미', p?.hobby],
    ['성우', p?.voice],
    ['일러스트', p?.illustrator],
  ]
  return (
    <div className="spc">
      <div className="spc-head">
        <ProfileFace student={student} />
        <div className="spc-name">
          <h2>{student.name}</h2>
          {sub && <p className="caption">{sub}</p>}
          {(p?.schoolName || p?.club) && (
            <div className="duty-poster-tags">
              {p?.schoolName && <span>{p.schoolName}</span>}
              {p?.club && <span>{p.club}</span>}
            </div>
          )}
        </div>
      </div>
      {facts.some(([, v]) => v) && (
        <dl className="spc-facts">
          {facts.map(([k, v]) =>
            v ? (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ) : null,
          )}
        </dl>
      )}
      {p?.intro && (
        <details className="spc-intro">
          <summary>
            <span className="spc-intro-text">{p.intro}</span>
            <span className="spc-more" data-open="접기">
              소개 더 보기
            </span>
          </summary>
          <p>{p.intro}</p>
        </details>
      )}
      <BondRankBox tally={tally} student={student} birthday={isBirthday(p, new Date())} compact />
    </div>
  )
}

/** 얼굴 칸: 전신 일러스트를 받아 뒀으면 상반신, 아니면 아이콘 */
function ProfileFace({ student }: { student: RosterStudent }) {
  const portraits = usePortraits([student.ids[0]])
  return (
    <div className="spc-face" aria-hidden>
      {portraits.has(student.ids[0]) ? <PortraitCrop id={student.ids[0]} face={0.38} fx={0.5} fy={0.42} /> : <StudentChip studentKey={student.key} size={96} showName={false} />}
    </div>
  )
}

/** 학생 앨범의 카드 (시안 C): 상반신, 이름, 인연 랭크, 판수·승률 (이 시즌) */
export function AlbumCard({
  student,
  games,
  wins,
  tally,
  portrait,
  selected,
  onPick,
}: {
  student: RosterStudent | undefined
  games: number
  wins: number
  tally: BondTally | undefined
  portrait: boolean
  selected: boolean
  onPick: () => void
}) {
  return (
    <button type="button" className="album-card" aria-pressed={selected} onClick={onPick}>
      <span className="album-art" aria-hidden>
        {student && portrait ? <PortraitCrop id={student.ids[0]} face={0.24} fx={0.5} fy={0.34} /> : student ? <StudentChip studentKey={student.key} size={72} showName={false} /> : null}
      </span>
      <span className="album-foot">
        <strong>{student?.name ?? '알 수 없는 학생'}</strong>
        <BondRankBadge tally={tally} />
      </span>
      <span className="album-sub caption">
        <span className="num">{games}</span>판 · <span className="num">{pct(games ? wins / games : null)}</span>
      </span>
    </button>
  )
}
