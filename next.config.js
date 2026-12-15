/** @type {import("next").NextConfig} */

/**
 * すべての画面・APIに付けるセキュリティヘッダー。
 * - frame-ancestors / X-Frame-Options: 管理画面や問診票を他サイトに埋め込ませない（クリックジャッキング対策）
 * - Referrer-Policy: 問診票URLの確認コード（パス）を、外部サイトへ送らない
 * - Permissions-Policy: カメラはQR読取・おさかな図鑑の撮影のため自サイトだけ許可し、位置情報・マイクは使わない
 * スクリプトの読み込み元を絞る CSP（script-src など）は、Next.js のインライン実行と ONNX(WASM) の確認が必要なため後続で検討する。
 */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // 他サイトへは origin（ドメイン）だけを送り、パス（問診URLの確認コード）は送らない。
  // no-referrer にすると、海況の Windy 埋め込みなど、参照元を見る外部サービスが表示を拒否するおそれがある
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=(), payment=()' },
]

const nextConfig = {
  poweredByHeader: false,
  async headers() {
    // おさかな図鑑のモデルと実行用ファイルは大きい（合計約30MB）ので、ブラウザに長くキャッシュさせる。
    // モデルを差し替えるときは、ファイル名のバージョン（fish-s150-v1 など）を変えること。
    const immutable = [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/models/fish/:path*', headers: immutable },
      { source: '/ort/:path*', headers: immutable },
    ]
  },
}
module.exports = nextConfig
module.exports.securityHeaders = securityHeaders
