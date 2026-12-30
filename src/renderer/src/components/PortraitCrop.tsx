// 학생 전신 일러스트를 칸 안에 얼굴 기준으로 놓는다 (상반신·얼굴 자르기). 얼굴 위치는 src/shared/portrait.ts.
// face는 얼굴 둘레 높이, fx·fy는 얼굴 중심을 둘 자리: 1 이하면 칸 크기 비율(face·fy는 높이, fx는 폭), 1보다 크면 px.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { dataUrl } from '../../../preload/api'
import { portraitPath } from '../../../shared/bond'
import { faceAnchor, placePortrait } from '../../../shared/portrait'

export function PortraitCrop({
  id,
  face,
  fx,
  fy,
  className = '',
  style,
}: {
  id: number
  face: number
  fx: number
  fy: number
  className?: string
  style?: CSSProperties
}) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  // 못 불러오면 잠시 뒤 두 번까지 다시: 웹은 배포 직후 옛 서비스 워커가 새 그림 경로를 아직 모를 수 있다 (새 워커가 곧 맡는다)
  const [attempt, setAttempt] = useState(0)
  const retry = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(retry.current), [])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    setNatural(null)
    setAttempt(0)
  }, [id])
  const url = dataUrl(portraitPath(id))
  const src = attempt ? `${url}${url.includes('?') ? '&' : '?'}r=${attempt}` : url
  const place =
    size && natural
      ? placePortrait(faceAnchor(id), natural, size, { face: face <= 1 ? face * size.h : face, fx: fx <= 1 ? fx : fx / size.w, fy: fy <= 1 ? fy : fy / size.h })
      : null
  return (
    <div ref={box} className={`portrait-crop ${className}`} style={style}>
      <img
        src={src}
        alt=""
        draggable={false}
        onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        onError={() => {
          if (attempt < 2) retry.current = window.setTimeout(() => setAttempt((a) => a + 1), 1200 * (attempt + 1))
        }}
        style={place ? { left: place.left, top: place.top, width: place.width, height: place.height } : { visibility: 'hidden' }}
      />
    </div>
  )
}
