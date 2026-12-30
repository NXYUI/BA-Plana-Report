// 설정: 화면(라이트/다크·색상 톤), 데이터 보관(Electron: BA-DATA + %APPDATA% 미러, 웹: 브라우저 저장소), 백업, 서버, 캡처 안내.
// 설정마다 한 줄(이름 · 지금 값)로 모아 두고, 누르면 그 줄 아래에 바꾸는 칸이 펼쳐진다. 펼친 줄은 이 기기에 기억한다.
// 휴대폰(사용자 결정 2026-10-21, 시안 mockups/모바일 (10-21)/09 C): 자주 쓰는 동기화·백업을 맨 위 두 칸에, 화면·인식·데이터·정보는 가운데 줄,
// 지우거나 덮어쓰는 일(로그아웃·서버 기록으로 덮어쓰기·백업에서 복원·계정 지우기)은 맨 아래 "위험 구역"에 모은다. 동작과 확인 창은 PC와 같은 훅을 쓴다.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArchiveRestore,
  Camera,
  ChevronDown,
  ChevronRight,
  Check,
  X,
  CircleCheck,
  Cloud,
  CloudDownload,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  Lock,
  LogIn,
  LogOut,
  MessagesSquare,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Star,
  Sun,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  UserRound,
  Users,
} from 'lucide-react'
import type { ServerRegion } from '../../../shared/types'
import type { AppInfo } from '../../../preload/api'
import { THEME_PRESETS, resolveTheme, type ThemeMode, type ThemePresetId, type ThemeSettings } from '../../../shared/theme'
import { useApp } from '../lib/store'
import { bytes, downloadBytes, fileStamp, shortDateTime } from '../lib/format'
import { MAX_BACKUP_BYTES } from '../../../core/backup'
import { COMMUNITY_URL, PRIVACY_URL, PROJECT_URL } from '../../../shared/constants'
import { BetaBadge, ConfirmDialog, Dialog, GitHubMark, Segmented, Spinner } from '../components/ui'
import { clearPageState } from '../lib/pageState'
import { importNicknameOcrOn, setImportNicknameOcr } from '../lib/opponentHints'
import { SharedSeasonsList } from '../components/StatsShare'
import { VaultContent, useVault, vaultSummary } from '../components/VaultSettings'
import { usePhone } from '../lib/phone'
import { updateDuty, useDuty } from '../lib/duty'
import { type DutyMode, type DutyPool, dutyFavorites } from '../../../shared/duty'

