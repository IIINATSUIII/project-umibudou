import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeOptionsForMaxSide, readImageSize } from '../fish/imageSize'
import { GIF_HEAD, JPEG_HEAD, PNG_HEAD, WEBPL_HEAD, WEBP_HEAD } from './fixtures/imageHeaders'
import { ModelLoadTimeoutError, withTimeout } from '../fish/browserClassifier'

const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'))

describe('readImageSize(写真の大きさをヘッダーから読む)', () => {
  it.each([
    ['JPEG', JPEG_HEAD],
    ['PNG', PNG_HEAD],
    ['GIF', GIF_HEAD],
    ['WebP（非可逆）', WEBP_HEAD],
    ['WebP（可逆）', WEBPL_HEAD],
  ])('%s の大きさを読める', (_, head) => {
    expect(readImageSize(bytes(head.base64))).toEqual({ width: head.width, height: head.height })
  })

  it('撮影情報（EXIF）が大きい JPEG でも、その後ろの大きさを読める', () => {
    const original = bytes(JPEG_HEAD.base64)
    const exifLength = 60_000
    const app1 = new Uint8Array(4 + exifLength)
    app1.set([0xff, 0xe1, (exifLength + 2) >> 8, (exifLength + 2) & 0xff])
    const withExif = new Uint8Array(original.length + app1.length)
    withExif.set(original.subarray(0, 2))
    withExif.set(app1, 2)
    withExif.set(original.subarray(2), 2 + app1.length)
    expect(readImageSize(withExif)).toEqual({ width: 4000, height: 3000 })
  })

  it('画像でない・途中で切れたファイルは null（縮小せずに展開する）', () => {
    expect(readImageSize(new TextEncoder().encode('not an image at all'))).toBeNull()
    expect(readImageSize(bytes(JPEG_HEAD.base64).subarray(0, 20))).toBeNull()
    expect(readImageSize(new Uint8Array())).toBeNull()
  })
})

describe('decodeOptionsForMaxSide(展開と同時に縮小する設定)', () => {
  it('長い辺が上限を超えるときだけ、縦横比を保つ幅を指定する', () => {
    expect(decodeOptionsForMaxSide({ width: 8000, height: 6000 }, 2048)).toEqual({ resizeWidth: 2048, resizeQuality: 'high' })
    expect(decodeOptionsForMaxSide({ width: 3000, height: 4000 }, 2048)).toEqual({ resizeWidth: 1536, resizeQuality: 'high' })
    expect(decodeOptionsForMaxSide({ width: 2048, height: 1000 }, 2048)).toEqual({})
    expect(decodeOptionsForMaxSide(null, 2048)).toEqual({})
  })
})

describe('withTimeout(モデル読み込みの時間切れ)', () => {
  afterEach(() => vi.useRealTimers())

  it('時間内に終われば結果を返す', async () => {
    await expect(withTimeout(Promise.resolve('model'), 1000)).resolves.toBe('model')
  })

  it('通信が止まって終わらなければ、時間切れのエラーにする', async () => {
    vi.useFakeTimers()
    const pending = withTimeout(new Promise(() => undefined), 90_000)
    const assertion = expect(pending).rejects.toBeInstanceOf(ModelLoadTimeoutError)
    await vi.advanceTimersByTimeAsync(90_000)
    await assertion
  })
})
