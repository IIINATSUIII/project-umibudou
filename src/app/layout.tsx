import type { Metadata } from 'next'
import './globals.css'
import { AuthProvider } from '@/lib/authContext'
import { NavigationCheckinCountProvider } from '@/lib/useCheckinInbox'
import { Toaster } from 'sonner'

export const metadata: Metadata = {
  title: '沖ダイブ・パートナー',
  description: 'ダイビングショップ運営支援アプリ',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <AuthProvider>
          <NavigationCheckinCountProvider>{children}</NavigationCheckinCountProvider>
        </AuthProvider>
        <Toaster
          position="top-right"
          richColors
          closeButton
          toastOptions={{
            classNames: {
              toast: 'font-sans shadow-lg',
            },
          }}
        />
      </body>
    </html>
  )
}
