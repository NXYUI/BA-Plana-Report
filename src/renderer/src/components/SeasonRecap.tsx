// 시즌 결산 창 (사용자가 고른 시안: mockups/시즌 결산·모모톡 (10-29)/결산 B 샬레 활동 보고서, D 들어가는 길).
// 샬레 활동 보고서 모양의 그림(lib/recapCard.ts) 하나를 미리 보기와 "이미지로 저장"에 함께 쓰고, "복사"는 같은 내용을 글로.
// 내 편(왼쪽) 기록만 담는다: 상대 닉네임·편성은 넣지 않는다. 진행 중인 시즌은 "지금까지".
// 공식 시즌이 끝난 뒤 처음 열면 한 번, 그 시즌 가장 많이 함께한 학생이 알린다 (useSeasonEndNotice → components/RecapNotice.tsx).

import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, ImageDown, ShieldCheck, Trophy } from 'lucide-react'
import { useApp, type SeasonView } from '../lib/store'
import { closeRecap, markRecapSeen, recapSeen, showRecapNotice, useRecapOpen } from '../lib/recap'
import { RECAP_H, RECAP_W, drawRecap, loadRecapImages, recapPng, type RecapDraw } from '../lib/recapCard'
import { useDuty, useStudentBond } from '../lib/duty'
import { downloadBytes, fileStamp, regionLabel, seasonPeriod } from '../lib/format'
import { useBondTallies } from './BondProfile'
import { VICTORY_KINDS, pickLine } from '../../../shared/bond'
import { bondRank } from '../../../shared/bondRank'
import { josa, localDay, seasonRecap, winRate, type SeasonRecap } from '../../../shared/recap'
import { battleTime, parseCompositionKey } from '../../../shared/stats'
import { gameDate } from '../../../core/sync/model'
import type { BattleRecord, RosterStudent } from '../../../shared/types'
import { Dialog, Spinner } from './ui'

/** 알림은 끝난 지 이만큼 안의 시즌만 (오래전에 끝난 시즌을 새 판에서 갑자기 알리지 않게) */
const NOTICE_DAYS = 30

const dots = (d: string) => d.replaceAll('-', '.')

/** 보고 기간: 공식 시즌은 시즌 기간(진행 중이면 "지금까지"), 이전 기록은 처음·마지막 판 날짜 */
function periodOf(season: SeasonView, battles: BattleRecord[]): string {
  if (season.kind === 'official' && season.startsOn) return season.current ? `${dots(season.startsOn)} – 지금까지` : seasonPeriod(season.startsOn, season.endsOn)
  const days = battles.map((b) => localDay(battleTime(b))).sort()
  return days.length ? seasonPeriod(days[0], days[days.length - 1]) : '–'
}

/** "복사"할 글 (상대 정보 없음) */
function recapText(season: string, period: string, server: string, r: SeasonRecap, name: (k: string) => string): string {
  const lines = [`[BA Plana Report] 활동 보고서 · ${season} (${period}, ${server})`, `출전 ${r.games}판 · ${r.wins}승 ${r.losses}패 (승률 ${winRate(r)})`]
  lines.push(`공격 ${r.attack.wins}승 ${r.attack.losses}패 · 방어 ${r.defense.wins}승 ${r.defense.losses}패`)
  lines.push(`함께한 학생 ${r.students}명${r.busiest ? ` · 가장 바빴던 날 ${Number(r.busiest.date.slice(5, 7))}월 ${Number(r.busiest.date.slice(8))}일 (${r.busiest.games}판)` : ''}`)
  if (r.topDamage) lines.push(`최고 딜량 ${r.topDamage.damage.toLocaleString('ko-KR')} (${name(r.topDamage.key)})`)
  if (r.top.length) lines.push(`함께한 학생: ${r.top.map((t, i) => `${i + 1}. ${name(t.key)} ${t.games}판`).join(' · ')}`)
  if (r.bestTeam) {
    const { strikers, specials } = parseCompositionKey(r.bestTeam.key)
    const names = (ks: string[]) => ks.filter((k) => k !== '-').map(name).join('·')
    lines.push(`가장 많이 이긴 편성: ${names(strikers)} | ${names(specials)} (${r.bestTeam.wins}승 ${r.bestTeam.losses}패)`)
  }
  return lines.join('\n')
}

