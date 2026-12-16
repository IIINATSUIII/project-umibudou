'use client'

import { ChangeEvent, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { MODEL_SPECIES, SPECIES, cautionFor, type FishFocus, type FishResult } from '@/lib/fish/classify'
import { classifyPhoto, loadModel, ModelLoadTimeoutError } from '@/lib/fish/browserClassifier'
import { CollectionStore, isCollectionSupported, requestPersistentStorage } from '@/lib/fish/collectionStore'
import { countFound } from '@/lib/fish/collection'
import { downscalePhoto } from '@/lib/fish/downscalePhoto'
import { MODEL_VERSION } from '@/lib/fish/classify'
import FishFocusPreview from './FishFocusPreview'
import SpriteChooser from './SpriteChooser'
import SpeciesFilterInput from './SpeciesFilterInput'
import { filterSpecies } from '@/lib/fish/speciesSearch'

const MAX_IMAGE_BYTES = 12 * 1024 * 1024
const LEAVE_MESSAGE = 'まだコレクションに保存されていません。このページを離れますか？'
const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
const SPECIES_BY_NAME = [...SPECIES].sort((a, b) => a.ja.localeCompare(b.ja, 'ja'))

type JudgmentState = 'idle' | 'loading' | 'judging' | 'load-error'
type Result = FishResult & { milliseconds: number }

export default function FishGuidePage() {
  const cameraInput = useRef<HTMLInputElement>(null)
  const libraryInput = useRef<HTMLInputElement>(null)
  const judgmentRequest = useRef(0)
  const [image, setImage] = useState<File | null>(null)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const [judgmentState, setJudgmentState] = useState<JudgmentState>('idle')
  const [result, setResult] = useState<Result | null>(null)
  const [focus, setFocus] = useState<FishFocus | null>(null)
  const [lastFocus, setLastFocus] = useState<FishFocus | undefined>()
  // コレクション（その端末のブラウザの中だけに保存）
  const store = useRef<CollectionStore | null>(null)
  const savingCollection = useRef(false)
  const [pickedSpecies, setPickedSpecies] = useState<string>('') // '' = 判定の1位 / 'none' = わからない / 数字 = 選び直した魚
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [saveMessage, setSaveMessage] = useState('')
  const [foundCount, setFoundCount] = useState<number | null>(null)
  // 「ほかの魚から選ぶ」を名前で絞り込む
  const [speciesQuery, setSpeciesQuery] = useState('')
  // IndexedDB が使えるか（ブラウザで表示したあとに調べる。サーバーが作る最初の画面と食い違わないように）
  const [canCollect, setCanCollect] = useState(false)
  // 水槽で泳ぐ姿を選ぶ確認画面（縮小した写真を入れると開く）
  const [choosing, setChoosing] = useState<Blob | null>(null)
  // 確認画面の場所（開いたら画面内へスクロールして、保存がまだ終わっていないことに気づけるようにする）
  const chooserRef = useRef<HTMLDivElement>(null)

  function collection(): CollectionStore {
    store.current ??= new CollectionStore()
    return store.current
  }

  // 見つけた魚の数（コレクションのリンクに表示）
  useEffect(() => {
    if (!isCollectionSupported()) return
    setCanCollect(true)
    const database = collection()
    database.list().then((entries) => {
      if (store.current === database) setFoundCount(countFound(entries))
    }).catch(() => {
      if (store.current === database) setFoundCount(null)
    })
    return () => {
      store.current = null
      void database.close()
    }
  }, [])

  // 確認画面を開いたら、画面の中へスクロールする（スマホでは画面外に出てしまい、保存済みと思って離れてしまうため）
  useEffect(() => {
    if (!choosing) return
    // 「動きを減らす」設定のときは、なめらかなスクロールをしない
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    chooserRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  }, [choosing])

  // 確認画面を開いたまま（まだ保存していない状態で）ページを離れようとしたら、ブラウザの確認を出す
  useEffect(() => {
    if (!choosing) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [choosing])

  useEffect(() => {
    if (!image) {
      setPreview('')
      return
    }
    const objectUrl = URL.createObjectURL(image)
    setPreview(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [image])

  async function judge(file: File, target?: FishFocus) {
    const request = ++judgmentRequest.current
    setFocus(null)
    setLastFocus(target)
    setResult(null)
    setPickedSpecies('none')
    setError('')
    setJudgmentState('loading')
    try {
      await loadModel()
    } catch (cause) {
      if (request !== judgmentRequest.current) return
      setError(cause instanceof ModelLoadTimeoutError ? cause.message : '判定の準備に失敗しました。通信状態を確認して、もう一度お試しください。')
      setJudgmentState('load-error')
      return
    }
    if (request !== judgmentRequest.current) return

    setJudgmentState('judging')
    try {
      const nextResult = await classifyPhoto(file, target)
      if (request === judgmentRequest.current) {
        setResult(nextResult)
        setPickedSpecies(nextResult.confident ? '' : 'none')
      }
    } catch (cause) {
      if (request === judgmentRequest.current) {
        setError(cause instanceof Error ? cause.message : '判定できませんでした。別の写真でお試しください。')
      }
    } finally {
      if (request === judgmentRequest.current) setJudgmentState('idle')
    }
  }

  function selectImage(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] ?? null
    event.target.value = ''
    if (!selected) return
    judgmentRequest.current += 1
    setJudgmentState('idle')
    setError('')
    setResult(null)
    setFocus(null)
    setLastFocus(undefined)
    setPickedSpecies('none')
    setSaveState('idle')
    setSaveMessage('')
    setChoosing(null)
    setSpeciesQuery('')
    if (!ACCEPTED_TYPES.includes(selected.type)) {
      setImage(null)
      setError('JPG、PNG、WebP、GIF形式の写真を選んでください。')
    } else if (selected.size > MAX_IMAGE_BYTES) {
      setImage(null)
      setError('写真は12MB以下にしてください。')
    } else {
      setImage(selected)
      void judge(selected)
    }
  }

  const otherSpecies = filterSpecies(
    SPECIES_BY_NAME.filter((species) => !result?.candidates.some((c) => c.species.id === species.id)),
    speciesQuery,
  )
  const topCandidate = result?.candidates[0]
  const speciesIdToAdd = pickedSpecies === '' ? topCandidate?.species.id ?? null :
    pickedSpecies === 'none' ? null : Number(pickedSpecies)
  const judging = judgmentState === 'loading' || judgmentState === 'judging'
  const choosingOrSaving = choosing !== null || saveState === 'saving'

  // 「コレクションに追加」: 写真を縮小して、水槽で泳ぐ姿を選ぶ確認画面を開く（保存は、選んだあと）
  async function startAdding() {
    if (!image || choosingOrSaving || judging) return
    const request = judgmentRequest.current
    setSaveState('saving')
    setSaveMessage('')
    try {
      const photo = await downscalePhoto(image)
      if (request === judgmentRequest.current) setChoosing(photo)
    } catch (cause) {
      if (request === judgmentRequest.current) {
        setSaveMessage(cause instanceof Error ? cause.message : '追加できませんでした。')
      }
    } finally {
      if (request === judgmentRequest.current) setSaveState('idle')
    }
  }

  // 確認画面で姿を選んだら保存する（sprite が null なら、泡に包んで泳ぐ）
  async function addToCollection(sprite: Blob | null) {
    if (!choosing || savingCollection.current) return
    const database = collection()
    savingCollection.current = true
    setSaveMessage('')
    try {
      await database.add({
        speciesId: speciesIdToAdd,
        source: pickedSpecies === '' ? 'ai' : 'manual',
        topProbability: topCandidate?.probability ?? 0,
        // どのモデルの判定だったかを残す（判定の結果が無いときは残さない）
        ...(topCandidate ? { modelVersion: MODEL_VERSION } : {}),
        photo: choosing,
        sprite,
      })
      if (store.current !== database) return
      void requestPersistentStorage()
      setSaveState('saved')
      setSaveMessage(sprite ? 'コレクションに追加しました。水槽で、この姿で泳ぎます。' : 'コレクションに追加しました。水槽では、泡に包まれて泳ぎます。')
      setChoosing(null)
      void database.list().then((entries) => {
        if (store.current === database) setFoundCount(countFound(entries))
      }).catch(() => {
        if (store.current === database) setFoundCount(null)
      })
    } catch (cause) {
      if (store.current === database) {
        setSaveMessage(cause instanceof Error ? cause.message : '追加できませんでした。')
      }
    } finally {
      savingCollection.current = false
    }
  }

  // 画面内のリンク（Next.js のページ移動）では beforeunload が出ないため、保存前なら確かめる。
  // onNavigate は、Ctrl／⌘・中クリックで新しいタブに開くときは呼ばれない（そのときは確かめない）
  function confirmLeave(event: { preventDefault(): void }) {
    if (choosing && !window.confirm(LEAVE_MESSAGE)) event.preventDefault()
  }

  return (
    <main className="min-h-screen bg-background px-4 py-7">
      <div className="mx-auto max-w-md">
        <Link href="/line-menu" onNavigate={confirmLeave} className="text-sm font-medium text-teal-800 hover:underline">← メニューへ</Link>
        <header className="mb-6 mt-5 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-sky-600 text-3xl text-white shadow" aria-hidden="true">🐠</div>
          <h1 className="mt-4 text-2xl font-bold text-slate-900">おさかな図鑑</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            沖縄の魚{SPECIES.length}種を記録できます。写真からの候補表示は{MODEL_SPECIES.length}種に対応し、この端末の中だけで行います。
          </p>
        </header>

        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <input ref={cameraInput} type="file" accept={ACCEPTED_TYPES.join(',')} capture="environment" className="hidden" onChange={selectImage} />
          <input ref={libraryInput} type="file" accept={ACCEPTED_TYPES.join(',')} className="hidden" onChange={selectImage} />
          {preview ? (
            <FishFocusPreview key={preview} src={preview} focus={focus} onFocusChange={setFocus} />
          ) : (
            <div className="flex min-h-44 flex-col items-center justify-center rounded-xl border-2 border-dashed border-sky-200 bg-sky-50 text-center">
              <span className="text-4xl" aria-hidden="true">🌊</span>
              <p className="mt-2 text-sm font-medium text-slate-700">魚が写った写真を選んでください</p>
              <p className="mt-1 text-xs text-slate-500">JPG・PNG・WebP・GIF／12MBまで</p>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={() => cameraInput.current?.click()} disabled={choosingOrSaving}
              className="rounded-lg bg-ocean-600 px-3 py-3 text-sm font-semibold text-white transition-colors hover:bg-ocean-700 disabled:opacity-50">📷 カメラで撮る</button>
            <button type="button" onClick={() => libraryInput.current?.click()} disabled={choosingOrSaving}
              className="rounded-xl border border-teal-700 px-3 py-3 text-sm font-semibold text-teal-800 transition hover:bg-teal-50 disabled:opacity-50">🖼 写真を選ぶ</button>
          </div>

          {image && !judging && !choosingOrSaving && saveState !== 'saved' && judgmentState !== 'load-error' && (
            focus ? (
              <div className="grid grid-cols-2 gap-3">
                <button type="button" onClick={() => setFocus(null)}
                  className="rounded-xl border border-slate-300 px-3 py-3 text-sm font-semibold text-slate-700">キャンセル</button>
                <button type="button" onClick={() => void judge(image, focus)}
                  className="rounded-xl bg-teal-800 px-3 py-3 text-sm font-semibold text-white">枠の中を再判定</button>
              </div>
            ) : (
              <button type="button" onClick={() => setFocus(lastFocus ?? { x: 0.5, y: 0.5 })}
                className="w-full rounded-xl border border-teal-700 px-3 py-3 text-sm font-semibold text-teal-800 hover:bg-teal-50">魚の位置を選んで再判定</button>
            )
          )}

          {judgmentState === 'loading' && (
            <p role="status" data-testid="model-status" className="text-center text-xs text-slate-500">判定の準備をしています…（初回だけ約30MBを読み込みます。Wi-Fiでのご利用をおすすめします）</p>
          )}
          {judgmentState === 'judging' && <p role="status" className="text-center text-sm text-slate-600">判定中…</p>}
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
          {judgmentState === 'load-error' && image && (
            <button type="button" onClick={() => void judge(image, lastFocus)} disabled={choosingOrSaving || saveState === 'saved'}
              className="w-full rounded-xl border border-teal-700 px-3 py-3 text-sm font-semibold text-teal-800 transition hover:bg-teal-50 disabled:opacity-50">判定を再試行</button>
          )}

          {result && !focus && (
            <div aria-live="polite" data-testid="fish-result" className="space-y-3">
              {!result.confident && (
                <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  判定保留。候補の差が小さいか、写真だけでは判定が難しい状態です。魚の位置を指定して再判定できます。
                </p>
              )}
              {result.candidates.map((candidate, index) => (
                <div key={candidate.species.id} data-testid="fish-candidate">
                  <p className="font-bold text-slate-900">
                    {index + 1}. {candidate.species.ja}{' '}
                    <span className="text-xs font-normal text-slate-500">{(candidate.probability * 100).toFixed(1)}%</span>
                  </p>
                  <p className="text-xs italic text-slate-500">{candidate.species.scientific}</p>
                  <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-slate-200">
                    <div className="h-full bg-teal-700" style={{ width: `${Math.max(1, candidate.probability * 100)}%` }} />
                  </div>
                  {candidate.caution && (
                    <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-950">⚠ {candidate.caution}</p>
                  )}
                </div>
              ))}
              <p className="text-xs text-slate-500">{lastFocus ? '指定した範囲' : '写真の中央'}の判定結果です。表示の数値は候補の目安です。</p>
            </div>
          )}
          {image && !judging && !focus && (
            canCollect ? (
                <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3" data-testid="collection-add">
                  <SpeciesFilterInput value={speciesQuery} onChange={setSpeciesQuery} matchCount={otherSpecies.length} disabled={choosingOrSaving} />
                  <label className="block text-sm font-medium text-slate-700">
                    コレクションに追加する魚
                    <select value={pickedSpecies} disabled={choosingOrSaving} onChange={(e) => { setPickedSpecies(e.target.value); setSaveState('idle'); setSaveMessage(''); setChoosing(null) }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm disabled:opacity-60">
                      {topCandidate && <option value="">{topCandidate.species.ja}（判定の1位）</option>}
                      {result?.candidates.slice(1).map((candidate) => (
                        <option key={candidate.species.id} value={candidate.species.id}>{candidate.species.ja}</option>
                      ))}
                      <option value="none">わからない・この中にいない</option>
                      <optgroup label={speciesQuery.trim() ? `ほかの魚から選ぶ（「${speciesQuery.trim()}」で絞り込み）` : 'ほかの魚から選ぶ'}>
                        {otherSpecies.map((species) => (
                          <option key={species.id} value={species.id}>{species.ja}</option>
                        ))}
                        {/* 絞り込みで選択中の魚が消えても、選択が外れないように残す */}
                        {/^\d+$/.test(pickedSpecies) && !otherSpecies.some((species) => String(species.id) === pickedSpecies) &&
                          !result?.candidates.some((c) => String(c.species.id) === pickedSpecies) && SPECIES[Number(pickedSpecies)] && (
                          <option value={pickedSpecies}>{SPECIES[Number(pickedSpecies)].ja}</option>
                        )}
                      </optgroup>
                    </select>
                  </label>
                  {choosing ? (
                    <div ref={chooserRef} className="space-y-2">
                      <p role="status" data-testid="chooser-not-saved-yet" className="rounded-lg bg-amber-50 p-2 text-xs font-semibold text-amber-950">
                        まだ保存されていません。泳ぐ姿を選んで「コレクションに追加」を押すと保存されます。
                      </p>
                      <SpriteChooser
                        photo={choosing}
                        expectedSpeciesId={speciesIdToAdd}
                        originalProbability={topCandidate?.probability ?? 0}
                        confirmLabel="コレクションに追加"
                        onConfirm={addToCollection}
                        onCancel={() => setChoosing(null)}
                      />
                    </div>
                  ) : (
                    <button type="button" onClick={() => void startAdding()} disabled={saveState !== 'idle'}
                      className="w-full rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60">
                      {saveState === 'saving' ? '準備しています…' : saveState === 'saved' ? '✓ 追加しました' : '📚 コレクションに追加（次に泳ぐ姿を選びます）'}
                    </button>
                  )}
                  {saveMessage && <p role="status" className={`text-xs ${saveState === 'saved' ? 'text-emerald-700' : 'text-red-700'}`}>{saveMessage}</p>}
                  <p className="text-xs leading-relaxed text-slate-500" data-testid="storage-note">
                    写真は縮小して、<b>この端末・このブラウザの中だけ</b>に保存します（撮影場所の情報は残りません）。
                    LINEの中で開いた場合とSafari・Chromeで開いた場合は保存先が別のため、いつも同じ開き方で使ってください。
                  </p>
                </div>
              ) : (
                <p className="text-xs text-slate-500">この端末（ブラウザ）では、コレクションに保存できません。</p>
              )
          )}
        </section>

        <Link href="/line-menu/fish/collection" onNavigate={confirmLeave} data-testid="collection-link"
          className="mt-4 flex items-center justify-between rounded-2xl border border-sky-200 bg-white p-4 text-sm font-semibold text-sky-800 shadow-sm transition hover:bg-sky-50">
          <span>📚 コレクションを見る</span>
          <span className="text-xs font-normal text-slate-500">{foundCount === null ? '' : `${foundCount} / ${SPECIES.length}種 見つけた`}</span>
        </Link>

        <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <details>
            <summary className="cursor-pointer text-sm font-semibold text-slate-700">🐟 図鑑に登録できる魚（{SPECIES.length}種）</summary>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              先頭の{MODEL_SPECIES.length}種は写真判定の対象です。残りの魚は、名前を選んで登録できます。⚠は、毒・とげ・かみつきの注意がある魚です。
            </p>
            <ol className="mt-3 columns-2 gap-4 text-sm">
              {SPECIES.map((species, index) => (
                <li key={species.id} className="flex break-inside-avoid gap-2 border-b border-slate-100 py-1.5">
                  <span className="w-6 shrink-0 text-right text-xs text-slate-400">{index + 1}</span>
                  <span>
                    <b>{species.ja}</b>{cautionFor(species.ja) ? ' ⚠' : ''}
                    <br />
                    <span className="text-xs italic text-slate-500">{species.scientific}</span>
                  </span>
                </li>
              ))}
            </ol>
          </details>
        </section>

        <p className="mt-4 text-center text-xs leading-relaxed text-slate-400">
          判定モデルは、iNaturalist の観察写真（利用者が撮影・確認したもの）と、BioCLIP 2 の判定を使って、学習しています。授業での利用を想定しており、営利目的での利用はできません。
        </p>
      </div>
    </main>
  )
}
