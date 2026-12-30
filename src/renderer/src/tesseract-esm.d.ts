// tesseract.js의 브라우저용 ESM 묶음 (패키지에 exports가 없어 경로로 직접 부른다). 형식은 패키지 본체와 같다.
declare module 'tesseract.js/dist/tesseract.esm.min.js' {
  import Tesseract = require('tesseract.js')
  export default Tesseract
}
