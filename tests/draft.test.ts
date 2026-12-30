import { describe, expect, it } from 'vitest'
import { attentionCount, setOutcome, setRole, type Draft, type DraftSlot } from '../src/renderer/src/lib/draft'

const slot = (): DraftSlot => ({
  studentKey: '1',
  damage: 1,
  status: 'ok',
  resolved: true,
  resolvedBy: 'auto',
  damageResolved: true,
  candidates: [],
  variants: [],
  refConflict: false,
  ocrText: null,
  learn: false,
})
const draft = (sidesResolved: boolean): Draft => ({
  left: { role: 'attack', outcome: 'win', slots: Array.from({ length: 6 }, slot) },
  right: { role: 'defense', outcome: 'lose', slots: Array.from({ length: 6 }, slot) },
  sidesResolved,
})

describe('역할·승패 확인', () => {
  it('역할만 고쳐도 승패까지 확인된 것으로 처리하지 않는다', () => {
    const d = setRole(draft(false), 'left', 'defense')
    expect(d.right.role).toBe('attack')
    expect(d.sidesResolved).toBe(false)
    expect(attentionCount(d)).toBe(1)
  })

  it('승패만 고쳐도 마찬가지', () => {
    const d = setOutcome(draft(false), 'right', 'win')
    expect(d.left.outcome).toBe('lose')
    expect(attentionCount(d)).toBe(1)
  })

  it('학생·딜량·역할 확인 항목을 따로 센다', () => {
    const d = draft(true)
    d.left.slots[0] = { ...d.left.slots[0], resolved: false, damageResolved: false }
    expect(attentionCount(d)).toBe(2)
  })
})
