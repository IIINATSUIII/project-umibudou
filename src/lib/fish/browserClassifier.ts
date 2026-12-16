/**
 * ブラウザの中で、魚判定モデル（ONNX）を動かす。写真は外部へ送らない。
 *
 * 実行用の部品（onnxruntime-web）は、バンドルせず、/ort/ から <script> で読み込む
 * （自分たちのサーバーから配る。外部のサイトには頼らない）。ファイルは public/ort/ に、ビルドの前に
 * scripts/copy-ort.mjs が node_modules からコピーする。
 */
import {
  INPUT_SIZE,
  MODEL_SPECIES,
  MODEL_URL,
  focusSquare,
  rankCandidates,
  resizedSize,
  toModelInput,
  type FishFocus,
  type FishResult,
} from './classify'
import { decodePhoto } from './decodePhoto'

const ORT_SCRIPT = '/ort/ort.wasm.min.js'
const ORT_BASE = '/ort/'

export interface OrtTensor {
  data: Float32Array
}
export interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>
}
export interface OrtGlobal {
  env: { wasm: { wasmPaths: string; numThreads: number } }
  InferenceSession: { create(url: string, options: { executionProviders: string[] }): Promise<OrtSession> }
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown
}

let ortLoading: Promise<OrtGlobal> | null = null
let sessionLoading: Promise<OrtSession> | null = null

export function loadOrt(): Promise<OrtGlobal> {
  const existing = (window as unknown as { ort?: OrtGlobal }).ort
  if (existing) return Promise.resolve(existing)
  ortLoading ??= new Promise<OrtGlobal>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = ORT_SCRIPT
    script.async = true
    // 読み込みが止まったまま onload も onerror も来ないときは、やり直せるように要素を外して失敗にする
    const stalled = setTimeout(() => {
      script.remove()
      reject(new Error('判定の部品を読み込めませんでした。通信状態を確認してください。'))
    }, ORT_SCRIPT_TIMEOUT_MS)
    script.onload = () => {
      clearTimeout(stalled)
      const ort = (window as unknown as { ort?: OrtGlobal }).ort
      if (ort) resolve(ort)
      else reject(new Error('判定の部品を読み込めませんでした'))
    }
    script.onerror = () => {
      clearTimeout(stalled)
      script.remove()
      reject(new Error('判定の部品を読み込めませんでした。通信状態を確認してください。'))
    }
    document.head.appendChild(script)
  }).catch((error) => {
    ortLoading = null
    throw error
  })
  return ortLoading
}

/**
 * モデルの読み込みを待つ上限。電波の弱い海辺などで通信が止まると、以前は「判定の準備をしています」のまま
 * 戻らず、再試行ボタンも出なかった。時間切れにすると、画面は案内と「判定を再試行」を出す。
 *
 * 時間切れは「待つのをやめる」だけで、読み込みは止めずに続ける（キャッシュも消さない）。
 * 再試行すると、続いている同じ読み込みを待つ。遅い回線でも、再試行のたびに最初からやり直して
 * 通信量とメモリを倍にすることはない。
 */
export const MODEL_LOAD_TIMEOUT_MS = 90_000
/** 実行用の部品（<script>）の読み込みが止まったと判断するまでの時間 */
const ORT_SCRIPT_TIMEOUT_MS = 60_000

export class ModelLoadTimeoutError extends Error {
  constructor() {
    super('判定の準備に時間がかかっています。読み込みは続けているので、しばらくしてから「判定を再試行」を押してください。')
    this.name = 'ModelLoadTimeoutError'
  }
}

/** work が timeoutMs までに終わらなければ ModelLoadTimeoutError にする（work 自体は止めない） */
export function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ModelLoadTimeoutError()), timeoutMs)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/** モデルを読み込む（初回だけ時間がかかる。2回目以降は、同じものを使い回す）。 */
export function loadModel(timeoutMs = MODEL_LOAD_TIMEOUT_MS): Promise<OrtSession> {
  sessionLoading ??= (async () => {
    const ort = await loadOrt()
    // 絶対パスで指定する（相対パスだとモジュールとして読み込めない）
    ort.env.wasm.wasmPaths = new URL(ORT_BASE, window.location.href).href
    // 特別な設定（クロスオリジン分離）なしで動くよう、1スレッドにする
    ort.env.wasm.numThreads = 1
    return ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'] })
  })().catch((error) => {
    // 本当に失敗したときだけ、次はやり直す（時間切れでは消さない）
    sessionLoading = null
    throw error
  })
  return withTimeout(sessionLoading, timeoutMs)
}

/** 写真を、モデルの入力（短い辺をそろえて、中央を切り出した画像）に変える。向き（EXIF）は自動で直す。 */
async function photoToInput(file: Blob, focus?: FishFocus): Promise<Float32Array> {
  let bitmap: ImageBitmap
  try {
    bitmap = await decodePhoto(file)
  } catch {
    // ブラウザの英語のエラー文をそのまま見せない
    throw new Error('この写真は読み取れませんでした。別の写真でお試しください。')
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = INPUT_SIZE
    canvas.height = INPUT_SIZE
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('この端末では画像を処理できません')
    context.imageSmoothingQuality = 'high'
    if (focus) {
      const { x, y, side } = focusSquare(bitmap.width, bitmap.height, focus)
      context.drawImage(bitmap, x, y, side, side, 0, 0, INPUT_SIZE, INPUT_SIZE)
    } else {
      const { width, height } = resizedSize(bitmap.width, bitmap.height)
      context.drawImage(bitmap, (INPUT_SIZE - width) / 2, (INPUT_SIZE - height) / 2, width, height)
    }
    return toModelInput(context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data)
  } finally {
    bitmap.close()
  }
}

/** 写真から、近い魚を3つ判定する。 */
export async function classifyPhoto(file: Blob, focus?: FishFocus): Promise<FishResult & { milliseconds: number }> {
  const [session, ort] = await Promise.all([loadModel(), loadOrt()])
  const input = await photoToInput(file, focus)
  const started = performance.now()
  const output = await session.run({ input: new ort.Tensor('float32', input, [1, 3, INPUT_SIZE, INPUT_SIZE]) })
  const probabilities = output.probs?.data
  if (!probabilities || probabilities.length !== MODEL_SPECIES.length) {
    throw new Error('判定の結果を読み取れませんでした')
  }
  return { ...rankCandidates(probabilities), milliseconds: performance.now() - started }
}
