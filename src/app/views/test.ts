import { fmtDate, fmtNum, t, tl } from '../i18n'
import { BAND, FEET, SITES, alertsFor, grade, nextForce, riskOf, summarize } from '../rules'
import { db, clinician, patient, save, testsOf, test as getTest, uid, type Foot, type Force, type SiteKey, type SiteResult, type TestRecord } from '../store'
import { device } from '../device'
import { go } from '../nav'
import { esc, footSvg, ico, tx } from '../ui'
import { adviceList, riskCard, vibMiss } from './clinic'

type Stage = 'setup' | 'prep' | 'press' | 'swap' | 'vib' | 'wound'
type Phase = 'ready' | 'ask'
type Sites = Record<Foot, Partial<Record<SiteKey, SiteResult>>>

interface Snap { stage: Stage; sites: Sites; vibIdx: number }

/** Set when a test has just been saved, so the result screen can say who was told. */
let justSaved: { id: string; alerted: boolean } | null = null

export function testView(el: HTMLElement, [pid]: string[]): () => void {
  const s = db.session!
  if (s.role === 'home' && s.patientId !== pid) { go('/home'); return () => {} }
  const p = patient(pid)
  if (!p) { go('/'); return () => {} }
  const home = s.role === 'home'
  // A connected device runs the whole test itself: follow it on the run page.
  if (device.isFw) { go(`/run/${pid}`); return () => {} }

  let stage: Stage = 'setup'
  let mode: 'quick' | 'full' = 'quick'
  // The vibration head is planned; until it exists the test is pressure only.
  let withVib = false
  let phase: Phase = 'ready'
  let sites: Sites = { right: {}, left: {} }
  let vibIdx = 0
  let wound: boolean | null = null
  let inBandSince = 0
  let hold = 0
  let peak = 0
  const undo: Snap[] = []

  // ── Where are we ──
  function pressPos(): { foot: Foot; site: SiteKey; force: Force } | null {
    for (const foot of FEET) for (const site of SITES) {
      const r = sites[foot][site] ?? { f: {} }
      const f = nextForce(mode, r.f)
      if (f) return { foot, site, force: f }
    }
    return null
  }
  const vibPos = () => ({ foot: FEET[Math.floor(vibIdx / 4)], site: SITES[vibIdx % 4] })
  const totalSteps = () => (mode === 'quick' ? 16 : 24) + (withVib ? 8 : 0)
  function doneSteps(): number {
    let n = 0
    for (const foot of FEET) for (const site of SITES) n += Object.keys(sites[foot][site]?.f ?? {}).length
    return n + vibIdx
  }

  function snapshot(): void { undo.push({ stage, sites: structuredClone(sites), vibIdx }) }
  function back(): void {
    const sn = undo.pop()
    if (!sn) return
    stage = sn.stage; sites = sn.sites; vibIdx = sn.vibIdx
    phase = 'ready'; hold = 0; inBandSince = 0; peak = 0
    device.release()
    render()
  }

  // ── Recording ──
  function answer(felt: boolean): void {
    snapshot()
    if (stage === 'press') {
      const pos = pressPos()!
      const r = (sites[pos.foot][pos.site] ??= { f: {}, peak: {} })
      r.f[pos.force] = felt
      ;(r.peak ??= {})[pos.force] = Math.round(peak * 10) / 10
      device.release()
      if (!pressPos()) stage = withVib ? 'swap' : 'wound'
      else device.setTarget(pressPos()!.force)
    } else if (stage === 'vib') {
      const v = vibPos()
      ;(sites[v.foot][v.site] ??= { f: {} }).vib = felt
      vibIdx++
      if (vibIdx >= 8) stage = 'wound'
    }
    phase = 'ready'; hold = 0; inBandSince = 0; peak = 0
    render()
  }

  function finish(): void {
    const prev = testsOf(p!.id)[0]
    const me = s.role === 'clinician' ? clinician(s.clinicianId) : undefined
    const rec: TestRecord = {
      id: uid('t_'), patientId: p!.id, at: new Date().toISOString(), operator: home ? 'home' : 'clinician',
      operatorName: me?.name ?? t('patient.byHome'), mode, device: device.link, sites, wound, note: '',
    }
    db.tests.push(rec)
    const kinds = alertsFor(p!, rec, prev)
    for (const k of kinds) db.alerts.push({ id: uid('a_'), patientId: p!.id, testId: rec.id, at: rec.at, kind: k, read: false })
    db.device.sdRecords++
    save()
    justSaved = { id: rec.id, alerted: kinds.length > 0 && !!p!.clinicianId }
    go(`/r/${rec.id}`)
  }

  // ── Live force → meter, without re-rendering the panel ──
  const off = device.on(() => {
    if (stage !== 'press') return
    const pos = pressPos()
    if (!pos) return
    const f = device.force
    const band = BAND[pos.force]
    if (phase === 'ready') {
      peak = Math.max(peak, f)
      const now = performance.now()
      if (Math.abs(f - pos.force) <= band.tol) {
        if (!inBandSince) inBandSince = now
        hold = (now - inBandSince) / band.holdMs
        if (hold >= 1) { phase = 'ask'; hold = 1; device.release(); render(); return }
      } else { inBandSince = 0; hold = 0 }
    }
    paintMeter(pos.force)
  })

  function paintMeter(target: Force): void {
    const max = target * 1.6
    const f = device.force
    const read = el.querySelector<HTMLElement>('[data-read]')
    if (!read) return
    read.textContent = fmtNum(f, target === 1 ? 2 : 1)
    const fill = el.querySelector<HTMLElement>('[data-fill]')!
    fill.style.width = `${Math.min(100, (f / max) * 100)}%`
    fill.classList.toggle('is-in', Math.abs(f - target) <= BAND[target].tol)
    el.querySelector<HTMLElement>('[data-hold]')!.style.width = `${Math.min(1, hold) * 100}%`
    const btn = el.querySelector<HTMLElement>('[data-press]')
    if (btn && hold > 0) btn.querySelector('span')!.textContent = t('test.holding')
  }

  // ── Rendering ──
  const root = document.createElement('div')
  el.append(root)

  function header(): string {
    return `<a class="back" href="#${home ? '/home' : `/p/${p!.id}`}"><span class="flip">${ico.arrow}</span>${esc(home ? t('nav.home') : p!.name)}</a>`
  }

  function render(): void {
    if (stage === 'setup') return renderSetup()
    if (stage === 'prep') return renderPrep()
    const done = doneSteps()
    const total = totalSteps()
    const pos = stage === 'press' ? pressPos() : stage === 'vib' ? { ...vibPos(), force: null } : null
    const foot = pos?.foot ?? 'right'
    const sum = summarize({ sites } as TestRecord)
    const map = stage === 'swap' || stage === 'wound'
      ? `<div class="feet" style="--foot-h:min(44vh,420px)">${footSvg('right', { grades: sum.grades.right, vibMiss: vibMiss({ sites }, 'right') })}${footSvg('left', { grades: sum.grades.left, vibMiss: vibMiss({ sites }, 'left') })}</div>`
      : `<div class="feet">${footSvg(foot, { grades: sum.grades[foot], vibMiss: vibMiss({ sites }, foot), now: pos?.site })}</div>`
    root.innerHTML = `${header()}
      <div class="runner${home ? ' runner--home' : ''}">
        <div class="runner__map"><span class="label">${stage === 'vib' ? tx('test.vibrationHead') : stage === 'press' ? tx('test.pressureHead') : ''}</span>${map}</div>
        <div class="runner__panel">
          <div class="runner__top"><span class="label">${tx('test.step', { n: fmtNum(Math.min(done + 1, total)), total: fmtNum(total) })}</span><span class="proto">${tx('app.proto')}</span></div>
          <div class="steps" aria-hidden="true">${Array.from({ length: total }, (_, i) => `<i class="${i < done ? 'is-done' : i === done ? 'is-now' : ''}"></i>`).join('')}</div>
          ${panelBody()}
          <div class="minor">${undo.length ? `<button data-back>${tx('test.back')}</button>` : ''}<button data-stop>${tx('test.stop')}</button></div>
        </div>
      </div>`
    bind()
    if (stage === 'press' && pos?.force) paintMeter(pos.force)
    if (phase === 'ask') root.querySelector('.ask')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  function panelBody(): string {
    if (stage === 'press') {
      const pos = pressPos()!
      const r = sites[pos.foot][pos.site]?.f ?? {}
      const chips = ([10, 1, 75] as Force[]).filter((f) => mode === 'full' || f === 10 || r[f] !== undefined || f === pos.force)
        .map((f) => `<span class="${f === pos.force ? 'is-now' : r[f] === true ? 'is-y' : r[f] === false ? 'is-n' : ''}">${fmtNum(f)} gf</span>`).join('')
      const helper = home ? `<div class="helper">${ico.people}<p>${tx('test.pressHowHome')}</p></div>` : `<p class="say">${tx('test.pressHow')}</p>`
      const band = BAND[pos.force]
      const max = pos.force * 1.6
      const lo = ((pos.force - band.tol) / max) * 100
      const w = ((band.tol * 2) / max) * 100
      const meter = `<div class="meter">
          <div class="meter__read"><b class="num" data-read dir="ltr">0.0</b><span>gf · ${tx('test.target', { f: fmtNum(pos.force) })}</span></div>
          <div class="meter__bar"><div class="meter__band" style="inset-inline-start:${lo}%;width:${w}%"></div><div class="meter__fill" data-fill></div></div>
          <div class="meter__hold"><i data-hold></i></div>
        </div>`
      const act = phase === 'ask'
        ? `<p class="say say--q">${tx(home ? 'test.askHome' : 'test.ask')}</p><div class="ask"><button class="btn btn--solid btn--big" data-felt>${tx('test.felt')}</button><button class="btn btn--big" data-miss>${tx('test.notFelt')}</button></div>`
        : device.link === 'sim'
          ? `<button class="btn btn--big hold-btn" data-press><span>${tx('test.holdSim')}</span></button><p class="muted" style="font-size:14px;margin:0">${tx('test.holdSimHint')}</p>`
          : ''
      return `<div class="where"><small>${tx(`feet.${pos.foot}`)} · ${esc(SITE_NUM(pos.site))}</small>${tx(`sites.${pos.site}`)}</div>
        <div class="forcechips">${chips}</div>${phase === 'ask' ? '' : helper}${meter}${act}`
    }
    if (stage === 'swap') {
      return `<div class="headswap">${ico.swap}<div class="where">${tx('test.swapTitle')}</div><p class="say">${tx('test.swapText')}</p>
        <button class="btn btn--solid btn--big" data-swapped>${tx('test.swapDone')}</button></div>`
    }
    if (stage === 'vib') {
      const v = vibPos()
      const ask = `<p class="say say--q">${tx(home ? 'test.askHome' : 'test.ask')}</p><div class="ask"><button class="btn btn--solid btn--big" data-felt>${tx('test.felt')}</button><button class="btn btn--big" data-miss>${tx('test.notFelt')}</button></div>`
      return `<div class="where"><small>${tx(`feet.${v.foot}`)} · ${tx('test.vib')}</small>${tx(`sites.${v.site}`)}</div>
        ${home ? `<div class="helper">${ico.people}<p>${tx('test.vibHowHome')}</p></div>` : `<p class="say">${tx('test.vibHow')}</p>`}
        <button class="btn btn--big${device.vibrating ? ' hold-btn is-down' : ''}" data-vib>${ico.wave}<span>${tx(device.vibrating ? 'test.vibOn' : 'test.vibStart')}</span></button>
        ${phase === 'ask' ? ask : ''}`
    }
    // wound
    return `<div class="where">${tx('test.woundQ')}</div><p class="say">${tx('test.woundHelp')}</p>
      <div class="ask"><button class="btn btn--big${wound === true ? ' btn--coral' : ''}" data-wound="yes">${tx('common.yes')}</button><button class="btn btn--big${wound === false ? ' btn--solid' : ''}" data-wound="no">${tx('common.no')}</button></div>
      <button class="btn btn--solid btn--big" data-finish${wound === null ? ' disabled' : ''}>${tx('test.finish')}</button>`
  }

  function renderSetup(): void {
    const ble = device.link !== 'sim'
    root.innerHTML = `${header()}
      <div class="head"><div><span class="label">${tx('test.for', { name: p!.name })}</span><h1 class="display">${tx('test.newTitle')}</h1></div></div>
      <form class="setup">
        <fieldset style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:10px">${tx('test.modeLabel')}</legend>
          <div class="opts">
            <label class="opt"><input type="radio" name="mode" value="quick"${mode === 'quick' ? ' checked' : ''}><span><b>${tx('test.quick')}</b><small>${tx('test.quickDesc')}</small></span></label>
            <label class="opt"><input type="radio" name="mode" value="full"${mode === 'full' ? ' checked' : ''}><span><b>${tx('test.full')}</b><small>${tx('test.fullDesc')}</small></span></label>
          </div></fieldset>
        <fieldset style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:10px">${tx('test.deviceLabel')}</legend>
          <div class="opts">
            <div class="opt"><span style="border-color:var(--teal);background:var(--teal-wash)"><b>${ble ? esc(db.device.name) : tx('test.sim')}</b><small>${ble ? (device.link === 'usb' ? tx('test.usbDesc') : tx('device.connected')) : tx('test.simDesc')}</small></span></div>
            ${device.usbSupported && !ble ? `<button type="button" class="btn" data-usb style="height:100%">${device.connecting ? tx('test.connecting') : tx('device.connectUsb')}</button>` : ''}
          </div>
          ${device.isFw && device.uncalibrated ? `<p class="banner banner--bad" style="margin-top:10px">${tx('test.uncal')}</p>` : ''}
          ${device.error === 'failed' ? `<p class="muted" style="margin-top:8px">${tx('test.bleFail')}</p>` : ''}
        </fieldset>
        <fieldset style="border:0;padding:0;margin:0"><legend class="label" style="margin-bottom:10px">${tx('test.vibLabel')}</legend>
          <label class="check" style="border:0"><input type="checkbox" name="vib"${withVib ? ' checked' : ''}><span>${tx('test.vibInclude')}<small>${tx('test.vibIncludeHelp')}</small></span></label>
        </fieldset>
        <div><button class="btn btn--solid btn--big" type="submit">${tx('start.go')}</button></div>
      </form>`
    root.querySelector('form')!.addEventListener('change', (e) => { const i = e.target as HTMLInputElement; if (i.name === 'mode') mode = i.value as typeof mode; if (i.name === 'vib') withVib = i.checked })
    root.querySelector('form')!.addEventListener('submit', (e) => { e.preventDefault(); stage = 'prep'; render() })
    root.querySelector('[data-usb]')?.addEventListener('click', async () => { await device.connectUsb(); render() })
  }

  function renderPrep(): void {
    const items = tl(home ? 'test.prepHome' : 'test.prep')
    root.innerHTML = `${header()}
      <div class="${home ? 'home' : 'setup'}" style="${home ? 'max-width:760px;margin:0' : ''}">
        <div class="head" style="margin:0"><div><span class="label">${tx('test.newTitle')} · ${tx(`test.${mode}`)}</span><h1 class="display">${tx('test.prepTitle')}</h1></div></div>
        <ol class="panel" style="display:grid;gap:14px;counter-reset:s">${items.map((s, i) => `<li style="display:grid;grid-template-columns:34px 1fr;gap:12px;align-items:start"><span class="avatar" style="width:30px;height:30px">${fmtNum(i + 1)}</span><span style="font-size:${home ? 19 : 17}px">${esc(s)}</span></li>`).join('')}</ol>
        <div><button class="btn btn--solid btn--big" data-begin>${ico.play}${tx('test.start')}</button></div>
      </div>`
    root.querySelector('[data-begin]')!.addEventListener('click', () => {
      snapshot()
      stage = 'press'
      device.setHead('pressure')
      device.setTarget(pressPos()!.force)
      render()
    })
  }

  function bind(): void {
    root.querySelector('[data-felt]')?.addEventListener('click', () => answer(true))
    root.querySelector('[data-miss]')?.addEventListener('click', () => answer(false))
    root.querySelector('[data-back]')?.addEventListener('click', back)
    root.querySelector('[data-stop]')?.addEventListener('click', () => { if (confirmStop()) go(home ? '/home' : `/p/${p!.id}`) })
    root.querySelector('[data-swapped]')?.addEventListener('click', () => { snapshot(); device.setHead('vibration'); stage = 'vib'; phase = 'ready'; render() })
    root.querySelector('[data-vib]')?.addEventListener('click', async () => {
      if (device.vibrating) return
      const run = device.vibrate(2500)
      render()
      await run
      if (stage === 'vib') { phase = 'ask'; render() }
    })
    root.querySelectorAll<HTMLButtonElement>('[data-wound]').forEach((b) => b.addEventListener('click', () => { wound = b.dataset.wound === 'yes'; render() }))
    root.querySelector('[data-finish]')?.addEventListener('click', finish)
    const pb = root.querySelector<HTMLElement>('[data-press]')
    if (pb) {
      const down = (e: Event) => { e.preventDefault(); pb.classList.add('is-down'); pb.querySelector('span')!.textContent = t('test.holding'); device.hold(true) }
      const up = () => { pb.classList.remove('is-down'); pb.querySelector('span')!.textContent = t('test.holdSim'); device.hold(false) }
      pb.addEventListener('pointerdown', down)
      pb.addEventListener('pointerup', up)
      pb.addEventListener('pointerleave', up)
      pb.addEventListener('pointercancel', up)
    }
  }

  function confirmStop(): boolean {
    // A dialog that works everywhere, including inside embedded previews.
    return stage === 'setup' || stage === 'prep' || window.confirm(t('test.stopConfirm'))
  }

  const key = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || stage !== 'press' || phase !== 'ready' || device.link !== 'sim') return
    if ((e.target as HTMLElement).closest('input, textarea, select')) return
    e.preventDefault()
    const pb = root.querySelector<HTMLElement>('[data-press]')
    if (e.type === 'keydown' && !e.repeat) { pb?.classList.add('is-down'); device.hold(true) }
    if (e.type === 'keyup') { pb?.classList.remove('is-down'); device.hold(false) }
  }
  window.addEventListener('keydown', key)
  window.addEventListener('keyup', key)

  render()
  return () => {
    off()
    window.removeEventListener('keydown', key)
    window.removeEventListener('keyup', key)
    device.hold(false)
    device.release()
    device.stopVibrate()
  }
}

