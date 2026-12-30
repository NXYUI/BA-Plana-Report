// 가져오기: 스크린샷 넣기(끌어 놓기·붙여넣기·파일 선택) → 인식 → 확인 → 현재 시즌 탭에 저장.

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { ArrowRight, Ban, CircleCheck, CopyX, FolderOpen, ImagePlus, Info, List, Maximize2, MoreHorizontal, RefreshCw, Save, Trash2, TriangleAlert, X } from 'lucide-react'
import { SCRATCH_SEASON_NAME } from '../../../shared/constants'
import type { RecognizeOutput } from '../workers/recognize.worker'
import type { BattleRecord, PlayedAtSource } from '../../../shared/types'
import { STRIKER_COUNT } from '../../../shared/constants'
import { recognizeBytes } from '../lib/recognizer'
import { fromLocalInput, roleLabel, sha256Hex, shortDateTime, toLocalInput } from '../lib/format'
import { allBattles, momoToast, saveToast } from '../lib/victory'
import { showMomo } from '../lib/momotalk'
import { useApp } from '../lib/store'
import { type Draft, attentionCount, draftFromRecognition, firstAttention, needsStudent, resolveByOcr, toBattleSide } from '../lib/draft'
import { hammingHex } from '../../../engine/recognize'
import { BattleEditor, focusAttention } from '../components/BattleEditor'
import { Dialog, Spinner } from '../components/ui'
import { usePhone } from '../lib/phone'
import { useBackLayer } from '../lib/backLayers'
import { setImportPending } from '../lib/importStatus'
import { PhoneImportStart, PhoneReviewEditor, ReviewRail, attentionLabel, type RailTone } from '../components/PhoneImport'
import { onPageStateClear } from '../lib/pageState'
import { importNicknameOcrOn, seasonOpponents, suggestOpponent } from '../lib/opponentHints'
import { opponentHintView, type OpponentHintView } from '../lib/opponentHintView'
import type { SortHint } from '../../../shared/nicknameMatch'
import { contentKey } from '../../../shared/stats'
import { targetForSeason } from '../../../shared/opponents'
import { DutyEmptyState, DutyWaiting } from '../components/Duty'

type ItemState = 'queued' | 'processing' | 'review' | 'saving' | 'saved' | 'duplicate' | 'conflict' | 'rejected' | 'error'

interface ImportItem {
  id: string
  name: string
  bytes: ArrayBuffer
  state: ItemState
  message?: string
  fileHash?: string
  output?: RecognizeOutput
  /** 정규화한 패널 미리보기 (리포트일 때) */
  panelUrl?: string
  /** 원본 미리보기 (리포트가 아니거나 인식 전에 멈췄을 때 무엇을 넣었는지 보여 준다) */
  originalUrl?: string
  draft?: Draft
  /** 같은 파일·같은 내용으로 이미 저장된 기록 */
  existing?: BattleRecord
  /** 비슷한 패널이 이미 저장돼 있음 (다시 찍은 같은 리포트일 수 있음) */
  similarTo?: string
  /** 초상화 점수가 아주 낮은 칸이 있음 → 명부에 없는 새 학생일 수 있음 */
  maybeNewStudent?: boolean
  /** 전투 시각(UTC ISO): 스크린샷 파일 시각이 기본값(추정). 붙여넣기는 파일 시각이 없어 비워 둔다 */
  playedAt: string | null
  playedAtSource: PlayedAtSource | null
  /** 내가 공격한 전투면 고른 상대 (이 기기에만 남는다) */
  opponentId?: string | null
  /** 상대를 사용자가 직접 골랐다 (늦게 온 자동 제안이 덮어쓰지 않게) */
  opponentTouched?: boolean
  /** 닉네임·프로필로 자동으로 고른 상대다 (opponentId) */
  opponentAuto?: boolean
  /** 닉네임·프로필로 맞춰 본 결과 (고를 상대 제안과 읽은 닉네임). 읽은 닉네임은 이 항목을 저장하거나 목록에서 빼면 함께 버린다 */
  opponentHint?: SortHint
  /** 어느 시즌 상대로 제안을 맞춰 봤나 (시즌을 바꾸면 다시) */
  hintSeason?: string
  /** 저장한 전투 ID와, 저장은 됐지만 연결하지 못한 상대 (다시 연결할 수 있게) */
  savedId?: string
  linkRetry?: string
}

/** 끝난 항목은 원본 바이트·인식 결과를 놓는다 (미리보기 주소만 남긴다). 여러 번 이어 가져와도 메모리가 쌓이지 않게 */
const EMPTY_BYTES = new ArrayBuffer(0)

let seq = 1

/** 게임 화면 캡처는 4K PNG도 보통 10MB 안쪽이다. 이보다 크면 다른 파일일 가능성이 높고 메모리만 잡아먹는다 */
const MAX_FILE_BYTES = 25 * 1024 * 1024
/** 한 번에 넣을 수 있는 장수 (원본을 모두 메모리에 들고 있으므로) */
const MAX_BATCH = 50

function stateBadge(item: ImportItem) {
  switch (item.state) {
    case 'queued':
      return <span className="badge badge-neutral">대기</span>
    case 'processing':
      return <Spinner label="인식 중" />
    case 'saving':
      return <Spinner label="저장 중" />
    case 'review': {
      const n = item.draft ? attentionCount(item.draft) : 0
      return n ? (
        <span className="badge badge-warning">
          <TriangleAlert size={12} aria-hidden />
          확인 {n}개
        </span>
      ) : (
        <span className="badge badge-win">
          <CircleCheck size={12} aria-hidden />
          저장 가능
        </span>
      )
    }
    case 'saved':
      return <span className="badge badge-defense">저장됨</span>
    case 'duplicate':
      return (
        <span className="badge badge-neutral">
          <CopyX size={12} aria-hidden />
          이미 저장된 파일
        </span>
      )
    case 'conflict':
      return (
        <span className="badge badge-warning">
          <CopyX size={12} aria-hidden />
          같은 전투 있음
        </span>
      )
    case 'rejected':
      return (
        <span className="badge badge-warning">
          <Ban size={12} aria-hidden />
          리포트 아님
        </span>
      )
    case 'error':
      return <span className="badge badge-lose">오류</span>
  }
}

/** 휴대폰 상태 줄의 짧은 글 (스크린샷 한 장 = 한 칸) */
function shortState(item: ImportItem): { text: string; tone: 'ok' | 'warn' | 'done' | 'muted' | 'bad' } {
  switch (item.state) {
    case 'queued':
      return { text: '대기', tone: 'muted' }
    case 'processing':
      return { text: '인식 중', tone: 'muted' }
    case 'saving':
      return { text: '저장 중', tone: 'muted' }
    case 'review': {
      const n = item.draft ? attentionCount(item.draft) : 0
      return n ? { text: `확인 ${n}칸`, tone: 'warn' } : { text: '저장 가능', tone: 'ok' }
    }
    case 'saved':
      return { text: '저장됨', tone: 'done' }
    case 'duplicate':
      return { text: '이미 저장', tone: 'muted' }
    case 'conflict':
      return { text: '같은 전투', tone: 'warn' }
    case 'rejected':
      return { text: '리포트 아님', tone: 'bad' }
    case 'error':
      return { text: '오류', tone: 'bad' }
  }
}

