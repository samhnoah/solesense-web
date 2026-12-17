// Guided calibration from the app: 1, 10 and 75 gf in one session. The person
// presses the head onto a sensitive balance and clicks Record here (or presses
// Space) instead of the device's own button. Works over Bluetooth or USB; both
// carry the firmware's text commands (docs/DEVICE_PROTOCOL.md):
//   x  clear the table      t  zero (tare)      P <gf>  record a point, replacing
//   an earlier one at that load      w  save the table to the device's flash.

import { fmtDate, fmtNum, t } from '../i18n'
import { db, save } from '../store'
import { device } from '../device'
import { esc, toast, tx } from '../ui'

const TARGETS = [1, 10, 75]
const HIST_KEY = 'ss.cal.v1'

type Phase = 'intro' | 'zeroing' | 'press' | 'recording' | 'review' | 'summary' | 'saving' | 'done'
interface Pt { gf: number; dmv: number; sd: number }
interface Rec { at: string; points: Pt[] }

const S = { phase: 'intro' as Phase, k: 0, pts: [] as Pt[], pending: null as Pt | null, warn: '' }

function history(): Rec[] {
  try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]') as Rec[] } catch { return [] }
}
function remember(points: Pt[]): void {
  const all = [{ at: new Date().toISOString(), points }, ...history()].slice(0, 10)
  try { localStorage.setItem(HIST_KEY, JSON.stringify(all)) } catch { /* ignore */ }
}

function reset(): void { S.phase = 'intro'; S.k = 0; S.pts = []; S.pending = null; S.warn = '' }

