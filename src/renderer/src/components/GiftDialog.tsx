// 선물하기 창 (사용자가 고른 시안: mockups/인연 올리기 (10-29)/선물 C 선물 상자 창 + 선물 A 인연 상자에서).
// 사이드바 당번 옆 "선물 n"(휴대폰은 위쪽 얼굴 말풍선), 프로필 카드 인연 상자의 "선물하기"가 연다 (A는 그 학생을 고른 채로).
// 선물: 하루 무료 1개 + 내 편이 이긴 판 하나에 1개(쌓인다), 하나에 인연 +3. 한 번에 몇 개든 (쌓았다가 한 학생에게 몰아줄 수 있게).
// 오늘 생일인 학생은 맨 위에서 축하할 수 있다 (+10, 해마다 한 번). 인연 랭크가 오르면 그 자리에서 인연 랭크 업 카드(lib/victory.ts).

import { useEffect, useMemo, useState } from 'react'
import { Cake, Gift, Minus, Plus, Search } from 'lucide-react'
import { useApp } from '../lib/store'
import { useToday } from '../lib/duty'
import { grantBond } from '../lib/bond'
import { celebrate, closeGift, useGiftRequest, useGifts } from '../lib/gift'
import { normalizeName } from '../../../shared/fuzzy'
import type { RosterStudent } from '../../../shared/types'
import { BondRankBadge, useBondTallies } from './BondProfile'
import { Dialog, StudentIcon } from './ui'

