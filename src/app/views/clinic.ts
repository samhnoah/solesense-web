import { ago, fmtDate, fmtNum, t, tl } from '../i18n'
import { adviceKeys, riskOf, summarize, type Risk } from '../rules'
import { db, clinician, clinic, newPatient, patient, save, testsOf, type Patient } from '../store'
import { attention, age, dueText, riskChip, status, trend } from '../derived'
import { go, myAlerts, myPatients } from '../nav'
import { device } from '../device'
import { esc, footSvg, ico, initials, toast, tx } from '../ui'

const me = () => (db.session?.role === 'clinician' ? clinician(db.session.clinicianId) : undefined)

// ── Dashboard ───────────────────────────────────────────────────
export function dashView(el: HTMLElement): void {
  const pts = myPatients()
  const att = attention(pts)
  const st = pts.map((p) => ({ p, s: status(p) }))
  const due = st.filter((x) => x.s.overdueDays != null && x.s.overdueDays >= -14).length
  const recent = st.filter((x) => x.s.last && Date.now() - new Date(x.s.last.at).getTime() < 30 * 86400000).length
  const mix: Record<string, number> = { 0: 0, 1: 0, 2: 0, 3: 0, na: 0 }
  st.forEach((x) => { mix[x.s.risk == null ? 'na' : x.s.risk]++ })
  const total = pts.length || 1
  const bar = (['0', '1', '2', '3'] as const).map((k) => mix[k] ? `<i style="width:${(mix[k] / total) * 100}%;background:var(--risk-${k})"></i>` : '').join('') + (mix.na ? `<i style="width:${(mix.na / total) * 100}%;background:var(--line-2)"></i>` : '')
  const legend = (['0', '1', '2', '3'] as const).map((k) => `<span><i style="background:var(--risk-${k})"></i>${tx(`risk.short${k}`)} · ${fmtNum(mix[k])}</span>`).join('') + `<span><i style="background:var(--line-2)"></i>${tx('risk.shortNa')} · ${fmtNum(mix.na)}</span>`
  const d = db.device
  const c = me()

  el.innerHTML = `
    <div class="head">
      <div><span class="label">${esc(clinic(c?.clinicId ?? '')?.name ?? '')}</span><h1 class="display">${tx('dash.hello', { name: c?.name.replace(/^Dr\s+/, '').split(' ')[0] ?? '' })}</h1></div>
      <div class="head__actions"><a class="btn" href="#/p/new">${ico.plus}${tx('dash.add')}</a></div>
    </div>
    <div class="tiles">
      <div class="tile"><span class="label">${tx('dash.patients')}</span><b class="num">${fmtNum(pts.length)}</b></div>
      <div class="tile"><span class="label">${tx('dash.attention')}</span><b class="num ${att.some((a) => a.level === 'bad') ? 'is-bad' : ''}">${fmtNum(att.length)}</b></div>
      <div class="tile"><span class="label">${tx('dash.due')}</span><b class="num ${due ? 'is-warn' : ''}">${fmtNum(due)}</b></div>
      <div class="tile"><span class="label">${tx('dash.tested')}</span><b class="num">${fmtNum(recent)}</b></div>
    </div>
    <div class="grid grid--dash">
      <div class="stack">
        <section class="panel">
          <div class="panel__head"><h2>${tx('dash.attentionTitle')}</h2><a class="link" href="#/alerts">${tx('nav.alerts')}</a></div>
          ${att.length ? `<ul class="rows">${att.slice(0, 8).map((a) => `
            <li>
              <span class="${a.level === 'bad' ? 'ico' : 'ico is-warn'}">${a.level === 'bad' ? ico.alert : ico.clock}</span>
              <a href="#/p/${a.p.id}"><b>${esc(a.p.name)}</b><small>${esc(a.why)}${a.at ? ` · ${esc(ago(a.at))}` : ''}</small></a>
              ${riskChip(status(a.p).risk)}
            </li>`).join('')}</ul>` : `<p class="empty">${tx('dash.attentionEmpty')}</p>`}
        </section>
        <section class="panel">
          <div class="panel__head"><h2>${tx('dash.patients')}</h2><a class="link" href="#/patients">${tx('common.all')}</a></div>
          ${patientTable(st.sort((a, b) => (b.s.overdueDays ?? 9999) - (a.s.overdueDays ?? 9999)).slice(0, 6).map((x) => x.p))}
        </section>
      </div>
      <div class="stack">
        <a class="panel cta" href="#/run">
          <span class="cta__ico">${ico.play}</span>
          <span><b>${tx('run.start')}</b><small>${tx('run.label')} · ${tx('run.sub')}</small></span>
        </a>
        <section class="panel">
          <div class="panel__head"><h2>${tx('dash.riskMix')}</h2><span class="label">${tx('dash.riskMixHelp')}</span></div>
          <div class="riskbar" role="img" aria-label="${tx('dash.riskMix')}">${bar}</div>
          <div class="legend">${legend}</div>
        </section>
        <section class="panel">
          <div class="panel__head"><h2>${tx('dash.device')}</h2><a class="link" href="#/device">${tx('dash.deviceManage')}</a></div>
          <dl class="kv">
            <dt>${esc(d.name)}</dt><dd>${device.link === 'sim' ? tx('device.sim') : tx('device.connected')}</dd>
            <dt>${tx('device.battery')}</dt><dd><span class="battery"><i><u style="width:${Math.max(4, d.battery * 0.26)}px"></u></i>${fmtNum(d.battery)}%</span></dd>
            <dt>${tx('device.calibration')}</dt><dd>${esc(ago(d.calibratedAt))}</dd>
            <dt>${tx('device.sync')}</dt><dd>${esc(ago(d.lastSync))}</dd>
          </dl>
        </section>
        <p class="muted" style="font-size:14px">${tx('app.notMedical')}</p>
      </div>
    </div>`
  bindRows(el)
}

