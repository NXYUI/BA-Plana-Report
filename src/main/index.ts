import { app, BrowserWindow, ipcMain, nativeTheme, protocol, shell, Menu, type IpcMainInvokeEvent } from 'electron'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { migrateLegacyMirror, resolveDataPaths, testDataRoot } from './paths'
import { DataStore } from './store'
import { AppService } from '../core/service'
import type { BondGrant } from '../shared/bondLog'
import { contentTypeOf, isImagePath } from '../core/storage'
import { MAX_BACKUP_BYTES } from '../core/backup'
import { assertBytes, assertText } from '../core/validate'
import { disposeOcr, ocrLine, ocrNickname } from './ocr'
import { CH, type AppInfo, type IpcResult, type NewBattle, type RefSource } from '../preload/api'
import type { BattleRecord, Role, Settings } from '../shared/types'
import type { LinkChange } from '../shared/opponents'
import type { DutyPatch } from '../shared/duty'
import { EXTERNAL_LINKS, OFFICIAL_SEASONS_URL, SITE_URL } from '../shared/constants'
import { normalizeSyncPatch } from '../core/sync/model'
import { normalizeVaultPatch } from '../core/vault/items'
import { createCloudMain } from './cloud'
import type { CloudFetchInit } from '../preload/api'

protocol.registerSchemesAsPrivileged([
  { scheme: 'badata', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

const paths = resolveDataPaths()
// 자동 테스트는 화면 저장소(IndexedDB·로그인 세션)도 테스트 폴더에 둔다 (실제 앱 프로필과 섞이지 않게)
const testRoot = testDataRoot()
if (testRoot) app.setPath('userData', join(testRoot, 'profile'))
const store = new DataStore(paths.primary, paths.mirror)
// 공식 시즌 목록·별칭 프리셋·공유 통계는 웹 버전 서버에서 받는다 (메인 프로세스가 받으므로 화면 CSP와 상관없음).
// 개발 빌드에서만 자동 테스트·README 캡처용으로 다른 서버를 쓸 수 있다 (배포된 exe는 항상 실제 사이트)
const testSite = !app.isPackaged ? process.env.BA_TEST_SITE_URL : undefined
const service = new AppService(store, { seasonsUrl: testSite ? new URL('/api/seasons', testSite).href : OFFICIAL_SEASONS_URL })
// 계정 동기화의 서버 요청·Discord 로그인(기본 브라우저) (main/cloud.ts).
// 테스트 서버에서는 개발용 로그인 경로를 쓰고, 브라우저 대신 메인이 그 주소를 따라간다 (자동 테스트).
// BA_TEST_LOGIN_HOLD=1이면 아무것도 열지 않는다 (브라우저에서 끝내지 않은 채 취소하는 점검)
const testLoginPath = testSite ? process.env.BA_TEST_LOGIN_PATH : undefined
const testLoginOpen = (u: string) => (process.env.BA_TEST_LOGIN_HOLD === '1' ? Promise.resolve() : fetch(u).then(() => undefined))
const cloud = createCloudMain(testSite ?? SITE_URL, {
  // 개발 빌드는 배포된 앱과 같은 프로필 폴더를 쓰므로 로그인 세션 이름을 따로 둔다 (로그아웃이 실제 앱 세션을 지우지 않게)
  partition: app.isPackaged ? 'persist:plana-account' : 'persist:plana-account-dev',
  loginPath: testLoginPath,
  open: testLoginPath ? testLoginOpen : undefined,
})

/** 렌더러 화면의 주소 (IPC 발신자 확인용) */
const rendererUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? process.env.ELECTRON_RENDERER_URL
  : pathToFileURL(join(__dirname, '../renderer/index.html')).toString()

/**
 * OCR 학습 데이터(한국어·영어): 앱에 함께 넣어 실행 중에 내려받지 않는다. 한국어+영어 모델은 두 파일이 한 폴더에 있어야 해서,
 * 배포본은 resources/ocr 하나에 넣고, 개발 중에는 node_modules의 두 파일을 임시 폴더에 모아 쓴다
 */
const ocrLangPaths = app.isPackaged
  ? { kor: join(process.resourcesPath, 'ocr'), korEng: join(process.resourcesPath, 'ocr') }
  : (() => {
      const kor = join(app.getAppPath(), 'node_modules/@tesseract.js-data/kor/4.0.0_best_int')
      const eng = join(app.getAppPath(), 'node_modules/@tesseract.js-data/eng/4.0.0_best_int')
      const both = join(app.getPath('temp'), 'ba-plana-report-ocr')
      mkdirSync(both, { recursive: true })
      copyFileSync(join(kor, 'kor.traineddata.gz'), join(both, 'kor.traineddata.gz'))
      copyFileSync(join(eng, 'eng.traineddata.gz'), join(both, 'eng.traineddata.gz'))
      return { kor, korEng: both }
    })()


let mainWindow: BrowserWindow | null = null

/** 렌더러 주소가 맞는지: 개발 서버(http)는 출처로, 파일은 경로로 비교한다 (file: 주소의 origin은 "null"이라 쓸 수 없다) */
function isRendererUrl(url: string): boolean {
  try {
    const want = new URL(rendererUrl)
    const got = new URL(url)
    if (want.protocol !== 'file:') return got.origin === want.origin
    if (got.protocol !== 'file:') return false
    const norm = (u: URL) => {
      const p = resolve(fileURLToPath(u))
      return process.platform === 'win32' ? p.toLowerCase() : p
    }
    return norm(got) === norm(want)
  } catch {
    return false
  }
}

/** 우리 창의 최상위 화면에서 온 요청만 받는다 (다른 프레임·창이 IPC를 쓰지 못하게) */
function trusted(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !frame) return false
  const main = event.sender.mainFrame
  if (frame.processId !== main.processId || frame.routingId !== main.routingId) return false
  return isRendererUrl(frame.url)
}

function handle<A extends unknown[], T>(channel: string, fn: (...args: A) => Promise<T> | T): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    if (!trusted(event)) return { ok: false, error: '허용되지 않은 요청이에요.' }
    try {
      return { ok: true, value: await fn(...(args as A)) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
}

function registerIpc(win: BrowserWindow): void {
  handle(CH.getInfo, async (): Promise<AppInfo> => ({
    version: app.getVersion(),
    platform: 'electron',
    paths: { primary: store.primary, mirror: store.mirror, portable: paths.portable },
    mirror: { ...store.status },
    primaryWritable: store.primaryWritable,
    webStorage: null,
    dataId: await service.dataId(),
  }))
  handle(CH.getSettings, () => service.getSettings())
  handle(CH.saveSettings, async (next: Settings) => {
    const saved = await service.saveSettings(next)
    // 창 제목 표시줄과 렌더러의 prefers-color-scheme이 설정을 따르게 한다
    nativeTheme.themeSource = saved.theme.mode
    return saved
  })

  handle(CH.getRoster, () => service.getRoster())
  handle(CH.syncRoster, () =>
    service.syncRoster((done, total) => {
      if (!win.isDestroyed()) win.webContents.send(CH.rosterProgress, done, total)
    }),
  )
  handle(CH.updateStudent, (key: string, aliases: string[]) => service.updateStudent(key, { aliases }))
  handle(CH.addStudentRef, (key: string, png: Uint8Array, source: RefSource) => service.addStudentRef(key, png, source))
  handle(CH.removeStudentRef, (key: string, rel: string) => service.removeStudentRef(key, rel))

  handle(CH.getData, () => service.getData())
  handle(CH.createSeason, (name: string) => service.createSeason(name))
  handle(CH.renameSeason, (id: string, name: string) => service.renameSeason(id, name))
  handle(CH.deleteSeason, (id: string) => service.deleteSeason(id))
  handle(CH.getOfficialSeasons, () => service.getOfficialSeasons())
  handle(CH.refreshOfficialSeasons, (fresh: unknown) => service.refreshOfficialSeasons(fresh === true))
  handle(CH.ensureScratchSeason, () => service.ensureScratchSeason())
  handle(CH.moveSeasonBattles, (from: string, to: string) => {
    assertText(from, 64, '시즌')
    assertText(to, 64, '시즌')
    return service.moveSeasonBattles(from, to)
  })
  handle(CH.getSharedStats, (seasonId: string, fresh: unknown) => service.fetchSharedStats(seasonId, fresh === true))
  handle(CH.getStudentSkills, (ids: number[]) => service.getStudentSkills(ids))
  handle(CH.ensureSkillIcons, (names: string[]) => service.ensureSkillIcons(names))
  handle(CH.getStudentBond, (ids: number[]) => service.getStudentBond(ids))
  handle(CH.getStudentBirthdays, () => service.getStudentBirthdays())
  handle(CH.ensurePortraits, (ids: number[]) => service.ensurePortraits(ids))
  handle(CH.getDuty, () => service.getDuty())
  handle(CH.saveDuty, (patch: DutyPatch) => service.saveDuty(patch))
  handle(CH.getBondLog, () => service.getBondLog())
  handle(CH.grantBond, (g: BondGrant) => service.grantBond(g))
  handle(CH.getSquads, () => service.getSquads())
  handle(CH.saveSquad, (input: { id?: string; name: string; role: Role; slots: Array<string | null> }) => service.saveSquad(input))
  handle(CH.deleteSquad, (id: string) => service.deleteSquad(id))
  handle(CH.getOpponents, () => service.getOpponents())
  handle(CH.saveOpponent, (input: { id?: string; seasonId: string; name: string; note?: string }) => service.saveOpponent(input))
  handle(CH.deleteOpponent, (id: string) => service.deleteOpponent(id))
  handle(CH.mergeOpponents, (fromId: string, intoId: string) => service.mergeOpponents(fromId, intoId))
  handle(CH.linkBattle, (battleId: string, target: string | null) => service.linkBattle(battleId, target))
  handle(CH.linkBattles, (battleIds: string[], target: string | null) => service.linkBattles(battleIds, target))
  handle(CH.applyLinks, (changes: LinkChange[]) => service.applyLinks(changes))
  handle(CH.getAliasPresets, () => service.getAliasPresets())
  handle(CH.refreshAliasPresets, (fresh: unknown) => service.refreshAliasPresets(fresh === true))
  handle(CH.resetStudentAliases, (key: string) => service.resetStudentAliases(key))

  handle(CH.findFileDuplicate, (fileHash: string) => service.findFileDuplicate(fileHash))
  handle(CH.saveBattle, (input: NewBattle, image: Uint8Array | null, force: boolean) => service.saveBattle(input, image, force === true))
  handle(CH.attachBattleImage, (battleId: string, match: { fileHash: string; contentKey: string }, image: Uint8Array) => service.attachBattleImage(battleId, match, image))
  handle(CH.updateBattle, (record: BattleRecord) => service.updateBattle(record))
  handle(CH.ownUsedStudents, () => service.ownUsedStudents())
  handle(CH.updateStudentKeys, (field: 'owned' | 'favorites', on: string[], off: string[]) => service.updateStudentKeys(field, on, off))
  handle(CH.deleteBattle, (id: string) => service.deleteBattle(id))

  handle(CH.exportBackup, () => service.exportBackup(app.getVersion()))
  handle(CH.importBackup, (zip: Uint8Array) => {
    assertBytes(zip, MAX_BACKUP_BYTES, '백업 파일')
    return service.importBackup(zip)
  })

  handle(CH.ocrLine, (png: Uint8Array) => {
    assertBytes(png, 2 * 1024 * 1024, '이름 이미지')
    return ocrLine(png, ocrLangPaths.kor)
  })
  handle(CH.ocrNickname, (png: Uint8Array) => {
    assertBytes(png, 2 * 1024 * 1024, '닉네임 이미지')
    return ocrNickname(png, ocrLangPaths)
  })
  // 계정 동기화 (엔진은 렌더러, 서버 요청·로그인 창·데이터 적용은 여기)
  handle(CH.cloudRequest, (path: string, init: CloudFetchInit) => cloud.request(path, init))
  handle(CH.cloudLogin, () => cloud.login())
  handle(CH.cloudCancelLogin, () => cloud.cancelLogin())
  handle(CH.cloudClear, () => cloud.clear())
  handle(CH.syncSnapshot, () => service.syncSnapshot())
  handle(CH.syncApply, (items: unknown, opts: { reset?: unknown }) => service.applySyncPatch(normalizeSyncPatch(items), { reset: opts?.reset === true }))
  handle(CH.vaultSnapshot, () => service.vaultSnapshot())
  handle(CH.vaultApply, (items: unknown, opts: { reset?: unknown }) => service.applyVaultPatch(normalizeVaultPatch(items), { reset: opts?.reset === true }))
  handle(CH.syncPurge, () => service.purgeLocalHistory())
  handle(CH.openDataFolder, async (which: 'primary' | 'mirror') => {
    const err = await shell.openPath(which === 'mirror' ? store.mirror : store.primary)
    if (err) throw new Error(err)
  })
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    // 첫 화면이 그려지기 전 잠깐 보이는 바탕색도 테마에 맞춘다
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1220' : '#F8FAFC',
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'BA Plana Report',
    autoHideMenuBar: true,
    // 패키징된 exe는 실행 파일 아이콘을 쓴다. 개발 중에만 직접 지정
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build/icon.png') }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  // 앱 안에서 새 창은 열지 않는다. 허용한 외부 주소(커뮤니티, 배포 리포)만 기본 브라우저로 연다
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (EXTERNAL_LINKS.includes(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // 마우스 뒤로·앞으로 버튼: 화면 이동 기록(주소의 #/화면)을 오간다
  win.on('app-command', (_e, cmd) => {
    const h = win.webContents.navigationHistory
    if (cmd === 'browser-backward' && h.canGoBack()) h.goBack()
    if (cmd === 'browser-forward' && h.canGoForward()) h.goForward()
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.whenReady().then(async () => {
    if (app.isPackaged) Menu.setApplicationMenu(null)
    // 예전 이름(BA Combat, BA Tactical Analyzer)의 %APPDATA% 미러를 새 이름 위치로 옮긴 뒤 저장소를 맞춘다
    await migrateLegacyMirror(paths).catch(() => null)
    await store.init()
    nativeTheme.themeSource = (await service.getSettings()).theme.mode

    // badata://local/<상대 경로> → 데이터 폴더의 이미지 (아이콘·기준 이미지·리포트 이미지만. JSON 등은 내주지 않는다)
    protocol.handle('badata', async (req) => {
      const rel = decodeURIComponent(new URL(req.url).pathname.replace(/^\/+/, ''))
      if (!isImagePath(rel)) return new Response('forbidden', { status: 403 })
      const bytes = await store.readFile(rel).catch(() => null)
      if (!bytes) return new Response('not found', { status: 404 })
      return new Response(bytes as BodyInit, {
        headers: { 'Content-Type': contentTypeOf(rel), 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
      })
    })

    const win = createWindow()
    mainWindow = win
    registerIpc(win)
    app.on('second-instance', () => {
      if (win.isMinimized()) win.restore()
      win.focus()
    })
  })

  app.on('window-all-closed', () => {
    void disposeOcr().finally(() => app.quit())
  })
}
