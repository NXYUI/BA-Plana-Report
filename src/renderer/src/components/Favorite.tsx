// 즐겨찾기 별 단추: 학생 명부(목록 줄·사전), 당번 크게 보기, 학생 뽑기 결과. 즐겨찾기한 학생이 있으면 당번은 그중에서 선다 (shared/duty.ts).

import { Star } from 'lucide-react'
import type { RosterStudent } from '../../../shared/types'
import { useFavorites } from '../lib/owned'

/** 글자가 있는 단추 ("즐겨찾기"), 눌려 있으면 별이 찬다 */
export function FavoriteButton({ student, size = 'md' }: { student: RosterStudent; size?: 'sm' | 'md' }) {
  const { favorites, toggle } = useFavorites()
  const on = !!favorites?.has(student.key)
  return (
    <button type="button" className={`btn btn-secondary fav-btn${size === 'sm' ? ' btn-sm' : ''}`} aria-pressed={on} onClick={() => toggle(student.key)}>
      <Star size={16} aria-hidden fill={on ? 'currentColor' : 'none'} />
      즐겨찾기
    </button>
  )
}

/** 목록 줄 끝의 별만 있는 단추 */
export function FavoriteStar({ student, on, onToggle, className = '' }: { student: RosterStudent; on: boolean; onToggle: () => void; className?: string }) {
  return (
    <button type="button" className={`fav-star ${className}`} aria-pressed={on} aria-label={`${student.name} 즐겨찾기`} title={on ? '즐겨찾기 빼기' : '즐겨찾기'} onClick={onToggle}>
      <Star size={18} aria-hidden fill={on ? 'currentColor' : 'none'} />
    </button>
  )
}
