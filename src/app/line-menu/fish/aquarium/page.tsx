'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Camera, Fish, Sparkles, Waves } from 'lucide-react'
import { SPECIES } from '@/lib/fish/classify'
import { sortNewestFirst, type CollectionEntry } from '@/lib/fish/collection'
import { CollectionStore, isCollectionSupported } from '@/lib/fish/collectionStore'
import {
  FULL_GROWN_FED,
  GROWTH_STAGES,
  addPoops,
  createFish,
  dropFood,
  facing,
  growthStage,
  hitPoop,
  hitTest,
  removePoop,
  spinScale,
  step,
  stepPoops,
  wobbleOffset,
  type Food,
  type Poop,
  type SwimmingFish,
  type TankSize,
} from '@/lib/fish/aquariumSim'

/** 水槽に入れる魚の数の上限（描画を軽く保つため）。新しいものから入れる */
const MAX_IN_TANK = 24
/** 食べたエサの数をまとめて保存する間隔 */
const FEED_FLUSH_INTERVAL_MS = 3000

function drawBackdrop(width: number, height: number, floor: number, ratio: number): HTMLCanvasElement {
  const backdrop = document.createElement('canvas')
  backdrop.width = Math.round(width * ratio)
  backdrop.height = Math.round(height * ratio)
  const context = backdrop.getContext('2d')
  if (!context) return backdrop
  context.scale(ratio, ratio)

  const water = context.createLinearGradient(0, 0, 0, height)
  water.addColorStop(0, '#197f8b')
  water.addColorStop(0.42, '#105a73')
  water.addColorStop(1, '#092e4a')
  context.fillStyle = water
  context.fillRect(0, 0, width, height)

  const glow = context.createRadialGradient(width * 0.38, 0, 0, width * 0.38, 0, width * 0.8)
  glow.addColorStop(0, 'rgba(160, 255, 228, 0.42)')
  glow.addColorStop(1, 'rgba(160, 255, 228, 0)')
  context.fillStyle = glow
  context.fillRect(0, 0, width, height)

  const rays = context.createLinearGradient(0, 0, 0, height * 0.78)
  rays.addColorStop(0, 'rgba(206, 255, 237, 0.21)')
  rays.addColorStop(1, 'rgba(206, 255, 237, 0)')
  context.fillStyle = rays
  for (const fraction of [0.16, 0.36, 0.57, 0.78]) {
    const x = width * fraction
    context.beginPath()
    context.moveTo(x, 0)
    context.lineTo(x + width * 0.035, 0)
    context.lineTo(x + width * 0.29, height * 0.78)
    context.lineTo(x + width * 0.06, height * 0.78)
    context.fill()
  }

  const sandY = height - floor
  const sand = context.createLinearGradient(0, sandY, 0, height)
  sand.addColorStop(0, '#c7b892')
  sand.addColorStop(1, '#7d8174')
  context.fillStyle = sand
  context.beginPath()
  context.moveTo(0, sandY + 3)
  context.bezierCurveTo(width * 0.26, sandY - 12, width * 0.63, sandY + 15, width, sandY + 4)
  context.lineTo(width, height)
  context.lineTo(0, height)
  context.fill()

  // 描画のたびに変化しない砂目を背景に焼き込む。
  for (let i = 0; i < width * 0.65; i++) {
    const x = (i * 101.3) % width
    const y = sandY + 12 + (i * 37.7) % Math.max(1, floor - 12)
    context.fillStyle = i % 3 === 0 ? '#ebdcb1' : '#8a866e'
    context.fillRect(x, y, 1 + (i % 4) * 0.5, 1)
  }

  // 両端に海草を置き、魚が泳ぐ中央を広く空ける。
  for (const root of [width * 0.08, width * 0.91]) {
    for (let i = 0; i < 7; i++) {
      const x = root + (i - 3) * 3
      const y = sandY + 6
      const length = height * (0.08 + (i % 4) * 0.022)
      const lean = (i - 3) * 6
      context.fillStyle = i % 2 === 0 ? '#256961' : '#347970'
      context.beginPath()
      context.moveTo(x - 2, y)
      context.quadraticCurveTo(x + lean * 0.2 - 6, y - length * 0.65, x + lean, y - length)
      context.quadraticCurveTo(x + lean * 0.8 + 9, y - length * 0.55, x + 2, y)
      context.fill()
    }
  }
  return backdrop
}

