/** 予約にお客様からの未対応のキャンセル申請があるときの注意表示 */
export default function CancellationRequestAlert() {
  return (
    <div role="alert" className="bg-rose-50 border border-rose-300 rounded-xl p-4 text-sm text-rose-900">
      <p className="font-semibold">この予約にはお客様からのキャンセル申請があります（未対応）</p>
      <p className="mt-1">参加されるか本人に確認してから受付してください。参加しない場合は予約管理で申請を承認してください。</p>
    </div>
  )
}
