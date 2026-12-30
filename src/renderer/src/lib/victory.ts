// 저장 알림의 학생 카드 (시안 mockups/대사 연결 (10-29)/승리 B 알림 카드, mockups/프로필·인연 (10-29)/D 인연 랭크 업 알림).
// - 저장으로 내 부대 학생의 인연 랭크가 오르면: 가장 많이 오른 학생의 인연 대사와 "인연 랭크 a → b" (src/shared/bondRank.ts)
// - 아니면 이긴 판: 이긴 판 내 편의 무작위 학생 얼굴과 승리 대사 (승리 대사가 없는 학생이면 다음 학생)
// 학생 데이터·그림은 당번과 같은 캐시(student-bond.json, portraits/)를 쓴다. 당번을 "보이지 않게" 했으면 학생 대사도 띄우지 않는다.
// 준비하지 못하면(대사가 없음, 오래 걸림, 받지 못함) null: 부르는 쪽이 보통 알림을 띄운다.
// 여러 판을 한꺼번에 저장하면 카드 대신 당번의 모모톡(momoToast, 시안 mockups/시즌 결산·모모톡 (10-29)/모모톡 C).

import { useEffect, useRef } from 'react'
import { VICTORY_KINDS, pickLine, victorySpeakers, type StudentBond } from '../../../shared/bond'
import { bondLineTier, bondRankUp, bondTallies } from '../../../shared/bondRank'
import { momoSummary, seasonRecap } from '../../../shared/recap'
import type { BattleRecord, RosterStudent } from '../../../shared/types'
import { useApp, type VictoryToast } from './store'
import { onBondGrant } from './bond'
import type { Momo } from './momotalk'
import { currentDutyKey } from './duty'

/** 저장 알림을 이보다 오래 붙잡지 않는다 (처음 받는 학생 데이터·그림까지 모두 합쳐서) */
const WAIT_MS = 4000
/** 카드에 담을 대사 길이: 이어지는 대사가 이보다 길면 첫 조각만 */
const MAX_LINE = 120

type Card = Omit<VictoryToast, 'at'>

