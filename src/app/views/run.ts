// The device test, driven from the device and followed here. The firmware owns
// the flow (feet, filaments, spots, "felt it?"); this page shows it live,
// plays a beep when the force is reached, lets the clinician answer and change
// the options, and saves the result to the patient record.
// Events: docs/DEVICE_PROTOCOL.md (`@start`, `@step`, `@reached`, `@result`, ...).

import { t } from '../i18n'
import { SITES, alertsFor } from '../rules'
import { db, clinician, patient, save, testsOf, uid, type Foot, type Force, type SiteKey, type SiteResult, type TestRecord } from '../store'
import { device, runKey, FIL_GF, type Run } from '../device'
import { go, myPatients } from '../nav'
import { esc, footSvg, ico, toast, tx } from '../ui'
import type { Grade } from '../rules'

const FEET: Foot[] = ['right', 'left']
const COLORS = ['green', 'blue', 'red'] as const
const MUTE_KEY = 'ss.mute'

let chosenPid = ''
let wound: boolean | null = null
let muted = (() => { try { return localStorage.getItem(MUTE_KEY) === '1' } catch { return false } })()

// ── Sound ────────────────────────────────────────────────────────
let ctx: AudioContext | null = null
function tone(freq: number, at: number, dur: number, gain = 0.18): void {
  if (!ctx) return
  const o = ctx.createOscillator()
  const g = ctx.createGain()
  o.type = 'sine'
  o.frequency.value = freq
  g.gain.setValueAtTime(0, ctx.currentTime + at)
  g.gain.linearRampToValueAtTime(gain, ctx.currentTime + at + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + dur)
  o.connect(g).connect(ctx.destination)
  o.start(ctx.currentTime + at)
  o.stop(ctx.currentTime + at + dur + 0.05)
}
/** Browsers only start audio after a click or key press, so the first click anywhere unlocks it. */
export function unlockSound(): void {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!ctx && AC) ctx = new AC()
    void ctx?.resume()
  } catch { /* no audio */ }
}
function beep(kind: 'reached' | 'tick' | 'done' | 'switch'): void {
  if (!muted) {
    unlockSound()
    if (kind === 'reached') { tone(988, 0, 0.14); tone(988, 0.2, 0.14); tone(1319, 0.4, 0.22) }
    else if (kind === 'tick') tone(660, 0, 0.1, 0.1)
    else if (kind === 'switch') tone(523, 0, 0.12, 0.12)
    else { tone(523, 0, 0.16); tone(659, 0.16, 0.16); tone(784, 0.32, 0.16); tone(1047, 0.48, 0.3) }
  }
  if (kind === 'reached') navigator.vibrate?.([80, 60, 80])
}
if (typeof window !== 'undefined') window.addEventListener('pointerdown', unlockSound, { once: true })

// ── Helpers ──────────────────────────────────────────────────────
const bit = (mask: number, i: number) => (mask >> i) & 1 ? true : false
const filName = (f: number) => t(`run.fil${FIL_GF[f]}`)
const filColor = (f: number) => t(`run.${COLORS[f]}`)
const footName = (l: number) => t(`feet.${FEET[l]}`)

function spotGrades(run: Run | null, f: number, l: number): Partial<Record<SiteKey, Grade>> {
  const g: Partial<Record<SiteKey, Grade>> = {}
  if (!run) return g
  SITES.forEach((k, i) => {
    const r = run.results[runKey(f, l, i + 1)]
    if (r) g[k] = r.v === 1 ? 'normal' : r.v === 0 ? 'absent' : 'untested'
  })
  return g
}

function mark(v: number | undefined, now: boolean): string {
  if (now) return `<span class="mk mk--now" aria-label="${tx('run.legendNow')}">•</span>`
  if (v === undefined) return '<span class="mk mk--na">·</span>'
  if (v === 1) return `<span class="mk mk--y" aria-label="${tx('run.legend')}">✓</span>`
  if (v === 0) return `<span class="mk mk--n" aria-label="${tx('run.legendNo')}">✕</span>`
  return `<span class="mk mk--na" aria-label="${tx('run.legendSkip')}">–</span>`
}

function counts(run: Run) {
  let felt = 0, not = 0, skip = 0
  for (const r of Object.values(run.results)) { if (r.v === 1) felt++; else if (r.v === 0) not++; else skip++ }
  return { felt, not, skip }
}

