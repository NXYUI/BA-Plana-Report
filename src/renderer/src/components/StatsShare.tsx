// 공유 통계 동의: 시즌마다 켜고 끈다. 켜면 서버에 동기화된 그 시즌 기록이 누구나 보는 집계에 들어간다.
// Discord로 로그인했을 때만 (웹 버전, 데스크톱 앱).

import { useState } from 'react'
import { Share2 } from 'lucide-react'
import { useApp, type SeasonView } from '../lib/store'
import { isStatsFrozen } from '../../../core/sync/model'
import { ConfirmDialog, Spinner } from './ui'

/** 공유 통계에 보탤 수 있는 상태인가 (로그인했고, 계정 확인이 끝났고, 공식 시즌) */
export function canShare(cloudUser: boolean, status: string | undefined, season: SeasonView | null): season is SeasonView {
  return cloudUser && status !== 'account-mismatch' && !!season && season.kind === 'official' && !season.unknown
}

function useStatsShare() {
  const { cloud, notify } = useApp()
  const [busy, setBusy] = useState<string | null>(null)
  const set = async (seasonId: string, share: boolean, name: string) => {
    const api = window.api.cloud
    if (!api) return
    setBusy(seasonId)
    try {
      await api.setStatsShare(seasonId, share)
      notify(
        share
          ? `${name}의 기록을 공유 통계에 보태요. 다음 집계부터 들어가요.`
          : `${name} 공유를 껐어요. 공개 통계는 다시 계산할 때까지 가려 두고, 다시 계산하면 빠진 채로 보여요.`,
        'success',
      )
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }
  return { shared: new Set(cloud?.statsSeasons ?? []), always: cloud?.alwaysShares === true, busy, set }
}

/** 조합 통계 화면 머리의 스위치. 처음 켤 때 무엇이 공개되는지 알린다. compact(휴대폰 카드 머리): "켜짐/꺼짐"과 막대만 보인다 */
export function StatsShareSwitch({ season, compact = false }: { season: SeasonView; compact?: boolean }) {
  const { shared, always, busy, set } = useStatsShare()
  const [asking, setAsking] = useState(false)
  const on = shared.has(season.id)
  // 끝난 시즌은 통계가 고정돼 새로 켤 수 없다 (켜 둔 것은 끌 수 있다)
  const frozen = isStatsFrozen({ archived: season.archived === true, endsOn: season.endsOn ?? null })
  // 운영자(사이트 주인)는 늘 공유한다: 켜져 있으면 끌 수 없고, 아직이면 다음 집계 전에 서버가 켠다
  if (always && !frozen) {
    return (
      <span className="share-switch on" title="운영자 기록은 늘 공유 통계에 들어가요. 기록한 사람이 적은 조합도 운영자 기록만으로 보여요.">
        <Share2 size={16} aria-hidden />
        <span>운영자 기록 · 늘 공유</span>
      </span>
    )
  }
  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        className={`share-switch ${on ? 'on' : ''}${compact ? ' compact' : ''}`}
        disabled={busy === season.id || (frozen && !on)}
        onClick={() => (on ? void set(season.id, false, season.name) : setAsking(true))}
        title={frozen && !on ? '끝난 시즌은 공유 통계가 고정돼 새로 공유할 수 없어요' : '이 시즌 기록을 여러 사람의 공유 통계에 보태요'}
      >
        {busy === season.id ? <Spinner /> : !compact && <Share2 size={16} aria-hidden />}
        <span className={compact ? 'visually-hidden' : undefined}>이 시즌 통계 공유</span>
        {compact && <span className="share-switch-state">{on ? '켜짐' : '꺼짐'}</span>}
        <span className="share-switch-track" aria-hidden>
          <span className="share-switch-thumb" />
        </span>
        {!compact && <span className="share-switch-state">{on ? '켜짐' : '꺼짐'}</span>}
      </button>
      <ConfirmDialog
        open={asking}
        title="이 시즌 기록을 공유 통계에 보탤까요?"
        confirmLabel="공유하기"
        message={
          <div className="dialog-stack">
            <p>
              <strong>{season.name}</strong>에 저장한 내 전투 기록(편성·승패·딜량)이 누구나 볼 수 있는 공유 통계 집계에 들어가요.
            </p>
            <ul className="tips">
              <li>공개되는 것은 여러 사람의 기록을 합친 조합별 판수와 승률뿐이에요. 누가 올렸는지, Discord 이름, 스크린샷은 공개되지 않아요.</li>
              <li>
                운영자를 뺀 서로 다른 3명 이상이 기록한 조합만 내 기록이 합쳐져 보여요(운영자 기록은 인원과 관계없이 "운영자 기록" 표시로 보여요). 한 사람이 같은 조합을 많이 올려도 기본으로는 40판까지만 반영해요. 운영진이 전술분석가로 정한 사람은
                한도 없이 모두 반영하고, 관리자가 사람마다 한도를 따로 정할 수도 있어요.
              </li>
              <li>
                관리자는 반영 한도를 정하거나 조작이 의심되는 기록을 찾아 공유 통계에서 빼려고, 공유를 켠 사람을 Discord 이름·ID 대신 가명 코드로만 보고, 공유 중인 시즌 수,
                공유한 전투(편성·승패·서버에 올라온 시각), 어떤 조합·학생을 얼마나 올렸는지, Discord 계정이 30일 안에 만들어졌는지를 볼 수 있어요. 공개 화면에는 나오지 않고,
                공유 통계에서 뺀 기록도 내 기록에는 그대로 남아요.
              </li>
              <li>서버에 동기화된 기록만 들어가요. 집계는 기록이 적으면 10분마다, 많아지면 몇 시간 간격으로 새로 해요. 시즌이 끝나고 3일이 지나면 통계를 고정해요.</li>
              <li>언제든 끌 수 있어요. 끄면 공개 통계를 바로 가리고, 다시 계산하면 내 기록이 빠진 채로 보여요.</li>
            </ul>
          </div>
        }
        onConfirm={() => void set(season.id, true, season.name)}
        onClose={() => setAsking(false)}
      />
    </>
  )
}

/** 설정: 공유 중인 시즌 목록과 끄기 */
export function SharedSeasonsList() {
  const { official } = useApp()
  const { shared, always, busy, set } = useStatsShare()
  if (always) {
    return <p className="caption">운영자 계정이라 진행 중인 모든 시즌의 기록이 늘 공유 통계에 들어가요. 끌 수 없어요.</p>
  }
  if (!shared.size) {
    return <p className="caption">공유 통계에 보태는 시즌이 없어요. 조합 통계 화면에서 시즌마다 켤 수 있어요.</p>
  }
  const name = (id: string) => official?.seasons.find((s) => s.id === id)?.name ?? '목록에 없는 시즌'
  return (
    <ul className="shared-seasons">
      {[...shared].map((id) => (
        <li key={id}>
          <span>{name(id)}</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy === id} onClick={() => void set(id, false, name(id))}>
            {busy === id && <Spinner />}
            공유 끄기
          </button>
        </li>
      ))}
    </ul>
  )
}