/** 시즌 결산 창 (App에 하나). 시즌 줄의 "결산"·알림의 "결산 보기"가 연다 */
export function SeasonRecapDialog() {
  const seasonId = useRecapOpen()
  const { seasons, battles, studentsByKey, settings, notify } = useApp()
  const { duty, student: dutyStudent } = useDuty()
  const tallies = useBondTallies()
  const season = seasons.find((s) => s.id === seasonId) ?? null
  const mine = useMemo(() => (seasonId ? battles.filter((b) => b.seasonId === seasonId) : []), [battles, seasonId])
  const recap = useMemo(() => seasonRecap(mine), [mine])
  const name = (k: string) => studentsByKey.get(k)?.name ?? '학생'
  const server = regionLabel[season?.region ?? settings.server]
  const period = season ? periodOf(season, mine) : ''

  // 당번 의견: 이긴 판이 있으면 승리 대사, 없으면 평소 대사 (창을 열 때마다 하나)
  const showDuty = !!dutyStudent && duty?.mode !== 'off'
  const bond = useStudentBond(seasonId && showDuty ? (dutyStudent?.ids ?? null) : null)
  const line = useMemo(
    () => (bond ? (pickLine(bond, recap.wins ? VICTORY_KINDS : ['idle', 'enter'], { single: true })?.parts.join(' ') ?? null) : null),
    // 이긴 판이 생기거나 없어질 때만 다시 고른다 (기록이 늘 때마다 대사가 바뀌지 않게)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bond, seasonId, recap.wins > 0],
  )

  const [view, setView] = useState<RecapDraw | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [saving, setSaving] = useState(false)
  const font = () => getComputedStyle(document.body).fontFamily

  // 그림 준비 (학생 아이콘, 당번 상반신) → 그리기
  useEffect(() => {
    setView(null)
    if (!season || !recap.games || (showDuty && bond === undefined)) return
    let alive = true
    const keys = new Set<string>([...recap.top.map((t) => t.key), ...(recap.topDamage ? [recap.topDamage.key] : [])])
    if (recap.bestTeam) {
      const { strikers, specials } = parseCompositionKey(recap.bestTeam.key)
      for (const k of [...strikers, ...specials]) if (k !== '-') keys.add(k)
    }
    const paths = new Map<string, string>()
    for (const k of keys) {
      const s = studentsByKey.get(k)
      if (s?.icons[0]) paths.set(k, s.icons[0])
    }
    const speaker = showDuty && dutyStudent && line ? { id: dutyStudent.ids[0], name: dutyStudent.name, line } : null
    void (async () => {
      await document.fonts.load(`800 34px ${font()}`).catch(() => undefined)
      const { icons, duty: d } = await loadRecapImages(paths, speaker)
      if (!alive) return
      const students = new Map([...keys].map((k) => [k, { name: name(k), icon: icons.get(k) ?? null, rank: bondRank(tallies.get(k)?.points ?? 0) }]))
      setView({ season: season.name, period, server, recap, students, duty: d })
    })()
    return () => {
      alive = false
    }
    // 시즌(이름·기간·서버)·기록·학생 이름·인연 랭크·당번 대사가 바뀌면 다시 그린다 (그림과 복사하는 글이 같게)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [season?.id, season?.name, period, server, recap, studentsByKey, tallies, line, showDuty, bond === undefined])

  useEffect(() => {
    const c = canvasRef.current
    const g = c?.getContext('2d')
    if (!view || !c || !g) return
    // 미리 보기는 두 배로 그려 선명하게
    g.setTransform(2, 0, 0, 2, 0, 0)
    drawRecap(g, view, font())
  }, [view])

  if (!season) return null
  const text = recapText(season.name, period, server, recap, name)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      notify('결산을 글로 복사했어요.', 'success')
    } catch {
      notify('복사하지 못했어요. 브라우저가 클립보드를 막았을 수 있어요.', 'error')
    }
  }
  const save = async () => {
    if (!view) return
    setSaving(true)
    try {
      const png = await recapPng(view, font())
      downloadBytes(png, `BA-Plana-Report-시즌결산-${season.name.replace(/[\\/:*?"<>|]/g, '_')}-${fileStamp()}.png`, 'image/png')
    } catch (e) {
      notify(`그림을 만들지 못했어요: ${(e as Error).message}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      title="시즌 결산"
      icon={<Trophy size={20} aria-hidden />}
      badge={<span className="recap-chip">{season.name}</span>}
      onClose={closeRecap}
      wide
      footer={
        recap.games ? (
          <>
            <span className="caption recap-privacy">
              <ShieldCheck size={16} aria-hidden />내 편 기록만 담아요. 상대 닉네임·편성은 넣지 않아요.
            </span>
            <span className="recap-acts">
              <button type="button" className="btn btn-secondary" onClick={() => void copy()}>
                <Copy size={16} aria-hidden />
                복사
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!view || saving}>
                {saving ? <Spinner /> : <ImageDown size={16} aria-hidden />}
                이미지로 저장
              </button>
            </span>
          </>
        ) : undefined
      }
    >
      {recap.games ? (
        <>
          <div className="recap-preview">
            <canvas ref={canvasRef} width={RECAP_W * 2} height={RECAP_H * 2} role="img" aria-label={`${season.name} 활동 보고서`} hidden={!view} />
            {!view && <Spinner label="결산을 그리는 중…" />}
          </div>
          {/* 그림을 읽지 못하는 화면 읽기 프로그램·좁은 휴대폰 화면을 위한 같은 내용 */}
          <pre className="recap-text-copy">{text}</pre>
        </>
      ) : (
        <p className="caption">{season.name}에는 저장한 내 기록이 아직 없어요.</p>
      )}
    </Dialog>
  )
}

/**
 * 공식 시즌이 끝난 뒤 처음 열 때 한 번: 그 시즌 가장 많이 함께한 학생의 알림 (끝난 지 30일 안, 내 서버, 내 기록이 있는 시즌).
 * 알린 시즌과 그보다 앞서 끝난 시즌은 기억해서 다시 띄우지 않는다
 */
export function useSeasonEndNotice() {
  const { ready, seasons, battles, studentsByKey, settings } = useApp()
  /** 살펴본 서버 (서버를 바꾸면 그 서버의 시즌을 다시 본다) */
  const done = useRef<string | null>(null)
  const server = useRef(settings.server)
  server.current = settings.server
  useEffect(() => {
    if (!ready || done.current === settings.server || !battles.length || !studentsByKey.size) return
    const today = gameDate()
    const ended = seasons.filter((s) => s.kind === 'official' && !s.unknown && !!s.endsOn && s.endsOn < today && (s.region ?? settings.server) === settings.server && s.count > 0)
    if (!ended.length) return
    done.current = settings.server
    const seen = recapSeen()
    const fresh = ended.filter((s) => !seen.has(s.id)).sort((a, b) => b.endsOn!.localeCompare(a.endsOn!))
    const latest = fresh[0]
    const r = latest ? seasonRecap(battles.filter((b) => b.seasonId === latest.id)) : null
    const top = r?.top[0]
    const s: RosterStudent | undefined = top ? studentsByKey.get(top.key) : undefined
    // 알릴 시즌이 없으면(오래전에 끝남 등) 지금 본 것으로 남긴다. 알릴 때는 띄운 뒤에 (준비하다 앱을 닫으면 다음에 다시)
    if (!latest || !r || !top || !s || (Date.parse(today) - Date.parse(latest.endsOn!)) / 86_400_000 > NOTICE_DAYS) {
      markRecapSeen(ended.map((x) => x.id))
      return
    }
    const forServer = settings.server
    void (async () => {
      // 당번을 "보이지 않게" 했으면 학생 그림 없이 아이콘으로
      const dutyOn = await window.api
        .getDuty()
        .then((d) => d.mode !== 'off')
        .catch(() => false)
      const portrait = dutyOn && (await window.api.ensurePortraits([s.ids[0]]).catch(() => [] as number[])).includes(s.ids[0])
      // 준비하는 사이 서버를 바꿨으면 앞 서버의 알림은 띄우지 않는다 (바꾼 서버는 다시 살펴본다)
      if (server.current !== forServer) return
      markRecapSeen(ended.map((x) => x.id))
      showRecapNotice({
        seasonId: latest.id,
        season: latest.name,
        name: s.name,
        id: s.ids[0],
        portrait,
        icon: s.icons[0],
        text: `이번 시즌 가장 많이 함께한 학생은 ${josa(s.name, '이에요', '예요')}.`,
        sub: `${r.games}판 · 승률 ${winRate(r)} · ${josa(s.name, '과', '와')} ${top.games}판`,
      })
    })()
  }, [ready, seasons, battles, studentsByKey, settings.server])
}
