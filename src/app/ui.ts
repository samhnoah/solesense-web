import { FOOT_SIZES, FOOT_WINDOWS } from '../data/foot'
import { t } from './i18n'
import type { Foot, SiteKey } from './store'
import type { Grade } from './rules'

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
/** Translate and escape for HTML. */
export const tx = (key: string, vars?: Record<string, string | number>) => esc(t(key, vars))

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

const P = (d: string) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`
export const ico = {
  grid: P('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
  people: P('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.3-6 6.5-6s5.9 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.4c1.7.9 2.8 2.9 3 5.6"/>'),
  bell: P('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  device: P('<rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M12 14.5v4M10 21.5h4"/><circle cx="12" cy="7" r="1"/>'),
  home: P('<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/>'),
  play: P('<circle cx="12" cy="12" r="9"/><path d="m10 8.5 5.5 3.5-5.5 3.5z"/>'),
  clock: P('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  user: P('<circle cx="12" cy="8" r="4"/><path d="M4 20.5c.8-4 4-6.5 8-6.5s7.2 2.5 8 6.5"/>'),
  search: P('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  arrow: P('<path d="M15 5l-7 7 7 7"/>'),
  sun: P('<circle cx="12" cy="12" r="4"/><path d="M12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>'),
  moon: P('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'),
  alert: P('<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/>'),
  wound: P('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v6M12 16.5v.01"/>'),
  down: P('<path d="M12 4v13M6 12l6 6 6-6"/>'),
  help: P('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17v.01"/>'),
  wave: P('<path d="M2.5 12h3l2-5 3 10 3-12 3 10 2-3h3"/>'),
  swap: P('<path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/>'),
  link: P('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L11.5 6.8"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>'),
  globe: P('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z"/>'),
  check: P('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
}

export const mark = (cls = 'mark') => `<svg class="${cls}" viewBox="0 0 32 32" aria-hidden="true"><path class="fil" d="M16 2.5v19.9"/><path class="scale" d="M20.5 5h3M20.5 9h2M20.5 13h3"/><path d="M2.5 20.5c5.5 0 8 2.9 13.5 2.9s8-2.9 13.5-2.9"/><path d="M8 27.6c2.6 1.2 5 1.8 8 1.8s5.4-.6 8-1.8" opacity=".5"/></svg>`

// ── Foot map: the four windows of the clear foot guide ───────────
const F260 = FOOT_SIZES.find((s) => s.id === 'F260')!
const W = F260.view[0]
const H = F260.view[1]
export const SITE_POS: Record<SiteKey, { x: number; y: number; n: string }> = Object.fromEntries(
  (['hallux', 'mth1', 'mth3', 'mth5'] as SiteKey[]).map((k, i) => {
    const w = FOOT_WINDOWS[i]
    return [k, { x: w.x + w.w / 2, y: w.y + w.h / 2, n: w.id }]
  }),
) as Record<SiteKey, { x: number; y: number; n: string }>

export interface FootOpts {
  grades?: Partial<Record<SiteKey, Grade>>
  vibMiss?: Partial<Record<SiteKey, boolean>>
  now?: SiteKey | null
  label?: boolean
}

/** Sole seen from below, toes up. The left foot is the mirror image. */
export function footSvg(foot: Foot, o: FootOpts = {}): string {
  const mirror = foot === 'left' ? ` transform="translate(${W} 0) scale(-1 1)"` : ''
  const sites = (Object.keys(SITE_POS) as SiteKey[]).map((k) => {
    const p = SITE_POS[k]
    const g = o.grades?.[k]
    const cls = ['fs', o.now === k ? 'is-now' : '', g && g !== 'untested' ? `g-${g}` : '', o.vibMiss?.[k] ? 'v-miss' : ''].join(' ')
    const x = foot === 'left' ? W - p.x : p.x
    return `<g class="${cls}"><circle class="r" cx="${x}" cy="${p.y}" r="6"/><circle class="v" cx="${x}" cy="${p.y}" r="10"/><circle class="b" cx="${x}" cy="${p.y}" r="7"/><text x="${x}" y="${p.y}">${p.n}</text></g>`
  }).join('')
  const label = t(`feet.${foot}`)
  return `<figure><svg viewBox="-6 -6 ${W + 12} ${H + 12}" role="img" aria-label="${esc(label)}"><path class="fo"${mirror} d="${F260.outline}"/>${sites}</svg>${o.label === false ? '' : `<figcaption class="label">${esc(label)}</figcaption>`}</figure>`
}

export function toast(msg: string): void {
  let el = document.querySelector<HTMLElement>('.toast')
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el) }
  el.textContent = msg
  el.classList.add('is-on')
  clearTimeout(Number(el.dataset.t))
  el.dataset.t = String(window.setTimeout(() => el!.classList.remove('is-on'), 2600))
}
