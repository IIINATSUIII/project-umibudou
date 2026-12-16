/**
 * 写真の縦横の大きさを、ファイルの先頭部分（ヘッダー）だけから読む。
 *
 * createImageBitmap で写真を元の大きさのまま展開すると、4,800万画素の写真では1枚で約190MBを使い、
 * 判定・縮小・切り抜きで何度も展開するため、低性能のスマホやLINE内ブラウザで落ちるおそれがある。
 * 先に大きさを知っておけば、展開と同時に縮小できる（decodeOptionsForMaxSide）。
 * 読めない形式・壊れたファイルは null（呼び出し側は従来どおり縮小なしで展開する）。
 */

export type ImageSize = { width: number; height: number }

/** JPEG の撮影情報（EXIF）にある向き。5〜8 は縦横が入れ替わる（90度回転） */
export type ImageInfo = ImageSize & { orientation: number }

/** 大きさを読むために、ファイルの先頭から読む量（JPEG は撮影情報の後ろに大きさがあるため多めにする） */
export const IMAGE_HEADER_BYTES = 512 * 1024

function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}
function u32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) >>> 0) + ((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3])
}
function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}
function u24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
}
function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

function valid(width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { width, height } : null
}

/** APP1（Exif）の中から、向き（Orientation, 0x0112）を読む。読めなければ 1（回転なし） */
function exifOrientation(bytes: Uint8Array, start: number, end: number): number {
  if (end - start < 14 || ascii(bytes, start, 6) !== 'Exif\0\0') return 1
  const tiff = start + 6
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  if (!little && !(bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d)) return 1
  const u16 = (offset: number) => (little ? u16le(bytes, offset) : u16be(bytes, offset))
  const u32 = (offset: number) => (little
    ? (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) + bytes[offset + 3] * 0x1000000
    : u32be(bytes, offset))
  const ifd = tiff + u32(tiff + 4)
  if (ifd + 2 > end) return 1
  const count = u16(ifd)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > end) return 1
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

function jpegSize(bytes: Uint8Array): ImageInfo | null {
  let orientation = 1
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1]
    if (marker === 0xff) { offset += 1; continue } // 詰め物
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const length = u16be(bytes, offset + 2)
    // SOF0〜SOF15（DHT=C4・JPG=C8・DAC=CC を除く）に大きさがある
    if (marker === 0xe1) orientation = exifOrientation(bytes, offset + 4, Math.min(bytes.length, offset + 2 + length))
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const size = valid(u16be(bytes, offset + 7), u16be(bytes, offset + 5))
      return size ? { ...size, orientation } : null
    }
    if (length < 2) return null
    offset += 2 + length
  }
  return null
}

/** 大きさと向き。JPEG 以外の向きは 1（回転なし）として扱う */
export function readImageInfo(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes)
  const size = readImageSize(bytes)
  return size ? { ...size, orientation: 1 } : null
}

export function readImageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') {
    return valid(u32be(bytes, 16), u32be(bytes, 20))
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    const info = jpegSize(bytes)
    return info ? { width: info.width, height: info.height } : null
  }
  if (bytes.length >= 10 && (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a')) {
    return valid(u16le(bytes, 6), u16le(bytes, 8))
  }
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    const chunk = ascii(bytes, 12, 4)
    if (chunk === 'VP8X') return valid(u24le(bytes, 24) + 1, u24le(bytes, 27) + 1)
    if (chunk === 'VP8 ') return valid(u16le(bytes, 26) & 0x3fff, u16le(bytes, 28) & 0x3fff)
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)
      return valid((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
  }
  return null
}

/**
 * 長い辺が maxSide を超える写真を、展開と同時に縮小するための createImageBitmap の追加設定。
 * resizeWidth は、ブラウザが向き（EXIF）を直した後の幅として扱う（Chrome で確認）。
 * そのため向きが 5〜8（90度回転）のときは、縦と横を入れ替えてから幅を決める。
 * 高さは指定せず、縦横比からブラウザに決めさせる。
 */
export function decodeOptionsForMaxSide(
  info: (ImageSize & { orientation?: number }) | null,
  maxSide: number,
): { resizeWidth?: number; resizeQuality?: ResizeQuality } {
  if (!info) return {}
  const longest = Math.max(info.width, info.height)
  if (longest <= maxSide) return {}
  const rotated = (info.orientation ?? 1) >= 5
  const displayedWidth = rotated ? info.height : info.width
  return { resizeWidth: Math.max(1, Math.round(displayedWidth * maxSide / longest)), resizeQuality: 'high' }
}