function patientTable(list: Patient[]): string {
  if (!list.length) return `<p class="empty">${tx('dash.empty')}</p>`
  return `<table class="table"><thead><tr>
      <th class="label">${tx('dash.col.name')}</th><th class="label">${tx('dash.col.risk')}</th><th class="label c-hide">${tx('dash.col.last')}</th><th class="label">${tx('dash.col.next')}</th><th class="label c-hide">${tx('dash.col.clinician')}</th>
    </tr></thead><tbody>${list.map((p) => {
      const s = status(p)
      const a = age(p)
      return `<tr data-href="#/p/${p.id}">
        <td><a href="#/p/${p.id}">${esc(p.name)}</a><small>${a ? tx('patient.age', { n: fmtNum(a) }) : ''}${p.homeLinked ? ` · ${tx('patient.byHome')}` : ''}</small></td>
        <td>${riskChip(s.risk)}</td>
        <td class="c-hide">${s.last ? esc(ago(s.last.at)) : '—'}</td>
        <td>${dueText(s)}</td>
        <td class="c-hide">${esc(clinician(p.clinicianId)?.name ?? '—')}</td>
      </tr>`
    }).join('')}</tbody></table>`
}

function bindRows(el: HTMLElement): void {
  el.querySelectorAll<HTMLElement>('tr[data-href]').forEach((tr) => tr.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) return
    location.hash = tr.dataset.href!
  }))
}