/** 水槽の中の1匹分の見た目（画像）。切り抜きがあれば切り抜き、なければ写真を丸い泡に包む */
interface Look {
  image: HTMLImageElement
  bubble: boolean
}

interface Bubble {
  x: number
  y: number
  r: number
  speed: number
}

const nameOf = (speciesId: number | null) => (speciesId === null ? 'わからない魚' : SPECIES[speciesId]?.ja ?? 'わからない魚')

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      resolve(image)
      // 画像は読み込み済みなので、URL は、すぐに解放してよい
      URL.revokeObjectURL(url)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('画像を読み込めませんでした'))
    }
    image.src = url
  })
}

export default function AquariumPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [entries, setEntries] = useState<CollectionEntry[] | null>(null)
  const [swimmers, setSwimmers] = useState<CollectionEntry[] | null>(null)
  const [selectedFish, setSelectedFish] = useState<{ id: string; fed: number } | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [feedSaveFailed, setFeedSaveFailed] = useState(false)
  const [retryingFeedSave, setRetryingFeedSave] = useState(false)
  const [poopCount, setPoopCount] = useState(0)
  // 食べたエサの数を保存する先（読み込み時に開いて、ページを閉じるときに閉じる）
  const storeRef = useRef<CollectionStore | null>(null)
  const unsavedFeeds = useRef(new Map<string, number>())
  // 食べたエサの数は、数秒ごとにまとめて保存する（1つ食べるたびに写真ごと書き直さない）
  const queuedFeeds = useRef(new Map<string, number>())
  const stateRef = useRef({
    fishes: [] as SwimmingFish[],
    foods: [] as Food[],
    poops: [] as Poop[],
    nextPoopId: 1,
    looks: new Map<string, Look>(),
    names: new Map<string, string>(),
    bubbles: [] as Bubble[],
    label: null as { id: string; until: number } | null,
    nextFoodId: 1,
    tank: { width: 360, height: 450, floor: 56 } as TankSize,
    size: { cssWidth: 360, cssHeight: 450, ratio: 1 },
    backdrop: null as HTMLCanvasElement | null,
  })

  const saveFeeds = useCallback(async (store: CollectionStore, amounts: ReadonlyMap<string, number>) => {
    if (amounts.size === 0) return
    try {
      await store.addFedMany(amounts)
    } catch {
      if (store !== storeRef.current) return
      const pending = unsavedFeeds.current
      for (const [id, amount] of amounts) pending.set(id, (pending.get(id) ?? 0) + amount)
      setFeedSaveFailed(true)
    }
  }, [])

  /** たまったエサの数を、まとめて保存する */
  const flushFeeds = useCallback(async (store: CollectionStore) => {
    const queued = queuedFeeds.current
    if (queued.size === 0) return
    queuedFeeds.current = new Map()
    await saveFeeds(store, queued)
  }, [saveFeeds])

  // ---- コレクションを読み込む（切り抜きを選んでいない・切り抜けなかった魚は、泡に包んで泳がせる） ----
  useEffect(() => {
    if (!isCollectionSupported()) {
      setError('このブラウザでは水槽の記録を読み込めません。')
      setEntries([])
      return
    }
    let cancelled = false
    const store = new CollectionStore()
    storeRef.current = store
    ;(async () => {
      try {
        const list = sortNewestFirst(await store.list()).slice(0, MAX_IN_TANK)
        if (!cancelled) setEntries(list)
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : '水槽を準備できませんでした。')
          setEntries([])
        }
      }
    })()
    // まとめて保存する。画面を隠した・閉じたときも、残りを書く（スマホではそのまま閉じられることが多いため）
    const flush = () => flushFeeds(store)
    const timer = window.setInterval(flush, FEED_FLUSH_INTERVAL_MS)
    const onHidden = () => { if (document.visibilityState === 'hidden') void flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHidden)
      // 以前に保存できなかった分も、最後にもう一度まとめて書く（画面を離れると再試行ボタンが押せないため）
      for (const [id, amount] of unsavedFeeds.current) {
        queuedFeeds.current.set(id, (queuedFeeds.current.get(id) ?? 0) + amount)
      }
      unsavedFeeds.current = new Map()
      void flush().finally(() => {
        // 作り直された（再表示された）後の保存先は消さない
        if (storeRef.current === store) storeRef.current = null
        void store.close().catch(() => undefined)
      })
    }
  }, [flushFeeds])

  // ---- 魚を水槽に入れる ----
  useEffect(() => {
    if (!entries) return
    let cancelled = false
    const state = stateRef.current
    ;(async () => {
      const random = Math.random
      const looks = new Map<string, Look>()
      const names = new Map<string, string>()
      for (const entry of entries) {
        try {
          const sprite = entry.sprite instanceof Blob ? await loadImage(entry.sprite).catch(() => null) : null
          looks.set(entry.id, sprite ? { image: sprite, bubble: false } : { image: await loadImage(entry.photo), bubble: true })
          names.set(entry.id, nameOf(entry.speciesId))
        } catch {
          // 読み込めない写真は、水槽に入れない
        }
      }
      if (cancelled) return
      state.looks = looks
      state.names = names
      const loaded = entries.filter((entry) => looks.has(entry.id))
      state.fishes = loaded.map((entry) => createFish(entry.id, state.tank, random, entry.fed ?? 0))
      state.foods = []
      state.poops = []
      setPoopCount(0)
      setSwimmers(loaded)
    })()
    return () => {
      cancelled = true
    }
  }, [entries])

  async function retryFeedSave() {
    const store = storeRef.current
    if (!store || unsavedFeeds.current.size === 0) return
    const pending = unsavedFeeds.current
    unsavedFeeds.current = new Map()
    setRetryingFeedSave(true)
    await saveFeeds(store, pending)
    if (store !== storeRef.current) return
    setFeedSaveFailed(unsavedFeeds.current.size > 0)
    setRetryingFeedSave(false)
  }

  // ---- 大きさを、画面に合わせる ----
  const resize = useCallback(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const cssWidth = Math.max(1, Math.floor(wrap.clientWidth))
    const cssHeight = Math.min(500, Math.round(cssWidth * 1.12))
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    const state = stateRef.current
    if (state.backdrop && state.size.cssWidth === cssWidth && state.size.ratio === ratio) return
    canvas.width = Math.round(cssWidth * ratio)
    canvas.height = Math.round(cssHeight * ratio)
    canvas.style.height = `${cssHeight}px`
    const before = state.tank
    state.tank = { width: cssWidth, height: cssHeight, floor: Math.round(cssHeight * 0.13) }
    state.size = { cssWidth, cssHeight, ratio }
    state.backdrop = drawBackdrop(cssWidth, cssHeight, state.tank.floor, ratio)
    // 画面の大きさが変わったら、魚を新しい水槽の中に収める
    state.fishes = state.fishes.map((fish) => ({
      ...fish,
      x: Math.min(Math.max(fish.size / 2, (fish.x / before.width) * cssWidth), cssWidth - fish.size / 2),
      y: Math.min((fish.y / before.height) * cssHeight, cssHeight - state.tank.floor),
    }))
    state.foods = state.foods.map((food) => ({ ...food, x: food.x * cssWidth / before.width, y: food.y * cssHeight / before.height }))
    state.poops = state.poops.map((poop) => ({ ...poop, x: poop.x * cssWidth / before.width, y: poop.y * cssHeight / before.height }))
    state.bubbles = Array.from({ length: 14 }, () => ({
      x: Math.random() * cssWidth,
      y: Math.random() * cssHeight,
      r: 2 + Math.random() * 5,
      speed: 14 + Math.random() * 26,
    }))
  }, [])

  // ---- 描いて、動かす ----
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return
    resize()
    const observer = new ResizeObserver(resize)
    if (wrapRef.current) observer.observe(wrapRef.current)
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const state = stateRef.current
    let frame = 0
    let last = performance.now()
    let running = true

    const draw = (now: number, reduced: boolean) => {
      const { cssWidth, cssHeight, ratio } = state.size
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      if (state.backdrop) context.drawImage(state.backdrop, 0, 0, cssWidth, cssHeight)
      // 泡
      context.save()
      context.strokeStyle = 'rgba(202,248,255,0.4)'
      context.lineWidth = 1
      for (const bubble of state.bubbles) {
        context.beginPath()
        context.arc(bubble.x, bubble.y, bubble.r, 0, Math.PI * 2)
        context.stroke()
      }
      context.restore()
      // うんち（砂の上にたまる）
      for (const poop of state.poops) {
        context.save()
        context.translate(poop.x, poop.y)
        context.fillStyle = '#7a4a22'
        context.beginPath()
        context.ellipse(0, 4, 9, 4.5, 0, 0, Math.PI * 2)
        context.fill()
        context.beginPath()
        context.ellipse(0, -0.5, 6.5, 4, 0, 0, Math.PI * 2)
        context.fill()
        context.beginPath()
        context.ellipse(0, -5, 3.8, 3.2, 0, 0, Math.PI * 2)
        context.fill()
        context.fillStyle = 'rgba(255,255,255,0.28)'
        context.beginPath()
        context.ellipse(-2.5, -1.5, 1.8, 1, -0.5, 0, Math.PI * 2)
        context.fill()
        context.restore()
      }
      // エサ
      context.fillStyle = '#fbd680'
      context.strokeStyle = '#54391e'
      for (const food of state.foods) {
        context.beginPath()
        context.arc(food.x, food.y, 3.5, 0, Math.PI * 2)
        context.fill()
        context.stroke()
      }
      // 魚（泳ぐ向きに合わせて、左右を反転）
      for (const fish of state.fishes) {
        const look = state.looks.get(fish.id)
        if (!look) continue
        const { naturalWidth: w, naturalHeight: h } = look.image
        if (!w || !h) continue
        const scale = fish.size / Math.max(w, h)
        const dw = w * scale
        const dh = h * scale
        context.save()
        context.translate(fish.x, fish.y + (reduced ? 0 : wobbleOffset(fish)))
        context.scale(look.bubble ? 1 : facing(fish) * (reduced ? 1 : spinScale(fish)), 1)
        if (look.bubble) {
          // 切り抜けなかった写真は、丸い泡に包む
          const radius = fish.size / 2
          context.beginPath()
          context.arc(0, 0, radius, 0, Math.PI * 2)
          context.save()
          context.clip()
          const cover = Math.max((radius * 2) / w, (radius * 2) / h)
          context.drawImage(look.image, (-w * cover) / 2, (-h * cover) / 2, w * cover, h * cover)
          context.restore()
          context.lineWidth = 2
          const rim = context.createLinearGradient(0, -radius, 0, radius)
          rim.addColorStop(0, 'rgba(220,255,255,0.95)')
          rim.addColorStop(1, 'rgba(125,228,244,0.4)')
          context.strokeStyle = rim
          context.beginPath()
          context.arc(0, 0, radius, 0, Math.PI * 2)
          context.stroke()
          context.fillStyle = 'rgba(255,255,255,0.18)'
          context.beginPath()
          context.arc(-radius * 0.35, -radius * 0.4, radius * 0.22, 0, Math.PI * 2)
          context.fill()
        } else {
          context.drawImage(look.image, -dw / 2, -dh / 2, dw, dh)
        }
        context.restore()
      }
      // タップした魚の名前
      if (state.label && now < state.label.until) {
        const fish = state.fishes.find((f) => f.id === state.label?.id)
        const name = state.names.get(state.label.id)
        const text = name && fish ? `${name}（${GROWTH_STAGES[growthStage(fish.fed)].name}）` : undefined
        if (fish && text) {
          context.font = '600 13px system-ui, "Yu Gothic", sans-serif'
          const width = context.measureText(text).width + 18
          const x = Math.min(Math.max(width / 2 + 4, fish.x), cssWidth - width / 2 - 4)
          const y = Math.max(20, fish.y - fish.size / 2 - 14)
          context.fillStyle = 'rgba(255,255,255,0.92)'
          context.beginPath()
          context.roundRect(x - width / 2, y - 14, width, 24, 12)
          context.fill()
          context.fillStyle = '#0f3d5a'
          context.textAlign = 'center'
          context.fillText(text, x, y + 3)
        }
      }
    }

    const loop = (now: number) => {
      if (!running) return
      const dt = (now - last) / 1000
      const reduced = motionPreference.matches
      last = now
      const result = step(state.fishes, state.foods, state.tank, dt, Math.random, reduced)
      state.fishes = result.fishes
      state.foods = result.foods
      // 食べたエサの数を保存する。段階が上がったら、知らせる
      for (const id of result.eaten) {
        queuedFeeds.current.set(id, (queuedFeeds.current.get(id) ?? 0) + 1)
        const fish = state.fishes.find((f) => f.id === id)
        if (fish) setSelectedFish((selected) => selected?.id === id ? { id, fed: fish.fed } : selected)
        if (fish && growthStage(fish.fed) > growthStage(fish.fed - 1)) {
          setMessage(`${state.names.get(id) ?? '魚'}が「${GROWTH_STAGES[growthStage(fish.fed)].name}」に成長しました！`)
        }
      }
      // うんちが出たら加え、沈める
      if (result.dropped.length > 0) {
        state.poops = addPoops(state.poops, result.dropped, state.tank, state.nextPoopId)
        state.nextPoopId += result.dropped.length
      }
      state.poops = stepPoops(state.poops, state.tank, dt, reduced)
      if (result.dropped.length > 0) setPoopCount(state.poops.length)
      if (!reduced) for (const bubble of state.bubbles) {
        bubble.y -= bubble.speed * Math.min(dt, 0.1)
        bubble.x += Math.sin(now / 700 + bubble.r) * 0.2
        if (bubble.y < -10) {
          bubble.y = state.size.cssHeight - state.tank.floor
          bubble.x = Math.random() * state.size.cssWidth
        }
      }
      draw(now, reduced)
      frame = requestAnimationFrame(loop)
    }

    frame = requestAnimationFrame(loop)
    return () => {
      running = false
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [resize, saveFeeds])

  function inspectFish(fish: SwimmingFish) {
    const state = stateRef.current
    state.label = { id: fish.id, until: performance.now() + 2200 }
    state.fishes = state.fishes.map((swimmer) => swimmer.id === fish.id ? { ...swimmer, spin: 0.6 } : swimmer)
    setSelectedFish({ id: fish.id, fed: fish.fed })
  }

  function feed(x: number, y: number) {
    const state = stateRef.current
    if (state.fishes.length === 0) return
    const before = state.foods.length
    state.foods = dropFood(state.foods, x, y, state.tank, state.nextFoodId++)
    setMessage(state.foods.length > before ? 'エサをまきました。' : '魚がエサを食べるまでお待ちください。')
  }

  function cleanTank() {
    const state = stateRef.current
    state.poops = []
    setPoopCount(0)
    setMessage('水槽をそうじしました。')
  }

  function onTankClick(event: React.MouseEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    const state = stateRef.current
    // そうじ対象は小さいので、魚より先に調べる。
    const poop = hitPoop(state.poops, x, y)
    if (poop) {
      state.poops = removePoop(state.poops, poop.id)
      setPoopCount(state.poops.length)
      setMessage('うんちをそうじしました。')
      return
    }
    const hit = hitTest(state.fishes, x, y)
    if (hit) inspectFish(hit)
    else if (y < state.tank.height - state.tank.floor) feed(x, y)
  }

  const fishCount = swimmers?.length ?? 0
  const stageIndex = selectedFish ? growthStage(selectedFish.fed) : 0
  const stage = GROWTH_STAGES[stageIndex]
  const nextStage = GROWTH_STAGES[stageIndex + 1]
  const growthGoal = nextStage?.from ?? FULL_GROWN_FED

  return (
    <main className="min-h-screen bg-background px-4 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-[460px] md:max-w-5xl">
        <Link href="/line-menu/fish/collection" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-teal-800 hover:underline">
          <ArrowLeft size={16} aria-hidden="true" /> コレクションへ
        </Link>
        <header className="mb-4 mt-1 flex flex-wrap items-center justify-between gap-3 sm:mb-5">
          <h1 className="text-[28px] font-bold tracking-tight text-slate-900 sm:text-4xl">マイ水槽</h1>
          <Link href="/line-menu/fish" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-teal-200 bg-white px-3 text-sm font-semibold text-teal-900 hover:bg-teal-50">
            <Camera size={17} aria-hidden="true" /> 魚を撮る
          </Link>
        </header>

        {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_280px] md:gap-6">
          <div className="relative min-w-0 overflow-hidden rounded-2xl bg-[#105a73] shadow-lg ring-1 ring-teal-950/15">
            <div ref={wrapRef}>
              <canvas ref={canvasRef} onClick={onTankClick} data-testid="tank" aria-label="マイ水槽" className="block aspect-[1/1.12] max-h-[500px] w-full touch-manipulation select-none" />
            </div>
            {fishCount > 0 && (
              <p data-testid="tank-count" className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-2 rounded-full bg-slate-950/65 px-3 py-1.5 text-xs font-semibold text-white">
                <Fish size={15} aria-hidden="true" /> {fishCount}匹
              </p>
            )}
            {!error && fishCount === 0 && (
              <div className="absolute inset-0 grid place-items-center p-5">
                {swimmers === null ? (
                  <p role="status" className="rounded-full bg-slate-950/65 px-4 py-2 text-sm text-white">水槽を準備しています…</p>
                ) : (
                  <div className="max-w-72 rounded-2xl bg-slate-950/70 px-5 py-5 text-center text-white">
                    <Fish size={30} className="mx-auto mb-3 text-teal-200" aria-hidden="true" />
                    <p className="font-semibold">{entries?.length ? '写真を読み込めませんでした' : '水槽にはまだ魚がいません'}</p>
                    <Link href={entries?.length ? '/line-menu/fish/collection' : '/line-menu/fish'} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-teal-100 underline underline-offset-4">
                      {entries?.length ? 'コレクションを確認する' : '最初の魚を撮る'}
                    </Link>
                  </div>
                )}
              </div>
            )}
          </div>
          {fishCount > 0 && (
            <section aria-label="水槽の操作" className="space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => {
                  const { width, height } = stateRef.current.tank
                  feed(width / 2, height * 0.18)
                }} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-teal-800 px-2 text-sm font-semibold text-white hover:bg-teal-900">
                  <Waves size={17} aria-hidden="true" /> エサをまく
                </button>
                <button type="button" onClick={cleanTank} disabled={poopCount === 0} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-teal-200 bg-white px-2 text-sm font-semibold text-teal-950 hover:bg-teal-50 disabled:cursor-default disabled:bg-slate-50 disabled:text-slate-500">
                  <Sparkles size={17} aria-hidden="true" /> そうじする
                </button>
              </div>
              <div className="space-y-1 text-xs leading-relaxed text-slate-600">
                <p>水をタップして、好きな場所にエサをまけます。</p>
                <p data-testid="poop-count">うんち {poopCount}個</p>
                <p role="status" data-testid="tank-message" className="text-sm text-teal-950">{message}</p>
              </div>
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                <label htmlFor="tank-fish" className="block text-sm font-semibold text-slate-900">魚の成長を見る</label>
                <select id="tank-fish" value={selectedFish?.id ?? ''} onChange={(event) => {
                  const fish = stateRef.current.fishes.find((swimmer) => swimmer.id === event.target.value)
                  if (fish) inspectFish(fish)
                }} className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900">
                  <option value="" disabled>魚を選ぶ</option>
                  {swimmers?.map((entry) => (
                    <option key={entry.id} value={entry.id}>{nameOf(entry.speciesId)} · {new Date(entry.createdAt).toLocaleDateString('ja-JP')}</option>
                  ))}
                </select>
                {selectedFish && (
                  <div className="space-y-2 border-t border-slate-100 pt-3">
                    <div className="flex flex-wrap justify-between gap-1 text-sm text-slate-700">
                      <strong className="text-teal-900">{stage.name}</strong>
                      <span>食べたエサ {selectedFish.fed}個</span>
                    </div>
                    <progress aria-label="次の成長までのエサの数" value={Math.min(selectedFish.fed, growthGoal) - stage.from} max={growthGoal - stage.from} className="block h-2 w-full accent-teal-700" />
                    <p className="text-xs leading-relaxed text-slate-600">
                      {nextStage ? `あと${growthGoal - selectedFish.fed}個で「${nextStage.name}」` : selectedFish.fed < growthGoal ? `最大の大きさまであと${growthGoal - selectedFish.fed}個` : 'いちばん大きく育ちました'}
                    </p>
                  </div>
                )}
              </div>
              {entries && entries.length >= MAX_IN_TANK && <p className="text-xs text-slate-600">新しく追加した{MAX_IN_TANK}匹まで泳ぎます。</p>}
            </section>
          )}
        </div>

        {feedSaveFailed && (
          <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
            <p role="alert">魚の成長を保存できませんでした。この画面を閉じる前に、もう一度お試しください。</p>
            <button type="button" onClick={() => void retryFeedSave()} disabled={retryingFeedSave}
              className="mt-2 rounded-lg border border-amber-700 px-3 py-2 font-semibold disabled:opacity-60">
              {retryingFeedSave ? '保存中…' : '成長の保存を再試行'}
            </button>
          </div>
        )}
        <p className="mt-5 text-xs leading-relaxed text-slate-600">
          切り抜きは端末内で行います（U²-Net、Apache License 2.0）。切り抜きがない魚は写真の泡で泳ぎます。
        </p>
      </div>
    </main>
  )
}
