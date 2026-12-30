// 작은 모모톡 창 (사용자가 고른 시안: mockups/시즌 결산·모모톡 (10-29)/모모톡 C 작은 모모톡 창).
// 여러 판을 한꺼번에 저장하면 오른쪽 아래에 당번이 저장 결과를 모모톡으로 알린다 (lib/victory.ts momoToast). 문장은 앱이 쓴 말이다.
// 접기(−)로 머리만 남기고, 닫으면 끝. "진 판 보기"는 대전 분석의 이 시즌 기록을 진 판만, "학생 리포트"는 가장 많이 때린 학생으로 연다.

import { useEffect, useState } from 'react'
import { ChevronRight, MessageCircle, Minus, X } from 'lucide-react'
import { dataUrl } from '../../../preload/api'
import { closeMomo, useMomo } from '../lib/momotalk'
import { navigateTo } from '../lib/nav'
import { presetPageState } from '../lib/pageState'
import { EMPTY_BATTLE_FILTER } from '../lib/battleFilter'
import { useApp } from '../lib/store'

export function MomoTalk() {
  const momo = useMomo()
  const { setActiveSeasonId } = useApp()
  const [folded, setFolded] = useState(false)
  const [thanked, setThanked] = useState(false)
  // 새 모모톡이 오면 펼쳐서 처음부터
  useEffect(() => {
    setFolded(false)
    setThanked(false)
  }, [momo?.seq])
  // "고마워"를 보내면 잠깐 보여 주고 닫는다
  useEffect(() => {
    if (!thanked) return
    const t = window.setTimeout(closeMomo, 1200)
    return () => window.clearTimeout(t)
  }, [thanked])
  if (!momo) return null

  const open = (page: 'defense' | 'students') => {
    setActiveSeasonId(momo.seasonId)
    if (page === 'defense') {
      // 상대를 고르지 않은 기록 표(이 시즌 모든 판)에서 진 판만
      presetPageState('defense:tab', 'opponents')
      presetPageState('defense:view', 'all')
      presetPageState(`defense:${momo.seasonId}:selected`, null)
      presetPageState(`defense:${momo.seasonId}:only-unlinked`, false)
      presetPageState(`defense:${momo.seasonId}:filter`, { ...EMPTY_BATTLE_FILTER, outcome: 'lose' })
    } else if (momo.focus) {
      presetPageState('stu:view', 'mine')
      presetPageState(`stu:${momo.seasonId}:selected`, momo.focus)
      // 휴대폰 상세 화면은 따로 고른다
      presetPageState(`stu:${momo.seasonId}:phone-selected`, momo.focus)
    }
    navigateTo(page)
    setFolded(true)
  }

  return (
    <section className={`momo ${folded ? 'folded' : ''}`} aria-label={`모모톡 · ${momo.name}`}>
      <header className="momo-head">
        <MessageCircle size={20} aria-hidden fill="currentColor" />
        <b>모모톡</b>
        <small>· {momo.name}</small>
        <span className="momo-tools">
          <button type="button" aria-label={folded ? '모모톡 펼치기' : '모모톡 접기'} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            <Minus size={18} aria-hidden />
          </button>
          <button type="button" aria-label="모모톡 닫기" onClick={closeMomo}>
            <X size={18} aria-hidden />
          </button>
        </span>
      </header>
      {!folded && (
        <>
          <div className="momo-body">
            <div className="momo-row">
              <img className="momo-av" src={dataUrl(momo.icon)} alt="" width={46} height={46} draggable={false} />
              <div className="momo-col">
                <span className="momo-name">{momo.name}</span>
                {momo.lines.map((l, i) => (
                  <p key={i} className={`momo-b ${i === 0 ? 'first' : ''}`}>
                    {l}
                  </p>
                ))}
              </div>
            </div>
            {thanked && <p className="momo-me">고마워</p>}
          </div>
          <div className="momo-chips">
            {momo.losses > 0 && (
              <button type="button" className="momo-opt" onClick={() => open('defense')}>
                진 판 보기
                <ChevronRight size={14} aria-hidden />
              </button>
            )}
            {momo.focus && (
              <button type="button" className="momo-opt" onClick={() => open('students')}>
                학생 리포트
                <ChevronRight size={14} aria-hidden />
              </button>
            )}
            <button type="button" className="momo-opt" onClick={() => setThanked(true)} disabled={thanked}>
              고마워
            </button>
          </div>
        </>
      )}
    </section>
  )
}
