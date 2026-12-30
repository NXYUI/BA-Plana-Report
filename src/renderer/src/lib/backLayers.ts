// 휴대폰 뒤로가기 층: 시트·대화상자·화면 안 상세를 열면 history 맨 끝에 "지킴이" 한 칸을 둔다.
// 뒤로가기(안드로이드 뒤로 버튼, 브라우저 뒤로)는 맨 위 층부터 닫고, 층이 없을 때만 App이 화면을 바꾼다.
// - 층이 남아 있으면 지킴이를 다시 둔다. 저장 중(busy)인 층은 닫지 않고 지킴이만 다시 둔다
// - 마지막 층을 화면에서 닫으면(닫기 버튼·저장 뒤) 지킴이를 조용히 지운다 (그 popstate는 건너뛴다)
// - 층이 열린 채 다른 화면으로 가면 지킴이 칸을 그 화면 기록으로 바꿔 쓴다(takeGuard) — 지우는 back()과 엇갈리지 않게
// PC(넓은 창·Electron)에서는 쓰지 않는다: 그때는 대화상자가 열려 있으면 뒤로가기를 되돌리는 지금 방식(App) 그대로.

import { useEffect, useRef } from 'react'
import { usePhone } from './phone'

type Layer = { close: () => void; busy: () => boolean }
const layers: Layer[] = []
/** history 맨 끝이 지킴이인가 */
let guard = false
/** 지킴이를 지우려고 부른 back()이 몇 번 남았나 (그 popstate는 건너뛴다) */
let ignorePops = 0
let dropTimer = 0

function pushGuard() {
  if (guard) return
  window.history.pushState({ ...(window.history.state ?? {}), guard: true }, '')
  guard = true
}

/** 마지막 층이 닫혔으면 지킴이를 지운다. 곧바로 다른 층이 열리면(시트 → 확인 대화상자) 지우지 않는다 */
function dropGuardSoon() {
  window.clearTimeout(dropTimer)
  dropTimer = window.setTimeout(() => {
    if (layers.length || !guard) return
    guard = false
    ignorePops++
    window.history.back()
  }, 0)
}

/** App의 popstate가 가장 먼저 부른다. 층이 처리했으면 true (화면을 바꾸지 않는다) */
export function handleBackPop(): boolean {
  if (ignorePops) {
    ignorePops--
    return true
  }
  if (!guard) return false
  // 지킴이에서 뒤로 나왔다: 맨 위 층을 닫는다
  guard = false
  const top = layers[layers.length - 1]
  if (!top) return true
  if (top.busy()) {
    pushGuard()
    return true
  }
  top.close()
  // 닫힌 층은 다음 그리기에서 빠진다: 그 밑에 층이 더 있으면 지킴이를 다시 둔다
  if (layers.length > 1) pushGuard()
  return true
}

/** 화면 이동이 지킴이 칸을 차지한다: true면 App은 pushState 대신 replaceState로 새 화면을 적는다 */
export function takeGuard(): boolean {
  if (!guard) return false
  guard = false
  window.clearTimeout(dropTimer)
  return true
}

/**
 * 열려 있는 동안 뒤로가기 한 번이 이것을 닫는다 (휴대폰에서만). close는 상태를 바꿔 닫는 함수,
 * busy면 뒤로가기로 닫지 않는다(저장 중인 대화상자)
 */
export function useBackLayer(open: boolean, close: () => void, busy = false): void {
  const latest = useRef({ close, busy })
  latest.current = { close, busy }
  // 열린 채로 폭이 바뀌면(900↔901px) 층을 다시 맞춘다
  const phone = usePhone()
  useEffect(() => {
    if (!open || !phone) return
    const layer: Layer = { close: () => latest.current.close(), busy: () => latest.current.busy }
    layers.push(layer)
    window.clearTimeout(dropTimer)
    pushGuard()
    return () => {
      const i = layers.indexOf(layer)
      if (i >= 0) layers.splice(i, 1)
      if (!layers.length) dropGuardSoon()
    }
  }, [open, phone])
}
