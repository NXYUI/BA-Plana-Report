// 관리자 "기여자 보기": 공유 통계의 한 조합·학생을 누가 보탰는지 (worker/contributors.ts).
// 관리자에게만 "기록한 사람" 수가 버튼이 되고, 누르면 사람마다(이름·Discord ID 없이 가명 코드로) 판수·승률·차지 비율·올린 시각과 튀는 값을 보여 준다.
// 거기서 "관리"를 누르면 관리 → 공유 상한에서 그 사람을 연다 (상한·빼기)

import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import type { ContributorFlag, ContributorsReport } from '../../../core/sync/model'
import { useApp } from '../lib/store'
import { int, pct, shortDateTime } from '../lib/format'
import { openAdminShare } from '../lib/nav'
import { Dialog, Spinner } from './ui'

const FLAG: Record<ContributorFlag, { label: string; title: string }> = {
  dominant: { label: '절반 이상', title: '이 판수의 절반 이상을 혼자 올렸어요' },
  rate: { label: '승률 차이', title: '승률이 5판 이상 올린 사람들 승률의 가운데 값과 30%p 넘게 달라요' },
  burst: { label: '몰아서', title: '마지막으로 올린 시각 전 한 시간 안에 10판 넘게 올렸어요' },
  new: { label: '새 계정', title: '만든 지 30일 안 된 Discord 계정이에요' },
}

interface Target {
  seasonId: string
  role: 'attack' | 'defense'
  team?: string
  student?: string
  /** 창 제목에 쓰는 이름 (예: "공격 조합", "공격 · 아루") */
  label: string
}

/** 기록한 사람 수. 관리자에게는 누르면 기여자 보기가 열리는 버튼 */
export function ContributorsButton({ people, suffix = '', ...target }: Target & { people: number; suffix?: string }) {
  const { cloud } = useApp()
  const [open, setOpen] = useState(false)
  if (!cloud?.isAdmin || !window.api.cloud) {
    return (
      <>
        {people}
        {suffix}
      </>
    )
  }
  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm contributors-button"
        title="관리자: 누가 보탰는지 보기"
        aria-label={`${target.label} 기여자 보기, ${people}명`}
        onClick={() => setOpen(true)}
      >
        <Users size={14} aria-hidden />
        <span className="num">{people}</span>
        {suffix}
      </button>
      {open && <ContributorsDialog {...target} onClose={() => setOpen(false)} />}
    </>
  )
}

function ContributorsDialog({ seasonId, role, team, student, label, onClose }: Target & { onClose: () => void }) {
  const api = window.api.cloud
  const [data, setData] = useState<ContributorsReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    api
      ?.adminContributors({ seasonId, role, team, student })
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [api, seasonId, role, team, student])
  const manage = (userId: string) => {
    onClose()
    openAdminShare(userId)
  }

  return (
    <Dialog
      open
      wide
      title={`기여자 보기 · ${label}`}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          닫기
        </button>
      }
    >
      {error ? (
        <p className="notice warn" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p className="caption">
          <Spinner /> 공유 기록을 살펴보는 중…
        </p>
      ) : (
        <div className="dialog-stack">
          <p className="caption">
            지금 공유 중인 <span className="num">{data.rows.length}</span>명이 모두 <span className="num">{int(data.total)}</span>판을 올렸어요. 판수는 올린
            그대로예요(상한·중복 제거·관리자 빼기 전). 이 창을 열 때마다 그 시즌 공유 기록을 한 번 살펴봐서, 공유 통계 하루 읽기 예산을 조금 써요.
          </p>
          <div className="table-wrap">
            <table className="data contributors">
              <thead>
                <tr>
                  <th>
                    사람 <span className="num th-count">{data.rows.length}</span>
                  </th>
                  <th className="right">판수</th>
                  <th className="right">승률</th>
                  <th className="right">차지</th>
                  <th>올린 시각</th>
                  <th>표시</th>
                  <th className="right">
                    <span className="visually-hidden">작업</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.userId}>
                    <td>
                      <span className="strong num">#{r.code}</span>
                    </td>
                    <td className="right num">{int(r.games)}</td>
                    <td className="right num">{pct(r.games ? r.wins / r.games : null)}</td>
                    <td className="right num">{pct(r.share)}</td>
                    <td className="num nowrap">
                      {r.firstAt ? (
                        <>
                          {shortDateTime(r.firstAt)}
                          {r.lastAt && r.lastAt !== r.firstAt && <> ~ {shortDateTime(r.lastAt)}</>}
                        </>
                      ) : (
                        <span className="caption">이 기능 이전</span>
                      )}
                    </td>
                    <td>
                      <span className="share-item-name">
                        {r.flags.map((f) => (
                          <span key={f} className="badge badge-warning" title={FLAG[f].title}>
                            {FLAG[f].label}
                          </span>
                        ))}
                        {r.analyst && <span className="badge badge-win">전술분석가</span>}
                        {(r.excludeAll || r.excludeAfter || r.excludedRecords > 0) && <span className="badge badge-lose">뺌</span>}
                        {r.custom && <span className="badge badge-defense">지정</span>}
                      </span>
                    </td>
                    <td className="right">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => manage(r.userId)}>
                        관리
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.rows.length && <p className="caption">지금 공유 중인 사람 중에는 보탠 사람이 없어요(공유를 끈 사람의 기록은 통계에서 빠져요).</p>}
        </div>
      )}
    </Dialog>
  )
}
