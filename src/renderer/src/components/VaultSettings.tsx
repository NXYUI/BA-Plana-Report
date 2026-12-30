// 상대 기록 동기화(금고) 화면 조각 (docs/opponent-vault.md). PC 설정 줄과 휴대폰 설정 시트, 대전 분석의 잠김 안내가 같이 쓴다.
// - 꺼짐: 무엇을 올리는지(기기 안에서 잠근 사본, 운영자도 못 읽음) 알리고 켜기 (비밀번호 → 복구 코드 한 번 보여 주기)
// - 잠김: 다른 기기에서 켰거나 열쇠를 새로 만들었으면 비밀번호나 복구 코드로 풀기
// - 켜짐: 상태, 메인 기기 작업(비밀번호 바꾸기·복구 코드·열쇠 새로 만들기·끄기), 메인 넘겨받기, 로그인한 기기 목록
// 비밀번호를 늘리는 데(PBKDF2) 휴대폰에서 1~2초 걸려, 누르면 바로 진행 표시를 한다

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { Check, Copy, Download, Eye, EyeOff, KeyRound, Lock, Pencil, RefreshCw, ShieldCheck, Smartphone, Trash2, TriangleAlert } from 'lucide-react'
import type { VaultApi, VaultSecret, VaultView } from '../../../preload/api'
import type { DeviceInfo } from '../../../core/vault/model'
import { PASSWORD_MIN } from '../../../core/vault/model'
import { passwordProblem } from '../../../core/vault/crypto'
import { useApp } from '../lib/store'
import { downloadBytes, shortDateTime } from '../lib/format'
import { ConfirmDialog, Dialog, Segmented, Spinner } from './ui'

/** 금고 상태 구독 (웹에서 로그인했을 때만 금고가 있다) */
export function useVault(): { vault: VaultApi | null; view: VaultView | null } {
  const vault = window.api.cloud?.vault ?? null
  const [view, setView] = useState<VaultView | null>(() => vault?.getView() ?? null)
  useEffect(() => {
    if (!vault) return
    setView(vault.getView())
    const off = vault.onChange(setView)
    return () => {
      off()
    }
  }, [vault])
  return { vault, view }
}

/** 설정 줄·휴대폰 줄의 한 줄 값 */
export function vaultSummary(v: VaultView | null): { text: string; warn: boolean } {
  if (!v || v.status === 'unavailable') return { text: '로그인하면 쓸 수 있어요', warn: false }
  if (v.status === 'off') return { text: '꺼짐 · 이 기기에만 저장', warn: false }
  if (v.status === 'locked') return { text: v.lockReason === 'rekeyed' ? '열쇠가 바뀜 · 비밀번호 필요' : '잠김 · 비밀번호 필요', warn: true }
  if (v.status === 'error') return { text: '동기화 실패', warn: true }
  if (v.rekeyPending) return { text: '열쇠 새로 만들기 이어서 하기', warn: true }
  return { text: `켜짐 · 암호화${v.isMain ? ' · 메인 기기' : ''}`, warn: false }
}

const PROMISE = '켜면 상대 이름·메모와 전투 연결을 이 기기 안에서 잠가 서버에 올려요. 서버에 저장된 사본은 운영자도 읽을 수 없어요.'

/** 금고 본문 (PC 설정 줄 안, 휴대폰 시트 안) */
export function VaultContent() {
  const { vault, view } = useVault()
  const signedIn = !!window.api.cloud?.getState().user
  // 켜기 창은 상태가 바뀌어도(꺼짐 → 켜짐) 남아 있어야 복구 코드를 보여 줄 수 있어 여기 둔다
  const [setupOpen, setSetupOpen] = useState(false)
  if (!vault || !view || !signedIn || view.status === 'unavailable') return <p className="caption">Discord로 로그인하면 쓸 수 있어요. {PROMISE}</p>
  return (
    <div className="vault-body">
      {view.status === 'off' ? (
        <VaultOff onSetup={() => setSetupOpen(true)} />
      ) : view.status === 'locked' ? (
        <VaultLocked vault={vault} view={view} />
      ) : (
        <VaultOn vault={vault} view={view} />
      )}
      <DeviceList vault={vault} />
      <SetupDialog open={setupOpen} vault={vault} onClose={() => setSetupOpen(false)} />
    </div>
  )
}