/** 긴 폴더 경로는 끝 두 단계만 ("…\폴더\BA-DATA") */
const shortPath = (p: string) => {
  const sep = p.includes('\\') ? '\\' : '/'
  const parts = p.split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…${sep}${parts.slice(-2).join(sep)}` : p
}
const OPEN_KEY = 'ba.settings.open'
const readOpen = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** 설정 한 줄: 이름과 지금 값, 누르면 아래에 바꾸는 칸 (여러 줄을 함께 펼칠 수 있다) */
function SettingRow({ id, title, value, alert = false, children }: { id: string; title: string; value: ReactNode; alert?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => readOpen().includes(id))
  // 손봐야 할 문제가 생기면 펼쳐서 안의 안내가 보이게 한다 (기억하는 펼침 상태는 바꾸지 않는다)
  useEffect(() => {
    if (alert) setOpen(true)
  }, [alert])
  const toggle = () => {
    const next = !open
    setOpen(next)
    try {
      const rest = readOpen().filter((x) => x !== id)
      localStorage.setItem(OPEN_KEY, JSON.stringify(next ? [...rest, id] : rest))
    } catch {
      // 저장소를 못 쓰면 이번 실행 동안만
    }
  }
  return (
    <section className={`setting-row ${open ? 'open' : ''}`} aria-labelledby={`set-${id}`}>
      <h3 className="setting-row-title">
        <button type="button" className="setting-row-head" aria-expanded={open} aria-controls={`set-${id}-body`} onClick={toggle}>
          <span id={`set-${id}`} className="setting-name">
            {title}
          </span>
          <span className={`setting-value ${alert ? 'warn' : ''}`}>
            {alert && <TriangleAlert size={14} aria-hidden />}
            {value}
          </span>
          <ChevronDown size={16} aria-hidden className={open ? 'chev open' : 'chev'} />
        </button>
      </h3>
      {open && (
        <div id={`set-${id}-body`} className="setting-row-body">
          {children}
        </div>
      )}
    </section>
  )
}

/** 설정 묶음 (화면 / 인식 / 데이터 / 계정·정보) */
function SettingGroup({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <div className="setting-group" role="group" aria-labelledby={`grp-${id}`}>
      <h2 id={`grp-${id}`} className="setting-group-title">
        {title}
      </h2>
      <div className="setting-list">{children}</div>
    </div>
  )
}

/** 색상 톤 견본: 라디오 그룹 (Tab 한 번으로 들어가고 방향키로 고른다) */
function PresetPicker({ value, dark, onChange }: { value: ThemePresetId; dark: boolean; onChange: (id: ThemePresetId) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const onKey = (e: KeyboardEvent, i: number) => {
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!delta) return
    e.preventDefault()
    const next = (i + delta + THEME_PRESETS.length) % THEME_PRESETS.length
    onChange(THEME_PRESETS[next].id)
    refs.current[next]?.focus()
  }
  return (
    <div className="preset-picker" role="radiogroup" aria-label="색상 톤">
      {THEME_PRESETS.map((p, i) => (
        <button
          key={p.id}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          role="radio"
          aria-checked={value === p.id}
          tabIndex={value === p.id ? 0 : -1}
          className={`preset-item ${value === p.id ? 'active' : ''}`}
          onClick={() => onChange(p.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          <span className="preset-swatch" style={{ background: p.swatch[dark ? 1 : 0] }} aria-hidden />
          {p.label}
        </button>
      ))}
    </div>
  )
}


/** 이 기기(브라우저)에서 마지막으로 백업 파일을 만든 때. 기기마다 다르므로 동기화하지 않고 이 기기 저장소에만 둔다 */
const LAST_BACKUP_KEY = 'ba.lastBackupAt'
/** 이만큼 지나면 백업을 권한다 */
const BACKUP_STALE_MS = 14 * 86_400_000
function readLastBackup(): string | null {
  try {
    const v = localStorage.getItem(LAST_BACKUP_KEY)
    return v && !Number.isNaN(Date.parse(v)) ? v : null
  } catch {
    return null
  }
}

/** 가져올 때 상대 닉네임 읽기 (이 기기에만 기억, src/renderer/src/lib/opponentHints.ts) */
function NicknameOcrRow() {
  const [on, setOn] = useState(importNicknameOcrOn)
  return (
    <SettingRow id="nickname-ocr" title="가져올 때 상대 찾기" value={on ? '닉네임·프로필로 상대 제안' : '끔'}>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked)
            setImportNicknameOcr(e.target.checked)
          }}
        />
        스크린샷을 가져올 때 상대 닉네임을 읽어 이 시즌 상대와 맞춰 보기
      </label>
      <p className="caption">
        닉네임과 프로필(대표 학생·플레이트)이 모두 맞으면 상대를 미리 골라 두고, 그 밖에는 제안만 해요. 다른 사람이면 읽은 닉네임으로 새 상대를 만들 수 있고,
        고른 상대는 저장 전에 바꿀 수 있어요. 이 시즌에 이름을 붙인 상대가 있을 때만 읽고, 익명은 제안하지 않아요.
      </p>
      <p className="caption">
        기기 안에서만 읽고, 읽은 글자는 상대를 정하거나 저장하거나 가져오기 목록에서 빼면 버려요(저장하거나 보내지 않아요). 느린 PC에서 가져오기가 버벅이면 꺼 주세요. 이 기기에만
        기억해요.
      </p>
    </SettingRow>
  )
}

/** 백업 만들기·복원 (복원은 파일을 고른 뒤 확인 창). PC 백업 줄과 휴대폰 설정이 같이 쓴다.
 * phone: 복원 확인 시트는 끝날 때까지 열어 두고, 지금 데이터를 먼저 백업하는 버튼을 둔다 */
function useBackupActions(web: boolean, phone = false) {
  const { battles, opponents, notify, reload, invalidateData, cloud: cloudState } = useApp()
  const [busy, setBusy] = useState<'export' | 'import' | null>(null)
  const [lastBackup, setLastBackup] = useState(readLastBackup)
  // 이 기기에만 있는 것: 로그인하지 않은 데스크톱은 기록 전부, 웹·로그인한 데스크톱은 상대 이름·메모와 전투 연결(서버로 보내지 않는다)
  const localOnly = web || cloudState?.user ? opponents.opponents.length > 0 || Object.keys(opponents.links).length > 0 : battles.length > 0
  const stale = !lastBackup || Date.now() - Date.parse(lastBackup) > BACKUP_STALE_MS
  const [pending, setPending] = useState<File | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const exportNow = async () => {
    setBusy('export')
    try {
      const zip = await window.api.exportBackup()
      downloadBytes(zip, `BA-Plana-Report-backup-${fileStamp()}.zip`, 'application/zip')
      notify(`백업 파일을 만들었어요 (${bytes(zip.byteLength)}).`, 'success')
      const now = new Date().toISOString()
      setLastBackup(now)
      try {
        localStorage.setItem(LAST_BACKUP_KEY, now)
      } catch {
        // 저장소를 못 쓰면 이번 실행 동안만
      }
    } catch (e) {
      notify(`백업하지 못했어요: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const importNow = async (file: File) => {
    setBusy('import')
    setResult(null)
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('백업 파일이 너무 커요 (최대 1GB).')
      const zip = new Uint8Array(await file.arrayBuffer())
      // 가져오기 화면의 일괄 저장이 돌고 있으면 멈추게 하고, 이미지 캐시도 새로 받게 한다
      invalidateData()
      let r: Awaited<ReturnType<typeof window.api.importBackup>>
      try {
        r = await window.api.importBackup(zip)
      } finally {
        // 실패해서 되돌렸어도 화면은 저장소에 있는 그대로 다시 읽는다
        invalidateData()
        await reload()
      }
      setResult(`기록 ${r.battles}건을 복원했어요.` + (r.previousSavedTo ? ` 복원 전 데이터는 ${r.previousSavedTo} 폴더에 옮겨 두었어요.` : ''))
      notify('백업을 복원했어요.', 'success')
    } catch (e) {
      notify(`복원하지 못했어요: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(null)
    }
  }

  const parts = (
    <>
      <input
        ref={fileInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) setPending(f)
        }}
      />
      <ConfirmDialog
        open={!!pending}
        title="백업에서 복원"
        danger
        confirmLabel="복원"
        message={
          <>
            <p>
              <strong>{pending?.name}</strong>의 내용으로 지금 데이터(기록 <span className="num">{battles.length}</span>건)를 통째로 바꿔요.
            </p>
            {web ? (
              <p className="notice warn">지금 데이터는 지워지고 되돌릴 수 없어요. 필요하면 먼저 백업 파일을 만들어 두세요.</p>
            ) : (
              <p className="caption">지금 데이터는 지우지 않고 데이터 폴더 안의 before-restore 폴더로 옮겨 둬요.</p>
            )}
            {phone && (
              <div className="notice pdelete-first">
                <Download size={14} aria-hidden />
                <span>지금 데이터를 먼저 받아 둘까요?</span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => void exportNow()}>
                  {busy === 'export' && <Spinner />}
                  백업 만들기
                </button>
              </div>
            )}
          </>
        }
        onConfirm={() => (pending ? importNow(pending) : undefined)}
        waitFor={phone}
        onClose={() => setPending(null)}
      />
    </>
  )
  return { busy, lastBackup, stale, localOnly, result, exportNow, pick: () => fileInput.current?.click(), parts }
}

function BackupSection({ web }: { web: boolean }) {
  const { busy, lastBackup, stale, localOnly, result, exportNow, pick, parts } = useBackupActions(web)
  return (
    <SettingRow
      id="backup"
      title="백업"
      value={lastBackup ? `마지막 백업 ${shortDateTime(lastBackup)}` : '아직 백업하지 않음'}
      alert={localOnly && stale}
    >
      <p className="caption">
        기록·학생 명부·별칭·기준 이미지·설정과 대전 분석의 상대 정리를 ZIP 파일 하나로 저장해요. 다른 PC나 {web ? '데스크톱 앱' : '웹 버전'}으로 옮길 때도 써요.
      </p>
      <p className="caption">
        {web
          ? '대전 분석의 상대 이름·메모와 전투 연결은 "상대 기록 동기화"를 켜지 않으면 이 브라우저에만 있어서, 로그인해도 다른 기기·브라우저로 옮겨지지 않아요. 백업 파일로 지켜 주세요.'
          : '데스크톱 앱의 기록은 이 PC의 BA-DATA 폴더에 있어요. 로그인하면 계정과도 동기화하지만, 스크린샷과 대전 분석의 상대 이름·메모("상대 기록 동기화"를 켜지 않았을 때)는 이 PC에만 있어요. 가끔 백업 파일을 만들어 다른 곳에 두세요.'}
        {localOnly && stale && ` ${lastBackup ? '마지막 백업이 2주 넘게 지났어요.' : '아직 백업 파일을 만든 적이 없어요.'}`}
      </p>
      <div className="settings-actions">
        <button type="button" className="btn btn-primary" onClick={() => void exportNow()} disabled={!!busy}>
          {busy === 'export' ? <Spinner /> : <Download size={16} aria-hidden />}
          백업 파일 만들기
        </button>
        <button type="button" className="btn btn-secondary" onClick={pick} disabled={!!busy}>
          {busy === 'import' ? <Spinner /> : <ArchiveRestore size={16} aria-hidden />}
          백업에서 복원
        </button>
      </div>
      {result && (
        <p className="notice" role="status">
          <CircleCheck size={14} aria-hidden />
          {result}
        </p>
      )}
      {parts}
    </SettingRow>
  )
}

/**
 * 웹 계정 동작(동기화·서버 기록 가져오기·로그아웃·서버 데이터 받기·계정 삭제)과 그 확인 창. PC 계정 줄과 휴대폰 설정이 같이 쓴다.
 * phone: 계정 삭제 확인에 지워지는 것·남는 것을 나눠 보여 준다 (시안 09 C)
 */
function useCloudActions(phone = false, backupFirst?: { run: () => void; busy: boolean }) {
  const { cloud: state, notify, battles, invalidateData } = useApp()
  const cloud = window.api.cloud
  const [busy, setBusy] = useState<'sync' | 'logout' | 'export' | 'delete' | 'switch' | 'pull' | null>(null)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [pullOpen, setPullOpen] = useState(false)
  const [pullMode, setPullMode] = useState<'merge' | 'replace'>('merge')
  const [clearLocal, setClearLocal] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'switch' | null>(null)

  const run = async (what: NonNullable<typeof busy>, job: () => Promise<void>) => {
    setBusy(what)
    try {
      await job()
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }
  const exportServer = () =>
    void run('export', async () => {
      downloadBytes(await cloud!.exportServerData(), `BA-Plana-Report-server-data-${fileStamp()}.json`, 'application/json')
    })
  const openPull = (mode: 'merge' | 'replace') => {
    setPullMode(mode)
    setPullOpen(true)
  }
  const deleteMessage = phone ? (
    <div className="pdelete">
      <p>
        서버에 저장된 <strong>{state?.user?.name}</strong> 계정의 기록을 모두 지우고 로그아웃해요. <strong>되돌릴 수 없어요.</strong>
      </p>
      <div className="pdelete-box">
        <p className="pdelete-head lose">지워지는 것 · 서버</p>
        <ul>
          <li>
            <X size={14} aria-hidden />
            시즌과 전투 기록
          </li>
          <li>
            <X size={14} aria-hidden />
            별칭 · 설정 · 내 부대
          </li>
          <li>
            <X size={14} aria-hidden />
            Discord 표시 이름과 로그인 연결
          </li>
        </ul>
        <p className="pdelete-head win">남는 것 · 이 기기</p>
        <ul>
          <li>
            <Check size={14} aria-hidden />
            이 브라우저의 기록 <strong className="num">{battles.length}</strong>판과 스크린샷
          </li>
          <li>
            <Check size={14} aria-hidden />
            상대 이름·메모, 전투 연결 (원래 이 기기에만 있어요)
          </li>
        </ul>
      </div>
      <div className="notice pdelete-first">
        <Download size={14} aria-hidden />
        <span>먼저 받아 둘까요?</span>
        <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy} onClick={exportServer}>
          {busy === 'export' ? <Spinner /> : null}
          서버 데이터 받기
        </button>
      </div>
    </div>
  ) : (
    <>
      <p>서버에 저장된 이 계정의 기록을 모두 지우고 로그아웃해요. 되돌릴 수 없어요.</p>
      <p className="caption">이 기기의 기록은 그대로 남아요. 필요하면 먼저 서버 데이터를 내려받아 두세요.</p>
    </>
  )

  const dialogs =
    cloud && state ? (
      <>
        <Dialog
          open={pullOpen}
          title="서버 기록 가져오기"
          busy={busy === 'pull'}
          onClose={() => setPullOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setPullOpen(false)} disabled={busy === 'pull'}>
                취소
              </button>
              <button
                type="button"
                className={`btn ${pullMode === 'replace' ? 'btn-danger' : 'btn-primary'}`}
                disabled={busy === 'pull'}
                onClick={() =>
                  void run('pull', async () => {
                    await cloud.pullFromServer(pullMode)
                    // 덮어쓰면 이 기기 기록이 통째로 바뀐다: 화면마다 기억한 검색·선택을 버린다
                    if (pullMode === 'replace') clearPageState()
                    setPullOpen(false)
                  })
                }
              >
                {busy === 'pull' ? <Spinner /> : <CloudDownload size={16} aria-hidden />}
                {pullMode === 'replace' ? '덮어쓰기' : '합치기'}
              </button>
            </>
          }
        >
          {phone && pullMode === 'replace' && backupFirst && (
            <div className="notice warn pdelete-first">
              <Download size={14} aria-hidden />
              <span>이 기기 기록을 먼저 받아 둘까요?</span>
              <button type="button" className="btn btn-secondary btn-sm" disabled={backupFirst.busy || busy === 'pull'} onClick={backupFirst.run}>
                {backupFirst.busy && <Spinner />}
                백업 만들기
              </button>
            </div>
          )}
          <fieldset className="choice-group" disabled={busy === 'pull'}>
            <legend className="visually-hidden">가져오는 방식</legend>
            <label className={`choice ${pullMode === 'merge' ? 'selected' : ''}`}>
              <input type="radio" name="pull-mode" value="merge" checked={pullMode === 'merge'} onChange={() => setPullMode('merge')} />
              <span>
                <strong>합치기</strong>
                <span className="caption">
                  이 기기와 서버의 기록을 합쳐요. 같은 기록이 양쪽에서 다르면 서버 쪽을 따르고, 이 기기에만 있는 기록은 서버에도 올려요.
                </span>
              </span>
            </label>
            <label className={`choice ${pullMode === 'replace' ? 'selected danger' : ''}`}>
              <input type="radio" name="pull-mode" value="replace" checked={pullMode === 'replace'} onChange={() => setPullMode('replace')} />
              <span>
                <strong>덮어쓰기</strong>
                <span className="choice-desc">이 기기의 기록과 별칭을 지우고 서버의 기록으로 바꿔요.</span>
                <span className="choice-warn">이 기기에만 있던 기록은 사라지고 되돌릴 수 없어요. 필요하면 먼저 백업 파일을 만들어 두세요.</span>
              </span>
            </label>
          </fieldset>
        </Dialog>

        <Dialog
          open={logoutOpen}
          title="로그아웃"
          busy={busy === 'logout'}
          onClose={() => setLogoutOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setLogoutOpen(false)} disabled={busy === 'logout'}>
                취소
              </button>
              <button
                type="button"
                className={`btn ${clearLocal ? 'btn-danger' : 'btn-primary'}`}
                disabled={busy === 'logout'}
                onClick={() =>
                  void run('logout', async () => {
                    // 이 기기 기록을 지우면 데이터가 통째로 바뀐다: 기다리던 보유 학생·즐겨찾기 저장 등이 앞 계정 값을 다시 쓰지 않게
                    if (clearLocal) invalidateData()
                    await cloud.logout(clearLocal)
                    setLogoutOpen(false)
                    setClearLocal(false)
                  })
                }
              >
                {busy === 'logout' ? <Spinner /> : <LogOut size={16} aria-hidden />}
                로그아웃
              </button>
            </>
          }
        >
          <p>서버의 기록은 그대로 남고, 다시 로그인하면 이어서 동기화해요.</p>
          <label className="check">
            <input type="checkbox" checked={clearLocal} onChange={(e) => setClearLocal(e.target.checked)} />이 기기의 기록도 지우기 (공용 PC에서 권장)
          </label>
          {clearLocal && window.api.platform === 'electron' && (
            <p className="caption">지금 데이터 폴더와 미러 폴더에 남은 직전 판(.bak)·임시 파일·복원 전 보관 폴더도 함께 지워요. 옮겨 둔 다른 데이터 폴더는 남겨요.</p>
          )}
        </Dialog>

        <ConfirmDialog
          open={confirm === 'delete'}
          title={phone ? '계정 지우기' : '계정 삭제'}
          danger
          confirmLabel="계정과 서버 기록 삭제"
          message={deleteMessage}
          onConfirm={() => run('delete', () => cloud.deleteAccount())}
          waitFor={phone}
          onClose={() => setConfirm(null)}
        />
        <ConfirmDialog
          open={confirm === 'switch'}
          title="이 계정 기록으로 바꾸기"
          danger
          confirmLabel="이 기기 기록 지우고 받기"
          message={<p>이 기기의 기록과 별칭을 지우고 {state.user?.name} 계정의 기록으로 채워요. 지운 기록은 되돌릴 수 없어요.</p>}
          onConfirm={() => run('switch', () => cloud.useThisAccount())}
          waitFor={phone}
          onClose={() => setConfirm(null)}
        />
      </>
    ) : null
  return { cloud, state, busy, run, exportServer, openPull, openLogout: () => setLogoutOpen(true), ask: setConfirm, dialogs }
}

/** 웹: Discord 로그인·서버 동기화 */
function CloudSection({ web }: { web: boolean }) {
  const { cloud, state, busy, run, exportServer, openPull, openLogout, ask, dialogs } = useCloudActions()
  if (!cloud || !state || state.status === 'off') return null
  const here = web ? '이 브라우저' : '이 PC'
  const signedIn = !!state.user && state.status !== 'signed-out'
  const synced = state.lastSyncedAt
    ? ` · ${new Date(state.lastSyncedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 동기화`
    : ''
  // 접힌 줄에도 문제를 먼저 보여 준다: 계정 불일치 > 동기화 실패 > 올리지 못한 기록
  const problem = !signedIn
    ? null
    : state.status === 'account-mismatch'
      ? '다른 계정의 기록이 있어요 · 확인 필요'
      : state.status === 'error'
        ? '동기화 실패 · 다시 시도해 주세요'
        : state.limited > 0
          ? `서버 한도로 ${state.limited}건을 올리지 못했어요`
          : null
  // 앱은 기본 브라우저로 사이트의 안내를 연다 (허용한 외부 주소)
  const privacy = (
    <a href={web ? '/privacy.html' : PRIVACY_URL} target="_blank" rel="noopener noreferrer">
      개인정보 안내
    </a>
  )

  return (
    <SettingRow
      id="cloud"
      title="계정과 동기화"
      value={problem ? `${state.user?.name ?? ''} · ${problem}` : signedIn ? `Discord · ${state.user?.name ?? ''}${synced}` : `로그인하지 않음 · ${here}에만 저장`}
      alert={!!problem}
    >
      {!signedIn ? (
        <>
          <p className="caption">
            Discord로 로그인하면 기록이 서버에도 저장돼요. {web ? '브라우저를 초기화하거나 다른 기기에서 열어도' : 'PC를 바꾸거나 웹 버전·휴대폰에서 열어도'} 로그인하면 그대로 이어서 쓸 수 있어요.
            로그인하지 않아도 지금처럼 {here}에 저장해서 쓸 수 있어요.
          </p>
          <ul className="tips">
            <li>
              <strong>서버에 올리는 것</strong>: 시즌, 전투 기록(학생·딜량·공격/방어·승패), 별칭, 설정(보유 학생·즐겨찾기 포함), 내 부대(이름·역할·편성), 인연 기록(당번·말 걸기·선물·생일 축하한 학생과 날짜), Discord 표시 이름. Discord 사용자 ID는 되돌릴 수 없는 값으로 바꿔서만 저장해요
            </li>
            <li>
              <strong>켰을 때만 잠가 올리는 것</strong>: 상대 이름·메모와 전투 연결. &quot;상대 기록 동기화&quot;를 켜면 이 기기 안에서 잠가 올리고, 서버에 저장된 사본은 운영자도 읽을 수 없어요
            </li>
            <li>
              <strong>올리지 않는 것</strong>: 스크린샷과 이미지, 이메일
            </li>
          </ul>
          {state.signingIn && !web ? (
            // 앱: 기본 브라우저에서 Discord 확인을 마치면 돌아온다 (main/cloud.ts)
            <div className="notice" role="status">
              <Spinner />
              <span>
                브라우저에서 Discord 로그인을 마쳐 주세요. 로그인된 Discord 계정이 맞는지 확인하고 승인하면 이 앱으로 돌아와요.
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => cloud.cancelLogin()}>
                취소
              </button>
            </div>
          ) : (
            <div className="settings-actions">
              <button type="button" className="btn btn-primary" onClick={() => cloud.login()}>
                <LogIn size={16} aria-hidden />
                Discord로 로그인
              </button>
              {privacy}
            </div>
          )}
          {!web && !state.signingIn && <p className="caption">기본 브라우저가 열려요. 브라우저에서 승인하면 이 앱에 로그인돼요.</p>}
        </>
      ) : state.status === 'account-mismatch' ? (
        <>
          <div className="notice warn" role="alert">
            <TriangleAlert size={14} aria-hidden />
            <span>
              이 기기에는 다른 계정으로 동기화하던 기록이 있어요. <strong>{state.user?.name}</strong> 계정으로 쓰려면 이 기기의 기록을 지우고 이 계정의 기록을 받아야
              해요. 필요하면 아래 백업에서 먼저 백업 파일을 만들어 두세요.
            </span>
          </div>
          <div className="settings-actions">
            <button type="button" className="btn btn-danger" disabled={!!busy} onClick={() => ask('switch')}>
              {busy === 'switch' ? <Spinner /> : <RefreshCw size={16} aria-hidden />}이 계정 기록으로 바꾸기
            </button>
            <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={() => void run('logout', () => cloud.logout(false))}>
              <LogOut size={16} aria-hidden />
              로그아웃
            </button>
          </div>
        </>
      ) : (
        <>
          <dl className="kv">
            <dt>계정</dt>
            <dd>
              <Cloud size={14} aria-hidden />
              {state.user?.name} (Discord)
            </dd>
            <dt>마지막 동기화</dt>
            <dd role="status">
              {state.status === 'syncing' ? '동기화 중…' : state.lastSyncedAt ? new Date(state.lastSyncedAt).toLocaleString('ko-KR') : '아직 안 함'}
              {state.status === 'error' && <span className="badge badge-lose">실패</span>}
            </dd>
          </dl>
          {state.limited > 0 && (
            <p className="notice warn" role="alert">
              <TriangleAlert size={14} aria-hidden />
              서버 저장 한도에 걸려 기록 {state.limited}건을 올리지 못했어요. 이 기기에는 그대로 있어요.
            </p>
          )}
          <div className="settings-actions">
            <button type="button" className="btn btn-primary" disabled={!!busy || state.status === 'syncing'} onClick={() => void run('sync', () => cloud.syncNow())}>
              {busy === 'sync' || state.status === 'syncing' ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
              지금 동기화
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!!busy || state.status === 'syncing'}
              onClick={() => openPull('merge')}
            >
              <CloudDownload size={16} aria-hidden />
              서버 기록 가져오기
            </button>
            <button type="button" className="btn btn-secondary" disabled={!!busy} onClick={openLogout}>
              <LogOut size={16} aria-hidden />
              로그아웃
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!!busy}
              onClick={exportServer}
            >
              {busy === 'export' ? <Spinner /> : <Download size={16} aria-hidden />}
              서버 데이터 파일로 받기
            </button>
            <button type="button" className="btn btn-ghost danger-text" disabled={!!busy} onClick={() => ask('delete')}>
              <Trash2 size={16} aria-hidden />
              계정 삭제
            </button>
          </div>
          <p className="caption">
            같은 기록을 두 기기에서 고치면 나중에 동기화한 쪽이 남고, 지운 기록은 고친 기록보다 우선해요. 스크린샷 이미지는 각 기기에만 있어요. {privacy}
          </p>
          <h3>공유 통계에 보태는 시즌</h3>
          <SharedSeasonsList />
        </>
      )}

      {dialogs}
    </SettingRow>
  )
}

/** 웹: 상대 기록 동기화 (기기 안에서 잠가 올리는 금고, components/VaultSettings.tsx) */
function VaultRow() {
  const { view } = useVault()
  const cloud = window.api.cloud
  if (!cloud || cloud.getState().status === 'off') return null
  const s = vaultSummary(view)
  return (
    <SettingRow id="vault" title="상대 기록 동기화" value={s.text} alert={s.warn}>
      <VaultContent />
    </SettingRow>
  )
}

function ElectronStorage({ info }: { info: AppInfo }) {
  const { notify } = useApp()
  const open = async (which: 'primary' | 'mirror') => {
    try {
      await window.api.openDataFolder(which)
    } catch (e) {
      notify(`폴더를 열지 못했어요: ${(e as Error).message}`, 'error')
    }
  }
  if (!info.paths) return null
  return (
    <SettingRow id="data" title="데이터 폴더" value={<code className="path">{shortPath(info.paths.primary)}</code>}>
      <p className="caption">모든 기록은 두 곳에 함께 저장돼요. 한쪽이 지워져도 다른 쪽에서 복원할 수 있어요.</p>
      <dl className="kv wide">
        <dt>기본 {info.paths.portable ? '(실행 파일 옆)' : ''}</dt>
        <dd>
          <code className="path">{info.paths.primary}</code>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void open('primary')}>
            <FolderOpen size={14} aria-hidden />
            열기
          </button>
        </dd>
        <dt>미러 (%APPDATA%)</dt>
        <dd>
          <code className="path">{info.paths.mirror}</code>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void open('mirror')}>
            <FolderOpen size={14} aria-hidden />
            열기
          </button>
        </dd>
      </dl>
      {!info.primaryWritable && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          실행 파일 옆 폴더에 쓸 수 없어서 %APPDATA% 폴더만 쓰고 있어요. 쓰기 가능한 폴더로 실행 파일을 옮겨 주세요.
        </p>
      )}
      {info.mirror?.restoredFromMirror && (
        <p className="notice" role="status">
          <CircleCheck size={14} aria-hidden />
          실행 파일 옆 데이터가 없어서 %APPDATA%의 미러에서 복원했어요.
        </p>
      )}
      {info.mirror?.lastError && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {info.mirror.lastError}
        </p>
      )}
    </SettingRow>
  )
}

/** 데이터 보관 내용 (PC 줄·휴대폰 시트) */
function WebStorageContent({ info }: { info: AppInfo }) {
  const { refreshInfo, notify, cloud } = useApp()
  const synced = !!cloud?.user && cloud.status !== 'signed-out' && cloud.status !== 'account-mismatch'
  const ws = info.webStorage
  if (!ws) return null
  const askPersist = async () => {
    try {
      const ok = (await navigator.storage?.persist?.()) ?? false
      await refreshInfo()
      notify(
        ok ? '브라우저가 데이터를 지우지 않고 보관하기로 했어요.' : '브라우저가 요청을 받아 주지 않았어요. 백업 파일을 자주 만들어 두세요.',
        ok ? 'success' : 'info',
      )
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  return (
    <>
      <p className="caption">
        {synced
          ? '기록은 이 브라우저에도 저장하고, 로그인한 계정으로 서버와 동기화해요. 스크린샷 이미지와 기준 이미지는 이 브라우저에만 있어요.'
          : '로그인하지 않으면 기록을 이 브라우저 안에만 저장하고 서버로 보내지 않아요. 브라우저의 사이트 데이터를 지우거나 다른 브라우저·기기에서 열면 보이지 않으니, 백업 파일을 만들어 두거나 로그인해 주세요.'}
      </p>
      <dl className="kv">
        <dt>사용 중</dt>
        <dd className="num">
          <HardDrive size={14} aria-hidden />
          {bytes(ws.usageBytes)}
          {ws.quotaBytes ? ` / ${bytes(ws.quotaBytes)}` : ''}
        </dd>
        <dt>보관 방식</dt>
        <dd>{ws.persisted ? '지우지 않고 보관' : '공간이 부족하면 브라우저가 지울 수 있음'}</dd>
      </dl>
      {!ws.persisted && (
        <div className="notice warn notice-action" role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>브라우저에 데이터를 지우지 말아 달라고 요청할 수 있어요. 받아 주지 않으면 백업 파일을 자주 만들어 두세요.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void askPersist()}>
            보관 요청
          </button>
        </div>
      )}
    </>
  )
}

function WebStorage({ info }: { info: AppInfo }) {
  const ws = info.webStorage
  if (!ws) return null
  return (
    <SettingRow id="data" title="데이터 보관" value={`${bytes(ws.usageBytes)} 사용 · ${ws.persisted ? '지우지 않고 보관' : '브라우저가 지울 수 있음'}`}>
      <WebStorageContent info={info} />
    </SettingRow>
  )
}

/** 테마 · 색상 톤 고르기 (PC 줄·휴대폰 시트) */
function ThemeEditor({ web }: { web: boolean }) {
  const { settings, saveSettings } = useApp()
  const setTheme = (patch: Partial<ThemeSettings>) => void saveSettings({ ...settings, theme: { ...settings.theme, ...patch } })
  // 견본은 지금 보이는 모드의 색으로 (설정이 막 바뀐 렌더에서도 맞도록 DOM 대신 설정에서 계산)
  const isDark = resolveTheme(settings.theme.mode, window.matchMedia('(prefers-color-scheme: dark)').matches) === 'dark'
  return (
    <>
      <div className="field">
        <span className="field-label">테마</span>
        <Segmented<ThemeMode>
          label="테마"
          value={settings.theme.mode}
          onChange={(mode) => setTheme({ mode })}
          options={[
            { value: 'system', label: web ? '시스템 설정 따라가기' : 'Windows 설정 따라가기', icon: <Monitor size={14} aria-hidden /> },
            { value: 'light', label: '라이트', icon: <Sun size={14} aria-hidden /> },
            { value: 'dark', label: '다크', icon: <Moon size={14} aria-hidden /> },
          ]}
        />
      </div>
      <div className="field">
        <span className="field-label">색상 톤</span>
        <PresetPicker value={settings.theme.preset} dark={isDark} onChange={(preset) => setTheme({ preset })} />
        <p className="caption">버튼·선택 표시·승률 막대 색이 바뀌어요. 승패·공격/방어 색은 그대로예요.</p>
      </div>
    </>
  )
}

/** 테마 줄의 지금 값 (short: 휴대폰 줄의 짧은 값 "시스템 · 파랑") */
function themeValue(theme: ThemeSettings, web: boolean, short = false): string {
  const mode =
    theme.mode === 'system' ? (short ? '시스템' : web ? '시스템 설정 따라가기' : 'Windows 설정 따라가기') : theme.mode === 'light' ? '라이트' : '다크'
  return `${mode} · ${THEME_PRESETS.find((p) => p.id === theme.preset)?.label ?? ''}`
}

/** 테마 · 색상 톤 */
function ThemeRow({ web }: { web: boolean }) {
  const { settings } = useApp()
  return (
    <SettingRow id="look" title="테마 · 색상 톤" value={themeValue(settings.theme, web)}>
      <ThemeEditor web={web} />
    </SettingRow>
  )
}

/** 당번 (사이드바 메뉴 아래의 학생, components/Duty.tsx): 열 때마다 바뀜 / 직접 고름 / 끔 */
function DutyEditor() {
  const { roster, settings } = useApp()
  const phone = usePhone()
  const { duty, student } = useDuty()
  const [error, setError] = useState<string | null>(null)
  const save = (patch: Parameters<typeof updateDuty>[0]) => {
    setError(null)
    updateDuty(patch).catch((e: unknown) => setError((e as Error).message))
  }
  const released = roster.students.filter((s) => s.released[settings.server])
  const sorted = [...(released.length ? released : roster.students)].sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  const ownedSet = !!settings.owned?.length
  const favorites = dutyFavorites(roster.students, settings)
  if (!duty) return <Spinner label="읽는 중…" />
  return (
    <div className="duty-settings">
      <Segmented<DutyMode>
        label="당번"
        value={duty.mode}
        onChange={(mode) => save(mode === 'fixed' ? { mode, key: duty.key ?? student?.key ?? null } : { mode })}
        options={[
          { value: 'random', label: '열 때마다 바뀜' },
          { value: 'fixed', label: '직접 고르기' },
          { value: 'off', label: '보이지 않게' },
        ]}
      />
      {duty.mode === 'random' && favorites.length > 0 && (
        <p className="duty-fav-note">
          <Star size={16} aria-hidden fill="currentColor" />
          <span>
            즐겨찾기한 학생 {favorites.length}명 중에서 서요: {favorites.slice(0, 5).map((s) => s.name).join(', ')}
            {favorites.length > 5 ? ` 외 ${favorites.length - 5}명` : ''}
          </span>
        </p>
      )}
      {duty.mode === 'random' && (
        <div className="field narrow-field">
          <label htmlFor="duty-pool">{favorites.length ? '즐겨찾기를 모두 빼면 누가 서나요' : '누가 당번을 서나요'}</label>
          <select id="duty-pool" className="select" value={duty.pool} onChange={(e) => save({ pool: e.target.value as DutyPool })}>
            <option value="owned">보유 학생 중에서</option>
            <option value="all">모든 학생 중에서</option>
          </select>
          {duty.pool === 'owned' && !ownedSet && <p className="caption">학생 명부에서 보유 학생을 정하기 전에는 모든 학생 중에서 골라요.</p>}
          {!favorites.length && <p className="caption">학생 명부, 당번 크게 보기, 학생 뽑기 결과에서 즐겨찾기(별)를 누르면 그 학생들 중에서만 서요.</p>}
        </div>
      )}
      {duty.mode === 'fixed' && (
        <div className="field narrow-field">
          <label htmlFor="duty-student">당번 학생</label>
          <select id="duty-student" className="select" value={duty.key ?? ''} onChange={(e) => save({ key: e.target.value || null })}>
            {!duty.key && <option value="">학생을 골라 주세요</option>}
            {sorted.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <p className="caption">
        {duty.mode === 'off'
          ? `${phone ? '위쪽 막대와 가져오기 첫 화면에' : '사이드바 메뉴 아래에'} 당번이 없어요. 이긴 판을 저장할 때의 학생 카드, 모모톡, 빈 화면의 당번도 보이지 않아요.`
          : `${
              phone
                ? '위쪽 막대 오른쪽과 가져오기 첫 화면에 서 있어요. 얼굴을 누르면 말풍선이 열리고, 말풍선을 누르면 닫혀요. "크게"를 누르면 화면 전체로 봐요.'
                : '사이드바 메뉴 아래에 서 있어요. 누르면 다음 대사, "크게"를 누르면 화면 전체로 봐요.'
            } 열 때마다(새로고침하면) 다른 학생이 서고, 그날 처음 열 때는 오늘이 생일인 학생이 먼저예요. 기록이 없는 화면과 스크린샷을 읽는 동안에도 나오고, 이긴 판을 저장하면 그 판 내 부대의 학생이 승리 대사를 해요.${student ? ` 지금 당번: ${student.name}` : ''}`}
      </p>
      <p className="caption">
        학생 일러스트·프로필·대사는 SchaleDB에서 처음 볼 때 받아 이 기기에 둬요(대사는 글자만, 음성은 쓰지 않아요). Blue Archive와 학생 그림·대사의 권리는
        NEXON Games에 있어요. 당번 설정은 이 기기에만 두고 백업·동기화에는 넣지 않아요. 즐겨찾기는 보유 학생처럼 백업·동기화해요.
      </p>
    </div>
  )
}

/** 당번 줄의 값 (PC 설정 줄, 휴대폰 설정 줄) */
function useDutyValue(): string {
  const { roster, settings } = useApp()
  const { duty, student } = useDuty()
  const favorites = dutyFavorites(roster.students, settings).length
  return !duty
    ? ''
    : duty.mode === 'off'
      ? '보이지 않게'
      : duty.mode === 'fixed'
        ? `직접 고름 · ${student?.name ?? '학생 없음'}`
        : `열 때마다 바뀜${favorites ? ` · 즐겨찾기 ${favorites}명` : ''}${student ? ` · 지금 ${student.name}` : ''}`
}

function DutyRow() {
  const value = useDutyValue()
  return (
    <SettingRow id="duty" title="당번" value={value}>
      <DutyEditor />
    </SettingRow>
  )
}

function ServerEditor() {
  const { settings, saveSettings } = useApp()
  return (
    <div className="field narrow-field">
        <label htmlFor="server">이 서버에 출시된 학생만 후보로 비교해요</label>
        <select id="server" className="select" value={settings.server} onChange={(e) => void saveSettings({ ...settings, server: e.target.value as ServerRegion })}>
          <option value="global">글로벌 (한국 포함)</option>
          <option value="jp">일본</option>
        </select>
      </div>
  )
}

function ServerRow() {
  const { settings } = useApp()
  return (
    <SettingRow id="server" title="인식 대상 서버" value={settings.server === 'jp' ? '일본' : '글로벌 (한국 포함)'}>
      <ServerEditor />
    </SettingRow>
  )
}

function TipsList() {
  return (
      <ul className="tips">
        <li>전술 대회 → 대전 이력 → <strong>리포트</strong> 버튼을 눌러 나오는 상세 화면을 캡처해 주세요. 목록 화면에는 편성이 없어요.</li>
        <li>디스코드 오버레이를 끄고 캡처해 주세요. 초상화나 글자를 가리면 인식이 틀릴 수 있어요.</li>
        <li>창 모드(16:9, 4:3)와 전체 화면 모두 괜찮아요. 창이 작을수록 글자가 작아지니 가능하면 큰 창에서 찍어 주세요.</li>
        <li>왼쪽이 항상 캡처한 본인, 오른쪽이 상대예요. 공격·방어는 칼·방패 아이콘으로 판별해요.</li>
      </ul>
  )
}

function TipsRow() {
  return (
    <SettingRow id="tips" title="캡처 안내" value="리포트 상세 화면 · 오버레이 끄기 · 16:9·4:3 모두 괜찮아요">
      <TipsList />
    </SettingRow>
  )
}

function CommunityContent() {
  return (
    <>
      <p className="caption">
        {COMMUNITY_URL
          ? '공지, 질문, 버그 제보는 Discord 서버에서 받아요. 스크린샷을 올릴 때는 상대 닉네임을 가려 주세요.'
          : '질문이나 버그 제보는 GitHub 저장소를 이용해 주세요. 스크린샷을 올릴 때는 상대 닉네임을 가려 주세요.'}
      </p>
      <div className="settings-actions">
        {COMMUNITY_URL && (
          <a className="btn btn-secondary" href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer">
            <MessagesSquare size={16} aria-hidden />
            Discord 서버 참여
            <ExternalLink size={14} aria-hidden />
          </a>
        )}
        <a className="btn btn-ghost" href={PROJECT_URL} target="_blank" rel="noopener noreferrer">
          <GitHubMark size={16} />
          내려받기·사용 안내 (GitHub)
          <ExternalLink size={14} aria-hidden />
        </a>
      </div>
    </>
  )
}

function CommunityRow() {
  return (
    <SettingRow id="community" title="커뮤니티와 문의" value={COMMUNITY_URL ? 'Discord 서버 · GitHub' : 'GitHub'}>
      <CommunityContent />
    </SettingRow>
  )
}

function VersionRow({ info }: { info: AppInfo }) {
  return (
    <div className="setting-row static">
      <span className="setting-name">버전</span>
      <span className="setting-value version-value">
        <span className="num">{info.version}</span>
        <BetaBadge />
      </span>
    </div>
  )
}

export function SettingsPage() {
  const { info } = useApp()
  const phone = usePhone()
  const web = info?.platform === 'web'
  if (phone) return <SettingsPhone web={web} />

  return (
    <div className="page settings-list">
      <h1 className="visually-hidden">설정</h1>

      <SettingGroup id="look" title="화면">
        <ThemeRow web={web} />
        <DutyRow />
      </SettingGroup>

      <SettingGroup id="recognize" title="인식">
        <ServerRow />
        <NicknameOcrRow />
        <TipsRow />
      </SettingGroup>

      <SettingGroup id="data" title="데이터">
        {info && (web ? <WebStorage info={info} /> : <ElectronStorage info={info} />)}
        <BackupSection web={web} />
      </SettingGroup>

      <SettingGroup id="about" title="계정 · 정보">
        <CloudSection web={web} />
        <VaultRow />
        <CommunityRow />
        {info && <VersionRow info={info} />}
      </SettingGroup>
    </div>
  )
}

const DAY_MS = 86_400_000

/** 휴대폰 "계정" 시트: 동기화·로그아웃·삭제는 위 칸과 위험 구역에 있으므로 여기는 계정 정보·서버 데이터 받기·공유 시즌·개인정보 안내 */
function PhoneAccountContent({ c }: { c: ReturnType<typeof useCloudActions> }) {
  const state = c.state!
  const signedIn = !!state.user && state.status !== 'signed-out'
  const privacy = (
    <a href="/privacy.html" target="_blank" rel="noopener noreferrer">
      개인정보 안내
    </a>
  )
  return (
    <div className="pfilter-form">
      {!signedIn ? (
        <>
          <p className="caption">
            Discord로 로그인하면 기록이 서버에도 저장돼요. 브라우저를 초기화하거나 다른 기기에서 열어도 로그인하면 그대로 이어서 쓸 수 있어요.
          </p>
          <ul className="tips">
            <li>
              <strong>서버에 올리는 것</strong>: 시즌, 전투 기록(학생·딜량·공격/방어·승패), 별칭, 설정(보유 학생·즐겨찾기 포함), 내 부대(이름·역할·편성), 인연 기록(당번·말 걸기·선물·생일 축하한 학생과 날짜), Discord 표시 이름. Discord 사용자 ID는 되돌릴 수 없는 값으로 바꿔서만 저장해요
            </li>
            <li>
              <strong>켰을 때만 잠가 올리는 것</strong>: 상대 이름·메모와 전투 연결. &quot;상대 기록 동기화&quot;를 켜면 이 기기 안에서 잠가 올리고, 서버에 저장된 사본은 운영자도 읽을 수 없어요
            </li>
            <li>
              <strong>올리지 않는 것</strong>: 스크린샷과 이미지, 이메일
            </li>
          </ul>
          <p className="caption">{privacy}</p>
        </>
      ) : state.status === 'account-mismatch' ? (
        <div className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          <span>
            이 기기에는 다른 계정으로 동기화하던 기록이 있어요. <strong>{state.user?.name}</strong> 계정으로 쓰려면 위의 &quot;이 계정 기록으로&quot;를 눌러 이 기기의 기록을 지우고 이
            계정의 기록을 받아야 해요. 필요하면 먼저 백업 파일을 만들어 두세요.
          </span>
        </div>
      ) : (
        <>
          <dl className="kv">
            <dt>계정</dt>
            <dd>
              <Cloud size={14} aria-hidden />
              {state.user?.name} (Discord)
            </dd>
            <dt>마지막 동기화</dt>
            <dd>{state.status === 'syncing' ? '동기화 중…' : state.lastSyncedAt ? new Date(state.lastSyncedAt).toLocaleString('ko-KR') : '아직 안 함'}</dd>
          </dl>
          {state.limited > 0 && (
            <p className="notice warn" role="alert">
              <TriangleAlert size={14} aria-hidden />
              서버 저장 한도에 걸려 기록 {state.limited}건을 올리지 못했어요. 이 기기에는 그대로 있어요.
            </p>
          )}
          <div className="settings-actions">
            <button type="button" className="btn btn-secondary" disabled={!!c.busy} onClick={c.exportServer}>
              {c.busy === 'export' ? <Spinner /> : <Download size={16} aria-hidden />}
              서버 데이터 파일로 받기
            </button>
          </div>
          <p className="caption">
            같은 기록을 두 기기에서 고치면 나중에 동기화한 쪽이 남고, 지운 기록은 고친 기록보다 우선해요. 스크린샷 이미지는 각 기기에만 있어요. {privacy}
          </p>
          <h3 className="pfilter-label">공유 통계에 보태는 시즌</h3>
          <SharedSeasonsList />
        </>
      )}
    </div>
  )
}

/** 휴대폰 설정 줄: 아이콘 · 이름(· 한 줄 설명) · 값 · › (누르면 시트) */
function PRow({ icon, title, desc, value, warn = false, onClick }: { icon: ReactNode; title: string; desc?: ReactNode; value?: ReactNode; warn?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="pset-row" onClick={onClick}>
      <span className="pset-icon" aria-hidden>
        {icon}
      </span>
      <span className="pset-row-text">
        <span className="pset-row-t">{title}</span>
        {desc && <span className="caption">{desc}</span>}
      </span>
      {value && (
        <span className={`pset-row-v ${warn ? 'warn' : ''}`}>
          {warn && <TriangleAlert size={14} aria-hidden />}
          {value}
        </span>
      )}
      <ChevronRight size={16} aria-hidden className="pset-chev" />
    </button>
  )
}
type PSheet = 'theme' | 'duty' | 'server' | 'tips' | 'data' | 'community' | 'account' | 'vault'
const SHEET_TITLE: Record<PSheet, string> = {
  vault: '상대 기록 동기화',
  theme: '테마 · 색상 톤',
  duty: '당번',
  server: '인식 대상 서버',
  tips: '캡처 안내',
  data: '저장 공간',
  community: '커뮤니티와 문의',
  account: '계정',
}

/** 휴대폰 설정 (시안 09 C): 자주 쓰는 것 → 화면·인식 → 데이터 → 정보 → 위험 구역 */
function SettingsPhone({ web }: { web: boolean }) {
  const { info, settings } = useApp()
  const [sheet, setSheet] = useState<PSheet | null>(null)
  const [ocr, setOcr] = useState(importNicknameOcrOn)
  const ws = info?.webStorage ?? null
  const b = useBackupActions(web, true)
  const c = useCloudActions(true, { run: () => void b.exportNow(), busy: b.busy === 'export' })
  const state = c.state
  const cloudOn = !!c.cloud && !!state && state.status !== 'off'
  const signedIn = cloudOn && !!state.user && state.status !== 'signed-out'
  const mismatch = state?.status === 'account-mismatch'
  const syncing = state?.status === 'syncing' || c.busy === 'sync'
  const days = b.lastBackup ? Math.floor((Date.now() - Date.parse(b.lastBackup)) / DAY_MS) : null
  const backupWarn = b.localOnly && b.stale
  const vault = vaultSummary(useVault().view)
  const dutyValue = useDutyValue()
  const danger: Array<{ id: string; icon: ReactNode; title: string; desc: string; onClick: () => void; strong?: boolean }> = [
    ...(signedIn && !mismatch
      ? [
          { id: 'logout', icon: <LogOut size={18} aria-hidden />, title: '로그아웃', desc: '서버 기록은 남아요 · 이 기기 기록은 고를 수 있음', onClick: c.openLogout },
          { id: 'replace', icon: <CloudDownload size={18} aria-hidden />, title: '서버 기록으로 덮어쓰기', desc: '이 기기에만 있던 기록이 사라져요', onClick: () => c.openPull('replace') },
        ]
      : []),
    { id: 'restore', icon: <Upload size={18} aria-hidden />, title: '백업에서 복원', desc: '지금 데이터를 백업 파일 내용으로 바꿔요', onClick: b.pick },
    ...(signedIn && !mismatch
      ? [{ id: 'delete', icon: <Trash2 size={18} aria-hidden />, title: '계정 지우기', desc: '서버의 이 계정 기록 · 되돌릴 수 없음', onClick: () => c.ask('delete'), strong: true }]
      : []),
  ]

  return (
    <div className="page settings-list psettings">
      <h1 className="visually-hidden">설정</h1>

      <div className="setting-group" role="group" aria-labelledby="grp-often">
        <h2 id="grp-often" className="setting-group-title">
          자주 쓰는 것
        </h2>
        <div className="pset-duo">
          {cloudOn && (
            <section className="card pset-card" aria-labelledby="pset-sync">
              <h3 id="pset-sync" className="pset-card-head">
                <span className="pall-icon" aria-hidden>
                  <Cloud size={16} />
                </span>
                동기화
              </h3>
              <p className={`pset-status ${!signedIn || mismatch || state.status === 'error' ? 'warn' : 'ok'}`} role="status">
                {!signedIn ? (
                  '로그인하지 않음'
                ) : mismatch ? (
                  <>
                    <TriangleAlert size={14} aria-hidden />
                    다른 계정 기록 · 확인 필요
                  </>
                ) : state.status === 'error' ? (
                  <>
                    <TriangleAlert size={14} aria-hidden />
                    동기화 실패
                  </>
                ) : syncing ? (
                  '동기화 중…'
                ) : state.lastSyncedAt ? (
                  <>
                    <Check size={14} aria-hidden />
                    {shortDateTime(state.lastSyncedAt)} 동기화됨
                  </>
                ) : (
                  '아직 동기화 전'
                )}
              </p>
              <p className="caption">{signedIn ? `${state.user?.name ?? ''} · Discord` : '이 브라우저에만 저장'}</p>
              {!signedIn ? (
                <button type="button" className="btn btn-primary" onClick={() => c.cloud!.login()}>
                  <LogIn size={16} aria-hidden />
                  Discord로 로그인
                </button>
              ) : mismatch ? (
                <button type="button" className="btn btn-danger" disabled={!!c.busy} onClick={() => c.ask('switch')}>
                  {c.busy === 'switch' ? <Spinner /> : <RefreshCw size={16} aria-hidden />}이 계정 기록으로
                </button>
              ) : (
                <button type="button" className="btn btn-primary" disabled={!!c.busy || syncing} onClick={() => void c.run('sync', () => c.cloud!.syncNow())}>
                  {syncing ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
                  지금 동기화
                </button>
              )}
            </section>
          )}
          <section className="card pset-card" aria-labelledby="pset-backup">
            <h3 id="pset-backup" className="pset-card-head">
              <span className="pall-icon" aria-hidden>
                <Download size={16} />
              </span>
              백업
            </h3>
            <p className={`pset-status ${backupWarn ? 'warn' : 'ok'}`}>
              {backupWarn && <TriangleAlert size={14} aria-hidden />}
              {!backupWarn && days !== null && <Check size={14} aria-hidden />}
              {days === null ? '아직 안 함' : days === 0 ? '오늘 만듦' : `${days}일 지남`}
            </p>
            <p className="caption">{b.lastBackup ? `마지막 ${shortDateTime(b.lastBackup)}` : '기록을 ZIP 파일 하나로'}</p>
            <button type="button" className="btn btn-secondary" onClick={() => void b.exportNow()} disabled={!!b.busy}>
              {b.busy === 'export' ? <Spinner /> : <Download size={16} aria-hidden />}
              백업 만들기
            </button>
          </section>
        </div>
        {b.result && (
          <p className="notice" role="status">
            <CircleCheck size={14} aria-hidden />
            {b.result}
          </p>
        )}
        {cloudOn && (
          <div className="setting-list">
            {signedIn && !mismatch && (
              <PRow icon={<CloudDownload size={18} />} title="서버 기록 합치기" desc="이 기기와 서버 기록을 합쳐요 · 지우지 않음" onClick={() => c.openPull('merge')} />
            )}
            {signedIn && !mismatch && (
              <PRow icon={<Lock size={18} />} title="상대 기록 동기화" desc="상대 이름·메모를 잠가서 기기 사이에" value={vault.text} warn={vault.warn} onClick={() => setSheet('vault')} />
            )}
            <PRow
              icon={<User size={18} />}
              title="계정"
              desc={signedIn ? '서버 데이터 받기 · 공유 통계 시즌 · 개인정보 안내' : '로그인하면 서버에도 저장해요'}
              warn={mismatch || (state?.limited ?? 0) > 0}
              value={mismatch ? '확인 필요' : (state?.limited ?? 0) > 0 ? '한도' : undefined}
              onClick={() => setSheet('account')}
            />
          </div>
        )}
      </div>

      <div className="setting-group" role="group" aria-labelledby="grp-look">
        <h2 id="grp-look" className="setting-group-title">
          화면 · 인식
        </h2>
        <div className="setting-list">
          <PRow icon={<Palette size={18} />} title="테마" value={themeValue(settings.theme, web, true)} onClick={() => setSheet('theme')} />
          <PRow icon={<UserRound size={18} />} title="당번" value={dutyValue} onClick={() => setSheet('duty')} />
          <PRow icon={<Globe size={18} />} title="인식 대상 서버" value={settings.server === 'jp' ? '일본' : '글로벌'} onClick={() => setSheet('server')} />
          <label className="pset-row">
            <span className="pset-icon" aria-hidden>
              <Users size={18} />
            </span>
            <span className="pset-row-text">
              <span className="pset-row-t">가져올 때 상대 찾기</span>
              <span className="caption">닉네임·프로필로 상대 제안</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="pswitch"
              checked={ocr}
              onChange={(e) => {
                setOcr(e.target.checked)
                setImportNicknameOcr(e.target.checked)
              }}
            />
          </label>
          <PRow icon={<Camera size={18} />} title="캡처 안내" value="4가지" onClick={() => setSheet('tips')} />
        </div>
      </div>

      {ws && (
        <div className="setting-group" role="group" aria-labelledby="grp-data">
          <h2 id="grp-data" className="setting-group-title">
            데이터
          </h2>
          <div className="setting-list">
            <PRow
              icon={<Database size={18} />}
              title="저장 공간"
              desc={`${bytes(ws.usageBytes)}${ws.quotaBytes ? ` / ${bytes(ws.quotaBytes)}` : ''}`}
              value={ws.persisted ? '보관 중' : '지울 수 있음'}
              warn={!ws.persisted}
              onClick={() => setSheet('data')}
            />
          </div>
        </div>
      )}

      <div className="setting-group" role="group" aria-labelledby="grp-about">
        <h2 id="grp-about" className="setting-group-title">
          정보
        </h2>
        <div className="setting-list">
          <PRow icon={<MessagesSquare size={18} />} title="커뮤니티와 문의" value={COMMUNITY_URL ? 'Discord · GitHub' : 'GitHub'} onClick={() => setSheet('community')} />
          {info && (
            <div className="pset-row static">
              <span className="pset-icon" aria-hidden>
                <Info size={18} />
              </span>
              <span className="pset-row-text">
                <span className="pset-row-t">버전</span>
              </span>
              <span className="pset-row-v">
                <span className="num">{info.version}</span>
                <BetaBadge />
              </span>
            </div>
          )}
        </div>
      </div>

      <section className="card pdanger" aria-labelledby="pset-danger">
        <h2 id="pset-danger" className="pdanger-head">
          <TriangleAlert size={16} aria-hidden />
          위험 구역
          <span className="caption">누르면 먼저 확인해요</span>
        </h2>
        <ul className="pdanger-list">
          {danger.map((d) => (
            <li key={d.id}>
              <button type="button" className={`pdanger-row ${d.strong ? 'strong' : ''}`} onClick={d.onClick} disabled={!!c.busy || !!b.busy}>
                <span className="pdanger-icon" aria-hidden>
                  {d.icon}
                </span>
                <span className="pset-link-text">
                  <strong>{d.title}</strong>
                  <span className="caption">{d.desc}</span>
                </span>
                <ChevronRight size={16} aria-hidden className="muted" />
              </button>
            </li>
          ))}
        </ul>
      </section>
      <Dialog open={!!sheet} title={sheet ? SHEET_TITLE[sheet] : ''} onClose={() => setSheet(null)}>
        <div className="pfilter-form psettings-sheet">
          {sheet === 'theme' && <ThemeEditor web={web} />}
          {sheet === 'duty' && <DutyEditor />}
          {sheet === 'server' && <ServerEditor />}
          {sheet === 'tips' && <TipsList />}
          {sheet === 'data' && info && <WebStorageContent info={info} />}
          {sheet === 'community' && <CommunityContent />}
          {sheet === 'account' && cloudOn && <PhoneAccountContent c={c} />}
          {sheet === 'vault' && cloudOn && <VaultContent />}
        </div>
      </Dialog>
      {c.dialogs}
      {b.parts}
    </div>
  )
}