// ── The view ─────────────────────────────────────────────────────
export function runView(el: HTMLElement, [pid]: string[]): () => void {
  const s = db.session!
  if (s.role === 'home') chosenPid = s.patientId
  else if (pid) chosenPid = pid
  const home = s.role === 'home'
  let sig = ''
  let flashTimer = 0

  const signature = (): string => {
    const r = device.run
    return JSON.stringify([device.isFw, device.connecting, device.error, device.cfg, device.devState, device.uncalibrated, chosenPid, wound, muted,
      r && [r.phase, r.step, r.fNow, r.switchTo, r.total, Object.keys(r.results).length, r.mode]])
  }

  function patientBlock(): string {
    if (home) return ''
    const opts = myPatients().map((p) => `<option value="${p.id}"${p.id === chosenPid ? ' selected' : ''}>${esc(p.name)}</option>`).join('')
    return `<label class="field"><span>${tx('run.patient')}</span><select data-pid><option value="">${tx('run.pickPatient')}</option>${opts}</select></label>`
  }

  function filChips(editable: boolean, dense = false): string {
    return `<div class="filchips${dense ? ' filchips--dense' : ''}">${[0, 1, 2].map((f) => {
      const on = bit(device.cfg.fil, f)
      return `<button type="button" class="filchip fil--${f}" data-fil="${f}" aria-pressed="${on}"${editable ? '' : ' disabled'}><i></i><b>${filName(f)}</b><small>${filColor(f)}</small></button>`
    }).join('')}</div>`
  }

  function legsSeg(editable: boolean): string {
    const v = device.cfg.legs
    const opt = (val: number, key: string) => `<button type="button" data-legs="${val}" aria-pressed="${v === val}"${editable ? '' : ' disabled'}>${tx(key)}</button>`
    return `<div class="seg">${opt(3, 'run.both')}${opt(1, 'run.rightOnly')}${opt(2, 'run.leftOnly')}</div>`
  }

  // ── Connect ──
  function connectHtml(): string {
    return `
      <section class="panel run__connect">
        <div class="run__connect-art">${ico.device}</div>
        <div>
          <h2>${tx('run.connectTitle')}</h2>
          <p>${tx('run.connectHelp')}</p>
          ${device.error ? `<div class="banner banner--bad">${tx('test.bleFail')}</div>` : ''}
          <div class="head__actions" style="margin-top:14px">
            ${device.bleSupported ? `<button class="btn btn--solid" data-ble>${device.connecting ? tx('test.connecting') : tx('cal.btnBle')}</button>` : ''}
            ${device.usbSupported ? `<button class="btn" data-usb>${tx('cal.btnUsb')}</button>` : ''}
          </div>
        </div>
      </section>`
  }

  // ── Stage: feet + matrix ──
  function stageHtml(): string {
    const run = device.run
    const legs = run ? run.legs : device.cfg.legs
    const fil = run ? run.fil : device.cfg.fil
    const cur = run && run.phase !== 'done' && run.phase !== 'stopped' ? run.step : null
    const showF = run ? run.fNow : [0, 1, 2].find((f) => bit(fil, f)) ?? 0
    const feet = FEET.map((foot, l) => {
      const used = bit(legs, l)
      const active = !!cur && cur.l === l
      const now = active ? SITES[cur!.s - 1] : null
      return `<div class="runfoot${used ? '' : ' is-off'}${active ? ' is-active' : ''}">
        ${footSvg(foot, { grades: used ? spotGrades(run, showF, l) : {}, now, label: false })}
        <span class="label">${tx(`feet.${foot}`)}</span></div>`
    }).join('')

    const rows = [0, 1, 2].filter((f) => bit(fil, f)).map((f) => {
      const cells = FEET.map((_, l) => {
        if (!bit(legs, l)) return `<td colspan="4" class="muted">·</td>`
        return [1, 2, 3, 4].map((sp) => {
          const r = run?.results[runKey(f, l, sp)]
          const now = !!cur && cur.f === f && cur.l === l && cur.s === sp && run?.phase !== 'done'
          return `<td>${mark(r?.v, now)}</td>`
        }).join('')
      }).join('')
      return `<tr class="fil--${f}"><th scope="row"><i class="fdot"></i>${filName(f)}</th>${cells}</tr>`
    }).join('')
    const head2 = FEET.map((_, l) => bit(legs, l) ? `<th colspan="4">${tx(l ? 'run.left' : 'run.right')}</th>` : `<th colspan="4" class="muted">${tx(l ? 'run.left' : 'run.right')}</th>`).join('')
    const head3 = FEET.map((_, l) => bit(legs, l) ? [1, 2, 3, 4].map((n) => `<th class="muted">${n}</th>`).join('') : '<th colspan="4"></th>').join('')

    return `
      <section class="run__stage">
        <div class="run__feet">${feet}</div>
        <div class="run__legend"><span><i class="lg lg--y"></i>${tx('run.legend')}</span><span><i class="lg lg--n"></i>${tx('run.legendNo')}</span><span><i class="lg lg--now"></i>${tx('run.legendNow')}</span></div>
        <div class="run__matrix"><h3 class="label">${tx('run.matrix')}</h3>
          <table class="mx"><thead><tr><th></th>${head2}</tr><tr><th></th>${head3}</tr></thead><tbody>${rows}</tbody></table>
        </div>
      </section>`
  }

  // ── Side card ──
  /** The things a test needs, with a way to fix each one. */
  function checklist(): string {
    const row = (ok: boolean, label: string, fix = '') => `<li class="req ${ok ? 'req--ok' : 'req--no'}"><span aria-hidden="true">${ok ? '✓' : '!'}</span><span>${label}</span>${ok ? '' : fix}</li>`
    const patientFix = home ? '' : `<button type="button" class="link" data-needpatient>${tx('run.reqPatientFix')}</button><a class="link" href="#/patients">${tx('run.reqPatientAll')}</a>`
    return `<ul class="reqs" aria-label="${tx('run.reqTitle')}">
      ${row(!!chosenPid, tx('run.reqPatient'), patientFix)}
      ${row(!device.uncalibrated, tx('run.reqCal'), `<a class="link" href="#/calibrate">${tx('run.notCalGo')}</a>`)}
      ${row(device.devState === 'home', tx('run.reqHome', { screen: device.devState }))}
    </ul>`
  }

  /** Start was pressed but something is missing: say what, and take the person to it. */
  device.startNoAnswer = () => toast(t('run.noAnswer'))
  function explainMissing(): void {
    if (!chosenPid) {
      toast(t('run.reqPatientToast'))
      const sel = el.querySelector<HTMLSelectElement>('[data-pid]')
      if (sel) { sel.scrollIntoView({ block: 'center', behavior: 'smooth' }); sel.focus(); sel.classList.add('pulse'); setTimeout(() => sel.classList.remove('pulse'), 2000) }
      else go('/patients')
    } else if (device.uncalibrated) { toast(t('run.notCal')); go('/calibrate') }
    else toast(t('run.busy', { screen: device.devState }))
  }

  function setupHtml(): string {
    const spots = (device.cfg.fil ? [0, 1, 2].filter((f) => bit(device.cfg.fil, f)).length : 0) * (device.cfg.legs === 3 ? 2 : 1) * 4
    const can = !device.uncalibrated && device.devState === 'home' && !!chosenPid
    return `
      <section class="panel run__card">
        <div class="panel__head"><h2>${tx('run.options')}</h2><span class="tag tag--ok">${tx('run.spots', { n: spots })}</span></div>
        ${patientBlock()}
        <div class="field"><span>${tx('run.feet')}</span>${legsSeg(true)}</div>
        <div class="field"><span>${tx('run.filaments')}</span>${filChips(true)}</div>
        <p class="muted small">${tx('run.synced')}</p>
        <p class="muted small">${esc(db.device.name)}${device.fwVersion ? ' · fw ' + esc(device.fwVersion) : ''}${device.btOn ? '' : ' · Bluetooth off'}</p>
        <div class="field"><span>${tx('run.bt')}</span><div class="seg"><button type="button" data-btdisc>${tx('run.btDisc')}</button><button type="button" data-btoff>${tx('run.btOff')}</button></div></div>
        ${checklist()}
        <button class="btn btn--solid btn--big btn--block" data-start${can ? '' : ' data-off'}>${ico.play}${tx('run.start')}</button>
        
        <p class="muted small">${tx('run.startHint')}</p>
      </section>`
  }

  function nowHtml(run: Run): string {
    const cur = run.step
    const done = Object.keys(run.results).length
    const prog = `${cur ? Math.min(cur.n, run.total) : done} / ${run.total}`
    const pct = run.total ? Math.round(((cur ? cur.n - 1 : Object.keys(run.results).length) / run.total) * 100) : 0
    let f = run.fNow
    const lIdx = cur ? cur.l : run.switchTo?.leg ?? (bit(run.legs, 0) ? 0 : 1)
    let body = ''
    if (run.phase === 'switchFil' || run.phase === 'switchLeg') {
      const isFil = run.phase === 'switchFil'
      const foot = footName(isFil ? (bit(run.legs, 0) ? 0 : 1) : lIdx)
      body = `
        <h2 class="where"><small>${isFil ? tx('run.filaments') : tx('run.feet')}</small>${isFil ? tx('run.switchFil', { color: esc(filColor(f)), g: esc(filName(f)) }) : tx('run.switchLeg', { foot: esc(foot) })}</h2>
        <p class="say">${isFil ? tx('run.switchFilText', { color: esc(filColor(f)), g: esc(filName(f)), foot: esc(foot) }) : tx('run.switchLegText', { foot: esc(foot) })}</p>
        <button class="btn btn--solid btn--big btn--block" data-next>${tx('run.cont')}</button>`
    } else if (cur) {
      const site = t(`sitesShort.${SITES[cur.s - 1]}`)
      const target = FIL_GF[cur.f]
      if (run.phase === 'press' || run.phase === 'reached') {
        const md = run.mode[cur.f]
        const click = !!md && !md.auto
        const words = { color: esc(filColor(cur.f)), g: esc(filName(cur.f)), site: esc(site), foot: esc(footName(cur.l)), floor: md ? md.floor.toFixed(0) : '' }
        body = `
          <h2 class="where"><small>${tx('run.step', { s: cur.s })}${click ? ` · ${tx('run.clickMode')}` : ''}</small>${run.phase === 'reached' ? tx('run.reached') : click ? tx('run.bentTitle') : tx('run.pressTitle')}</h2>
          <p class="say">${click ? tx('run.bentText', words) : tx('run.pressText', words)}</p>
          <div class="gauge" data-target="${target}">
            <div class="gauge__read"><b data-gf>0.0</b><span>gf</span><em data-hint>${tx('run.toTarget', { g: target })}</em></div>
            <div class="gauge__bar"><i data-bar></i><u style="inset-inline-start:${Math.sqrt(target / 75) * 100}%"></u></div>
          </div>
          ${run.phase === 'press' ? `<button class="btn ${click ? 'btn--solid btn--big ' : ''}btn--block" data-bent>${tx('run.bent')}<kbd>B</kbd></button>` : ''}
          <button class="btn btn--block" data-next>${tx('run.skip')}</button>`
      } else if (run.phase === 'zero') {
        body = `
          <h2 class="where"><small>${tx('run.step', { s: cur.s })} · ${esc(site)}</small>${tx('run.zeroTitle')}</h2>
          <p class="say">${tx('run.zeroText')}</p>`
      } else if (run.phase === 'ask') {
        body = `
          <h2 class="where"><small>${tx('run.step', { s: cur.s })} · ${esc(site)}</small>${tx('run.askTitle')}</h2>
          <div class="ask ask--run"><button class="btn btn--solid btn--big" data-ans="1">${tx('run.yes')}<kbd>Y</kbd></button><button class="btn btn--coral btn--big" data-ans="0">${tx('run.no')}<kbd>N</kbd></button></div>`
      }
    }
    return `
      <section class="panel run__card run__now fil--${f}">
        <div class="runchip"><i></i><b>${filName(f)}</b><span>${filColor(f)}</span><em>${esc(footName(lIdx))}</em></div>
        <div class="runprog"><div><i style="width:${pct}%"></i></div><span class="num">${prog}</span></div>
        ${body}
        <div class="minor"><button data-stop>${tx('run.stop')}</button></div>
      </section>`
  }

  function doneHtml(run: Run): string {
    const c = counts(run)
    const stopped = run.phase === 'stopped'
    const p = patient(chosenPid)
    return `
      <section class="panel run__card run__done">
        <h2 class="where"><small>${stopped ? tx('run.stopped') : tx('run.doneTitle')}</small>${esc(p?.name ?? '')}</h2>
        <div class="sum3"><div class="sum3__y"><b class="num">${c.felt}</b><span>${tx('run.legend')}</span></div><div class="sum3__n"><b class="num">${c.not}</b><span>${tx('run.legendNo')}</span></div><div><b class="num">${c.skip}</b><span>${tx('run.legendSkip')}</span></div></div>
        ${stopped ? `<p class="say">${tx('run.stoppedText')}</p>` : ''}
        ${home ? '' : patientBlock()}
        <div class="field"><span>${tx('run.woundQ')}</span>
          <div class="seg"><button type="button" data-wound="1" aria-pressed="${wound === true}">${tx('run.woundYes')}</button><button type="button" data-wound="0" aria-pressed="${wound === false}">${tx('run.woundNo')}</button></div></div>
        <button class="btn btn--solid btn--big btn--block" data-save${p && wound !== null && c.felt + c.not > 0 ? '' : ' disabled'}>${tx('run.save')}</button>
        <div class="minor"><button data-discard>${tx('run.discard')}</button></div>
      </section>`
  }

  function sideHtml(): string {
    const run = device.run
    if (!run) return setupHtml()
    if (!chosenPid && !home) return `<div class="banner banner--bad">${tx('run.reqPatientRun')}</div>${patientBlock()}` + (run.phase === 'done' || run.phase === 'stopped' ? doneHtml(run) : nowHtml(run))
    if (run.phase === 'done' || run.phase === 'stopped') return doneHtml(run)
    return nowHtml(run)
  }

  function render(): void {
    sig = signature()
    const live = !!device.run && device.run.phase !== 'done' && device.run.phase !== 'stopped'
    el.innerHTML = `
      <div class="head">
        <div><span class="label">${tx('run.label')}</span><h1 class="display">${tx('run.heading')}</h1><p class="head__sub">${tx('run.sub')}</p></div>
        <div class="head__actions">
          <button class="btn btn--sm" data-mute aria-pressed="${!muted}">${muted ? tx('run.soundOff') : tx('run.sound')}</button>
        </div>
      </div>
      ${device.isFw ? `<div class="run${live ? ' is-live' : ''}" data-cur="${device.run?.fNow ?? 0}">${stageHtml()}<aside class="run__side">${sideHtml()}</aside></div>` : connectHtml()}`
    bind()
    paintGauge()
  }

  function paintGauge(): void {
    const g = el.querySelector<HTMLElement>('.gauge')
    if (!g) return
    const target = Number(g.dataset.target)
    const gf = device.force
    const gfEl = g.querySelector<HTMLElement>('[data-gf]')
    const bar = g.querySelector<HTMLElement>('[data-bar]')
    if (gfEl) gfEl.textContent = gf < 10 ? gf.toFixed(1) : gf.toFixed(0)
    if (bar) bar.style.width = `${Math.min(100, Math.sqrt(Math.min(gf, 75) / 75) * 100)}%`
    g.classList.toggle('is-in', gf >= target * 0.95)
    const hint = g.querySelector<HTMLElement>('[data-hint]')
    const r = device.run
    if (hint && r?.phase === 'press') hint.textContent = gf > target * 1.4 ? '' : t('run.toTarget', { g: target })
  }

  function setPid(v: string): void { chosenPid = v; sig = ''; onChange() }

  function bind(): void {
    el.querySelector('[data-ble]')?.addEventListener('click', () => { void device.connectBle() })
    el.querySelector('[data-usb]')?.addEventListener('click', () => { void device.connectUsb() })
    el.querySelectorAll<HTMLSelectElement>('[data-pid]').forEach((sel) => sel.addEventListener('change', () => setPid(sel.value)))
    el.querySelector('[data-mute]')?.addEventListener('click', () => {
      muted = !muted
      try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0') } catch { /* ignore */ }
      if (!muted) beep('tick')
      render()
    })
    el.querySelectorAll<HTMLElement>('[data-legs]').forEach((b) => b.addEventListener('click', () => device.setConfig(Number(b.dataset.legs), device.cfg.fil)))
    el.querySelectorAll<HTMLElement>('[data-fil]').forEach((b) => b.addEventListener('click', () => {
      const f = Number(b.dataset.fil)
      const next = device.cfg.fil ^ (1 << f)
      if (next === 0) { toast(t('run.filaments') + ': 1'); return }
      device.setConfig(device.cfg.legs, next)
    }))
    el.querySelector('[data-btdisc]')?.addEventListener('click', () => device.disconnectFromDevice())
    el.querySelector('[data-btoff]')?.addEventListener('click', () => { if (confirm(tx('run.btOffAsk'))) device.bluetoothOff() })
    el.querySelector('[data-needpatient]')?.addEventListener('click', explainMissing)
    el.querySelector('[data-start]')?.addEventListener('click', () => {
      if (!chosenPid || device.uncalibrated || device.devState !== 'home') { explainMissing(); return }
      unlockSound(); wound = null; device.startTest()
    })
    el.querySelector('[data-next]')?.addEventListener('click', () => device.next())
    el.querySelector('[data-bent]')?.addEventListener('click', () => device.bent())
    el.querySelectorAll<HTMLElement>('[data-ans]').forEach((b) => b.addEventListener('click', () => device.answer(b.dataset.ans === '1')))
    el.querySelector('[data-stop]')?.addEventListener('click', () => { if (confirm(t('run.stopSure'))) device.stopTest() })
    el.querySelectorAll<HTMLElement>('[data-wound]').forEach((b) => b.addEventListener('click', () => { wound = b.dataset.wound === '1'; render() }))
    el.querySelector('[data-discard]')?.addEventListener('click', () => { wound = null; device.clearRun() })
    el.querySelector('[data-save]')?.addEventListener('click', saveRun)
  }

  function saveRun(): void {
    const run = device.run
    const p = patient(chosenPid)
    if (!run || !p || wound === null) return
    const sites: TestRecord['sites'] = { right: {}, left: {} }
    for (const [key, r] of Object.entries(run.results)) {
      if (r.v === 2) continue
      const [f, l, sp] = key.split('-').map(Number)
      const foot = FEET[l]
      const site = SITES[sp - 1]
      const force = FIL_GF[f] as Force
      const sr: SiteResult = (sites[foot][site] ??= { f: {} })
      sr.f[force] = r.v === 1
      ;(sr.peak ??= {})[force] = r.gf
    }
    const prev = testsOf(p.id)[0]
    const me = s.role === 'clinician' ? clinician(s.clinicianId) : undefined
    const full = bit(run.fil, 0) && bit(run.fil, 1) && bit(run.fil, 2)
    const rec: TestRecord = {
      id: uid('t_'), patientId: p.id, at: new Date().toISOString(), operator: home ? 'home' : 'clinician',
      operatorName: me?.name ?? t('patient.byHome'), mode: full ? 'full' : 'quick', device: device.link, sites, wound, note: '',
    }
    db.tests.push(rec)
    for (const k of alertsFor(p, rec, prev)) db.alerts.push({ id: uid('a_'), patientId: p.id, testId: rec.id, at: rec.at, kind: k, read: false })
    db.device.sdRecords++
    save()
    wound = null
    device.clearRun()
    toast(t('run.saved'))
    go(`/r/${rec.id}`)
  }

  function onChange(): void {
    if (signature() !== sig) render()
    else paintGauge()
  }

  const offDev = device.on(onChange)
  const offEv = device.onEvent((name) => {
    const stage = el.querySelector<HTMLElement>('.run__stage')
    if (name === 'reached') {
      beep('reached')
      if (stage) { stage.classList.remove('is-flash'); void stage.offsetWidth; stage.classList.add('is-flash'); clearTimeout(flashTimer); flashTimer = window.setTimeout(() => stage.classList.remove('is-flash'), 1100) }
    } else if (name === 'result') beep('tick')
    else if (name === 'switch') beep('switch')
    else if (name === 'done') beep('done')
  })
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey) return
    const run = device.run
    if (!run) return
    if (run.phase === 'ask') {
      if (e.key === 'y' || e.key === 'Y') { e.preventDefault(); device.answer(true) }
      else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); device.answer(false) }
    } else if (run.phase === 'press' && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault(); device.bent()
    } else if ((run.phase === 'switchFil' || run.phase === 'switchLeg') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault(); device.next()
    }
  }
  window.addEventListener('keydown', onKey)

  render()
  return () => { offDev(); offEv(); window.removeEventListener('keydown', onKey); clearTimeout(flashTimer) }
}
