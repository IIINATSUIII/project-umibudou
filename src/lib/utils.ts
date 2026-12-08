import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Tailwind のクラスを結合し、衝突するもの（px-2 と px-4 など）は後勝ちにする */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