const SITE_NUM = (s: SiteKey) => t(`sitesShort.${s}`)

// ── Result ──────────────────────────────────────────────────────
export function resultView(el: HTMLElement, [tid]: string[]): void {
  const x = getTest(tid)
  const s = db.session!
  if (!x || (s.role === 'home' && x.patientId !== s.patientId)) { go('/'); return }
  const p = patient(x.patientId)!
  const home = s.role === 'home'
  const sum = summarize(x)
  const r = riskOf(p, x)
  const fresh = justSaved?.id === x.id ? justSaved : null
  justSaved = null
  const mk = (v: boolean | undefined) => v === undefined ? '<span class="mk mk--na">–</span>' : v ? '<span class="mk mk--y" aria-label="felt">✓</span>' : '<span class="mk mk--n" aria-label="not felt">✕</span>'
  const rows = FEET.flatMap((foot) => SITES.map((site) => {
    const sr = x.sites[foot]?.[site]
    const g = grade(sr)
    return `<tr><td>${tx(`feet.${foot}`)} · ${tx(`sitesShort.${site}`)}</td><td>${mk(sr?.f[1])}</td><td>${mk(sr?.f[10])}</td><td>${mk(sr?.f[75])}</td><td>${mk(sr?.vib)}</td><td class="grade grade--${g}">${tx(`grade.${g}`)}</td></tr>`
  })).join('')
  const legend = (['normal', 'reduced', 'lops', 'absent'] as const).map((g) => `<span><i style="background:var(--${{ normal: 'teal', reduced: 'blue', lops: 'amber', absent: 'coral' }[g]})"></i>${tx(`grade.${g}`)}</span>`).join('')
  el.innerHTML = `
    <a class="back" href="#${home ? '/home' : `/p/${p.id}`}"><span class="flip">${ico.arrow}</span>${esc(home ? t('nav.home') : p.name)}</a>
    <div class="head"><div><span class="label">${esc(fmtDate(x.at, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }))} · ${tx(x.operator === 'home' ? 'patient.byHome' : 'patient.byClinic')}</span>
      <h1 class="display">${tx(home ? 'results.home' : 'results.title')}</h1></div>
      <div class="head__actions">${home ? '' : `<a class="btn" href="#/p/${p.id}">${tx('results.toPatient')}</a>`}<a class="btn btn--solid" href="#/test/${p.id}">${tx('results.again')}</a></div></div>
    ${fresh?.alerted ? `<p class="banner" style="margin-bottom:16px">${tx(home ? 'results.alertSent' : 'results.alertSentClin')}</p>` : ''}
    ${x.wound ? `<p class="banner banner--bad" style="margin-bottom:16px">${esc(tl(`advice.${home ? 'home' : 'clin'}.wound`)[0])}</p>` : ''}
    <div class="grid grid--patient">
      <div class="stack">
        <section class="panel">
          <p class="result-big num">${tx('results.felt', { a: fmtNum(sum.felt10), b: fmtNum(sum.tested) })}</p>
          <p class="say" style="margin-top:10px">${tx(sum.lops ? 'results.lops' : 'results.noLops')} ${sum.vibTested ? tx('results.vib', { a: fmtNum(sum.vibTested - sum.vibMissed), b: fmtNum(sum.vibTested) }) + '.' : ''}</p>
          <div class="feet" style="--foot-h:min(40vh,320px);margin-top:18px">${footSvg('right', { grades: sum.grades.right, vibMiss: vibMiss(x, 'right') })}${footSvg('left', { grades: sum.grades.left, vibMiss: vibMiss(x, 'left') })}</div>
          <div class="legend" style="margin-top:14px;justify-content:center">${legend}</div>
        </section>
        ${riskCard(p, home ? 'home' : 'clin')}
      </div>
      <div class="stack">
        <section class="panel"><div class="panel__head"><h2>${tx('advice.title')}</h2>${home ? '' : `<span class="label">${tx('patient.adviceClin')}</span>`}</div>${adviceList(p, home ? 'home' : 'clin', x)}</section>
        ${home ? '' : `<section class="panel"><div class="panel__head"><h2>${tx('patient.adviceHome')}</h2></div>${adviceList(p, 'home', x)}</section>`}
        <section class="panel"><div class="panel__head"><h2>${tx('results.table')}</h2><span class="label">${r.risk != null ? tx('risk.cat', { n: r.risk }) : ''}</span></div>
          <div style="overflow-x:auto"><table class="sitegrid"><thead><tr><th class="label">${tx('results.site')}</th><th class="label" dir="ltr">1 gf</th><th class="label" dir="ltr">10 gf</th><th class="label" dir="ltr">75 gf</th><th class="label">${tx('results.vibCol')}</th><th class="label"></th></tr></thead><tbody>${rows}</tbody></table></div>
        </section>
        <p class="muted" style="font-size:14px">${tx('app.notMedical')}</p>
      </div>
    </div>`
}