export function calibrateView(el: HTMLElement): () => void {
  const timers: Record<string, number> = {}
  /** One pending timeout per name, so an old watchdog never fires in a later step. */
  const later = (name: string, fn: () => void, ms: number) => { clearTimeout(timers[name]); timers[name] = window.setTimeout(fn, ms) }
  const clear = (name: string) => clearTimeout(timers[name])
  const samples: { t: number; d: number }[] = []

  const steady = (): boolean => {
    if (samples.length < 8) return false
    const ds = samples.map((s) => s.d)
    return Math.max(...ds) - Math.min(...ds) < 0.15
  }

  const draw = () => {
    if (!device.isFw) { reset(); el.innerHTML = connectHtml(); bindConnect(); return }
    el.innerHTML = pageHtml()
    bind()
    if (S.phase === 'press') el.querySelector<HTMLButtonElement>('[data-record]')?.focus({ preventScroll: true })
  }

  // ── Views ──────────────────────────────────────────────────────
  const head = () => `<div class="head"><div><span class="label">${tx('cal.label')}</span><h1 class="display">${tx('cal.heading')}</h1></div></div>`

  const connectHtml = () => `${head()}
    <section class="panel" style="max-width:640px">
      <div class="panel__head"><h2>${tx('cal.connectTitle')}</h2></div>
      <p>${tx('cal.connectHelp')}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
        ${device.bleSupported ? `<button class="btn btn--solid" data-ble>${device.connecting ? tx('test.connecting') : tx('cal.btnBle')}</button>` : ''}
        ${device.usbSupported ? `<button class="btn" data-usb>${tx('cal.btnUsb')}</button>` : ''}
      </div>
      ${!device.bleSupported && !device.usbSupported ? `<p class="banner banner--bad" style="margin-top:14px">${tx('device.usbNo')}</p>` : ''}
      ${device.error === 'failed' ? `<p class="muted" style="margin-top:12px">${tx('test.bleFail')}</p>` : ''}
      <p class="muted" style="margin-top:12px;font-size:15px">${tx('cal.needReal')}</p>
    </section>`

  const dots = () => `<div class="steps" style="margin-bottom:14px" aria-hidden="true">${TARGETS.map((_, i) =>
    `<i class="${i < S.pts.length ? 'is-done' : (i === S.k && S.phase !== 'summary' && S.phase !== 'saving' && S.phase !== 'done' && S.phase !== 'intro' && S.phase !== 'zeroing') ? 'is-now' : ''}" style="width:38px"></i>`).join('')}</div>`

  const live = () => `<div class="meter"><div class="meter__read">
      <b class="num" data-mv dir="ltr">${fmtNum(device.dmv, 2)}</b><span>mV</span>
      <span class="tag" data-steady style="margin-inline-start:auto">${tx('cal.moving')}</span></div>
      <p class="muted" style="margin-top:6px;font-size:15px" data-gfline ${device.uncalibrated ? 'hidden' : ''}>${tx('cal.deviceReads')} <b dir="ltr" data-gf>${fmtNum(device.force, 1)}</b> gf</p></div>`

  const table = () => `<table class="sitegrid" style="margin:12px 0"><thead><tr><th class="label">${tx('cal.tableGf')}</th><th class="label">${tx('cal.tableMv')}</th><th class="label">${tx('cal.tableSd')}</th></tr></thead><tbody>
      ${S.pts.map((p) => `<tr><td dir="ltr">${fmtNum(p.gf, 0)}</td><td dir="ltr">${p.dmv > 0 ? '+' : ''}${fmtNum(p.dmv, 2)}</td><td dir="ltr">${fmtNum(p.sd, 2)}</td></tr>`).join('')}</tbody></table>`

  const pageHtml = () => {
    const gf = TARGETS[S.k]
    let body = ''
    switch (S.phase) {
      case 'intro':
        body = `<section class="panel"><div class="panel__head"><h2>${tx('cal.startTitle')}</h2></div>
          <p>${tx('cal.startText')}</p>
          <div style="margin-top:16px"><button class="btn btn--solid" data-start>${tx('cal.start')}</button></div></section>`
        break
      case 'zeroing':
        body = `<section class="panel"><div class="panel__head"><h2>${tx('cal.startTitle')}</h2></div><p>${tx('cal.zeroing')}</p></section>`
        break
      case 'press':
      case 'recording':
        body = `<section class="panel">${dots()}<div class="panel__head"><h2>${tx('cal.pressTitle', { n: S.k + 1, gf: fmtNum(gf, 0) })}</h2></div>
          <p>${tx('cal.pressText', { g: fmtNum(gf, 0) })}</p>
          ${live()}
          ${S.warn ? `<p class="banner banner--bad" style="margin-top:14px">${esc(S.warn)}</p>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:16px">
            <button class="btn btn--solid" data-record ${S.phase === 'recording' ? 'disabled' : ''}>${S.phase === 'recording' ? tx('cal.recording') : tx('cal.record', { gf: fmtNum(gf, 0) })}</button>
            <span class="muted" style="font-size:15px">${tx('cal.recordHint')}</span>
          </div></section>`
        break
      case 'review': {
        const p = S.pending!
        body = `<section class="panel">${dots()}<div class="panel__head"><h2>${tx('cal.reviewTitle', { gf: fmtNum(p.gf, 0) })}</h2></div>
          <p>${tx('cal.reviewText', { mv: `${p.dmv > 0 ? '+' : ''}${fmtNum(p.dmv, 2)}`, sd: fmtNum(p.sd, 2) })}</p>
          ${S.warn ? `<p class="banner banner--bad" style="margin-top:14px">${esc(S.warn)}</p>` : ''}
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
            <button class="btn btn--solid" data-keep>${tx('cal.keep')}</button>
            <button class="btn" data-again>${tx('cal.again')}</button>
          </div></section>`
        break
      }
      case 'summary':
      case 'saving':
        body = `<section class="panel">${dots()}<div class="panel__head"><h2>${tx('cal.summaryTitle')}</h2></div>
          <p>${tx('cal.summaryText')}</p>${table()}
          <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn--solid" data-save ${S.phase === 'saving' ? 'disabled' : ''}>${S.phase === 'saving' ? tx('cal.saving') : tx('cal.save')}</button></div>
          ${S.warn ? `<p class="banner banner--bad" style="margin-top:14px">${esc(S.warn)}</p>` : ''}</section>`
        break
      case 'done':
        body = `<section class="panel">${dots()}<div class="panel__head"><h2>${tx('cal.doneTitle')}</h2></div>
          <p>${tx('cal.doneText', { n: S.pts.length })}</p>${table()}${live()}
          <div style="margin-top:16px"><button class="btn" data-restart>${tx('cal.again2')}</button></div></section>`
        break
    }
    const hist = history()
    return `${head()}<div class="grid grid--patient"><div class="stack">${body}
      ${S.phase !== 'intro' && S.phase !== 'done' ? `<div><button class="btn btn--sm" data-restart>${tx('cal.cancel')}</button></div>` : ''}</div>
      <div class="stack">
        <section class="panel"><div class="panel__head"><h2>${tx('cal.history')}</h2></div>
          ${hist.length ? hist.slice(0, 5).map((r) => `<div style="padding:8px 0;border-top:1px solid var(--line)"><b style="font-weight:500">${esc(fmtDate(r.at))}</b>
            <div class="muted" dir="ltr" style="font-size:14px">${r.points.map((p) => `${fmtNum(p.gf, 0)} gf: ${p.dmv > 0 ? '+' : ''}${fmtNum(p.dmv, 2)} mV`).join(' · ')}</div></div>`).join('') : `<p class="empty">${tx('cal.histEmpty')}</p>`}
        </section>
        <section class="panel"><div class="panel__head"><h2>${tx('cal.msgs')}</h2></div>
          <ul class="rows" dir="ltr" style="font-family:var(--mono);font-size:13px" data-msgs>${msgs()}</ul></section>
      </div></div>`
  }

  const msgs = () => device.log.filter((l) => l.cmd === 'device').slice(0, 8)
    .map((l) => `<li style="grid-template-columns:auto 1fr;padding:6px 0"><span class="muted">${new Date(l.at).toLocaleTimeString('en-GB')}</span><span>${esc(l.note ?? '')}</span></li>`).join('')

  // ── Actions ────────────────────────────────────────────────────
  const record = () => {
    if (S.phase !== 'press') return
    const gf = TARGETS[S.k]
    S.phase = 'recording'; S.warn = ''
    draw()
    device.usbCommand(`P ${gf}`)
    later('rec', () => { if (S.phase === 'recording') { S.phase = 'press'; S.warn = t('cal.fail'); draw() } }, 9000)
  }

  const onLine = (line: string) => {
    if (S.phase === 'zeroing' && /^tare [\d.]+ mV/.test(line)) { clear('zero'); S.phase = 'press'; S.k = 0; draw(); return }
    if (S.phase === 'recording') {
      const m = line.match(/^point ([\d.]+) gf -> ([+-]?[\d.]+) mV \(sd ([\d.]+)\)/)
      if (m && Math.abs(Number(m[1]) - TARGETS[S.k]) < 0.001) {
        const p: Pt = { gf: Number(m[1]), dmv: Number(m[2]), sd: Number(m[3]) }
        clear('rec')
        S.pending = p
        const prev = S.pts[S.k - 1]
        S.warn = Math.abs(p.dmv) < 0.25 ? t('cal.warnTiny')
          : prev && Math.abs(p.dmv) <= Math.abs(prev.dmv) ? t('cal.warnLow')
          : p.sd > Math.max(0.3, Math.abs(p.dmv) * 0.05) ? t('cal.warnSd') : ''
        S.phase = 'review'
        draw()
      }
      return
    }
    if (S.phase === 'saving' && /^saved \d+ points/.test(line)) {
      clear('save')
      S.phase = 'done'; S.warn = ''
      remember(S.pts)
      db.device.calibratedAt = new Date().toISOString(); save()
      toast(t('cal.savedToast'))
      draw()
    }
  }

  const bindConnect = () => {
    el.querySelector('[data-ble]')?.addEventListener('click', async () => { await device.connectBle(); draw() })
    el.querySelector('[data-usb]')?.addEventListener('click', async () => { await device.connectUsb(); draw() })
  }

  const bind = () => {
    el.querySelector('[data-start]')?.addEventListener('click', () => {
      S.phase = 'zeroing'; S.pts = []; S.k = 0; S.warn = ''
      device.usbCommand('x')
      device.usbCommand('t')
      draw()
      later('zero', () => { if (S.phase === 'zeroing') { S.phase = 'press'; draw() } }, 7000)
    })
    el.querySelector('[data-record]')?.addEventListener('click', record)
    el.querySelector('[data-keep]')?.addEventListener('click', () => {
      S.pts[S.k] = S.pending!; S.pending = null; S.warn = ''
      if (S.k < TARGETS.length - 1) { S.k += 1; S.phase = 'press' } else S.phase = 'summary'
      draw()
    })
    el.querySelector('[data-again]')?.addEventListener('click', () => { S.pending = null; S.warn = ''; S.phase = 'press'; draw() })
    el.querySelector('[data-save]')?.addEventListener('click', () => {
      S.phase = 'saving'; S.warn = ''
      device.usbCommand('w')
      draw()
      later('save', () => { if (S.phase === 'saving') { S.phase = 'summary'; S.warn = t('cal.fail'); draw() } }, 6000)
    })
    el.querySelectorAll('[data-restart]').forEach((b) => b.addEventListener('click', () => { reset(); draw() }))
  }

  // ── Live numbers ───────────────────────────────────────────────
  let wasFw = device.isFw
  const offDevice = device.on(() => {
    if (device.isFw !== wasFw) { wasFw = device.isFw; if (!wasFw) reset(); draw(); return }
    if (!device.isFw) return
    const now = performance.now()
    samples.push({ t: now, d: device.dmv })
    while (samples.length && now - samples[0].t > 1000) samples.shift()
    const mv = el.querySelector<HTMLElement>('[data-mv]')
    if (mv) mv.textContent = fmtNum(device.dmv, 2)
    const gf = el.querySelector<HTMLElement>('[data-gf]')
    if (gf) gf.textContent = fmtNum(device.force, 1)
    const gl = el.querySelector<HTMLElement>('[data-gfline]')
    if (gl) gl.hidden = device.uncalibrated
    const st = el.querySelector<HTMLElement>('[data-steady]')
    if (st) { const s = steady(); st.textContent = s ? t('cal.steady') : t('cal.moving'); st.classList.toggle('tag--ok', s) }
    const ul = el.querySelector<HTMLElement>('[data-msgs]')
    if (ul) { const m = msgs(); if (ul.innerHTML !== m) ul.innerHTML = m }
  })
  const offLine = device.onLine(onLine)
  const onKey = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || S.phase !== 'press') return
    const tg = e.target as HTMLElement
    if (tg.closest('input,select,textarea,button,a')) return
    e.preventDefault(); record()
  }
  document.addEventListener('keydown', onKey)

  draw()
  return () => { offDevice(); offLine(); document.removeEventListener('keydown', onKey); Object.values(timers).forEach(clearTimeout) }
}
