// 공유 통계 받기 (공유 통계 화면과 학생 리포트가 함께 쓴다).
// 화면을 오가도 다시 받지 않게 시즌별로 잠깐(5분) 기억하고, 늦게 온 다른 시즌의 응답은 지금 화면에 반영하지 않는다.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { SharedStats } from '../../../preload/api'

/** 공유 통계의 기준: 여러 사람이 공유한 전투의 양쪽 편성, 그 편성이 이긴 비율 (조합 통계 "양쪽"과 같은 입장) */
export const SHARED_SCOPE = '공유한 사람들의 전투에서 양쪽 편성(각자의 내 편과 상대 편)을 모두 세요. 승률은 그 편성이 든 편이 이긴 비율이에요.'

const TTL = 5 * 60_000
const cache = new Map<string, { at: number; stats: SharedStats }>()

export function useSharedStats(seasonId: string | null) {
  const [data, setData] = useState<SharedStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const currentId = useRef(seasonId)
  currentId.current = seasonId

  const load = useCallback(async (id: string, fresh: boolean) => {
    setLoading(true)
    setError(null)
    try {
      const stats = await window.api.getSharedStats(id, fresh)
      cache.set(id, { at: Date.now(), stats })
      if (currentId.current === id) setData(stats)
    } catch (e) {
      if (currentId.current === id) setError(`공유 통계를 받지 못했어요: ${(e as Error).message}`)
    } finally {
      if (currentId.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!seasonId) return
    const hit = cache.get(seasonId)
    setData(hit?.stats ?? null)
    setError(null)
    if (!hit || Date.now() - hit.at > TTL) void load(seasonId, false)
  }, [seasonId, load])

  return {
    /** 지금 시즌의 결과 (아직 없으면 null) */
    data: data && data.seasonId === seasonId ? data : null,
    error,
    loading,
    /** 직접 새로고침 (HTTP 캐시를 건너뛴다) */
    reload: () => (seasonId ? load(seasonId, true) : Promise.resolve()),
  }
}
