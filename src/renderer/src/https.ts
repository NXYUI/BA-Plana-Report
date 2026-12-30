// 웹: http로 열면 바로 https로 옮긴다. 브라우저 저장소·서비스 워커·로그인 쿠키가 모두 보안 연결(HTTPS)을 요구하기 때문이다.
// (근본 대책은 Cloudflare의 "항상 HTTPS 사용". 이건 그 설정이 없을 때를 위한 안전망. Electron은 file:이라 해당 없음)
const LOCAL = ['localhost', '127.0.0.1', '[::1]']
if (location.protocol === 'http:' && !LOCAL.includes(location.hostname)) {
  location.replace(`https://${location.host}${location.pathname}${location.search}${location.hash}`)
}
