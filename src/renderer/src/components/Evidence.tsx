// 지표의 근거 전투: 조합·학생 줄의 숫자를 만든 이 시즌 전투를 표로 연다 (원본 보기·고치기·지우기는 전투 표 그대로).
// 인식이 틀린 기록을 숫자에서 바로 찾아 고칠 수 있게. 고치면 지표도 다시 계산된다.
// 버튼은 줄·카드마다 있으므로, 전투를 거르는 일은 대화상자를 열었을 때만 한다 (닫힌 버튼마다 시즌 전체를 돌지 않게)
// 휴대폰은 표 대신 전투 목록(PhoneBattleList)을 아래 시트로.

import { useMemo, useState } from 'react'
import { ChevronRight, ListTree } from 'lucide-react'
import type { BattleRecord } from '../../../shared/types'
import { battleTime } from '../../../shared/stats'
import { useApp } from '../lib/store'
import { BattleTable } from './BattleTable'
import { PhoneBattleList } from './PhoneBattles'
import { usePhone } from '../lib/phone'
import { Dialog } from './ui'

/** count: 버튼에 판수를 보일 때 (휴대폰 펼친 줄의 "근거 전투 11"). block: 휴대폰 한 줄 가득 ("근거 전투 11 · VS 목록 ›") */
export function EvidenceButton({ title, match, count, block = false }: { title: string; match: (b: BattleRecord) => boolean; count?: number; block?: boolean }) {
  const [open, setOpen] = useState(false)
  if (block)
    return (
      <>
        <button type="button" className="btn btn-secondary pevidence" onClick={() => setOpen(true)} aria-label={`${title}: 근거 전투 ${count ?? ''} 보기`}>
          <ListTree size={16} aria-hidden />
          근거 전투 {count !== undefined && <span className="num">{count}</span>}
          <span className="pevidence-meta">VS 목록</span>
          <ChevronRight size={16} aria-hidden />
        </button>
        {open && <EvidenceDialog title={title} match={match} onClose={() => setOpen(false)} />}
      </>
    )
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)} aria-label={`${title}: 근거 전투 보기`}>
        <ListTree size={14} aria-hidden />
        근거 전투
        {count !== undefined && <span className="num">{count}</span>}
      </button>
      {open && <EvidenceDialog title={title} match={match} onClose={() => setOpen(false)} />}
    </>
  )
}

function EvidenceDialog({ title, match, onClose }: { title: string; match: (b: BattleRecord) => boolean; onClose: () => void }) {
  const { seasonBattles } = useApp()
  const phone = usePhone()
  const rows = useMemo(() => seasonBattles.filter(match).sort((a, b) => battleTime(b).localeCompare(battleTime(a))), [seasonBattles, match])
  return (
    <Dialog open title={`${title} · 근거 전투`} wide onClose={onClose}>
      <p className="caption">이 숫자를 만든 이 시즌 전투예요. 인식이 틀렸으면 고치기로 바로잡을 수 있어요(지표도 다시 계산돼요).</p>
      {rows.length ? (
        phone ? (
          <PhoneBattleList rows={rows} label={`${title} 근거 전투`} />
        ) : (
          <BattleTable
            rows={rows}
            label={`${title} 근거 전투`}
            portrait={28}
            firstHeader={
              <>
                전투 <span className="num th-count">{rows.length}</span>
              </>
            }
          />
        )
      ) : (
        <p className="table-empty muted">이 시즌에 남은 전투가 없어요.</p>
      )}
    </Dialog>
  )
}
