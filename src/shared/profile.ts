// 학생 속성(SchaleDB 표기) → 화면 표기. 모르는 값은 원문 그대로 보여 준다.

export const BULLET_LABEL: Record<string, string> = {
  Explosion: '폭발',
  Pierce: '관통',
  Mystic: '신비',
  Sonic: '진동',
  Chemical: '분해',
  Normal: '일반',
}
export const ARMOR_LABEL: Record<string, string> = {
  LightArmor: '경장갑',
  HeavyArmor: '중장갑',
  Unarmed: '특수장갑',
  ElasticArmor: '탄력장갑',
  CompositeArmor: '복합장갑',
  Normal: '일반장갑',
}
export const WEAPON_LABEL: Record<string, string> = {
  HG: '권총',
  SMG: '기관단총',
  AR: '돌격소총',
  SR: '저격소총',
  SG: '산탄총',
  MG: '기관총',
  GL: '유탄발사기',
  RL: '로켓런처',
  RG: '레일건',
  MT: '박격포',
  FT: '화염방사기',
}
export const POSITION_LABEL: Record<string, string> = { Front: 'FRONT', Middle: 'MIDDLE', Back: 'BACK' }
export const ROLE_LABEL: Record<string, string> = {
  DamageDealer: '딜러',
  Tanker: '탱커',
  Healer: '힐러',
  Supporter: '서포터',
  Vehicle: 'T.S',
}
export const SCHOOL_LABEL: Record<string, string> = {
  Abydos: '아비도스',
  Gehenna: '게헨나',
  Millennium: '밀레니엄',
  Trinity: '트리니티',
  Hyakkiyako: '백귀야행',
  RedWinter: '붉은겨울',
  Shanhaijing: '산해경',
  SRT: 'SRT',
  Arius: '아리우스',
  Valkyrie: '발키리',
  WildHunt: '와일드헌트',
  Highlander: '하이랜더',
  Tokiwadai: '토키와다이',
  Odyssey: '오디세이',
  Sakugawa: '사쿠가와',
  ETC: '그 외',
}
/** 지형 적성 0~5 */
export const TERRAIN_GRADE = ['D', 'C', 'B', 'A', 'S', 'SS'] as const

/**
 * 공격 타입과 그 타입에 약한 방어 타입은 같은 색 계열 (게임 화면과 같음): 폭발·경장갑 빨강, 관통·중장갑 노랑,
 * 신비·특수장갑 파랑, 진동·탄력장갑 보라, 분해·복합장갑 초록. 색은 보조이고 항상 글자와 함께 쓴다
 */
export type TypeTone = 'red' | 'yellow' | 'blue' | 'purple' | 'green' | 'none'
export const BULLET_TONE: Record<string, TypeTone> = { Explosion: 'red', Pierce: 'yellow', Mystic: 'blue', Sonic: 'purple', Chemical: 'green' }
export const ARMOR_TONE: Record<string, TypeTone> = { LightArmor: 'red', HeavyArmor: 'yellow', Unarmed: 'blue', ElasticArmor: 'purple', CompositeArmor: 'green' }

export const label = (map: Record<string, string>, v: string | null): string => (v === null ? '–' : (map[v] ?? v))

/** 지형 적성 등급의 강조 단계: SS·S 높음, A 보통, 그 아래 낮음 (글자와 함께 쓴다) */
export const terrainLevel = (grade: number): 'high' | 'mid' | 'low' => (grade >= 4 ? 'high' : grade === 3 ? 'mid' : 'low')
