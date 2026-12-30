// 휴대폰 화면 (사용자 결정 2026-10-21, 시안 mockups/mobile-mockups.html): 웹에서 폭 900px 이하면 휴대폰 전용 틀·화면을 쓴다.
// 넓은 창과 Electron 앱(최소 1100px)은 지금 PC 화면 그대로. CSS는 html[data-phone]으로만 휴대폰 규칙을 건다.

import { useEffect } from 'react'
import { useMediaQuery } from './layout'

/** 왼쪽 메뉴가 사라지는 폭과 같다 (app.css @media max-width: 900px) */
export const PHONE_QUERY = '(max-width: 900px)'

/** 휴대폰 화면인가 (웹 + 900px 이하). 창 크기를 바꾸면 다시 그린다 */
export function usePhone(): boolean {
  const narrow = useMediaQuery(PHONE_QUERY)
  return window.api?.platform === 'web' && narrow
}

/** 지금 휴대폰 화면인가 (렌더 밖에서) */
export const isPhone = (): boolean => window.api?.platform === 'web' && window.matchMedia(PHONE_QUERY).matches

/** 앱 틀이 html에 data-phone을 단다: 휴대폰 CSS(시트 모양 대화상자 등)가 이것만 본다 */
export function usePhoneAttribute(phone: boolean): void {
  useEffect(() => {
    const root = document.documentElement
    if (phone) root.dataset.phone = ''
    else delete root.dataset.phone
    return () => {
      delete root.dataset.phone
    }
  }, [phone])
}
