// 같은 상대일 수 있는 기록 묶음 제안: 저장된 리포트 패널 이미지의 오른쪽 위 상대 머리 영역(닉네임 글자 그림,
// 대표 학생 초상화, 배너)을 작은 회색조로 줄여 서로 비교한다. 여기서는 글자를 읽지 않고 그림끼리만 비교하며 (닉네임 OCR은 nicknameMatch.ts),
// 화면에서 그때그때 계산하고 저장하지 않는다. 묶음은 제안일 뿐이고 상대 연결은 사용자가 확인한다.
// 기준 좌표는 src/engine/layout.ts와 같은 REF 1844×798 (정규화 패널은 가로 1280으로 저장된다).

export interface HeaderRegion {
  x: number
  y: number
  w: number
  h: number
  /** 줄인 크기 */
  ow: number
  oh: number
}

/** 인연 랭크 숫자(배너 아래쪽)는 바뀔 수 있어 뺀다 */
export const HEADER_REGIONS = {
  name: { x: 1450, y: 118, w: 350, h: 47, ow: 96, oh: 12 },
  portrait: { x: 1310, y: 110, w: 130, h: 115, ow: 16, oh: 14 },
  banner: { x: 1455, y: 182, w: 290, h: 26, ow: 48, oh: 6 },
} as const satisfies Record<string, HeaderRegion>

/** 화면에 크게 보여 줄 상대 머리 영역 전체 */
export const HEADER_VIEW = { x: 1290, y: 100, w: 520, h: 140 } as const
export const PANEL_REF_W = 1844

export interface HeaderFeatures {
  name: Float32Array
  portrait: Float32Array
  banner: Float32Array
}

/** 회색조 값 → 평균 0·표준편차 1 (밝기·대비 차이를 지운다) */
export function normalizeGray(values: ArrayLike<number>): Float32Array {
  const n = values.length
  let mean = 0
  for (let i = 0; i < n; i++) mean += values[i]
  mean /= n || 1
  let v = 0
  for (let i = 0; i < n; i++) v += (values[i] - mean) ** 2
  const sd = Math.sqrt(v / (n || 1)) || 1
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = (values[i] - mean) / sd
  return out
}

/** 정규화한 두 벡터의 상관(-1~1) */
export function correlation(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || !a.length) return 0
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s / a.length
}

/**
 * 같은 상대로 볼 만큼 비슷한가: 세 부분이 모두 비슷해야 한다.
 * 닉네임 그림만으로는 "Lv.90"과 배경이 같아 다른 상대도 0.85까지 나오므로(로컬 측정) 초상화·배너를 함께 본다.
 * 같은 상대의 다른 캡처는 세 부분 모두 0.99 안팎이었다
 */
export const SAME_THRESHOLD = { name: 0.9, portrait: 0.8, banner: 0.8 } as const
export function looksSame(a: HeaderFeatures, b: HeaderFeatures): boolean {
  return (
    correlation(a.name, b.name) >= SAME_THRESHOLD.name &&
    correlation(a.portrait, b.portrait) >= SAME_THRESHOLD.portrait &&
    correlation(a.banner, b.banner) >= SAME_THRESHOLD.banner
  )
}

/**
 * 닉네임 그림을 빼고 대표 학생 초상화·플레이트(배너)만 비슷한가: 닉네임을 바꾼 같은 사람일 수 있다는 제안과,
 * OCR로 이름이 같은 상대가 정말 그 사람인지 확인하는 데 쓴다. 인기 학생·같은 플레이트를 쓰는 다른 사람도 많아 단정하지 않는다
 */
export function looksSameProfile(a: HeaderFeatures, b: HeaderFeatures): boolean {
  return correlation(a.portrait, b.portrait) >= SAME_THRESHOLD.portrait && correlation(a.banner, b.banner) >= SAME_THRESHOLD.banner
}

/**
 * 비슷한 것끼리 묶는다: 아직 묶이지 않은 첫 기록을 기준으로, 그 기준과 직접 비슷한 기록만 같은 묶음에 넣는다
 * (A~B, B~C라고 A와 C까지 잇지 않는다). 순서는 처음 나온 순서를 따른다. 특징이 없는(이미지를 못 읽은) 것은 혼자
 */
export function groupSimilar(ids: string[], features: Map<string, HeaderFeatures | null>): string[][] {
  const taken = new Set<string>()
  const groups: string[][] = []
  for (const seed of ids) {
    if (taken.has(seed)) continue
    taken.add(seed)
    const group = [seed]
    const a = features.get(seed)
    if (a) {
      for (const other of ids) {
        if (taken.has(other)) continue
        const b = features.get(other)
        if (b && looksSame(a, b)) {
          taken.add(other)
          group.push(other)
        }
      }
    }
    groups.push(group)
  }
  return groups
}
