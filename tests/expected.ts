// 샘플 스크린샷의 정답. 학생은 SchaleDB 이름(Name)으로 적는다.
export interface ExpectedSide {
  role: 'attack' | 'defense'
  result: 'win' | 'lose'
  students: string[]
  damage: number[]
}
export interface ExpectedReport {
  file: string
  left: ExpectedSide
  right: ExpectedSide
}

const SAMPLE_ATTACK = ['에이미', '호시노(무장)', '네루(바니걸)', '시로코*테러', '미치루(드레스)', '야쿠모']

export const EXPECTED_REPORTS: ExpectedReport[] = [
  {
    file: 'report-16x9-attack-win.webp',
    left: { role: 'attack', result: 'win', students: SAMPLE_ATTACK, damage: [746290, 457664, 627343, 835325, 0, 0] },
    right: {
      role: 'defense',
      result: 'lose',
      students: ['호시노', '슌', '에이미', '시로코*테러', '이로하', '우타하'],
      damage: [216844, 347688, 55875, 1136925, 531946, 718024],
    },
  },
  {
    file: 'report-16x9-defense-win.webp',
    left: {
      role: 'defense',
      result: 'win',
      students: ['에이미', '호시노(무장)', '네루(바니걸)', '시로코*테러', '야쿠모', '미치루(드레스)'],
      damage: [496752, 1683215, 270480, 733366, 0, 0],
    },
    right: {
      role: 'attack',
      result: 'lose',
      students: ['에이미', '시로코*테러', '유우카', '슌', '이로하', '시로코(수영복)'],
      damage: [562218, 457833, 76726, 251066, 489903, 203316],
    },
  },
  {
    file: 'report-16x9-attack-lose.webp',
    left: { role: 'attack', result: 'lose', students: SAMPLE_ATTACK, damage: [442357, 1212175, 425923, 250914, 0, 0] },
    right: {
      role: 'defense',
      result: 'win',
      students: ['츠바키', '유우카', '에이미', '하나코(수영복)', '야쿠모', '미치루(드레스)'],
      damage: [126586, 227981, 542553, 1881596, 0, 0],
    },
  },
  {
    file: 'report-4x3-attack-win.png',
    left: { role: 'attack', result: 'win', students: SAMPLE_ATTACK, damage: [746290, 457664, 627343, 835325, 0, 0] },
    right: {
      role: 'defense',
      result: 'lose',
      students: ['호시노', '슌', '에이미', '시로코*테러', '이로하', '우타하'],
      damage: [216844, 347688, 55875, 1136925, 531946, 718024],
    },
  },
]

export const HISTORY_FIXTURES = ['history-list-4x3.webp']
