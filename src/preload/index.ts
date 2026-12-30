import { contextBridge, ipcRenderer } from 'electron'
import { CH, type DesktopBridge, type IpcResult } from './api'

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>
  if (!res.ok) throw new Error(res.error)
  return res.value
}

const api: DesktopBridge['api'] = {
  getInfo: () => call(CH.getInfo),
  getSettings: () => call(CH.getSettings),
  saveSettings: (next) => call(CH.saveSettings, next),

  getRoster: () => call(CH.getRoster),
  syncRoster: () => call(CH.syncRoster),
  onRosterProgress: (cb) => {
    const listener = (_: unknown, done: number, total: number) => cb(done, total)
    ipcRenderer.on(CH.rosterProgress, listener)
    return () => ipcRenderer.removeListener(CH.rosterProgress, listener)
  },
  updateStudent: (key, aliases) => call(CH.updateStudent, key, aliases),
  addStudentRef: (key, png, source) => call(CH.addStudentRef, key, png, source),
  removeStudentRef: (key, rel) => call(CH.removeStudentRef, key, rel),

  getData: () => call(CH.getData),
  createSeason: (name) => call(CH.createSeason, name),
  renameSeason: (id, name) => call(CH.renameSeason, id, name),
  deleteSeason: (id) => call(CH.deleteSeason, id),
  getOfficialSeasons: () => call(CH.getOfficialSeasons),
  refreshOfficialSeasons: (fresh) => call(CH.refreshOfficialSeasons, fresh === true),
  ensureScratchSeason: () => call(CH.ensureScratchSeason),
  moveSeasonBattles: (from, to) => call(CH.moveSeasonBattles, from, to),
  getSharedStats: (seasonId, fresh) => call(CH.getSharedStats, seasonId, fresh === true),
  getStudentSkills: (ids) => call(CH.getStudentSkills, ids),
  ensureSkillIcons: (names) => call(CH.ensureSkillIcons, names),
  getStudentBond: (ids) => call(CH.getStudentBond, ids),
  getStudentBirthdays: () => call(CH.getStudentBirthdays),
  ensurePortraits: (ids) => call(CH.ensurePortraits, ids),
  getDuty: () => call(CH.getDuty),
  saveDuty: (patch) => call(CH.saveDuty, patch),
  getBondLog: () => call(CH.getBondLog),
  grantBond: (g) => call(CH.grantBond, g),
  getSquads: () => call(CH.getSquads),
  saveSquad: (input) => call(CH.saveSquad, input),
  deleteSquad: (id) => call(CH.deleteSquad, id),
  getOpponents: () => call(CH.getOpponents),
  saveOpponent: (input) => call(CH.saveOpponent, input),
  deleteOpponent: (id) => call(CH.deleteOpponent, id),
  mergeOpponents: (fromId, intoId) => call(CH.mergeOpponents, fromId, intoId),
  linkBattle: (battleId, target) => call(CH.linkBattle, battleId, target),
  linkBattles: (battleIds, target) => call(CH.linkBattles, battleIds, target),
  applyLinks: (changes) => call(CH.applyLinks, changes),
  getAliasPresets: () => call(CH.getAliasPresets),
  refreshAliasPresets: (fresh) => call(CH.refreshAliasPresets, fresh === true),
  resetStudentAliases: (key) => call(CH.resetStudentAliases, key),

  findFileDuplicate: (fileHash) => call(CH.findFileDuplicate, fileHash),
  saveBattle: (input, imageJpeg, force) => call(CH.saveBattle, input, imageJpeg, force ?? false),
  attachBattleImage: (battleId, match, imageJpeg) => call(CH.attachBattleImage, battleId, match, imageJpeg),
  updateBattle: (record) => call(CH.updateBattle, record),
  ownUsedStudents: () => call(CH.ownUsedStudents),
  updateStudentKeys: (field, on, off) => call(CH.updateStudentKeys, field, on, off),
  deleteBattle: (id) => call(CH.deleteBattle, id),

  exportBackup: () => call(CH.exportBackup),
  importBackup: (zip) => call(CH.importBackup, zip),

  ocrLine: (png) => call(CH.ocrLine, png),
  ocrNickname: (png) => call(CH.ocrNickname, png),
  openDataFolder: (which) => call(CH.openDataFolder, which),
}

// 계정 동기화: 엔진은 렌더러(platform/cloud.ts)가 웹과 같은 코드로 돌리고, 서버 요청·로그인 창·앱 데이터는 메인이 맡는다
const cloud: DesktopBridge['cloud'] = {
  request: (path, init) => call(CH.cloudRequest, path, init),
  login: () => call(CH.cloudLogin),
  cancelLogin: () => call(CH.cloudCancelLogin),
  clear: () => call(CH.cloudClear),
  syncSnapshot: () => call(CH.syncSnapshot),
  applySyncPatch: (items, opts) => call(CH.syncApply, items, opts ?? {}),
  getOpponents: () => call(CH.getOpponents),
  vaultSnapshot: () => call(CH.vaultSnapshot),
  applyVaultPatch: (items, opts) => call(CH.vaultApply, items, opts ?? {}),
  purgeLocalHistory: () => call(CH.syncPurge),
}

// window.api는 렌더러가 시작할 때 이것으로 조립한다 (동기화 알림·복원 준비를 붙이려고)
contextBridge.exposeInMainWorld('baDesktop', { api, cloud } satisfies DesktopBridge)
