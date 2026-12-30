// 다른 화면에서 관리 화면의 한 사람으로 넘어가기 (기여자 보기 → 공유 상한), 화면 밖에 떠 있는 것(모모톡 창)에서 화면 옮기기.
// 화면 전환은 App이 이벤트로 받고, 관리 화면은 열릴 때 보여 줄 사람을 여기서 읽는다

const NAVIGATE = 'ba:navigate'
let adminShareFocus: string | null = null

/** 관리 → 공유 상한에서 이 사람(서버 사용자 ID)을 연다 */
export function openAdminShare(userId: string): void {
  adminShareFocus = userId
  window.dispatchEvent(new CustomEvent(NAVIGATE, { detail: 'admin' }))
}

/** 이 화면으로 옮긴다 (App의 화면 이름: 'defense', 'students' 등) */
export function navigateTo(page: string): void {
  window.dispatchEvent(new CustomEvent(NAVIGATE, { detail: page }))
}

/** 관리 화면이 열릴 때: 보여 줄 사람 (읽기만 하고, 다 쓴 뒤 clearAdminShareFocus) */
export const peekAdminShareFocus = (): string | null => adminShareFocus
export function clearAdminShareFocus(): void {
  adminShareFocus = null
}

/** App: 화면 전환 요청을 받는다. 정리 함수를 돌려준다 */
export function onNavigate(go: (page: string) => void): () => void {
  const handler = (e: Event) => go((e as CustomEvent<string>).detail)
  window.addEventListener(NAVIGATE, handler)
  return () => window.removeEventListener(NAVIGATE, handler)
}
