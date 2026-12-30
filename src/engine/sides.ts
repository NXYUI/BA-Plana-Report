// 양쪽의 공격/방어(칼·방패 아이콘)와 승패(Win/Lose 글자) 판별.
// 왼쪽은 항상 캡처한 본인, 오른쪽은 상대다. 공격/방어는 아이콘으로만 알 수 있다.

import { fraction } from './image'
import { type PanelView, type Side, ROLE_ICON_BOX, RESULT_TEXT_BOX } from './layout'

export type Role = 'attack' | 'defense'
export type Outcome = 'win' | 'lose'

const GRID = 12
// 샘플에서 뽑은 파란 픽셀 분포(12×12). 배경색(회색/분홍)과 무관하게 아이콘 모양만 본다.
const SWORD = [
  '............',
  '............',
  '............',
  '............',
  '...#........',
  '..###.......',
  '...###......',
  '...####.....',
  '.....###....',
  '............',
  '............',
  '............',
].join('')
const SHIELD = [
  '............',
  '............',
  '....####....',
  '..#...#.##..',
  '..#.######..',
  '..#.######..',
  '..#.######..',
  '..#.######..',
  '...#.####...',
  '....####....',
  '............',
  '............',
].join('')

function blueMask(view: PanelView, side: Side): string {
  const cell = 4
  const r = view.region(ROLE_ICON_BOX[side], GRID * cell, GRID * cell)
  let s = ''
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      let n = 0
      for (let y = 0; y < cell; y++) {
        for (let x = 0; x < cell; x++) {
          const i = ((gy * cell + y) * r.width + gx * cell + x) * 4
          const R = r.data[i]
          const B = r.data[i + 2]
          if (B > 150 && B - R > 50) n++
        }
      }
      s += n >= 6 ? '#' : '.'
    }
  }
  return s
}

/** 겹침 비율 (Jaccard) */
function iou(a: string, b: string): number {
  let inter = 0
  let uni = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i] === '#'
    const y = b[i] === '#'
    if (x && y) inter++
    if (x || y) uni++
  }
  return uni ? inter / uni : 0
}

export interface SideStatus {
  role: Role
  outcome: Outcome
}

export interface SidesResult {
  left: SideStatus
  right: SideStatus
  /** 0~1. 칼/방패, Win/Lose 각각의 구분이 얼마나 뚜렷했는지 중 낮은 값 */
  confidence: number
  warnings: string[]
}

const isGold = (r: number, g: number, b: number) => r > 200 && g > 140 && b < 120 && r - b > 100

export function readSides(view: PanelView): SidesResult {
  const warnings: string[] = []

  // 칼/방패: 한쪽이 칼이면 다른 쪽은 방패다. 둘을 함께 보고 더 그럴듯한 배치를 고른다.
  const lm = blueMask(view, 'left')
  const rm = blueMask(view, 'right')
  const leftAttackScore = iou(lm, SWORD) + iou(rm, SHIELD)
  const leftDefenseScore = iou(lm, SHIELD) + iou(rm, SWORD)
  const leftRole: Role = leftAttackScore >= leftDefenseScore ? 'attack' : 'defense'
  const roleConfidence = Math.min(1, Math.abs(leftAttackScore - leftDefenseScore) / 0.8)
  if (roleConfidence < 0.4) warnings.push('공격/방어 아이콘이 뚜렷하지 않아요.')

  // Win/Lose: Win 글자는 금색, Lose는 금색이 거의 없다
  const lg = fraction(view.region(RESULT_TEXT_BOX.left, 88, 43), isGold)
  const rg = fraction(view.region(RESULT_TEXT_BOX.right, 90, 43), isGold)
  const leftWins = lg >= rg
  const hi = Math.max(lg, rg)
  const lo = Math.min(lg, rg)
  const outcomeConfidence = Math.min(1, Math.max(0, (hi - lo * 3) / 0.15))
  if (hi < 0.08 || lo > 0.05) warnings.push('Win/Lose 글자를 확실히 읽지 못했어요.')

  return {
    left: { role: leftRole, outcome: leftWins ? 'win' : 'lose' },
    right: { role: leftRole === 'attack' ? 'defense' : 'attack', outcome: leftWins ? 'lose' : 'win' },
    confidence: Math.min(roleConfidence, outcomeConfidence),
    warnings,
  }
}