/** 다른 화면으로 가도 가져오던 목록이 사라지지 않도록 항상 마운트해 두고 active일 때만 보인다 */
export function ImportPage({ active }: { active: boolean }) {
  const {
    activeSeason,
    activeSeasonId,
    opponents,
    setOpponents,
    seasons,
    studentsByKey,
    roster,
    settings,
    battles,
    candidates,
    rosterSync,
    syncRoster,
    notify,
    notifyVictory,
    refreshData,
    refreshRoster,
    dataEpoch,
  } = useApp()
  const [items, setItems] = useState<ImportItem[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 휴대폰(시안 01 A): 한 장씩 확인, 아래 고정 막대 "건너뛰기 · 저장하고 다음", 목록은 시트, 원본은 크게 보기
  const phone = usePhone()
  const [queueOpen, setQueueOpen] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  // 휴대폰: 처음 화면 ↔ 확인 화면. 확인하는 동안은 앱 위쪽 막대를 숨기고(이 화면의 머리가 대신), 뒤로가기는 처음 화면으로
  const [reviewing, setReviewing] = useState(false)
  const inReview = phone && reviewing && items.length > 0
  // 휴대폰 화면 메뉴의 "확인 n" (확인을 기다리는 장 수)
  useEffect(() => setImportPending(items.filter((x) => x.state === 'review').length), [items])
  useBackLayer(inReview, () => setReviewing(false))
  useEffect(() => {
    if (!inReview || !active) return
    document.documentElement.dataset.phoneFocus = 'import'
    return () => {
      delete document.documentElement.dataset.phoneFocus
    }
  }, [inReview, active])
  // 휴대폰: 다음 장으로 넘어가면(건너뛰기·저장하고 다음·상태 줄) 새 장을 위에서부터 (원본과 칸을 차례로 대조하게)
  useEffect(() => {
    if (phone && active) document.querySelector('.main-content')?.scrollTo({ top: 0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, selectedId])
  // 이 화면은 늘 떠 있으므로, 계정이 바뀌거나 데이터가 통째로 바뀌면(로그아웃하며 기록 지우기 등) 대기열·미리보기·상대 제안을 버린다.
  // 돌던 인식·저장은 결과를 붙일 항목이 없어 버려지고, 일괄 저장은 dataEpoch가 바뀌어 멈춘다
  useEffect(
    () =>
      onPageStateClear(() => {
        setItems([])
        setSelectedId(null)
      }),
    [],
  )
  const [dragging, setDragging] = useState(false)
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null)
  /** 상대 칸에서 새 상대를 만드는 중: 다 만들기 전에 저장하면 그 상대가 연결되지 않으므로 저장을 잠근다 */
  const [addingOpponent, setAddingOpponent] = useState(false)
  const saveLocked = !!batch || addingOpponent
  const fileInput = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  // 일괄 저장 중에도 항목을 고치거나 뺄 수 있으므로, 저장 직전에 항상 최신 상태를 다시 읽는다
  const itemsRef = useRef<ImportItem[]>([])
  itemsRef.current = items

  const patch = useCallback((id: string, p: Partial<ImportItem>) => {
    setItems((list) => list.map((x) => (x.id === id ? { ...x, ...p } : x)))
  }, [])
  /** 최신 항목이 조건에 맞을 때만 패치 (늦게 온 자동 제안이, 아직 화면에 반영되지 않은 사용자 선택·저장을 덮지 않게) */
  const patchIf = useCallback((id: string, ok: (x: ImportItem) => boolean, p: Partial<ImportItem>) => {
    setItems((list) => list.map((x) => (x.id === id && ok(x) ? { ...x, ...p } : x)))
  }, [])

  /** from: 들어온 길. 붙여넣기는 파일 시각이 붙여 넣은 때라 전투 시각으로 쓰지 않는다 */
  const addFiles = useCallback(
    async (files: File[], from: 'paste' | 'drop' | 'pick') => {
      const images = files.filter((f) => f.type.startsWith('image/'))
      const small = images.filter((f) => f.size <= MAX_FILE_BYTES)
      const open = itemsRef.current.filter((x) => !['saved', 'duplicate', 'rejected'].includes(x.state)).length
      const accepted = small.slice(0, Math.max(0, MAX_BATCH - open))
      const skipped: string[] = []
      if (files.length > images.length) skipped.push(`이미지가 아닌 파일 ${files.length - images.length}개`)
      if (images.length > small.length) skipped.push(`25MB가 넘는 파일 ${images.length - small.length}개`)
      if (small.length > accepted.length) skipped.push(`한 번에 ${MAX_BATCH}장을 넘는 ${small.length - accepted.length}장`)
      if (skipped.length) notify(`${skipped.join(', ')}은 넣지 않았어요.${small.length > accepted.length ? ' 끝난 항목을 정리한 뒤 다시 넣어 주세요.' : ''}`)
      if (!accepted.length) return
      const added: ImportItem[] = await Promise.all(
        accepted.map(async (f) => {
          const unnamed = !f.name || f.name === 'image.png'
          const fileTime = from !== 'paste' && f.lastModified > 0 ? new Date(f.lastModified).toISOString() : null
          return {
            id: `imp-${seq++}`,
            name: unnamed ? `붙여넣기 ${new Date().toLocaleTimeString('ko-KR')}` : f.name,
            bytes: await f.arrayBuffer(),
            state: 'queued' as const,
            originalUrl: URL.createObjectURL(f),
            playedAt: fileTime,
            playedAtSource: fileTime ? ('file' as const) : null,
          }
        }),
      )
      setItems((list) => [...list, ...added])
      setSelectedId((cur) => cur ?? added[0].id)
    },
    [notify],
  )

  // Ctrl+V 붙여넣기 (가져오기 화면에 있는 동안)
  useEffect(() => {
    if (!active) return
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length) {
        e.preventDefault()
        void addFiles(files, 'paste')
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [addFiles, active])

  // 대기 중인 항목을 하나씩 처리
  useEffect(() => {
    if (busy.current || candidates.loading || candidates.loaded === 0) return
    const next = items.find((x) => x.state === 'queued')
    if (!next) return
    busy.current = true
    patch(next.id, { state: 'processing', message: undefined })
    void (async () => {
      try {
        const fileHash = await sha256Hex(next.bytes)
        const sameFile = await window.api.findFileDuplicate(fileHash)
        if (sameFile?.image) {
          patch(next.id, { state: 'duplicate', fileHash, existing: sameFile, bytes: EMPTY_BYTES, message: '이 파일은 이미 저장돼 있어요.' })
          return
        }
        let output: RecognizeOutput
        try {
          output = await recognizeBytes(next.bytes)
        } catch (e) {
          // 이미 저장된 파일이면 인식에 실패해도 중복으로 알린다
          if (sameFile) {
            patch(next.id, { state: 'duplicate', fileHash, existing: sameFile, bytes: EMPTY_BYTES, message: '이 파일은 이미 저장돼 있어요.' })
            return
          }
          throw e
        }
        const rec = output.recognition
        // 같은 파일인데 원본 이미지가 없는 기록 (다른 기기에서 동기화로 받은 기록): 이 스크린샷을 원본으로 붙일 수 있다
        if (sameFile) {
          const panelUrl = output.panelJpeg ? URL.createObjectURL(new Blob([output.panelJpeg as BlobPart], { type: 'image/jpeg' })) : undefined
          patch(next.id, {
            state: 'duplicate',
            fileHash,
            existing: sameFile,
            bytes: EMPTY_BYTES,
            output: output.panelJpeg ? output : undefined,
            panelUrl,
            message: output.panelJpeg
              ? '이 파일은 이미 저장돼 있어요. 다른 기기에서 받은 기록이라 원본 이미지가 없는데, "원본 붙이기"로 이 스크린샷을 붙일 수 있어요.'
              : '이 파일은 이미 저장돼 있어요.',
          })
          return
        }
        if (rec.kind !== 'report' || !rec.left || !rec.right) {
          patch(next.id, { state: 'rejected', fileHash, bytes: EMPTY_BYTES, message: rec.reason ?? '전투 리포트 화면이 아니에요.' })
          return
        }
        let draft = draftFromRecognition(rec)
        // 학생이 애매한 칸만 이름 OCR로 한 번 더 확인
        const released = roster.students.filter((s) => (settings.server === 'jp' ? s.released.jp : s.released.global))
        const pools = {
          striker: released.filter((s) => s.squad === 'striker').map((s) => s.key),
          special: released.filter((s) => s.squad === 'special').map((s) => s.key),
        }
        for (const side of ['left', 'right'] as const) {
          for (let i = 0; i < draft[side].slots.length; i++) {
            const slot = draft[side].slots[i]
            if (!needsStudent(slot) || !output.names) continue
            const text = await window.api.ocrLine(output.names[side][i]).catch(() => null)
            if (text) {
              const pool = i < STRIKER_COUNT ? pools.striker : pools.special
              const slots = draft[side].slots.map((s, j) => (j === i ? resolveByOcr(s, text, studentsByKey, pool) : s))
              draft = { ...draft, [side]: { ...draft[side], slots } }
            }
          }
        }
        const similar = battles.find((b) => b.panelHash && hammingHex(b.panelHash, rec.panelHash) <= 6)
        const maybeNewStudent = [...rec.left.slots, ...rec.right.slots].some(
          (s) => s.status === 'low' && !s.refConflict && (s.candidates[0]?.score ?? 0) < 0.45,
        )
        const panelUrl = output.panelJpeg ? URL.createObjectURL(new Blob([output.panelJpeg as BlobPart], { type: 'image/jpeg' })) : undefined
        patch(next.id, { state: 'review', fileHash, output, draft, panelUrl, similarTo: similar?.id, maybeNewStudent })
      } catch (e) {
        patch(next.id, { state: 'error', message: `인식하지 못했어요: ${(e as Error).message}` })
      } finally {
        busy.current = false
        // 다음 항목 처리를 위해 다시 렌더
        setItems((list) => [...list])
      }
    })()
  }, [items, candidates.loading, candidates.loaded, patch, battles, studentsByKey, roster, settings.server])

  // 상대 제안: 확인 단계의 항목마다 상대 닉네임을 읽고 프로필을 비교해 이 시즌 상대와 맞춰 본다 (하나씩, 기기 안에서).
  // 이름과 프로필이 모두 맞으면 상대를 골라 두고(바꿀 수 있다), 그 밖에는 제안만 한다. 읽은 닉네임은 "새 상대로" 버튼에 쓰려고
  // 그 항목에만 들고 있다가, 상대를 고르거나 저장하거나 목록에서 빼면 버린다. 사용자가 고른 뒤나 저장한 뒤에 온 결과는 버리고,
  // 시즌을 바꾸면 그 시즌 상대로 다시 맞춰 본다 (src/renderer/src/lib/opponentHints.ts)
  const hinting = useRef(false)
  const opponentsRef = useRef(opponents)
  opponentsRef.current = opponents
  const activeSeasonRef = useRef(activeSeasonId)
  activeSeasonRef.current = activeSeasonId
  const [hintTick, setHintTick] = useState(0)
  useEffect(() => {
    if (hinting.current || !activeSeasonId || !importNicknameOcrOn()) return
    const seasonId = activeSeasonId
    const next = items.find((x) => x.state === 'review' && x.output?.panelJpeg && !x.opponentTouched && x.hintSeason !== seasonId)
    if (!next) return
    if (!seasonOpponents(opponents, seasonId).length) {
      // 이 시즌에 이름 있는 상대가 없으면 읽지 않는다 (자동으로 고른 다른 시즌 상대만 비운다)
      patch(next.id, { hintSeason: seasonId, opponentHint: undefined, ...(next.opponentAuto ? { opponentId: undefined, opponentAuto: false } : {}) })
      return
    }
    hinting.current = true
    void (async () => {
      try {
        const hint = await suggestOpponent(next.output!.panelJpeg!, opponents, battles, seasonId)
        // 그사이 저장했거나, 사용자가 골랐거나, 시즌을 바꿨으면 버린다 (판단은 setItems 안의 최신 항목으로)
        if (activeSeasonRef.current !== seasonId) return
        const fresh = (x: ImportItem) => x.state === 'review' && !x.opponentTouched
        const wasAuto = !!itemsRef.current.find((x) => x.id === next.id)?.opponentAuto
        const clearAuto = wasAuto ? { opponentId: undefined, opponentAuto: false } : {}
        if (hint.kind === 'confirmed') {
          patchIf(next.id, fresh, { hintSeason: seasonId, opponentId: hint.opponent.id, opponentAuto: true, opponentHint: hint })
        } else if (hint.kind === 'anonymous' || hint.kind === 'none') {
          patchIf(next.id, fresh, { hintSeason: seasonId, ...clearAuto, opponentHint: undefined })
        } else {
          patchIf(next.id, fresh, { hintSeason: seasonId, ...clearAuto, opponentHint: hint })
        }
      } catch {
        patch(next.id, { hintSeason: seasonId })
      } finally {
        hinting.current = false
        setHintTick((n) => n + 1)
      }
    })()
  }, [items, activeSeasonId, opponents, battles, patch, patchIf, hintTick])

  // 목록에서 사라진 항목의 미리보기 주소 정리
  const urls = useRef(new Set<string>())
  useEffect(() => {
    const live = new Set(items.flatMap((x) => [x.panelUrl, x.originalUrl]).filter((u): u is string => !!u))
    for (const u of urls.current) if (!live.has(u)) URL.revokeObjectURL(u)
    urls.current = live
  }, [items])

  const seasonName = (id: string) => seasons.find((s) => s.id === id)?.name ?? '삭제된 시즌'
  // 고를 시즌이 없으면(공식 시즌 목록을 아직 못 받았거나 등록된 시즌이 없음) 임시 기록에 모았다가 나중에 옮긴다
  const targetName = activeSeason?.name ?? SCRATCH_SEASON_NAME

  type SaveOutcome = 'saved' | 'duplicate' | 'failed' | 'skipped'

  /** sink: 저장한 전투를 모을 곳 (이긴 판이 있으면 승리 대사 카드, lib/victory.ts). 부르는 쪽마다 따로 둔다 */
  const save = async (item: ImportItem, force = false, sink?: BattleRecord[]): Promise<SaveOutcome> => {
    if (!item.draft || !item.output || !item.fileHash) return 'skipped'
    if (attentionCount(item.draft) > 0) return 'skipped'
    patch(item.id, { state: 'saving' })
    try {
      const seasonId = activeSeasonId ?? (await window.api.ensureScratchSeason()).id
      const res = await window.api.saveBattle(
        {
          seasonId,
          playedAt: item.playedAt,
          playedAtSource: item.playedAt ? (item.playedAtSource ?? 'manual') : undefined,
          fileHash: item.fileHash,
          panelHash: item.output.recognition.panelHash,
          left: toBattleSide(item.draft.left),
          right: toBattleSide(item.draft.right),
        },
        item.output.panelJpeg,
        force,
      )
      if (!res.record) {
        const existing = res.existing ?? undefined
        const where = existing ? ` (${seasonName(existing.seasonId)} · ${shortDateTime(existing.createdAt)})` : ''
        const attach = existing && !existing.image ? ' 그 기록에는 원본 이미지가 없어서 "원본 붙이기"로 이 스크린샷을 붙일 수 있어요.' : ''
        patch(
          item.id,
          res.duplicate === 'file'
            ? { state: 'duplicate', existing, message: `이 파일은 이미 저장돼 있어요${where}.${attach}` }
            : { state: 'conflict', existing, message: `역할·승패·학생·딜량이 모두 같은 전투가 이미 있어요${where}. 같은 전투를 다시 찍은 거라면 건너뛰세요.${attach}` },
        )
        return 'duplicate'
      }
      // 사용자가 직접 확인한 칸의 초상화는 그 학생의 기준 이미지로 남긴다 (이 기록을 고치거나 지우면 함께 철회).
      // 전투는 이미 저장됐으므로 여기서 실패해도 저장은 성공으로 두고 알리기만 한다
      let learned = 0
      let learnFailed = 0
      for (const side of ['left', 'right'] as const) {
        for (const [i, slot] of item.draft[side].slots.entries()) {
          if (!slot.learn || !slot.studentKey || !item.output.portraits) continue
          try {
            await window.api.addStudentRef(slot.studentKey, item.output.portraits[side][i], { battleId: res.record.id, side, slot: i })
            learned++
          } catch {
            learnFailed++
          }
        }
      }
      // 상대 연결: 새로 저장한 전투에만 (같은 전투로 막힌 기존 기록에는 붙이지 않는다). 실패해도 전투는 저장됨.
      // 고른 뒤 시즌 탭을 바꿨으면 다른 시즌의 상대는 붙이지 않는다 (화면에서도 "정하지 않음"으로 보인다)
      let linkFailed: string | null = null
      // 일괄 저장 중에 새로 만든 상대도 찾도록 최신 목록으로
      const target = targetForSeason(opponentsRef.current, item.opponentId ?? null, seasonId)
      if (target) {
        try {
          setOpponents(await window.api.linkBattle(res.record.id, target))
        } catch (e) {
          linkFailed = (e as Error).message
        }
      }
      await Promise.all([refreshData(), learned ? refreshRoster() : undefined]).catch(() => undefined)
      const savedMsg = `${targetName}에 저장했어요.`
      const notes = [
        learnFailed ? `직접 확인한 초상화 ${learnFailed}개는 기준 이미지로 남기지 못했어요.` : '',
        linkFailed ? `상대는 연결하지 못했어요(${linkFailed}). "상대 다시 연결"을 누르거나 대전 분석 화면에서 연결할 수 있어요.` : '',
      ].filter(Boolean)
      sink?.push(res.record)
      patch(item.id, {
        state: 'saved',
        message: notes.length ? `${savedMsg} 다만 ${notes.join(' ')}` : savedMsg,
        savedId: res.record.id,
        linkRetry: linkFailed && target ? target : undefined,
        bytes: EMPTY_BYTES,
        output: undefined,
        opponentHint: undefined,
      })
      if (learnFailed) notify(`저장은 됐지만 기준 이미지 ${learnFailed}개를 남기지 못했어요.`, 'error')
      if (linkFailed) notify('저장은 됐지만 상대를 연결하지 못했어요. 대전 분석 화면에서 다시 연결해 주세요.', 'error')
      return 'saved'
    } catch (e) {
      patch(item.id, { state: 'review', message: `저장하지 못했어요: ${(e as Error).message}` })
      return 'failed'
    }
  }

  /** 확인 화면의 상대 칸 아래 줄: 읽는 중 / 자동으로 골랐음 / 제안 (고를 상대, 읽은 닉네임으로 새 상대) */
  const hintView = (item: ImportItem): OpponentHintView | undefined => {
    if (item.state !== 'review' || !activeSeasonId || item.opponentTouched) return undefined
    const season = seasonOpponents(opponents, activeSeasonId)
    if (item.hintSeason === activeSeasonId) {
      return opponentHintView(item.opponentHint, season, item.opponentAuto && item.opponentId ? item.opponentId : null)
    }
    if (item.output?.panelJpeg && importNicknameOcrOn() && season.length) return { kind: 'reading' }
    return undefined
  }

  /** 원본 이미지가 없는 기존 기록에 이 스크린샷의 리포트 이미지를 붙인다 (같은 파일 또는 같은 내용일 때만) */
  const attachImage = async (item: ImportItem) => {
    const jpeg = item.output?.panelJpeg
    if (!item.existing || item.existing.image || !jpeg || !item.fileHash) return
    const key = item.draft ? contentKey({ left: toBattleSide(item.draft.left), right: toBattleSide(item.draft.right) }) : ''
    const before = item.state
    // 붙이는 동안 잠근다 ("그래도 저장"과 겹치지 않게)
    patch(item.id, { state: 'saving' })
    try {
      await window.api.attachBattleImage(item.existing.id, { fileHash: item.fileHash, contentKey: key }, jpeg)
      await refreshData().catch(() => undefined)
      patch(item.id, {
        state: 'saved',
        message: `기존 기록(${seasonName(item.existing.seasonId)})에 원본 이미지를 붙였어요.`,
        bytes: EMPTY_BYTES,
        output: undefined,
        opponentHint: undefined,
      })
    } catch (e) {
      patch(item.id, { state: before })
      notify(`원본을 붙이지 못했어요: ${(e as Error).message}`, 'error')
    }
  }

  /** 저장은 됐지만 상대 연결에 실패한 항목: 전투를 다시 저장하지 않고 연결만 다시 한다 */
  const retryLink = async (item: ImportItem) => {
    if (!item.savedId || !item.linkRetry) return
    try {
      setOpponents(await window.api.linkBattle(item.savedId, item.linkRetry))
      patch(item.id, { linkRetry: undefined, message: `${targetName}에 저장했고 상대도 연결했어요.` })
    } catch (e) {
      notify(`상대를 연결하지 못했어요: ${(e as Error).message}`, 'error')
    }
  }

  const isReady = (x: ImportItem) => x.state === 'review' && !!x.draft && attentionCount(x.draft) === 0
  const readyItems = items.filter(isReady)
  const saveAll = async () => {
    if (batch || addingOpponent) return
    const ids = readyItems.map((x) => x.id)
    setBatch({ done: 0, total: ids.length })
    const savedNow: BattleRecord[] = []
    // 인연 랭크를 저장 앞뒤로 비교하려고 저장하기 직전의 기록 (lib/victory.ts)
    const before = await allBattles()
    const counts: Record<SaveOutcome, number> = { saved: 0, duplicate: 0, failed: 0, skipped: 0 }
    const startEpoch = dataEpoch()
    let interrupted = false
    try {
      for (const [i, id] of ids.entries()) {
        // 저장 중에 백업을 복원하면 데이터가 통째로 바뀌므로 남은 항목은 저장하지 않는다
        if (dataEpoch() !== startEpoch) {
          interrupted = true
          counts.skipped += ids.length - i
          break
        }
        // 시작 뒤에 고쳤거나 뺀 항목을 반영: 지금 목록에 없거나 확인할 항목이 생겼으면 건너뛴다
        const current = itemsRef.current.find((x) => x.id === id)
        counts[current && isReady(current) ? await save(current, false, savedNow) : 'skipped']++
        setBatch({ done: i + 1, total: ids.length })
      }
    } finally {
      setBatch(null)
    }
    const parts = [`${counts.saved}건을 ${targetName}에 저장했어요.`]
    if (counts.duplicate) parts.push(`${counts.duplicate}건은 이미 있는 전투라 멈췄어요.`)
    if (interrupted) parts.push(`백업을 복원해서 남은 ${counts.skipped}건은 저장하지 않았어요. 확인한 뒤 다시 저장해 주세요.`)
    else if (counts.skipped) parts.push(`${counts.skipped}건은 저장 중에 고치거나 빼서 건너뛰었어요.`)
    if (counts.failed) parts.push(`${counts.failed}건은 저장하지 못했어요. 목록에서 확인해 주세요.`)
    // 여러 판을 저장했으면 당번이 모모톡으로 정리해 알린다 (멈추거나 못 한 항목은 따로 알린다: 창에 묻히지 않게)
    const momo = savedNow.length >= 2 ? await momoToast(savedNow, before, studentsByKey).catch(() => null) : null
    if (momo) {
      showMomo(momo)
      if (parts.length > 1) notify(parts.slice(1).join(' '), counts.failed ? 'error' : 'info')
      return
    }
    // 인연 랭크가 오른 학생이 있거나 이긴 판이 있으면 저장 결과를 학생 카드로
    const wins = savedNow.filter((r) => r.left.outcome === 'win')
    const card = await saveToast(savedNow, before, studentsByKey)
    if (card) {
      notifyVictory(`${parts[0].replace(/\.$/, '')}${wins.length ? ` · 승리 ${wins.length}판` : ''}`, card)
      if (parts.length > 1) notify(parts.slice(1).join(' '), counts.failed ? 'error' : 'info')
      return
    }
    notify(parts.join(' '), counts.failed ? 'error' : counts.saved ? 'success' : 'info')
  }
  const clearDone = () => {
    setItems((list) => list.filter((x) => !['saved', 'duplicate', 'rejected'].includes(x.state)))
  }

  const selected = items.find((x) => x.id === selectedId) ?? null
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void addFiles(Array.from(e.dataTransfer.files), 'drop')
  }

  const rosterEmpty = roster.students.length === 0
  const iconsMissing = !rosterEmpty && !candidates.loading && candidates.loaded === 0
  const waiting = items.filter((x) => x.state === 'queued' || x.state === 'processing').length

  const fileInputEl = (
    <input
      ref={fileInput}
      type="file"
      accept="image/*"
      multiple
      hidden
      onChange={(e) => {
        const files = Array.from(e.target.files ?? [])
        void addFiles(files, 'pick')
        e.target.value = ''
        // 휴대폰: 고르면 바로 확인 화면으로
        if (phone && files.length) setReviewing(true)
      }}
    />
  )
  const notices = (
    <>
        {(rosterEmpty || iconsMissing) && (
          <div className="notice warn notice-action" role="alert">
            <TriangleAlert size={14} aria-hidden />
            <span>
              {rosterEmpty
                ? '학생 명부가 비어 있어요. 학생 목록과 아이콘을 받아 와야 초상화를 알아볼 수 있어요.'
                : `학생 아이콘을 읽지 못했어요${candidates.error ? ` (${candidates.error})` : ''}. 명부를 다시 동기화해 주세요.`}
            </span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void syncRoster()} disabled={rosterSync.running}>
              {rosterSync.running ? <Spinner /> : <RefreshCw size={14} aria-hidden />}
              {rosterSync.running && rosterSync.progress?.total ? (
                <span className="num">
                  {rosterSync.progress.done}/{rosterSync.progress.total}
                </span>
              ) : (
                '학생 명부 동기화'
              )}
            </button>
          </div>
        )}
        {!activeSeasonId && (
          <p className="notice" role="status">
            <Info size={14} aria-hidden />
            <span>
              고를 시즌이 없어서 &quot;{SCRATCH_SEASON_NAME}&quot;에 저장해요. 공식 시즌이 생기면 시즌 탭에서 옮길 수 있어요.
            </span>
          </p>
        )}
        {candidates.loading && <Spinner label="학생 아이콘 준비 중" />}
        {!candidates.loading && candidates.loaded > 0 && candidates.missing.length > 0 && (
          <p className="notice warn">
            아이콘이 없는 학생 <span className="num">{candidates.missing.length}</span>명은 알아보지 못해요. 명부를 다시 동기화하면 받아 와요.
          </p>
        )}

    </>
  )
  /** 고른 항목 저장: 저장했으면 확인할 다음 항목으로 (뒤쪽 먼저, 없으면 앞쪽) */
  const saveSelected = (force: boolean) => {
    if (!selected || addingOpponent) return
    const id = selected.id
    const savedNow: BattleRecord[] = []
    const item = selected
    void (async () => {
      const before = await allBattles()
      return { r: await save(item, force, savedNow), before }
    })().then(({ r, before }) => {
      if (r === 'failed') notify('저장하지 못했어요. 화면의 안내를 확인해 주세요.', 'error')
      if (r === 'saved') {
        // 인연 랭크가 오르면 인연 대사, 아니면 이긴 판의 승리 대사 (보통 저장은 알림 없이 목록에만 표시한다)
        const rec = savedNow[0]
        if (rec)
          void saveToast(savedNow, before, studentsByKey).then((card) => {
            if (card) notifyVictory(`${targetName}에 저장했어요 · ${roleLabel[rec.left.role]} ${rec.left.outcome === 'win' ? '승리' : '패배'}`, card)
          })
        const list = itemsRef.current
        const at = list.findIndex((x) => x.id === id)
        const next = [...list.slice(at + 1), ...list.slice(0, Math.max(0, at))].find((x) => x.state === 'review')
        if (next) setSelectedId(next.id)
      }
    })
  }
  /** 목록에서 빼기: 휴대폰은 한 장씩 보므로 다음 장으로 (PC는 비워 둔다) */
  const removeSelected = () => {
    if (!selected) return
    const id = selected.id
    const list = itemsRef.current
    const at = list.findIndex((x) => x.id === id)
    setItems((l) => l.filter((x) => x.id !== id))
    setSelectedId(phone ? (list[at + 1]?.id ?? list[at - 1]?.id ?? null) : null)
  }

  // ── 휴대폰 (시안 01 A "한 장씩 넘기며 확인") ──
  // 확인하는 동안은 앱 위쪽 막대 대신 "× 스크린샷 확인 2/5 · 목록 · ⋯" 머리(뒤로가기·×로 처음 화면, 남은 장은 그대로)
  if (phone) {
    if (!inReview) {
      return (
        <div className="import-page phone" hidden={!active}>
          {fileInputEl}
          <h1 className="visually-hidden">가져오기</h1>
          <PhoneImportStart
            targetName={targetName}
            notices={notices}
            remaining={items.filter((x) => !['saved', 'duplicate', 'rejected'].includes(x.state)).length}
            onResume={() => setReviewing(true)}
            onPick={() => fileInput.current?.click()}
          />
        </div>
      )
    }
    const at = selected ? items.findIndex((x) => x.id === selected.id) : -1
    /** 다음 장으로 (확인할 것 먼저, 없으면 바로 다음) */
    const goNext = () => {
      const list = itemsRef.current
      const from = list.findIndex((x) => x.id === selectedId)
      const rest = [...list.slice(from + 1), ...list.slice(0, Math.max(0, from))]
      const next = rest.find((x) => x.state === 'review' || x.state === 'queued' || x.state === 'processing') ?? rest[0]
      if (next) setSelectedId(next.id)
    }
    const attention = selected?.draft ? attentionCount(selected.draft) : 0
    const nextAttention = selected?.draft ? firstAttention(selected.draft) : null
    const editable = !!selected?.draft && (selected.state === 'review' || selected.state === 'saving' || selected.state === 'conflict')
    const failed = selected && ['error', 'rejected', 'duplicate', 'conflict'].includes(selected.state)
    const moreReview = items.some((x) => x.id !== selected?.id && x.state === 'review')
    const actions = selected
      ? [
          { id: 'more', icon: <ImagePlus size={18} aria-hidden />, label: '스크린샷 더 고르기', run: () => fileInput.current?.click() },
          ...(selected.panelUrl || selected.originalUrl ? [{ id: 'zoom', icon: <Maximize2 size={18} aria-hidden />, label: '원본 크게 보기', run: () => setZoom(true) }] : []),
          ...(selected.state === 'error'
            ? [{ id: 'retry', icon: <RefreshCw size={18} aria-hidden />, label: '다시 시도', run: () => patch(selected.id, { state: 'queued', message: undefined }) }]
            : []),
          ...((selected.state === 'duplicate' || selected.state === 'conflict') && selected.existing && !selected.existing.image && selected.output?.panelJpeg
            ? [{ id: 'attach', icon: <ImagePlus size={18} aria-hidden />, label: '원본 붙이기', run: () => void attachImage(selected) }]
            : []),
          ...(selected.state === 'conflict' ? [{ id: 'force', icon: <Save size={18} aria-hidden />, label: '그래도 저장', run: () => saveSelected(true) }] : []),
          ...(selected.state === 'saved' && selected.linkRetry
            ? [{ id: 'relink', icon: <RefreshCw size={18} aria-hidden />, label: '상대 다시 연결', run: () => void retryLink(selected) }]
            : []),
          { id: 'remove', icon: <Trash2 size={18} aria-hidden />, label: '목록에서 빼기', run: removeSelected, danger: true },
        ]
      : []
    const railTone = (x: ImportItem): { text: string; tone: RailTone } => {
      const s = shortState(x)
      return { text: s.text, tone: x.state === 'saved' ? 'saved' : s.tone === 'ok' ? 'ready' : s.tone === 'warn' ? 'warn' : s.tone === 'bad' ? 'bad' : 'busy' }
    }
    return (
      <div className="import-page phone reviewing" hidden={!active}>
        {fileInputEl}
        <header className="pimp-top">
          <button type="button" className="btn btn-ghost btn-icon" aria-label="확인 그만두기 (남은 장은 그대로)" onClick={() => setReviewing(false)}>
            <X size={20} aria-hidden />
          </button>
          <div className="pimp-title">
            <h1>
              스크린샷 확인{' '}
              <span className="num">
                {at + 1} / {items.length}
              </span>
            </h1>
            <span className="caption">{targetName}에 저장</span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" aria-label={`가져온 스크린샷 목록 ${items.length}장`} onClick={() => setQueueOpen(true)}>
            <List size={20} aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="이 스크린샷 작업" onClick={() => setMenuOpen(true)}>
            <MoreHorizontal size={20} aria-hidden />
          </button>
        </header>
        <ReviewRail items={items.map((x) => ({ id: x.id, ...railTone(x) }))} selectedId={selectedId} onSelect={setSelectedId} />
        {selected ? (
          <>
            {(selected.panelUrl || selected.originalUrl) && (
              <figure className="pimp-orig">
                <img src={selected.panelUrl ?? selected.originalUrl} alt={selected.panelUrl ? '인식한 전투 리포트' : '넣은 스크린샷'} />
                <button type="button" className="pimp-zoom" onClick={() => setZoom(true)}>
                  <Maximize2 size={14} aria-hidden />
                  크게
                </button>
              </figure>
            )}
            {notices}
            {selected.message && (
              <p className={`notice ${failed ? 'warn' : ''}`} role={failed ? 'alert' : 'status'}>
                {failed && <TriangleAlert size={14} aria-hidden />}
                {selected.message}
              </p>
            )}
            {selected.output?.recognition.warnings.map((w) => (
              <p key={w} className="notice warn" role="status">
                <TriangleAlert size={14} aria-hidden />
                {w}
              </p>
            ))}
            {selected.similarTo && selected.state === 'review' && (
              <p className="notice warn" role="status">
                <TriangleAlert size={14} aria-hidden />
                비슷한 화면이 이미 저장돼 있어요. 같은 전투를 다시 찍은 건 아닌지 확인해 주세요.
              </p>
            )}
            {selected.maybeNewStudent && selected.state === 'review' && (
              <p className="notice warn" role="status">
                <TriangleAlert size={14} aria-hidden />
                알아보지 못한 초상화가 있어요. 새로 나온 학생이라면 학생 명부에서 동기화를 한 뒤 다시 넣어 주세요.
              </p>
            )}
            {(selected.state === 'queued' || selected.state === 'processing') && <DutyWaiting label="스크린샷을 읽는 중이에요" />}
            {editable && (
              <PhoneReviewEditor
                draft={selected.draft!}
                panelUrl={selected.panelUrl ?? null}
                onChange={(d) => patch(selected.id, { draft: d })}
                readOnly={selected.state === 'saving'}
                playedAt={selected.playedAt}
                playedAtSource={selected.playedAtSource}
                onPlayedAt={(playedAt) => patch(selected.id, { playedAt, playedAtSource: playedAt ? 'manual' : null })}
                opponent={{
                  seasonId: activeSeasonId,
                  value: targetForSeason(opponents, selected.opponentId ?? null, activeSeasonId),
                  onChange: (opponentId) => patch(selected.id, { opponentId, opponentTouched: true, opponentAuto: false, opponentHint: undefined }),
                  hint: hintView(selected),
                  onAddingChange: setAddingOpponent,
                }}
              />
            )}
          </>
        ) : (
          <p className="caption">위에서 확인할 스크린샷을 골라 주세요.</p>
        )}
        {selected && (
          <div className="pimp-bar" role="group" aria-label="이 스크린샷">
            {attention > 0 && nextAttention && (selected.state === 'review' || selected.state === 'saving') && (
              <p className="pimp-bar-note">
                <TriangleAlert size={14} aria-hidden />
                확인할 칸 <span className="num">{attention}</span>개 · <strong>{attentionLabel(nextAttention)}</strong>
              </p>
            )}
            <div className="pimp-bar-row">
              {selected.state === 'review' || selected.state === 'saving' ? (
                <>
                  <button type="button" className="btn btn-secondary" onClick={goNext} disabled={selected.state === 'saving' || items.length < 2}>
                    건너뛰기
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary pimp-main"
                    disabled={selected.state === 'saving' || saveLocked}
                    onClick={() => (attention > 0 && nextAttention ? focusAttention(nextAttention) : saveSelected(false))}
                  >
                    {selected.state === 'saving' && <Spinner />}
                    {moreReview ? '저장하고 다음' : '저장'}{' '}
                    <span className="num pimp-count">
                      {at + 1}/{items.length}
                    </span>
                    <ArrowRight size={16} aria-hidden />
                  </button>
                </>
              ) : selected.state === 'conflict' ? (
                <>
                  <button type="button" className="btn btn-secondary" onClick={goNext} disabled={items.length < 2}>
                    건너뛰기
                  </button>
                  <button type="button" className="btn btn-primary pimp-main" onClick={() => saveSelected(true)} disabled={saveLocked}>
                    <Save size={16} aria-hidden />
                    그래도 저장
                  </button>
                </>
              ) : selected.state === 'queued' || selected.state === 'processing' ? (
                <>
                  <p className="pimp-reading">
                    <Spinner label="읽는 중" />
                  </p>
                  <button type="button" className="btn btn-secondary pimp-main" onClick={goNext} disabled={items.length < 2}>
                    건너뛰기
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-primary pimp-main" onClick={items.length > 1 ? goNext : () => setReviewing(false)}>
                  {items.length > 1 ? '다음 장' : '처음 화면으로'}
                  <ArrowRight size={16} aria-hidden />
                </button>
              )}
            </div>
          </div>
        )}

        <Dialog open={menuOpen && !!selected} title="이 스크린샷" onClose={() => setMenuOpen(false)}>
          <ul className="pchoices" aria-label="이 스크린샷 작업">
            {actions.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className={`paction ${a.danger ? 'danger' : ''}`}
                  onClick={() => {
                    setMenuOpen(false)
                    a.run()
                  }}
                >
                  {a.icon}
                  {a.label}
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
        <Dialog
          open={queueOpen}
          title={`가져온 스크린샷 ${items.length}`}
          onClose={() => setQueueOpen(false)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={clearDone} disabled={!!batch}>
                <Trash2 size={16} aria-hidden />
                끝난 항목 정리
              </button>
              <button type="button" className="btn btn-primary" disabled={saveLocked || !readyItems.length} onClick={() => void saveAll()}>
                {batch ? <Spinner /> : <Save size={16} aria-hidden />}
                {batch ? (
                  <span className="num">
                    저장 중 {batch.done}/{batch.total}
                  </span>
                ) : (
                  <>
                    저장 가능 <span className="num">{readyItems.length}</span>장 모두 저장
                  </>
                )}
              </button>
            </>
          }
        >
          {waiting > 0 && (
            <p className="caption" role="status">
              인식 대기 {waiting}장
            </p>
          )}
          <ul className="queue" aria-label="가져온 스크린샷 목록">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`queue-item ${item.id === selectedId ? 'selected' : ''}`}
                  aria-current={item.id === selectedId}
                  onClick={() => {
                    setSelectedId(item.id)
                    setQueueOpen(false)
                  }}
                >
                  <span className="queue-thumb">{item.panelUrl || item.originalUrl ? <img src={item.panelUrl ?? item.originalUrl} alt="" /> : <ImagePlus size={18} aria-hidden />}</span>
                  <span className="queue-text">
                    <span className="queue-name">{item.name}</span>
                    {stateBadge(item)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
        <Dialog open={zoom && !!selected} title="원본 리포트" wide onClose={() => setZoom(false)}>
          {selected && (selected.panelUrl || selected.originalUrl) && <img className="full-image" src={selected.panelUrl ?? selected.originalUrl} alt="원본 리포트 크게" />}
        </Dialog>
      </div>
    )
  }

  return (
    <div className="import-page" hidden={!active}>
      <aside className="import-side">
        <div
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <ImagePlus size={28} aria-hidden />
          <p className="dropzone-hint">
            스크린샷을 여기에 끌어 놓거나
            <br />
            <kbd>Ctrl</kbd>+<kbd>V</kbd>로 붙여넣으세요
          </p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current?.click()}>
            <FolderOpen size={14} aria-hidden />
            파일 선택
          </button>
          {fileInputEl}
          <p className="caption">전투 리포트 상세 화면을, 디스코드 오버레이를 끈 상태로 캡처해 주세요.</p>
        </div>

        {notices}

        <div className="queue-head">
          <h2>
            가져온 스크린샷 <span className="num muted">{items.length}</span>
          </h2>
          <div className="queue-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saveLocked || !readyItems.length}
              onClick={() => void saveAll()}
            >
              {batch ? <Spinner /> : <Save size={14} aria-hidden />}
              {batch ? (
                <span className="num">
                  저장 중 {batch.done}/{batch.total}
                </span>
              ) : (
                <>
                  모두 저장 <span className="num">{readyItems.length || ''}</span>
                </>
              )}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearDone} disabled={!!batch}>
              <Trash2 size={14} aria-hidden />
              끝난 항목 정리
            </button>
          </div>
          {waiting > 0 && (
            <p className="caption" role="status">
              인식 대기 {waiting}장
            </p>
          )}
        </div>
        <ul className="queue" aria-label="가져온 스크린샷 목록">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={`queue-item ${item.id === selectedId ? 'selected' : ''}`}
                onClick={() => setSelectedId(item.id)}
                aria-current={item.id === selectedId}
              >
                <span className="queue-thumb">
                  {item.panelUrl || item.originalUrl ? <img src={item.panelUrl ?? item.originalUrl} alt="" /> : <ImagePlus size={18} aria-hidden />}
                </span>
                <span className="queue-text">
                  <span className="queue-name">{item.name}</span>
                  {stateBadge(item)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="import-main" aria-label="인식 결과 확인">
        {!selected ? (
          // 좁은 화면에서는 위의 넣기 상자와 겹치는 안내라 숨긴다
          <div className="import-empty">
            <DutyEmptyState icon={<ImagePlus size={40} />} title="스크린샷을 넣어 주세요">
              왼쪽에 끌어 놓거나 Ctrl+V로 붙여넣으면 승패와 편성을 자동으로 읽어요.
            </DutyEmptyState>
          </div>
        ) : (
          <ReviewPanel
            item={selected}
            seasonName={targetName}
            batchRunning={saveLocked}
            onDraft={(d) => patch(selected.id, { draft: d })}
            onPlayedAt={(playedAt) => patch(selected.id, { playedAt, playedAtSource: playedAt ? 'manual' : null })}
            opponentSeasonId={activeSeasonId}
            opponentValue={targetForSeason(opponents, selected.opponentId ?? null, activeSeasonId)}
            onOpponent={(opponentId) => patch(selected.id, { opponentId, opponentTouched: true, opponentAuto: false, opponentHint: undefined })}
            opponentHint={hintView(selected)}
            onAddingOpponent={setAddingOpponent}
            onSave={saveSelected}
            onRetry={() => patch(selected.id, { state: 'queued', message: undefined })}
            onRetryLink={() => void retryLink(selected)}
            onAttach={() => void attachImage(selected)}
            onRemove={removeSelected}
          />
        )}
      </section>
    </div>
  )
}

function ReviewPanel({
  item,
  seasonName,
  batchRunning,
  onDraft,
  onPlayedAt,
  opponentSeasonId,
  opponentValue,
  opponentHint,
  onAddingOpponent,
  onOpponent,
  onSave,
  onRetry,
  onRetryLink,
  onAttach,
  onRemove,
}: {
  item: ImportItem
  seasonName: string
  batchRunning: boolean
  onDraft: (d: Draft) => void
  onPlayedAt: (iso: string | null) => void
  /** 상대를 고를 시즌 (임시 기록에 저장할 때는 아직 없음) */
  opponentSeasonId: string | null
  /** 이 시즌에서 쓸 수 있는 상대 지정 (다른 시즌 상대는 null) */
  opponentValue: string | null
  /** 닉네임·프로필로 찾은 상대 제안 (상대 칸 아래 한 줄) */
  opponentHint?: OpponentHintView
  onAddingOpponent: (adding: boolean) => void
  onOpponent: (id: string | null) => void
  onSave: (force: boolean) => void
  onRetry: () => void
  onRetryLink: () => void
  onAttach: () => void
  onRemove: () => void
}) {
  const rec = item.output?.recognition
  const attention = item.draft ? attentionCount(item.draft) : 0
  const next = item.draft ? firstAttention(item.draft) : null
  const editable = item.draft && (item.state === 'review' || item.state === 'saving' || item.state === 'conflict')
  const failed = item.state === 'error' || item.state === 'rejected' || item.state === 'duplicate' || item.state === 'conflict'
  return (
    <div className="review">
      <header className="review-head">
        <div>
          <h1>{item.name}</h1>
          <p className="review-season">
            저장할 시즌 <strong>{seasonName}</strong>
          </p>
          <label className="played-at">
            전투 시각
            <input
              className="input input-sm"
              type="datetime-local"
              value={toLocalInput(item.playedAt)}
              disabled={!editable || item.state === 'saving'}
              onChange={(e) => onPlayedAt(fromLocalInput(e.target.value))}
            />
            {!item.playedAt ? (
              <span>비워 두면 가져온 시각으로 정렬해요</span>
            ) : item.playedAtSource === 'file' ? (
              <span>스크린샷 파일 시각이에요. 다르면 고쳐 주세요</span>
            ) : null}
          </label>
        </div>
        <div className="review-actions">
          <button type="button" className="btn btn-ghost" onClick={onRemove} disabled={item.state === 'saving'}>
            <Trash2 size={16} aria-hidden />
            목록에서 빼기
          </button>
          {item.state === 'error' && (
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              <RefreshCw size={16} aria-hidden />
              다시 시도
            </button>
          )}
          {(item.state === 'duplicate' || item.state === 'conflict') && item.existing && !item.existing.image && item.output?.panelJpeg && (
            <button type="button" className="btn btn-primary" onClick={onAttach} disabled={batchRunning}>
              <ImagePlus size={16} aria-hidden />
              원본 붙이기
            </button>
          )}
          {item.state === 'saved' && item.linkRetry && (
            <button type="button" className="btn btn-secondary" onClick={onRetryLink}>
              <RefreshCw size={16} aria-hidden />
              상대 다시 연결
            </button>
          )}
          {item.state === 'conflict' && (
            <button type="button" className="btn btn-secondary" onClick={() => onSave(true)} disabled={batchRunning}>
              <Save size={16} aria-hidden />
              그래도 저장
            </button>
          )}
          {item.state === 'review' && next && (
            <button type="button" className="btn btn-secondary" onClick={() => focusAttention(next)}>
              <TriangleAlert size={16} aria-hidden />
              확인할 칸으로
            </button>
          )}
          {(item.state === 'review' || item.state === 'saving') && (
            <button type="button" className="btn btn-primary" disabled={attention > 0 || item.state === 'saving' || batchRunning} onClick={() => onSave(false)}>
              {item.state === 'saving' ? <Spinner /> : <Save size={16} aria-hidden />}
              {attention > 0 ? `확인할 항목 ${attention}개 남음` : '저장'}
            </button>
          )}
        </div>
      </header>

      {item.message && (
        <p className={`notice ${failed ? 'warn' : ''}`} role={failed ? 'alert' : 'status'}>
          {failed && <TriangleAlert size={14} aria-hidden />}
          {item.message}
        </p>
      )}
      {rec?.warnings.map((w) => (
        <p key={w} className="notice warn" role="status">
          <TriangleAlert size={14} aria-hidden />
          {w}
        </p>
      ))}
      {item.similarTo && item.state === 'review' && (
        <p className="notice warn" role="status">
          <TriangleAlert size={14} aria-hidden />
          비슷한 화면이 이미 저장돼 있어요. 같은 전투를 다시 찍은 건 아닌지 확인해 주세요.
        </p>
      )}
      {item.maybeNewStudent && item.state === 'review' && (
        <p className="notice warn" role="status">
          <TriangleAlert size={14} aria-hidden />
          알아보지 못한 초상화가 있어요. 새로 나온 학생이라면 학생 명부에서 동기화를 한 뒤 다시 넣어 주세요.
        </p>
      )}

      {(item.state === 'processing' || item.state === 'queued') && <DutyWaiting label="스크린샷을 읽는 중이에요" />}

      {/* 원본과 편집기: 넓으면 나란히(원본은 스크롤해도 옆에 남는다), 좁으면 원본 아래 편집기 */}
      <div className={`review-body ${editable && (item.panelUrl || item.originalUrl) ? 'with-editor' : ''}`}>
        {(item.panelUrl || item.originalUrl) && (
          <figure className={`review-panel${item.panelUrl ? '' : ' original'}`}>
            <img src={item.panelUrl ?? item.originalUrl} alt={item.panelUrl ? '인식한 전투 리포트' : '넣은 스크린샷'} />
          </figure>
        )}
        {editable && (
          <BattleEditor
            draft={item.draft!}
            panelUrl={item.panelUrl ?? null}
            onChange={onDraft}
            readOnly={item.state === 'saving'}
            opponent={{ seasonId: opponentSeasonId, value: opponentValue, onChange: onOpponent, hint: opponentHint, onAddingChange: onAddingOpponent }}
          />
        )}
      </div>
    </div>
  )
}
