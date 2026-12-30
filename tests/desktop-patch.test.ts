// 데스크톱 앱: 렌더러의 동기화 엔진이 IPC로 보낸 적용 목록을 메인이 다시 검사한다 (src/main/index.ts의 sync:apply·vault:apply).
// 엔진이 만든 목록이 그대로 통과하는지는 sync-engine·vault-engine 테스트가 모든 적용마다 확인한다. 여기서는 틀린 모양을 거절하는지.

import { describe, expect, it } from 'vitest'
import { normalizeSyncPatch } from '../src/core/sync/model'
import { normalizeVaultPatch } from '../src/core/vault/items'

const UUID = '0b6f3c1e-2a4d-4c8e-9f10-1234567890ab'
const UUID2 = '1b6f3c1e-2a4d-4c8e-9f10-1234567890ab'

describe('데스크톱 동기화 적용 검사', () => {
  it('기록 변경: 종류·동작·해시·레코드 모양이 틀리면 거절하고, 지우기는 데이터 없이 통과한다', () => {
    expect(normalizeSyncPatch([{ kind: 'battle', id: UUID, op: 'delete', expect: 'ab' }])).toEqual([{ kind: 'battle', id: UUID, op: 'delete', expect: 'ab' }])
    expect(normalizeSyncPatch([{ kind: 'season', id: UUID, op: 'upsert', data: { name: '시즌', createdAt: '2026-10-01T00:00:00.000Z' }, expect: null }])[0].data).toEqual({
      name: '시즌',
      createdAt: '2026-10-01T00:00:00.000Z',
    })
    expect(() => normalizeSyncPatch({})).toThrow()
    expect(() => normalizeSyncPatch([{ kind: 'image', id: UUID, op: 'delete', expect: null }])).toThrow()
    expect(() => normalizeSyncPatch([{ kind: 'battle', id: UUID, op: 'drop', expect: null }])).toThrow()
    expect(() => normalizeSyncPatch([{ kind: 'battle', id: UUID, op: 'delete', expect: 5 }])).toThrow()
    expect(() => normalizeSyncPatch([{ kind: 'season', id: 'x'.repeat(65), op: 'delete', expect: null }])).toThrow()
    // 레코드는 받을 때와 같은 검사: 시즌 ID가 UUID가 아니거나 이름이 없으면
    expect(() => normalizeSyncPatch([{ kind: 'season', id: '../x', op: 'upsert', data: { name: '시즌', createdAt: '2026-10-01T00:00:00.000Z' }, expect: null }])).toThrow()
    expect(() => normalizeSyncPatch([{ kind: 'season', id: UUID, op: 'upsert', data: { createdAt: '2026-10-01T00:00:00.000Z' }, expect: null }])).toThrow()
  })

  it('금고 변경: 키와 항목이 맞아야 하고, 항목은 푼 뒤와 같은 검사를 거친다', () => {
    const link = { t: 'l', b: UUID, to: UUID2 }
    expect(normalizeVaultPatch([{ key: `l:${UUID}`, op: 'upsert', data: link, expect: null }])).toEqual([{ key: `l:${UUID}`, op: 'upsert', data: link, expect: null }])
    expect(normalizeVaultPatch([{ key: `o:${UUID}`, op: 'delete', expect: 'h' }])).toEqual([{ key: `o:${UUID}`, op: 'delete', expect: 'h' }])
    // 다른 항목을 가리키는 키, 모르는 키, 틀린 연결
    expect(() => normalizeVaultPatch([{ key: `l:${UUID2}`, op: 'upsert', data: link, expect: null }])).toThrow()
    expect(() => normalizeVaultPatch([{ key: `x:${UUID}`, op: 'delete', expect: null }])).toThrow()
    expect(() => normalizeVaultPatch([{ key: `l:${UUID}`, op: 'upsert', data: { t: 'l', b: UUID, to: 'nope' }, expect: null }])).toThrow()
    expect(() => normalizeVaultPatch([{ key: `o:${UUID}`, op: 'upsert', data: { t: 'o', id: UUID, seasonId: UUID2, name: '', note: '', createdAt: 'x' }, expect: null }])).toThrow()
  })
})
