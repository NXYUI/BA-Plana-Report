// 데이터 폴더 위치.
// - 기본: 포터블 exe와 같은 폴더의 BA-DATA (electron-builder portable이 PORTABLE_EXECUTABLE_DIR로 원래 위치를 알려 준다)
// - 미러: %APPDATA%/BA Plana Report/BA-DATA (모든 쓰기를 같이 기록)
// - 개발 중: 프로젝트 폴더의 BA-DATA, 미러는 별도 이름을 써서 실사용 데이터와 섞이지 않게 한다

import { app } from 'electron'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, relative, isAbsolute } from 'node:path'
import { APP_DIR_NAME, DATA_DIR_NAME, LEGACY_APP_DIR_NAMES } from '../shared/constants'

export interface DataPathsResolved {
  primary: string
  mirror: string
  portable: boolean
  /** 예전 앱 이름으로 만들어졌을 수 있는 미러 위치들 */
  legacyMirrors: string[]
}

export function testDataRoot(): string | null {
  const v = process.env.BA_TEST_DATA_ROOT
  if (!v) return null
  if (!app.isPackaged) return v
  const rel = relative(resolve(tmpdir()), resolve(v))
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? v : null
}

export function resolveDataPaths(): DataPathsResolved {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
  const appData = app.getPath('appData')
  // 자동 테스트용: 실제 데이터 폴더를 건드리지 않도록 한 폴더 안에 기본·미러를 모두 둔다.
  // 배포된 exe에서는 임시 폴더 아래일 때만 받아들인다 (환경 변수로 데이터 위치를 엉뚱한 곳에 돌리지 못하게)
  const testRoot = testDataRoot()
  if (testRoot) {
    return { primary: join(testRoot, DATA_DIR_NAME), mirror: join(testRoot, 'mirror', DATA_DIR_NAME), portable: false, legacyMirrors: [] }
  }
  const suffix = app.isPackaged ? '' : ' (dev)'
  const mirrorOf = (name: string) => join(appData, `${name}${suffix}`, DATA_DIR_NAME)
  const legacyMirrors = LEGACY_APP_DIR_NAMES.map(mirrorOf)
  if (!app.isPackaged) {
    return { primary: join(app.getAppPath(), DATA_DIR_NAME), mirror: mirrorOf(APP_DIR_NAME), portable: false, legacyMirrors }
  }
  const baseDir = portableDir ?? dirname(process.execPath)
  return { primary: join(baseDir, DATA_DIR_NAME), mirror: mirrorOf(APP_DIR_NAME), portable: Boolean(portableDir), legacyMirrors }
}

/**
 * 앱 이름을 바꾸기 전(BA Combat, BA Tactical Analyzer)의 %APPDATA% 미러가 있고 새 위치에는 아직 없으면 새 위치로 옮긴다.
 * 그래야 exe를 새 폴더로 옮겼을 때도 예전 기록을 미러에서 되찾을 수 있다. 옮긴 위치를 돌려준다.
 */
export async function migrateLegacyMirror(paths: DataPathsResolved): Promise<string | null> {
  const exists = (p: string) =>
    fs.access(p).then(
      () => true,
      () => false,
    )
  if (await exists(paths.mirror)) return null
  for (const legacy of paths.legacyMirrors) {
    if (!(await exists(legacy))) continue
    await fs.mkdir(dirname(paths.mirror), { recursive: true })
    await fs.rename(legacy, paths.mirror)
    return legacy
  }
  return null
}
