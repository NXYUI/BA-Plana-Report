// 인연 더하기 (당번 근무·말 걸기·선물·생일 축하, src/shared/bondLog.ts): 서비스에 맡기고, 결과를 앱 상태(lib/store.tsx)에 알린다.
// 인연 랭크가 오르면 store가 그 자리에서 인연 랭크 업 카드를 띄운다.
// 당번 근무·말 걸기는 학생마다 하루 한 번이라, 이번 실행에서 이미 보낸 것은 다시 묻지 않는다 (서비스도 한 번만 더한다).

import type { BondGrant } from '../../../shared/bondLog'
import type { BondGrantResult } from '../../../core/service'

export type GrantEvent = BondGrantResult & { grant: BondGrant }

const listeners = new Set<(e: GrantEvent) => void>()
/** 이번 실행에서 보낸 당번 근무·말 걸기 (종류:날짜:학생) */
const sent = new Set<string>()

export function onBondGrant(l: (e: GrantEvent) => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** 인연을 더한다 (실패하면 던진다: 선물처럼 사용자가 누른 것은 부르는 쪽이 알린다) */
export async function grantBond(g: BondGrant): Promise<BondGrantResult> {
  const r = await window.api.grantBond(g)
  listeners.forEach((l) => l({ ...r, grant: g }))
  return r
}

/** 당번 근무·말 걸기: 하루 한 번, 조용히 (실패하면 다음에 다시) */
export function creditBond(type: 'duty' | 'talk', key: string, date: string) {
  const k = `${type}:${date}:${key}`
  if (sent.has(k)) return
  sent.add(k)
  grantBond({ type, key, date }).catch(() => sent.delete(k))
}

/** 백업을 복원하거나 계정을 바꾸면 처음부터 (기록이 통째로 바뀌었다) */
export function forgetBondCredits() {
  sent.clear()
}
