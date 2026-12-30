// 전신 일러스트의 얼굴 위치: scripts/portrait-anchors.mts가 만든 스냅숏(portrait-anchors.json), 없으면 평균 위치.
// 당번·학생 뽑기가 이 값으로 "얼굴 둘레를 몇 px로, 얼굴 중심을 칸의 어디에" 두도록 그림 크기와 자리를 정한다.

import snapshot from './portrait-anchors.json'

export interface FaceAnchor {
  /** 얼굴 중심 (그림 폭 비율) */
  cx: number
  /** 얼굴 중심 (그림 높이 비율) */
  cy: number
  /** 얼굴 둘레 높이 / 그림 높이 */
  s: number
  /** 스냅숏에 없어 평균 위치를 쓰는가 */
  guess: boolean
}

/** 스냅숏 278명의 대략 평균 (새 학생, 찾지 못한 학생) */
const AVERAGE: FaceAnchor = { cx: 0.5, cy: 0.19, s: 0.155, guess: true }
const anchors = (snapshot as unknown as { anchors: Record<string, [number, number, number]> }).anchors

export function faceAnchor(id: number): FaceAnchor {
  const a = anchors[String(id)]
  return a ? { cx: a[0], cy: a[1], s: a[2], guess: false } : AVERAGE
}

/**
 * 칸(box) 안에 그림을 놓을 자리. face는 얼굴 둘레 높이(px), fx·fy는 얼굴 중심을 둘 칸 안 비율.
 * natural은 그림 원래 크기 (가로·세로 비율만 쓴다)
 */
export function placePortrait(
  anchor: FaceAnchor,
  natural: { w: number; h: number },
  box: { w: number; h: number },
  { face, fx, fy }: { face: number; fx: number; fy: number },
): { left: number; top: number; width: number; height: number } {
  const height = face / anchor.s
  const width = (height * natural.w) / natural.h
  return { left: fx * box.w - anchor.cx * width, top: fy * box.h - anchor.cy * height, width, height }
}