// ── Patients list ───────────────────────────────────────────────
export function patientsView(el: HTMLElement): void {
  let q = ''
  let filter: 'all' | 'mine' | 'attention' = 'all'
  let sort: 'name' | 'risk' | 'next' = 'next'
  el.innerHTML = `
    <div class="head"><div><span class="label">${esc(clinic(me()?.clinicId ?? '')?.name ?? '')}</span><h1 class="display">${tx('nav.patients')}</h1></div>
      <div class="head__actions"><a class="btn btn--solid" href="#/p/new">${ico.plus}${tx('dash.add')}</a></div></div>
    <section class="panel">
      <div class="toolbar">
        <label class="search">${ico.search}<span class="sr">${tx('dash.search')}</span><input type="search" placeholder="${tx('dash.search')}" data-q></label>
        <div class="seg" role="group">
          <button aria-pressed="true" data-f="all">${tx('common.all')}</button><button aria-pressed="false" data-f="mine">${tx('common.mine')}</button><button aria-pressed="false" data-f="attention">${tx('dash.attention')}</button>
        </div>
        <div class="seg" role="group" aria-label="${tx('dash.sort', { col: '' })}">
          <button aria-pressed="false" data-s="name">${tx('dash.col.name')}</button><button aria-pressed="false" data-s="risk">${tx('dash.col.risk')}</button><button aria-pressed="true" data-s="next">${tx('dash.col.next')}</button>
        </div>
      </div>
      <div data-list></div>
    </section>`
  const list = el.querySelector<HTMLElement>('[data-list]')!
  const draw = () => {
    const all = myPatients()
    const att = new Set(attention(all).map((a) => a.p.id))
    const s = db.session?.role === 'clinician' ? db.session.clinicianId : ''
    let pts = all.filter((p) => {
      if (filter === 'mine' && p.clinicianId !== s) return false
      if (filter === 'attention' && !att.has(p.id)) return false
      if (!q) return true
      const n = q.toLowerCase()
      return p.name.toLowerCase().includes(n) || p.invite.toLowerCase().includes(n) || p.phone.includes(n)
    })
    const rk = (p: Patient) => status(p).risk ?? -1
    const nx = (p: Patient) => status(p).overdueDays ?? 99999
    pts = pts.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'risk' ? rk(b) - rk(a) : nx(b) - nx(a))
    list.innerHTML = patientTable(pts)
    bindRows(list)
  }
  el.querySelector<HTMLInputElement>('[data-q]')!.addEventListener('input', (e) => { q = (e.target as HTMLInputElement).value.trim(); draw() })
  el.querySelectorAll<HTMLButtonElement>('[data-f]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f as typeof filter
    el.querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
    draw()
  }))
  el.querySelectorAll<HTMLButtonElement>('[data-s]').forEach((b) => b.addEventListener('click', () => {
    sort = b.dataset.s as typeof sort
    el.querySelectorAll('[data-s]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
    draw()
  }))
  draw()
}

// ── Patient record ──────────────────────────────────────────────
export function riskCard(p: Patient, audience: 'clin' | 'home'): string {
  const tests = testsOf(p.id)
  const last = tests[0]
  const r = riskOf(p, last)
  if (!last || r.risk == null) return `<div class="riskcard riskcard--na"><span class="label">${tx('patient.latest')}</span><h2>${tx('risk.na')}</h2><p>${tx('patient.noTest')}</p></div>`
  const every = { 0: 'risk.every12', 1: 'risk.every6', 2: 'risk.every3', 3: 'risk.everyMonth' }[r.risk]
  const reasons = r.reasons.map((k) => t(`risk.reasons.${k}`))
  return `<div class="riskcard riskcard--${r.risk}">
    <span class="label">${tx('risk.cat', { n: r.risk })}</span>
    <h2>${tx(`risk.r${r.risk}`)}</h2>
    <p>${reasons.length ? `${tx('risk.because')} ${esc(reasons.join(', '))}.` : tx('risk.noFactors')}</p>
    <p><b style="font-weight:500">${tx(every)}</b></p>
    ${r.padUnknown ? `<p class="draft" style="color:var(--amber-ink)">${tx('risk.padUnknown')}</p>` : ''}
    ${audience === 'clin' ? '' : ''}
  </div>`
}

export function adviceList(p: Patient, audience: 'clin' | 'home', test = testsOf(p.id)[0]): string {
  if (!test) return ''
  const r = riskOf(p, test)
  const keys = adviceKeys(r, test).filter((k) => audience === 'clin' || k !== 'padUnknown')
  const items = keys.flatMap((k) => tl(`advice.${audience}.${k}`).map((s) => ({ s, urgent: k === 'wound' })))
  return `<ul class="advice">${items.map((i) => `<li${i.urgent ? ' class="is-urgent"' : ''}>${esc(i.s)}</li>`).join('')}</ul><p class="draft">${tx('advice.draft')}</p>`
}

