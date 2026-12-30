import { describe, expect, it } from 'vitest'
import { pageOf, pageWindow } from '../src/renderer/src/lib/pagination'

describe('나눠 보기', () => {
  it('조건이 같으면 기억한 쪽, 바뀌면 1쪽', () => {
    expect(pageWindow(120, 50, { key: 'a', page: 2 }, 'a')).toEqual({ page: 2, pages: 3, from: 100, to: 120 })
    expect(pageWindow(120, 50, { key: 'a', page: 2 }, 'b')).toEqual({ page: 0, pages: 3, from: 0, to: 50 })
  })
  it('기록이 줄면 마지막 쪽으로 당기고, 없으면 1쪽', () => {
    expect(pageWindow(60, 50, { key: 'a', page: 2 }, 'a')).toEqual({ page: 1, pages: 2, from: 50, to: 60 })
    expect(pageWindow(0, 50, { key: 'a', page: 3 }, 'a')).toEqual({ page: 0, pages: 1, from: 0, to: 0 })
  })
  it('딱 나눠떨어질 때와 한 쪽뿐일 때', () => {
    expect(pageWindow(100, 50, { key: 'a', page: 1 }, 'a').pages).toBe(2)
    expect(pageWindow(50, 50, { key: 'a', page: 0 }, 'a')).toEqual({ page: 0, pages: 1, from: 0, to: 50 })
  })
  it('고른 줄이 있는 쪽', () => {
    expect(pageOf(0, 50)).toBe(0)
    expect(pageOf(49, 50)).toBe(0)
    expect(pageOf(50, 50)).toBe(1)
    expect(pageOf(-1, 50)).toBe(-1)
  })
})
