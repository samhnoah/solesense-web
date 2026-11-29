import { ago, fmtDate, fmtNum, t, tl } from '../i18n'
import { riskOf, summarize } from '../rules'
import { db, clinic, clinician, patient, save, testsOf } from '../store'
import { status } from '../derived'
import { go } from '../nav'
import { esc, footSvg, ico, toast, tx } from '../ui'
import { adviceList, historyList, riskCard, trendChart, vibMiss } from './clinic'

const me = () => (db.session?.role === 'home' ? patient(db.session.patientId) : undefined)

export function homeView(el: HTMLElement): void {
  const p = me()
  if (!p) { go('/'); return }
  const s = status(p)
  const last = s.last
  const sum = last ? summarize(last) : null
  const doc = clinician(p.clinicianId)
  const first = p.name.split(' ')[0]
  const dueNow = s.overdueDays != null && s.overdueDays >= 0
  el.innerHTML = `
    <div class="home">
      <div><span class="label">${esc(fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' }))}</span><h1 class="display" style="margin-top:8px">${tx('home.hello', { name: first })}</h1></div>
      <section class="home-hero">
        ${dueNow ? `<p class="banner">${tx('home.overdue')}</p>` : ''}
        <a class="btn btn--solid btn--big btn--block" href="#/test/${p.id}">${ico.play}${tx('home.start')}</a>
        <p class="say" style="margin:0">${tx('home.startHelp')}</p>
      </section>
      ${last ? `
      <section class="panel">
        <div class="panel__head"><h2>${tx('home.last')}</h2><a class="link" href="#/r/${last.id}">${esc(ago(last.at))}</a></div>
        <div class="feet" style="--foot-h:200px">${footSvg('right', { grades: sum!.grades.right, vibMiss: vibMiss(last, 'right') })}${footSvg('left', { grades: sum!.grades.left, vibMiss: vibMiss(last, 'left') })}</div>
        <p class="say" style="margin-top:14px">${tx('results.felt', { a: fmtNum(sum!.felt10), b: fmtNum(sum!.tested) })}.</p>
        ${s.due ? `<p style="margin:0">${tx('home.next')}: <b style="font-weight:500">${tx('home.nextDate', { date: fmtDate(s.due, { month: 'long', year: 'numeric' }) })}</b></p>` : ''}
      </section>
      ${riskCard(p, 'home')}
      <section class="panel"><div class="panel__head"><h2>${tx('advice.title')}</h2></div>${adviceList(p, 'home')}</section>`
      : `<section class="panel"><p class="say" style="margin:0">${tx('home.never')}</p></section>`}
      <section class="panel"><div class="panel__head"><h2>${tx('home.clinician')}</h2></div>
        ${doc ? `<p class="say" style="margin:0"><b style="font-weight:500">${esc(doc.name)}</b><br><span class="muted">${esc(doc.title)} · ${esc(clinic(doc.clinicId)?.name ?? '')}</span></p>` : `<p>${tx('home.noClinician')}</p><a class="btn" href="#/me">${ico.link}${tx('home.link')}</a>`}
      </section>
      <p class="muted" style="font-size:15px">${tx('app.notMedical')}</p>
    </div>`
}

export function homeHistoryView(el: HTMLElement): void {
  const p = me()
  if (!p) { go('/'); return }
  const chart = testsOf(p.id).length >= 2 ? trendChart(p.id) : ''
  el.innerHTML = `<div class="home">
    <h1 class="display">${tx('home.history')}</h1>
    ${chart ? `<section class="panel"><div class="panel__head"><h2>${tx('patient.trend')}</h2></div>${chart}</section>` : ''}
    <section class="panel">${historyList(p.id)}</section></div>`
}

export function meView(el: HTMLElement): void {
  const p = me()
  if (!p) { go('/'); return }
  const doc = clinician(p.clinicianId)
  const r = riskOf(p, testsOf(p.id)[0])
  el.innerHTML = `<div class="home">
    <h1 class="display">${esc(p.name)}</h1>
    <section class="panel"><div class="panel__head"><h2>${tx('home.clinician')}</h2></div>
      ${doc ? `<p class="say">${esc(doc.name)} · <span class="muted">${esc(clinic(doc.clinicId)?.name ?? '')}</span></p><p class="tag tag--ok" style="display:inline-block">${tx('home.linked', { clinic: clinic(doc.clinicId)?.name ?? '' })}</p>` : `<p>${tx('home.noClinician')}</p>`}
    </section>
    <form class="panel" data-link novalidate>
      <div class="panel__head"><h2>${tx('home.link')}</h2></div>
      <p>${tx('home.linkHelp')}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:start">
        <label class="field" style="flex:1 1 200px"><span class="sr">${tx('home.linkCode')}</span><input type="text" name="code" maxlength="6" autocomplete="off" dir="ltr" style="font-family:var(--mono);font-size:22px;letter-spacing:.2em;text-transform:uppercase" placeholder="ABC123"><span class="err" hidden></span></label>
        <button class="btn btn--solid" type="submit" style="min-height:52px">${tx('home.linkBtn')}</button>
      </div>
    </form>
    <section class="panel"><div class="panel__head"><h2>${tx('home.tips')}</h2></div><ul class="advice">${tl(`advice.home.r${r.risk ?? 1}`).map((s) => `<li>${esc(s)}</li>`).join('')}</ul><p class="draft">${tx('advice.draft')}</p></section>
    <button class="btn" data-act="switch">${tx('nav.switchUser')}</button>
  </div>`
  const form = el.querySelector<HTMLFormElement>('[data-link]')!
  const err = form.querySelector<HTMLElement>('.err')!
  form.addEventListener('input', () => { err.hidden = true })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const code = String(new FormData(form).get('code') ?? '').trim().toUpperCase()
    const rec = db.patients.find((x) => x.invite === code)
    if (!rec) { err.textContent = t('home.linkBad'); err.hidden = false; return }
    // Prototype: the code points at a clinic record; adopt that record's clinic and clinician.
    if (rec.id !== p.id) { p.clinicId = rec.clinicId; p.clinicianId = rec.clinicianId }
    p.homeLinked = true
    save()
    toast(t('home.linked', { clinic: clinic(p.clinicId)?.name ?? '' }))
    meView(el)
  })
}