const within = <T>(job: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([job.catch(() => null), new Promise<null>((r) => window.setTimeout(() => r(null), ms))])

/** 당번을 켜 두었는가 (읽지 못하면 띄우지 않는다) */
async function dutyOn(): Promise<boolean> {
  const duty = await window.api.getDuty().catch(() => null)
  return !!duty && duty.mode !== 'off'
}

/** 학생 데이터를 받아 대사를 고르고, 대사가 있으면 그림까지 받아 카드로 (대사가 없으면 그림은 받지 않는다) */
async function prepare(student: RosterStudent, choose: (bond: StudentBond) => string[] | null, extra: Partial<Card> = {}): Promise<Card | null> {
  if (!(await dutyOn())) return null
  const id = student.ids[0]
  const bond = await window.api.getStudentBond(student.ids)
  const b = student.ids.map((x) => bond.bonds[String(x)]).find(Boolean) ?? null
  const parts = b ? choose(b) : null
  if (!b || !parts?.length) return null
  const portraits = await window.api.ensurePortraits([id]).catch(() => [] as number[])
  const joined = parts.join(' ')
  return { id, name: student.name, club: b.profile.club, line: joined.length > MAX_LINE ? parts[0] : joined, portrait: portraits.includes(id), ...extra }
}

/** 준비 전체에 시간 제한, 띄우기 직전에 당번 설정을 다시 확인 (준비하는 동안 껐으면 띄우지 않는다) */
async function finish(job: Promise<Card | null>): Promise<Card | null> {
  const card = await within(job, WAIT_MS)
  return card && (await dutyOn().catch(() => false)) ? card : null
}

/**
 * 새로 저장한 전투(saved)로 인연 랭크가 오른 학생의 카드. before는 저장하기 직전, after는 저장한 뒤의 모든 전투
 * (저장 두 번이 겹쳐도 각자 자기 앞뒤로 비교한다). 인연 대사는 학생마다 넷(1~4): 오른 랭크의 구간에 맞는 것
 */
function bondUpCard(saved: BattleRecord[], before: BattleRecord[], after: BattleRecord[], studentsByKey: Map<string, RosterStudent>, rand: () => number): Promise<Card | null> {
  const up = bondRankUp(
    bondTallies(before),
    bondTallies(after),
    saved.flatMap((b) => b.left.slots.flatMap((s) => (s.studentKey ? [s.studentKey] : []))),
    rand,
  )
  const student = up ? studentsByKey.get(up.key) : undefined
  if (!up || !student) return Promise.resolve(null)
  return prepare(
    student,
    (b) => {
      const list = b.lines.bondUp ?? []
      return list[Math.min(bondLineTier(up.to), list.length - 1)] ?? null
    },
    { bondUp: { from: up.from, to: up.to } },
  )
}

/** 지금의 모든 전투 (저장하기 직전·직후에 읽어 인연 랭크를 앞뒤로 비교한다). 읽지 못하면 null */
export const allBattles = (): Promise<BattleRecord[] | null> =>
  window.api
    .getData()
    .then((d) => d.battles)
    .catch(() => null)

/**
 * 전투 밖(당번 근무·말 걸기·선물·생일 축하)으로 인연 랭크가 올랐을 때의 카드: 그 학생의 인연 대사.
 * 당번을 껐거나 인연 대사가 없으면 숫자만 있는 카드 (랭크가 오른 건 늘 알린다)
 */
export async function bondUpToast(student: RosterStudent, from: number, to: number): Promise<Card> {
  const card = await finish(
    prepare(
      student,
      (b) => {
        const list = b.lines.bondUp ?? []
        return list[Math.min(bondLineTier(to), list.length - 1)] ?? null
      },
      { bondUp: { from, to } },
    ),
  ).catch(() => null)
  return card ?? { id: student.ids[0], name: student.name, club: null, line: `인연 랭크가 ${from}에서 ${to}로 올랐어요.`, portrait: false, bondUp: { from, to } }
}

/**
 * 저장 알림 카드: 인연 랭크가 오른 학생이 있으면 그 카드, 아니면 이긴 판의 승리 카드 (이긴 판이 없으면 null).
 * 기록을 다시 읽는 것부터 대사·그림 준비까지 모두 합쳐 4초 안에
 */
export function saveToast(saved: BattleRecord[], before: BattleRecord[] | null, studentsByKey: Map<string, RosterStudent>, rand: () => number = Math.random): Promise<Card | null> {
  if (!saved.length) return Promise.resolve(null)
  return finish(
    (async () => {
      const after = before ? await allBattles() : null
      const up = before && after ? await bondUpCard(saved, before, after, studentsByKey, rand) : null
      if (up) return up
      const wins = saved.filter((b) => b.left.outcome === 'win')
      // 무작위 순서로, 승리 대사가 있는 첫 학생
      for (const key of victorySpeakers(
        wins.map((r) => r.left),
        rand,
      )) {
        const student = studentsByKey.get(key)
        const card = student ? await prepare(student, (b) => pickLine(b, VICTORY_KINDS, { rand, single: true })?.parts ?? null) : null
        if (card) return card
      }
      return null
    })(),
  )
}

/**
 * 여러 판을 한꺼번에 저장했을 때 당번이 보내는 모모톡 (승리 카드 대신). 당번을 끄거나 아직 고르지 않았으면 null.
 * 인연 랭크가 오른 학생이 있으면 한 줄 더한다
 */
export async function momoToast(saved: BattleRecord[], before: BattleRecord[] | null, studentsByKey: Map<string, RosterStudent>, rand: () => number = Math.random): Promise<Omit<Momo, 'seq'> | null> {
  const key = currentDutyKey()
  const duty = key ? studentsByKey.get(key) : undefined
  if (saved.length < 2 || !duty || !(await dutyOn())) return null
  const after = before ? await within(allBattles(), WAIT_MS) : null
  const up = before && after ? bondRankUp(bondTallies(before), bondTallies(after), saved.flatMap((b) => b.left.slots.flatMap((s) => (s.studentKey ? [s.studentKey] : []))), rand) : null
  const name = (k: string) => studentsByKey.get(k)?.name ?? '학생'
  const { lines, losses } = momoSummary(saved, name, up && studentsByKey.has(up.key) ? up : null)
  return {
    key: duty.key,
    name: duty.name,
    icon: duty.icons[0],
    lines,
    losses,
    seasonId: saved[0].seasonId,
    focus: seasonRecap(saved).topDamage?.key ?? null,
  }
}

const GRANT_TEXT = { duty: '당번을 서며 가까워졌어요', talk: '이야기를 나누며 가까워졌어요', gift: '선물을 줬어요', birthday: '생일을 축하했어요' } as const

/** 전투 밖에서 인연 랭크가 오르면 그 자리에서 인연 랭크 업 카드 (App에 한 번) */
export function useBondUpCards() {
  const { studentsByKey, notifyVictory } = useApp()
  const latest = useRef({ studentsByKey, notifyVictory })
  latest.current = { studentsByKey, notifyVictory }
  useEffect(
    () =>
      onBondGrant((e) => {
        if (!e.rankUp) return
        // 당번 근무·말 걸기로 처음 인연이 생긴 학생은 알리지 않는다 ("열 때마다 바뀜"이면 열 때마다 뜨지 않게, 전투의 0→1과 같다)
        if (e.rankUp.from === 0 && (e.grant.type === 'duty' || e.grant.type === 'talk')) return
        const student = latest.current.studentsByKey.get(e.rankUp.key)
        if (!student) return
        const { from, to } = e.rankUp
        void bondUpToast(student, from, to).then((card) => latest.current.notifyVictory(GRANT_TEXT[e.grant.type], card))
      }),
    [],
  )
}