export function trendChart(pid: string): string {
  const pts = trend(pid)
  if (pts.length < 2) return ''
  const W = 560, H = 190, L = 34, R = 14, T = 14, B = 30
  const x = (i: number) => L + (i * (W - L - R)) / (pts.length - 1)
  const y = (v: number) => T + (1 - v / 8) * (H - T - B)
  const line = (k: 'felt' | 'vib') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join('')
  const grid = [0, 4, 8].map((v) => `<line class="grid-l" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${fmtNum(v)}</text>`).join('')
  const labels = pts.map((p, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(fmtDate(p.at, { month: 'short', year: '2-digit' }))}</text>`).join('')
  const dots = (k: 'felt' | 'vib', col: string) => pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p[k])}" r="4" stroke="${col}"/>`).join('')
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${tx('patient.trend')}" dir="ltr">${grid}<path class="ln" d="${line('felt')}"/><path class="ln ln--b" d="${line('vib')}"/>${dots('felt', 'var(--teal)')}${dots('vib', 'var(--amber)')}${labels}</svg>
    <div class="legend" style="margin-top:8px"><span><i style="background:var(--teal)"></i>${tx('patient.trendFelt')}</span><span><i style="background:var(--amber)"></i>${tx('patient.trendVib')}</span></div>`
}

export function historyList(pid: string): string {
  const tests = testsOf(pid)
  if (!tests.length) return `<p class="empty">${tx('patient.noTest')}</p>`
  const p = patient(pid)!
  return `<ul class="history">${tests.map((x) => {
    const s = summarize(x)
    const r = riskOf(p, x).risk as Risk
    return `<li><a href="#/r/${x.id}"><b>${esc(fmtDate(x.at))}</b><small>${tx(x.operator === 'home' ? 'patient.byHome' : 'patient.byClinic')} · ${esc(x.operatorName)} · ${tx('results.felt', { a: fmtNum(s.felt10), b: fmtNum(s.tested) })}</small></a>
      ${x.wound ? `<span class="tag tag--bad">${tx('patient.wound')}</span>` : '<span></span>'}${riskChip(r)}</li>`
  }).join('')}</ul>`
}

export function patientView(el: HTMLElement, [id]: string[]): void {
  const p = patient(id)
  if (!p) { go('/patients'); return }
  const s = status(p)
  const a = age(p)
  const h = p.history
  const yn = (b: boolean) => (b ? t('common.yes') : t('common.no'))
  const padTxt = { yes: t('form.padYes'), no: t('form.padNo'), unknown: t('form.padUnknown') }[h.pad]
  const typeTxt = p.diabetesType ? t(`form.${p.diabetesType}`) : t('common.notSet')
  const last = s.last
  const sum = last ? summarize(last) : null
  el.innerHTML = `
    <a class="back" href="#/patients"><span class="flip">${ico.arrow}</span>${tx('nav.patients')}</a>
    <div class="head">
      <div style="display:flex;gap:16px;align-items:center">
        <span class="avatar" style="width:56px;height:56px;font-size:18px">${esc(initials(p.name))}</span>
        <div><h1 class="display">${esc(p.name)}</h1>
          <div class="ptitle">${a ? `<span>${tx('patient.age', { n: fmtNum(a) })}</span>` : ''}${p.diagnosedYear ? `<span>${tx('patient.since', { y: p.diagnosedYear })}</span>` : ''}${riskChip(s.risk)}${s.due ? (s.overdueDays! > 0 ? `<span class="tag tag--bad">${tx('patient.overdue', { date: fmtDate(s.due) })}</span>` : `<span class="tag">${tx('patient.nextDue', { date: fmtDate(s.due) })}</span>`) : ''}</div>
        </div>
      </div>
      <div class="head__actions"><a class="btn" href="#/p/${p.id}/edit">${tx('patient.edit')}</a><a class="btn btn--solid" href="#/test/${p.id}">${ico.play}${tx('patient.test')}</a></div>
    </div>
    <div class="grid grid--patient">
      <div class="stack">
        ${riskCard(p, 'clin')}
        ${last ? `<section class="panel"><div class="panel__head"><h2>${tx('patient.latest')}</h2><a class="link" href="#/r/${last.id}">${esc(fmtDate(last.at))}</a></div>
          <div class="feet" style="--foot-h:220px">${footSvg('right', { grades: sum!.grades.right, vibMiss: vibMiss(last, 'right') })}${footSvg('left', { grades: sum!.grades.left, vibMiss: vibMiss(last, 'left') })}</div>
          <p style="margin-top:12px">${tx('results.felt', { a: fmtNum(sum!.felt10), b: fmtNum(sum!.tested) })}. ${sum!.vibTested ? tx('results.vib', { a: fmtNum(sum!.vibTested - sum!.vibMissed), b: fmtNum(sum!.vibTested) }) + '.' : ''}</p>
        </section>` : ''}
        <section class="panel"><div class="panel__head"><h2>${tx('patient.advice')}</h2><span class="label">${tx('patient.adviceClin')}</span></div>${adviceList(p, 'clin') || `<p class="empty">${tx('patient.noTest')}</p>`}</section>
        <section class="panel"><div class="panel__head"><h2>${tx('patient.invite')}</h2></div>
          <div class="invite"><b dir="ltr">${esc(p.invite)}</b><span class="tag ${p.homeLinked ? 'tag--ok' : ''}">${tx(p.homeLinked ? 'patient.linked' : 'patient.notLinked')}</span></div>
          <p style="margin-top:10px;font-size:15px">${tx('patient.inviteHelp')}</p>
        </section>
      </div>
      <div class="stack">
        ${trend(p.id).length >= 2 ? `<section class="panel"><div class="panel__head"><h2>${tx('patient.trend')}</h2></div>${trendChart(p.id)}</section>` : ''}
        <section class="panel"><div class="panel__head"><h2>${tx('patient.history')}</h2></div>${historyList(p.id)}</section>
        <section class="panel"><div class="panel__head"><h2>${tx('patient.record')}</h2><a class="link" href="#/p/${p.id}/edit">${tx('common.edit')}</a></div>
          <div class="grid grid--2">
            <dl class="facts">
              <dt>${tx('form.sex')}</dt><dd>${p.sex ? tx(`form.${p.sex}`) : tx('common.notSet')}</dd>
              <dt>${tx('form.phone')}</dt><dd dir="ltr" style="text-align:start">${esc(p.phone || '—')}</dd>
              <dt>${tx('form.email')}</dt><dd>${esc(p.email || '—')}</dd>
              <dt>${tx('form.type')}</dt><dd>${esc(typeTxt)}</dd>
              <dt>HbA1c</dt><dd>${p.hba1c != null ? `${fmtNum(p.hba1c, 1)}%${p.hba1cDate ? ` <span class="muted">· ${esc(fmtDate(p.hba1cDate))}</span>` : ''}` : tx('common.notSet')}</dd>
              <dt>${tx('form.clinician')}</dt><dd>${esc(clinician(p.clinicianId)?.name ?? '—')}</dd>
            </dl>
            <dl class="facts">
              <dt>${tx('form.ulcer')}</dt><dd>${esc(yn(h.ulcer))}</dd>
              <dt>${tx('form.amputation')}</dt><dd>${esc(yn(h.amputation))}</dd>
              <dt>${tx('form.deformity')}</dt><dd>${esc(yn(h.deformity))}</dd>
              <dt>${tx('form.pad')}</dt><dd>${h.pad === 'unknown' ? `<span class="tag tag--warn">${esc(padTxt)}</span>` : esc(padTxt)}</dd>
              <dt>${tx('form.esrd')}</dt><dd>${esc(yn(h.esrd))}</dd>
              <dt>${tx('form.footwear')}</dt><dd>${esc(h.footwear || '—')}</dd>
            </dl>
          </div>
          ${p.notes ? `<p style="margin-top:14px"><span class="label">${tx('patient.notes')}</span><br>${esc(p.notes)}</p>` : ''}
        </section>
      </div>
    </div>`
}

export function vibMiss(x: { sites: Record<string, Partial<Record<string, { vib?: boolean }>>> }, foot: 'left' | 'right') {
  const o: Record<string, boolean> = {}
  for (const [k, r] of Object.entries(x.sites[foot] ?? {})) if (r?.vib === false) o[k] = true
  return o
}

// ── Add / edit patient ──────────────────────────────────────────
export function patientFormView(el: HTMLElement, [id]: string[]): void {
  const c = me()
  const existing = id ? patient(id) : undefined
  if (id && !existing) { go('/patients'); return }
  const p: Patient = existing ? structuredClone(existing) : newPatient(c!.clinicId, c!.id)
  const year = new Date().getFullYear()
  const clinOpts = db.clinicians.filter((x) => x.clinicId === p.clinicId).map((x) => `<option value="${x.id}"${x.id === p.clinicianId ? ' selected' : ''}>${esc(x.name)}</option>`).join('')
  const sel = (v: string, cur: string) => (v === cur ? ' selected' : '')
  const chk = (b: boolean) => (b ? ' checked' : '')
  el.innerHTML = `
    <a class="back" href="#${existing ? `/p/${p.id}` : '/patients'}"><span class="flip">${ico.arrow}</span>${tx('common.back')}</a>
    <div class="head"><h1 class="display">${tx(existing ? 'form.editTitle' : 'form.newTitle')}</h1></div>
    <form class="form" novalidate style="max-width:980px">
      <fieldset><legend>${tx('patient.identity')}</legend>
        <div class="fields">
          <label class="field" style="grid-column:1/-1"><span>${tx('form.name')}</span><input type="text" name="name" value="${esc(p.name)}" autocomplete="off" required><span class="err" data-err="name" hidden></span></label>
          <label class="field"><span>${tx('form.birthYear')}</span><input type="number" name="birthYear" inputmode="numeric" min="1900" max="${year}" value="${p.birthYear ?? ''}"><span class="err" data-err="birthYear" hidden></span></label>
          <label class="field"><span>${tx('form.sex')}</span><select name="sex"><option value="">${tx('form.notSaid')}</option><option value="female"${sel('female', p.sex)}>${tx('form.female')}</option><option value="male"${sel('male', p.sex)}>${tx('form.male')}</option></select></label>
          <label class="field"><span>${tx('form.phone')}</span><input type="tel" name="phone" dir="ltr" value="${esc(p.phone)}"></label>
          <label class="field"><span>${tx('form.email')}</span><input type="email" name="email" dir="ltr" value="${esc(p.email)}"></label>
          <label class="field"><span>${tx('form.clinician')}</span><select name="clinicianId">${clinOpts}</select></label>
        </div>
      </fieldset>
      <fieldset><legend>${tx('patient.diabetes')}</legend>
        <div class="fields">
          <label class="field"><span>${tx('form.type')}</span><select name="diabetesType"><option value="">${tx('form.unknown')}</option><option value="type1"${sel('type1', p.diabetesType)}>${tx('form.type1')}</option><option value="type2"${sel('type2', p.diabetesType)}>${tx('form.type2')}</option><option value="other"${sel('other', p.diabetesType)}>${tx('form.other')}</option></select></label>
          <label class="field"><span>${tx('form.diagnosed')}</span><input type="number" name="diagnosedYear" inputmode="numeric" min="1900" max="${year}" value="${p.diagnosedYear ?? ''}"><span class="err" data-err="diagnosedYear" hidden></span></label>
          <label class="field"><span>${tx('form.hba1c')}</span><input type="number" name="hba1c" step="0.1" min="3" max="20" inputmode="decimal" value="${p.hba1c ?? ''}"><small>${tx('form.hba1cHelp')}</small><span class="err" data-err="hba1c" hidden></span></label>
          <label class="field"><span>${tx('form.hba1cDate')}</span><input type="text" name="hba1cDate" placeholder="2026-10-01" dir="ltr" value="${esc(p.hba1cDate)}"></label>
        </div>
      </fieldset>
      <fieldset><legend>${tx('patient.foot')}</legend>
        <div>
          <label class="check"><input type="checkbox" name="ulcer"${chk(p.history.ulcer)}><span>${tx('form.ulcer')}</span></label>
          <label class="check"><input type="checkbox" name="amputation"${chk(p.history.amputation)}><span>${tx('form.amputation')}</span></label>
          <label class="check"><input type="checkbox" name="deformity"${chk(p.history.deformity)}><span>${tx('form.deformity')}<small>${tx('form.deformityHelp')}</small></span></label>
          <label class="check"><input type="checkbox" name="esrd"${chk(p.history.esrd)}><span>${tx('form.esrd')}<small>${tx('form.esrdHelp')}</small></span></label>
        </div>
        <div class="field"><span>${tx('form.pad')}</span>
          <div class="radio-row">${(['yes', 'no', 'unknown'] as const).map((v) => `<label><input type="radio" name="pad" value="${v}"${v === p.history.pad ? ' checked' : ''}>${tx(`form.pad${v[0].toUpperCase()}${v.slice(1)}`)}</label>`).join('')}</div>
          <small>${tx('form.padHelp')}</small></div>
        <label class="field"><span>${tx('form.footwear')}</span><input type="text" name="footwear" value="${esc(p.history.footwear)}"></label>
        <label class="field"><span>${tx('form.notes')}</span><textarea name="notes">${esc(p.notes)}</textarea></label>
      </fieldset>
      <div class="form__actions"><button class="btn btn--solid" type="submit">${tx('common.save')}</button><a class="btn" href="#${existing ? `/p/${p.id}` : '/patients'}">${tx('common.cancel')}</a></div>
    </form>`
  const form = el.querySelector('form')!
  const err = (name: string, msg: string) => { const e = form.querySelector<HTMLElement>(`[data-err="${name}"]`)!; e.textContent = msg; e.hidden = !msg }
  form.addEventListener('input', (e) => { const n = (e.target as HTMLInputElement).name; if (n) err(n, '') })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const f = new FormData(form)
    const s = (k: string) => String(f.get(k) ?? '').trim()
    const yr = (k: string) => { const v = s(k); if (!v) return null; const n = Number(v); return Number.isInteger(n) && n >= 1900 && n <= year ? n : NaN }
    let ok = true
    if (!s('name')) { err('name', t('form.nameRequired')); ok = false }
    const by = yr('birthYear'); if (Number.isNaN(by)) { err('birthYear', t('form.yearBad')); ok = false }
    const dy = yr('diagnosedYear'); if (Number.isNaN(dy)) { err('diagnosedYear', t('form.yearBad')); ok = false }
    const hb = s('hba1c') ? Number(s('hba1c')) : null
    if (hb != null && !(hb >= 3 && hb <= 20)) { err('hba1c', t('form.hba1cBad')); ok = false }
    if (!ok) { form.querySelector<HTMLElement>('.err:not([hidden])')?.closest('label')?.querySelector('input')?.focus(); return }
    Object.assign(p, {
      name: s('name'), birthYear: by, sex: s('sex'), phone: s('phone'), email: s('email'), clinicianId: s('clinicianId') || null,
      diabetesType: s('diabetesType'), diagnosedYear: dy, hba1c: hb, hba1cDate: s('hba1cDate'), notes: s('notes'),
    })
    p.history = { ulcer: f.has('ulcer'), amputation: f.has('amputation'), deformity: f.has('deformity'), esrd: f.has('esrd'), pad: (s('pad') || 'unknown') as Patient['history']['pad'], footwear: s('footwear') }
    if (existing) Object.assign(existing, p)
    else db.patients.push(p)
    save()
    toast(t(existing ? 'form.updated' : 'form.created'))
    go(`/p/${p.id}`)
  })
}

// ── Alerts ──────────────────────────────────────────────────────
export function alertsView(el: HTMLElement): void {
  const draw = () => {
    const list = myAlerts()
    const unread = list.filter((a) => !a.read).length
    el.innerHTML = `
      <div class="head"><div><span class="label">${unread ? tx('alerts.unread', { n: fmtNum(unread) }) : ''}</span><h1 class="display">${tx('alerts.title')}</h1></div>
        ${unread ? `<div class="head__actions"><button class="btn" data-all>${ico.check}${tx('alerts.markAll')}</button></div>` : ''}</div>
      <section class="panel">${list.length ? `<ul class="rows">${list.map((a) => {
        const p = patient(a.patientId)
        return `<li style="${a.read ? 'opacity:.6' : ''}">
          <span class="ico${a.kind === 'wound' ? '' : ' is-warn'}">${a.kind === 'wound' ? ico.wound : ico.alert}</span>
          <a href="#/p/${a.patientId}"><b>${esc(p?.name ?? '')}</b><small>${tx(`alerts.${a.kind}`)} · ${esc(ago(a.at))}</small></a>
          <span style="display:flex;gap:8px;align-items:center">${a.testId ? `<a class="btn btn--sm" href="#/r/${a.testId}">${tx('results.label')}</a>` : ''}${a.read ? '' : `<button class="btn btn--sm" data-read="${a.id}">${tx('alerts.markRead')}</button>`}</span>
        </li>`
      }).join('')}</ul>` : `<p class="empty">${tx('alerts.empty')}</p>`}</section>`
    el.querySelector('[data-all]')?.addEventListener('click', () => { list.forEach((a) => (a.read = true)); save(); draw(); syncBadge() })
    el.querySelectorAll<HTMLButtonElement>('[data-read]').forEach((b) => b.addEventListener('click', () => {
      const a = db.alerts.find((x) => x.id === b.dataset.read); if (a) a.read = true
      save(); draw(); syncBadge()
    }))
  }
  draw()
}

function syncBadge(): void {
  const n = myAlerts().filter((x) => !x.read).length
  document.querySelectorAll('.top .badge, .tabs .badge').forEach((x) => { if (n) x.textContent = String(n); else x.remove() })
}
