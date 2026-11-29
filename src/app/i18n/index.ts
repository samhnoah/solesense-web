import { en } from './en'
import { ar } from './ar'

export type Lang = 'en' | 'ar'
const all = { en, ar }
const KEY = 'ss.lang'

export let lang: Lang = (() => {
  try { const l = localStorage.getItem(KEY); if (l === 'en' || l === 'ar') return l } catch { /* ignore */ }
  return navigator.language?.toLowerCase().startsWith('ar') ? 'ar' : 'en'
})()

export function applyLang(): void {
  document.documentElement.lang = lang
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'
}

export function setLang(l: Lang): void {
  lang = l
  try { localStorage.setItem(KEY, l) } catch { /* ignore */ }
  applyLang()
}

function find(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj)
}

/** Translated text with `{name}` placeholders filled in. Returns plain text: escape before putting in HTML. */
export function t(key: string, vars?: Record<string, string | number>): string {
  let v = find(all[lang], key) ?? find(all.en, key)
  if (typeof v !== 'string') return key
  if (vars) for (const [k, val] of Object.entries(vars)) v = (v as string).split(`{${k}}`).join(String(val))
  return v as string
}

export function tl(key: string): string[] {
  const v = find(all[lang], key) ?? find(all.en, key)
  return Array.isArray(v) ? (v as string[]) : []
}

const locale = () => (lang === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB')

export function fmtDate(iso: string | Date, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  return new Intl.DateTimeFormat(locale(), opts).format(typeof iso === 'string' ? new Date(iso) : iso)
}

export function fmtNum(n: number, digits = 0): string {
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(n)
}

/** "Today", "Yesterday", "5 days ago" */
export function ago(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)
  if (days <= 0) return t('common.today')
  if (days === 1) return t('common.yesterday')
  if (days < 60) return t('common.daysAgo', { n: fmtNum(days) })
  return fmtDate(iso)
}
