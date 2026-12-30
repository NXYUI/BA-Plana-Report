// 개발용: sharp로 이미지를 읽어 엔진의 RgbaImage로 바꾼다. 앱 런타임에는 쓰지 않는다.
import sharp from 'sharp'
import type { RgbaImage } from '../src/engine/image'

export async function loadImage(path: string): Promise<RgbaImage> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) }
}

export async function saveImage(img: RgbaImage, path: string): Promise<void> {
  await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length), {
    raw: { width: img.width, height: img.height, channels: 4 },
  }).png().toFile(path)
}