/** 오늘 생일인 학생 (명부 순서). 생일 목록은 당번과 같은 것을 받는다 */
function useBirthdayStudents(open: boolean): RosterStudent[] {
  const { roster } = useApp()
  const today = useToday()
  const [bd, setBd] = useState<Record<string, [number, number]>>({})
  useEffect(() => {
    if (!open) return
    let alive = true
    window.api
      .getStudentBirthdays()
      .then((b) => alive && setBd(b))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [open])
  const [, m, d] = today.split('-').map(Number)
  return useMemo(() => roster.students.filter((s) => s.ids.some((id) => bd[String(id)]?.[0] === m && bd[String(id)]?.[1] === d)), [roster.students, bd, m, d])
}

export function GiftDialog() {
  const req = useGiftRequest()
  const { roster, studentsByKey, settings, bondLog, notify } = useApp()
  const tallies = useBondTallies()
  const gifts = useGifts()
  const today = useToday()
  const birthdays = useBirthdayStudents(req.open)
  const [picked, setPicked] = useState<string | null>(null)
  const [count, setCount] = useState(1)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  // 열 때마다 처음부터 (A에서 열면 그 학생)
  useEffect(() => {
    setPicked(req.key)
    setCount(1)
    setQuery('')
  }, [req.seq, req.key])
  // 줄 수 있는 수가 줄면 맞춘다
  useEffect(() => {
    setCount((c) => Math.max(1, Math.min(c, gifts.available)))
  }, [gifts.available])

  const celebrated = new Set(bondLog.days.find((d) => d.date === today)?.birthday ?? [])
  const favorites = (settings.favorites ?? []).flatMap((k) => (studentsByKey.has(k) ? [studentsByKey.get(k)!] : []))
  const q = normalizeName(query)
  const found = q ? roster.students.filter((s) => [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))).slice(0, 8) : []
  const student = picked ? (studentsByKey.get(picked) ?? null) : null

  const give = async () => {
    if (!student || busy) return
    setBusy(true)
    try {
      const r = await grantBond({ type: 'gift', key: student.key, date: today, count, id: crypto.randomUUID() })
      if (!r.rankUp) notify(`${student.name}에게 선물 ${count}개를 줬어요.`, 'success')
      setCount(1)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const row = (s: RosterStudent, action: 'gift' | 'cake') => (
    <li key={`${action}:${s.key}`} className={`gift-row ${picked === s.key && action === 'gift' ? 'on' : ''}`}>
      <StudentIcon student={s} size={36} />
      <b>{s.name}</b>
      <BondRankBadge tally={tallies.get(s.key)} size={12} />
      {action === 'cake' ? (
        <button type="button" className="btn btn-sm gift-cake" onClick={() => void celebrate(s, today, notify)} disabled={celebrated.has(s.key)}>
          <Cake size={14} aria-hidden />
          {celebrated.has(s.key) ? '축하했어요' : '축하하기'}
        </button>
      ) : (
        <button type="button" className="btn btn-sm btn-secondary gift-pick" aria-pressed={picked === s.key} onClick={() => setPicked(s.key)}>
          <Gift size={14} aria-hidden />
          선물
        </button>
      )}
    </li>
  )

  return (
    <Dialog open={req.open} title="선물하기" icon={<Gift size={20} aria-hidden />} onClose={closeGift}>
      <div className="gift">
        <p className="gift-left">
          <Gift size={18} aria-hidden />
          남은 선물 <b className="num">{gifts.available}</b>
          <span className="caption">
            오늘 무료 {gifts.freeToday ? 1 : 0} · 이겨서 받은 {Math.max(0, gifts.stock)} (이긴 판마다 하나)
          </span>
        </p>
        {gifts.stock < 0 && <p className="caption">두 기기에서 함께 써서 모자라요. 다음에 이기면 모자란 만큼 먼저 채워요.</p>}
        {student && (
          <section className="gift-give" aria-label={`${student.name}에게 선물`}>
            <StudentIcon student={student} size={44} />
            <div className="gift-give-who">
              <b>{student.name}</b>
              <BondRankBadge tally={tallies.get(student.key)} />
            </div>
            <div className="gift-step" role="group" aria-label="선물 수">
              <button type="button" className="btn btn-secondary btn-icon btn-sm" aria-label="하나 덜" onClick={() => setCount((c) => Math.max(1, c - 1))} disabled={count <= 1}>
                <Minus size={14} aria-hidden />
              </button>
              <span className="num gift-count" aria-live="polite">
                {count}
              </span>
              <button type="button" className="btn btn-secondary btn-icon btn-sm" aria-label="하나 더" onClick={() => setCount((c) => Math.min(gifts.available, c + 1))} disabled={count >= gifts.available}>
                <Plus size={14} aria-hidden />
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCount(Math.max(1, gifts.available))} disabled={gifts.available <= 1}>
                모두
              </button>
            </div>
            <button type="button" className="btn btn-primary gift-go" onClick={() => void give()} disabled={busy || gifts.available < 1}>
              <Gift size={16} aria-hidden />
              {gifts.available < 1 ? '줄 선물이 없어요' : `선물 ${count}개 주기`}
            </button>
          </section>
        )}
        {birthdays.length > 0 && (
          <section aria-labelledby="gift-bd">
            <h3 id="gift-bd" className="gift-sec">
              오늘 생일
            </h3>
            <ul className="gift-list">{birthdays.map((s) => row(s, 'cake'))}</ul>
          </section>
        )}
        {favorites.length > 0 && (
          <section aria-labelledby="gift-fav">
            <h3 id="gift-fav" className="gift-sec">
              즐겨찾기
            </h3>
            <ul className="gift-list">{favorites.map((s) => row(s, 'gift'))}</ul>
          </section>
        )}
        <section aria-labelledby="gift-find">
          <h3 id="gift-find" className="gift-sec">
            {favorites.length ? '다른 학생' : '학생 찾기'}
          </h3>
          <label className="input-with-icon gift-search">
            <Search size={16} aria-hidden />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생 찾기 · 이름 또는 별칭" aria-label="학생 찾기" />
          </label>
          {found.length > 0 && <ul className="gift-list">{found.map((s) => row(s, 'gift'))}</ul>}
          {q && !found.length && <p className="caption">찾는 학생이 없어요.</p>}
        </section>
      </div>
    </Dialog>
  )
}
