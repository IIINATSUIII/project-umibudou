/**
 * 写真を ImageBitmap に展開する（ブラウザ専用）。向き（EXIF）は自動で直す。
 * 長い辺が maxSide を超える写真は、展開と同時に縮小して、メモリの使いすぎを防ぐ（imageSize.ts）。
 */
import { decodeOptionsForMaxSide, IMAGE_HEADER_BYTES, readImageInfo } from './imageSize'

/** 判定・縮小・切り抜きのどれにも足りる大きさ（判定の入力は数百画素、保存は960画素） */
export const DECODE_MAX_SIDE = 2048

export async function decodePhoto(file: Blob, maxSide = DECODE_MAX_SIDE): Promise<ImageBitmap> {
  let size = null
  try {
    size = readImageInfo(new Uint8Array(await file.slice(0, IMAGE_HEADER_BYTES).arrayBuffer()))
  } catch {
    // 大きさが分からなければ、縮小せずに展開する
  }
  const resize = decodeOptionsForMaxSide(size, maxSide)
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image', ...resize })
  } catch (error) {
    // 縮小の指定に対応しないブラウザでは、縮小なしで展開し直す
    if (!resize.resizeWidth) throw error
    return createImageBitmap(file, { imageOrientation: 'from-image' })
  }
}
