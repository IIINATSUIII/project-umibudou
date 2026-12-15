/**
 * 写真の縦横の大きさを、ファイルの先頭部分（ヘッダー）だけから読む。
 *
 * createImageBitmap で写真を元の大きさのまま展開すると、4,800万画素の写真では1枚で約190MBを使い、
 * 判定・縮小・切り抜きで何度も展開するため、低性能のスマホやLINE内ブラウザで落ちるおそれがある。
 * 先に大きさを知っておけば、展開と同時に縮小できる（decodeOptionsForMaxSide）。
 * 読めない形式・壊れたファイルは null（呼び出し側は従来どおり縮小なしで展開する）。
 */

export type ImageSize = { width: number; height: number }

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

function jpegSize(bytes: Uint8Array): ImageSize | null {
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    const marker = bytes[offset + 1]
    if (marker === 0xff) { offset += 1; continue } // 詰め物
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const length = u16be(bytes, offset + 2)
    // SOF0〜SOF15（DHT=C4・JPG=C8・DAC=CC を除く）に大きさがある
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return valid(u16be(bytes, offset + 7), u16be(bytes, offset + 5))
    }
    if (length < 2) return null
    offset += 2 + length
  }
  return null
}

export function readImageSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') {
    return valid(u32be(bytes, 16), u32be(bytes, 20))
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return jpegSize(bytes)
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
 * 写真の向き（EXIF の回転）によらず縦横比が崩れないよう、幅だけを指定する（高さはブラウザが縦横比から決める）。
 */
export function decodeOptionsForMaxSide(size: ImageSize | null, maxSide: number): { resizeWidth?: number; resizeQuality?: ResizeQuality } {
  if (!size) return {}
  const longest = Math.max(size.width, size.height)
  if (longest <= maxSide) return {}
  return { resizeWidth: Math.max(1, Math.round(size.width * maxSide / longest)), resizeQuality: 'high' }
}
