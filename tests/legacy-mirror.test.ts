// 앱 이름을 바꾼 뒤 %APPDATA%의 옛 이름 미러를 새 위치로 옮긴다: 최근 이름부터, 새 위치에 이미 있으면 건드리지 않는다.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))
const { migrateLegacyMirror } = await import('../src/main/paths')
const { APP_DIR_NAME, DATA_DIR_NAME, LEGACY_APP_DIR_NAMES } = await import('../src/shared/constants')

function appData() {
  const root = mkdtempSync(join(tmpdir(), 'ba-legacy-'))
  const mirrorOf = (name: string) => join(root, name, DATA_DIR_NAME)
  const put = (name: string, text: string) => {
    mkdirSync(mirrorOf(name), { recursive: true })
    writeFileSync(join(mirrorOf(name), 'data.json'), text)
  }
  const paths = { primary: join(root, 'exe', DATA_DIR_NAME), mirror: mirrorOf(APP_DIR_NAME), portable: true, legacyMirrors: LEGACY_APP_DIR_NAMES.map(mirrorOf) }
  return { mirrorOf, put, paths }
}

describe('옛 이름 미러 옮기기', () => {
  it('가장 최근 옛 이름(BA Combat)의 미러를 새 이름 위치로 옮긴다', async () => {
    expect(LEGACY_APP_DIR_NAMES[0]).toBe('BA Combat')
    const { mirrorOf, put, paths } = appData()
    put('BA Tactical Analyzer', 'oldest')
    put('BA Combat', 'recent')
    expect(await migrateLegacyMirror(paths)).toBe(mirrorOf('BA Combat'))
    expect(readFileSync(join(paths.mirror, 'data.json'), 'utf8')).toBe('recent')
    expect(existsSync(mirrorOf('BA Combat'))).toBe(false)
  })

  it('새 위치에 미러가 이미 있으면 옮기지 않는다', async () => {
    const { mirrorOf, put, paths } = appData()
    put(APP_DIR_NAME, 'current')
    put('BA Combat', 'recent')
    expect(await migrateLegacyMirror(paths)).toBeNull()
    expect(readFileSync(join(paths.mirror, 'data.json'), 'utf8')).toBe('current')
    expect(existsSync(mirrorOf('BA Combat'))).toBe(true)
  })
})
