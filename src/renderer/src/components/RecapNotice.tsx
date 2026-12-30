// 시즌이 끝났을 때 한 번 뜨는 알림 (시안 mockups/시즌 결산·모모톡 (10-29)/결산 D 들어가는 길): 승리 카드와 같은 자리·모양.
// 그 시즌 가장 많이 함께한 학생이 알린다. "결산 보기"는 결산 창을, "나중에"·닫기는 알림만 닫는다 (시즌 줄의 "결산"으로 언제든 다시 본다).

import { Trophy, X } from 'lucide-react'
import { dataUrl } from '../../../preload/api'
import { dismissRecapNotice, openRecap, useRecapNotice } from '../lib/recap'
import { useApp } from '../lib/store'
import { PortraitCrop } from './PortraitCrop'
import { josa } from '../../../shared/recap'

export function RecapNotice() {
  const n = useRecapNotice()
  const { setActiveSeasonId } = useApp()
  if (!n) return null
  return (
    <div className="toast toast-victory toast-recap" role="status">
      <div className="victory-face recap-face" aria-hidden>
        {n.portrait ? <PortraitCrop id={n.id} face={46} fx={0.5} fy={0.42} /> : <img src={dataUrl(n.icon)} alt="" width={72} height={72} draggable={false} />}
      </div>
      <div className="victory-body">
        <p className="recap-top">
          <Trophy size={15} aria-hidden />
          <b>{josa(n.season, '이', '가')} 끝났어요</b>
        </p>
        <p className="recap-text">{n.text}</p>
        <p className="recap-sub num">{n.sub}</p>
        <div className="recap-btns">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setActiveSeasonId(n.seasonId)
              openRecap(n.seasonId)
              dismissRecapNotice()
            }}
          >
            <Trophy size={14} aria-hidden />
            결산 보기
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={dismissRecapNotice}>
            나중에
          </button>
        </div>
      </div>
      <button type="button" className="btn btn-ghost btn-icon btn-sm victory-close" aria-label="알림 닫기" onClick={dismissRecapNotice}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}
