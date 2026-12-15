import Link from 'next/link'
import { MSG } from '@/lib/messages'

/**
 * SC-E1: 問診票URLが無効・期限切れ・キャンセル済み・再発行前のときに表示する 404 画面。
 * Next.js App Router の階層上、`questionnaire/[id]/layout.tsx` 内の `notFound()` は
 * 親セグメントである本ファイルで捕捉される。予約・問診データには一切アクセスしない。
 */
export default function QuestionnaireNotFound() {
  return (
    <main className="min-h-screen bg-[#fafbfd] text-[#132947] [color-scheme:light]">
      <header className="border-b border-[#d6e0eb] bg-[#edf3fb] py-3">
        <p className="mx-auto w-full max-w-[692px] px-4 text-sm font-bold text-[#124b80]">
          沖ダイブ・パートナー
        </p>
      </header>

      <div className="mx-auto w-full max-w-[692px] px-4 py-10">
        <section
          aria-labelledby="questionnaire-not-found-title"
          className="rounded-xl border border-[#d6e0eb] bg-white p-6 sm:p-8"
        >
          <p className="text-xs font-semibold tracking-wider text-[#465b74]">404 Not Found</p>
          <h1
            id="questionnaire-not-found-title"
            className="mt-2 text-xl font-bold leading-snug text-[#132947] sm:text-2xl"
          >
            {MSG.NOT_FOUND}
          </h1>

          <p className="mt-4 text-sm leading-relaxed text-[#465b74]">
            この問診票URLは無効、または有効期限が切れています。予約のキャンセルやURLの再発行により、以前のURLはご利用いただけなくなっている場合があります。
          </p>

          <div className="mt-6 rounded-lg bg-[#eaf2fc] p-4 text-sm leading-relaxed text-[#132947]">
            <p className="font-semibold">ショップへのお問い合わせ</p>
            <p className="mt-1 text-[#465b74]">
              お手数ですが、ショップへお問い合わせください。予約確認メールや予約サイトのメッセージ、またはお電話にてご連絡のうえ、最新の問診票URLの再案内をご依頼ください。
            </p>
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/line-menu"
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[#104f8a] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0b3d6e] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#124b80]"
            >
              海のサポートメニューへ
            </Link>
            <Link
              href="/booking"
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[#788da6] bg-white px-4 py-2 text-sm font-medium text-[#132947] hover:bg-[#eaf2fc] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#124b80]"
            >
              予約申し込みページへ
            </Link>
          </div>
        </section>
      </div>
    </main>
  )
}