function useRun() {
  const { notify } = useApp()
  const [busy, setBusy] = useState<string | null>(null)
  const run = async <T,>(what: string, job: () => Promise<T>, done?: string): Promise<T | undefined> => {
    setBusy(what)
    try {
      const r = await job()
      if (done) notify(done, 'success')
      return r
    } catch (e) {
      notify((e as Error).message, 'error')
      return undefined
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

function VaultOff({ onSetup }: { onSetup: () => void }) {
  return (
    <>
      <p className="caption">{PROMISE} 다른 기기에서는 같은 계정으로 로그인한 뒤 비밀번호를 넣어야 불러와요.</p>
      <ul className="tips">
        <li>이 기기가 메인 기기가 돼요. 비밀번호를 잊어도 메인 기기에서 다시 정하거나, 처음에 받는 복구 코드로 열 수 있어요.</li>
        <li>서버에서는 상대 수·바뀐 시각 정도만 알 수 있어요. 웹 화면 코드를 바꾸는 공격까지 막는 보장은 아니에요.</li>
      </ul>
      <div className="settings-actions">
        <button type="button" className="btn btn-primary" onClick={onSetup}>
          <ShieldCheck size={16} aria-hidden />
          상대 기록 동기화 켜기
        </button>
      </div>
    </>
  )
}

function SetupDialog({ open, vault, onClose }: { open: boolean; vault: VaultApi; onClose: () => void }) {
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = () => {
    setCode(null)
    setError(null)
    onClose()
  }
  return (
    <Dialog open={open} title={code ? '복구 코드' : '상대 기록 동기화 켜기'} onClose={close} busy={busy || !!code}>
      {code ? (
        <RecoveryCodeView code={code} onDone={close} />
      ) : (
        <PasswordForm
          submitLabel="켜기"
          busy={busy}
          error={error}
          intro={<p className="caption">다른 기기에서 상대 기록을 불러올 때 넣을 비밀번호예요. 서버에는 이 비밀번호를 보내지 않아요.</p>}
          onSubmit={async (pw) => {
            setBusy(true)
            setError(null)
            try {
              setCode(await vault.setup(pw))
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        />
      )}
    </Dialog>
  )
}

/** 새 비밀번호 두 번 (켜기·바꾸기·열쇠 새로 만들기) */
function PasswordForm({ submitLabel, busy, error, intro, onSubmit }: { submitLabel: string; busy: boolean; error: string | null; intro?: ReactNode; onSubmit: (pw: string) => void }) {
  const [pw, setPw] = useState('')
  const [again, setAgain] = useState('')
  const [show, setShow] = useState(false)
  const id = useId()
  const problem = pw ? passwordProblem(pw) : null
  const mismatch = again.length > 0 && again !== pw
  const ok = !!pw && !problem && again === pw
  return (
    <form
      className="vault-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (ok && !busy) onSubmit(pw)
      }}
    >
      {intro}
      <div className="field">
        <label htmlFor={`${id}-pw`}>새 비밀번호</label>
        <div className="vault-pw">
          <input
            id={`${id}-pw`}
            className="input"
            type={show ? 'text' : 'password'}
            autoComplete="new-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            aria-describedby={`${id}-rule`}
            aria-invalid={!!problem || undefined}
            disabled={busy}
            autoFocus
          />
          <button type="button" className="btn btn-ghost btn-icon" aria-label={show ? '비밀번호 가리기' : '비밀번호 보기'} aria-pressed={show} onClick={() => setShow((v) => !v)}>
            {show ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          </button>
        </div>
        <p id={`${id}-rule`} className={problem ? 'field-error' : 'caption'}>
          {problem ?? `${PASSWORD_MIN}자 이상. 나만 아는 문장(띄어쓰기 포함)을 권해요. 붙여 넣어도 돼요.`}
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-again`}>한 번 더</label>
        <input
          id={`${id}-again`}
          className="input"
          type={show ? 'text' : 'password'}
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          aria-invalid={mismatch || undefined}
          disabled={busy}
        />
        {mismatch && <p className="field-error">위와 같지 않아요.</p>}
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="settings-actions">
        <button type="submit" className="btn btn-primary" disabled={!ok || busy}>
          {busy ? <Spinner /> : <Lock size={16} aria-hidden />}
          {busy ? '열쇠를 만드는 중…' : submitLabel}
        </button>
      </div>
    </form>
  )
}

/** 복구 코드를 한 번 보여 준다: 복사·파일로 받기, 적어 뒀다고 체크해야 닫는다 */
function RecoveryCodeView({ code, onDone }: { code: string; onDone: () => void }) {
  const { notify } = useApp()
  const [saved, setSaved] = useState(false)
  const id = useId()
  return (
    <div className="vault-form">
      <p className="caption">비밀번호를 잊었을 때 이 코드로 상대 기록을 열 수 있어요. 다시 보여 줄 수 없으니 안전한 곳에 적어 두세요. 다른 사람에게 보이지 마세요.</p>
      <p className="vault-code num" aria-label={`복구 코드 ${code.split('').join(' ')}`}>
        {code}
      </p>
      <div className="settings-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(code)
              .then(() => notify('복구 코드를 복사했어요.', 'success'))
              .catch(() => notify('복사하지 못했어요. 직접 적어 주세요.', 'error'))
          }
        >
          <Copy size={16} aria-hidden />
          복사
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() =>
            downloadBytes(
              new TextEncoder().encode(`BA Plana Report 상대 기록 복구 코드\n\n${code}\n\n비밀번호를 잊었을 때 설정 > 상대 기록 동기화에서 "복구 코드로 열기"에 넣어 주세요.\n다른 사람에게 보이지 마세요.\n`),
              'BA-Plana-Report-복구-코드.txt',
              'text/plain',
            )
          }
        >
          <Download size={16} aria-hidden />
          파일로 받기
        </button>
      </div>
      <label className="check-label" htmlFor={id}>
        <input id={id} type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        안전한 곳에 적어 뒀어요
      </label>
      <div className="settings-actions">
        <button type="button" className="btn btn-primary" disabled={!saved} onClick={onDone}>
          <Check size={16} aria-hidden />
          다 했어요
        </button>
      </div>
    </div>
  )
}

/** 비밀번호 또는 복구 코드 넣기 (잠금 풀기, 메인 넘겨받기) */
function SecretForm({ submitLabel, onSubmit }: { submitLabel: string; onSubmit: (s: VaultSecret) => Promise<void> }) {
  const [mode, setMode] = useState<'password' | 'recovery'>('password')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  return (
    <form
      className="vault-form"
      onSubmit={async (e: FormEvent) => {
        e.preventDefault()
        if (!value || busy) return
        setBusy(true)
        setError(null)
        try {
          await onSubmit(mode === 'password' ? { password: value } : { recovery: value })
          setValue('')
        } catch (err) {
          setError((err as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <Segmented
        label="여는 방법"
        value={mode}
        options={[
          { value: 'password', label: '비밀번호' },
          { value: 'recovery', label: '복구 코드' },
        ]}
        onChange={(m) => {
          setMode(m)
          setValue('')
          setError(null)
        }}
      />
      <div className="field">
        <label htmlFor={id}>{mode === 'password' ? '비밀번호' : '복구 코드 (XXXX-XXXX-…)'}</label>
        <input
          id={id}
          className="input"
          type={mode === 'password' ? 'password' : 'text'}
          autoComplete={mode === 'password' ? 'current-password' : 'off'}
          autoCapitalize={mode === 'recovery' ? 'characters' : undefined}
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={busy}
        />
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="settings-actions">
        <button type="submit" className="btn btn-primary" disabled={!value || busy}>
          {busy ? <Spinner /> : <KeyRound size={16} aria-hidden />}
          {busy ? '여는 중…' : submitLabel}
        </button>
      </div>
    </form>
  )
}

function VaultLocked({ vault, view }: { vault: VaultApi; view: VaultView }) {
  const { notify } = useApp()
  return (
    <>
      <p className="notice warn">
        <Lock size={14} aria-hidden />
        <span>
          {view.lockReason === 'rekeyed'
            ? '메인 기기에서 열쇠를 새로 만들었어요. 새 비밀번호(또는 새 복구 코드)를 넣으면 이어서 동기화해요.'
            : view.lockReason === 'decrypt'
              ? '서버의 상대 기록 일부를 풀지 못했어요. 비밀번호를 다시 넣어 주세요.'
              : '다른 기기에서 상대 기록 동기화를 켰어요. 그때 정한 비밀번호를 넣으면 이 기기로 불러와요. 이 기기에만 있던 상대 기록은 합쳐져요.'}
        </span>
      </p>
      <SecretForm
        submitLabel="잠금 풀기"
        onSubmit={async (s) => {
          await vault.unlock(s)
          notify('상대 기록을 열었어요. 이어서 동기화해요.', 'success')
        }}
      />
    </>
  )
}

type MainAction = 'password' | 'code' | 'rekey' | 'off' | 'claim' | null

function VaultOn({ vault, view }: { vault: VaultApi; view: VaultView }) {
  const { notify } = useApp()
  const { busy, run } = useRun()
  const [action, setAction] = useState<MainAction>(null)
  const [code, setCode] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const close = () => {
    setAction(null)
    setFormError(null)
  }
  const withCode = async (job: () => Promise<string>) => {
    setWorking(true)
    setFormError(null)
    try {
      const c = await job()
      setAction(null)
      setCode(c)
    } catch (e) {
      setFormError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <dl className="kv">
        <dt>상태</dt>
        <dd role="status">
          {view.status === 'syncing' ? '동기화 중…' : view.status === 'error' ? <span className="danger-text">동기화 실패</span> : '켜짐 · 기기 안에서 잠가 올려요'}
        </dd>
        <dt>이 기기</dt>
        <dd>{view.isMain ? '메인 기기' : view.noMain ? '메인 기기 없음 · 넘겨받을 수 있어요' : '다른 기기'}</dd>
      </dl>
      {view.error && view.status === 'error' && <p className="caption">{view.error}</p>}
      {view.parked > 0 && <p className="caption">아직 이 기기에 없는 전투를 가리키는 연결 {view.parked}건은 그 전투를 받으면 맞춰요.</p>}
      {view.limited > 0 && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          서버 한도에 걸려 상대 기록 {view.limited}건을 올리지 못했어요. 내일 이어서 올려요.
        </p>
      )}
      <div className="settings-actions">
        <button type="button" className="btn btn-secondary" disabled={!!busy || view.status === 'syncing'} onClick={() => void run('sync', () => window.api.cloud!.syncNow())}>
          {busy === 'sync' || view.status === 'syncing' ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          지금 동기화
        </button>
        {view.isMain ? (
          <>
            {view.rekeyPending && (
              <button type="button" className="btn btn-primary" disabled={working} onClick={() => void withCode(() => vault.resumeRekey())}>
                {working ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
                열쇠 새로 만들기 이어서 하기
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => setAction('password')}>
              <KeyRound size={16} aria-hidden />
              비밀번호 바꾸기
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setAction('code')}>
              <ShieldCheck size={16} aria-hidden />
              복구 코드 새로 받기
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setAction('rekey')}>
              <RefreshCw size={16} aria-hidden />
              열쇠 새로 만들기
            </button>
            <button type="button" className="btn btn-ghost danger-text" onClick={() => setAction('off')}>
              <Trash2 size={16} aria-hidden />
              끄기
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={() => setAction('claim')}>
            <Smartphone size={16} aria-hidden />이 기기를 메인으로
          </button>
        )}
      </div>
      <p className="caption">
        {view.isMain
          ? '메인 기기에서는 옛 비밀번호 없이 새 비밀번호를 정할 수 있어요. 기기를 잃어버렸으면 아래 목록에서 빼고 "열쇠 새로 만들기"를 해 주세요.'
          : '비밀번호 바꾸기·열쇠 새로 만들기·끄기는 메인 기기에서 해요. 메인 기기를 잃어버렸으면 이 기기를 메인으로 넘겨받으세요.'}
      </p>

      <Dialog open={action === 'password'} title="비밀번호 바꾸기" onClose={close} busy={working}>
        <PasswordForm
          submitLabel="바꾸기"
          busy={working}
          error={formError}
          intro={<p className="caption">다른 기기는 지금처럼 그대로 동기화돼요. 새로 여는 기기에서 새 비밀번호를 넣어요.</p>}
          onSubmit={(pw) =>
            void (async () => {
              setWorking(true)
              setFormError(null)
              try {
                await vault.changePassword(pw)
                close()
                notify('비밀번호를 바꿨어요.', 'success')
              } catch (e) {
                setFormError((e as Error).message)
              } finally {
                setWorking(false)
              }
            })()
          }
        />
      </Dialog>
      <ConfirmDialog
        open={action === 'code'}
        title="복구 코드 새로 받기"
        confirmLabel="새로 받기"
        message="새 복구 코드를 만들어요. 지금 복구 코드는 더 쓸 수 없어요."
        onClose={close}
        onConfirm={() => withCode(() => vault.newRecoveryCode())}
      />
      <Dialog open={action === 'rekey'} title="열쇠 새로 만들기" onClose={close} busy={working}>
        <PasswordForm
          submitLabel="새로 만들기"
          busy={working}
          error={formError}
          intro={
            <>
              <p className="caption">
                새 열쇠로 상대 기록을 모두 다시 잠가 올려요. 기기를 잃어버렸을 때, 그 기기가 앞으로의 변경을 읽지 못하게 할 때 써요. 이미 받아 둔 기록은 지울 수 없어요.
              </p>
              <p className="caption">비밀번호를 새로 정하고(지금과 같아도 돼요) 새 복구 코드를 받아요. 다른 기기에서는 새 비밀번호를 다시 넣어야 해요.</p>
            </>
          }
          onSubmit={(pw) => void withCode(() => vault.rekey(pw))}
        />
      </Dialog>
      <ConfirmDialog
        open={action === 'off'}
        title="상대 기록 동기화 끄기"
        danger
        confirmLabel="끄기"
        message={
          <>
            <p>서버에 있는 상대 기록 사본과 열쇠를 지워요. 이 기기와 다른 기기에 있는 상대 기록은 그대로 남아요.</p>
            <p className="caption">다른 기기는 더 이상 서로 받지 못해요. 다시 켜면 새 비밀번호로 처음부터 올려요.</p>
          </>
        }
        onClose={close}
        onConfirm={() => run('off', () => vault.turnOff(), '상대 기록 동기화를 껐어요.')}
      />
      <Dialog open={action === 'claim'} title="이 기기를 메인으로" onClose={close}>
        <p className="caption">비밀번호나 복구 코드를 다시 확인해요. 메인 기기는 비밀번호 바꾸기·열쇠 새로 만들기·끄기를 할 수 있어요.</p>
        <SecretForm
          submitLabel="메인으로"
          onSubmit={async (s) => {
            await vault.claimMain(s)
            close()
          }}
        />
      </Dialog>
      <Dialog open={!!code} title="새 복구 코드" onClose={() => setCode(null)} busy>
        {code && <RecoveryCodeView code={code} onDone={() => setCode(null)} />}
      </Dialog>
    </>
  )
}

/** 로그인한 기기 목록: 이름 바꾸기, 빼기 (이 기기는 로그아웃으로) */
function DeviceList({ vault }: { vault: VaultApi }) {
  const { busy, run } = useRun()
  const { view } = useVault()
  const [list, setList] = useState<DeviceInfo[] | null>(null)
  const [renaming, setRenaming] = useState<DeviceInfo | null>(null)
  const [name, setName] = useState('')
  const [removing, setRemoving] = useState<DeviceInfo | null>(null)
  // 금고 상태가 바뀔 때(메인 바뀜 등)와 이 탭으로 돌아올 때 다시 받는다 (다른 기기에서 로그인했을 수 있다)
  const status = view?.status
  const isMain = view?.isMain
  useEffect(() => {
    let live = true
    const load = () =>
      void vault
        .devices()
        .then((l) => live && setList(l))
        .catch(() => live && setList((cur) => cur ?? []))
    load()
    const onVisible = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [vault, status, isMain])
  if (!list) return null
  return (
    <section className="vault-devices" aria-labelledby="vault-devices-head">
      <h3 id="vault-devices-head">
        로그인한 기기 <span className="num caption">{list.length}</span>
      </h3>
      <ul className="vault-device-list">
        {list.map((d) => (
          <li key={d.id} className="vault-device">
            <span className="vault-device-text">
              <span className="vault-device-name">
                {d.name}
                {d.current && <span className="badge badge-primary">이 기기</span>}
                {d.main && <span className="badge badge-win">메인</span>}
              </span>
              <span className="caption num">마지막 접속 {shortDateTime(d.lastSeen)}</span>
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={`${d.name} 이름 바꾸기`}
              onClick={() => {
                setName(d.name)
                setRenaming(d)
              }}
            >
              <Pencil size={16} aria-hidden />
            </button>
            {!d.current && (
              <button type="button" className="btn btn-ghost btn-icon danger-text" aria-label={`${d.name} 빼기`} disabled={!!busy} onClick={() => setRemoving(d)}>
                <Trash2 size={16} aria-hidden />
              </button>
            )}
          </li>
        ))}
      </ul>
      <Dialog
        open={!!renaming}
        title="기기 이름"
        onClose={() => setRenaming(null)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setRenaming(null)}>
              취소
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!name.trim() || !!busy}
              onClick={async () => {
                const l = await run('rename', () => vault.renameDevice(renaming!.id, name))
                if (l) setList(l)
                setRenaming(null)
              }}
            >
              저장
            </button>
          </>
        }
      >
        <input className="input" aria-label="기기 이름" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Dialog>
      <ConfirmDialog
        open={!!removing}
        title="기기 빼기"
        danger
        confirmLabel="빼기"
        message={
          <>
            <p>
              <strong>{removing?.name}</strong>의 로그인을 끝내요. 그 기기에서 다시 쓰려면 Discord로 다시 로그인하고 비밀번호를 넣어야 해요.
            </p>
            <p className="caption">그 기기에 이미 받아 둔 기록은 지울 수 없어요. 잃어버린 기기라면 뺀 뒤 메인 기기에서 &quot;열쇠 새로 만들기&quot;를 해 주세요.</p>
          </>
        }
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const l = await run('remove', () => vault.removeDevice(removing!.id), '기기를 뺐어요.')
          if (l) setList(l)
        }}
      />
    </section>
  )
}

/** 대전 분석 안내: 금고가 잠겨 있으면 여기서 바로 풀 수 있게 (다른 기기에서 정리한 상대가 이 기기에 안 보이는 까닭을 알린다) */
export function VaultLockedNotice() {
  const { vault, view } = useVault()
  const { notify } = useApp()
  const [open, setOpen] = useState(false)
  if (!vault || view?.status !== 'locked') return null
  return (
    <>
      <p className="notice warn vault-notice">
        <Lock size={14} aria-hidden />
        <span>{view.lockReason === 'rekeyed' ? '상대 기록의 열쇠가 바뀌었어요. 새 비밀번호를 넣으면 이어서 동기화해요.' : '다른 기기에서 정리한 상대 기록이 있어요. 비밀번호를 넣으면 이 기기로 불러와요.'}</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)}>
          잠금 풀기
        </button>
      </p>
      <Dialog open={open} title="상대 기록 잠금 풀기" onClose={() => setOpen(false)}>
        <SecretForm
          submitLabel="잠금 풀기"
          onSubmit={async (s) => {
            await vault.unlock(s)
            setOpen(false)
            notify('상대 기록을 열었어요. 이어서 동기화해요.', 'success')
          }}
        />
      </Dialog>
    </>
  )
}
