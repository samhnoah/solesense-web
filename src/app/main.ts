import '../styles/app.css'
import { applyLang, lang, setLang, t } from './i18n'
import { db, clinician, patient, resetAll, save, subscribe } from './store'
import { device } from './device'
import { esc, ico, initials, mark, toast, tx } from './ui'
import { alertsView, dashView, patientFormView, patientView, patientsView } from './views/clinic'
import { resultView, testView } from './views/test'
import { homeHistoryView, homeView, meView } from './views/home'
import { deviceView } from './views/device'
import { calibrateView } from './views/calibrate'
import { runView } from './views/run'
import { go, myAlerts } from './nav'
import { isNative } from './ble-native'

/** The website: inside the phone app there is no local copy, so link to the published one. */
const SITE = isNative ? 'https://samhnoah.github.io/solesense-web/' : './index.html'

export type Cleanup = void | (() => void)
export type View = (el: HTMLElement, params: string[]) => Cleanup

const app = document.getElementById('app')!
let cleanup: Cleanup

// ── Theme ───────────────────────────────────────────────────────
function theme(): 'dark' | 'light' { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark' }
function toggleTheme(): void {
  const next = theme() === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#040807' : '#eef3f1')
  try { localStorage.setItem('ss.theme', next) } catch { /* ignore */ }
  route()
}

// ── Routes ──────────────────────────────────────────────────────
interface Route { re: RegExp; view: View; role: 'clinician' | 'home' | 'any'; tab: string; bare?: boolean }
const routes: Route[] = [
  { re: /^\/dash$/, view: dashView, role: 'clinician', tab: 'dash' },
  { re: /^\/patients$/, view: patientsView, role: 'clinician', tab: 'patients' },
  { re: /^\/p\/new$/, view: (el) => patientFormView(el, []), role: 'clinician', tab: 'patients' },
  { re: /^\/p\/([\w-]+)\/edit$/, view: patientFormView, role: 'clinician', tab: 'patients' },
  { re: /^\/p\/([\w-]+)$/, view: patientView, role: 'clinician', tab: 'patients' },
  { re: /^\/alerts$/, view: alertsView, role: 'clinician', tab: 'alerts' },
  { re: /^\/test\/([\w-]+)$/, view: testView, role: 'any', tab: 'test' },
  { re: /^\/r\/([\w-]+)$/, view: resultView, role: 'any', tab: 'history' },
  { re: /^\/device$/, view: deviceView, role: 'any', tab: 'device' },
  { re: /^\/run(?:\/([\w-]+))?$/, view: runView, role: 'any', tab: 'run' },
  { re: /^\/calibrate$/, view: calibrateView, role: 'any', tab: 'device' },
  { re: /^\/home$/, view: homeView, role: 'home', tab: 'home' },
  { re: /^\/history$/, view: homeHistoryView, role: 'home', tab: 'history' },
  { re: /^\/me$/, view: meView, role: 'home', tab: 'me' },
]

function homePath(): string { return db.session?.role === 'home' ? '/home' : '/dash' }

function route(): void {
  if (typeof cleanup === 'function') cleanup()
  cleanup = undefined
  const path = location.hash.replace(/^#/, '') || '/'
  const s = db.session
  if (!s) { renderStart(); return }
  if (path === '/' ) { go(homePath()); return }
  for (const r of routes) {
    const m = path.match(r.re)
    if (!m) continue
    if (r.role !== 'any' && r.role !== s.role) { go(homePath()); return }
    renderShell(r.tab)
    app.classList.toggle('is-focus', r.tab === 'test')
    const view = app.querySelector<HTMLElement>('.view')!
    cleanup = r.view(view, m.slice(1))
    view.focus({ preventScroll: true })
    window.scrollTo(0, 0)
    return
  }
  go(homePath())
}

// ── Shell ───────────────────────────────────────────────────────
function renderShell(tab: string): void {
  const s = db.session!
  const unread = s.role === 'clinician' ? myAlerts().filter((a) => !a.read).length : 0
  const badge = unread ? `<span class="badge">${unread}</span>` : ''
  const items = s.role === 'clinician'
    ? [['dash', '/dash', 'nav.dashboard', ico.grid, ''], ['patients', '/patients', 'nav.patients', ico.people, ''], ['alerts', '/alerts', 'nav.alerts', ico.bell, badge], ['run', '/run', 'run.nav', ico.play, ''], ['device', '/device', 'nav.device', ico.device, '']]
    : [['home', '/home', 'nav.home', ico.home, ''], ['history', '/history', 'nav.history', ico.clock, ''], ['run', '/run', 'run.nav', ico.play, ''], ['device', '/device', 'nav.device', ico.device, ''], ['me', '/me', 'nav.me', ico.user, '']]
  const who = s.role === 'clinician' ? clinician(s.clinicianId) : undefined
  const pat = s.role === 'home' ? patient(s.patientId) : undefined
  const name = who?.name ?? pat?.name ?? ''
  const sub = who ? who.title : t('start.home')
  const nav = items.map(([id, href, key, , b]) => `<a href="#${href}"${tab === id ? ' aria-current="page"' : ''}>${tx(key)}${b}</a>`).join('')
  const snav = items.map(([id, href, key, icon, b]) => `<a href="#${href}"${tab === id ? ' aria-current="page"' : ''}>${icon}<span>${tx(key)}</span>${b}</a>`).join('')
  const tabs = items.map(([id, href, key, icon, b]) => `<a class="tab" href="#${href}"${tab === id ? ' aria-current="page"' : ''}>${icon}${b}<span>${tx(key)}</span></a>`).join('')
  const devOn = device.link !== 'sim'
  const devName = devOn ? esc(db.device.name) : tx('device.sim')
  app.classList.add('has-side')
  app.innerHTML = `
    <aside class="side">
      <a class="brand" href="#${homePath()}" aria-label="SoleSense">${mark()}<span>SoleSense<small>${s.role === 'clinician' ? 'CLINIC' : 'HOME'}</small></span></a>
      <nav class="side__nav" aria-label="Main">${snav}</nav>
      <a class="devcard${devOn ? ' is-on' : ''}" href="#/device">
        <span class="devcard__dot"><i></i></span>
        <span class="devcard__txt"><b>${devName}</b><small data-devstate>${devOn ? tx('device.connected') + ' · ' + (device.link === 'ble' ? 'Bluetooth' : 'USB') + (device.fwVersion ? ' · fw ' + esc(device.fwVersion) : '') : tx('device.notConnected')}</small></span>
      </a>
      <div class="side__foot">
        <span class="proto" title="${tx('app.notMedical')}">${tx('app.proto')}</span>
        <div class="side__tools">
          <a class="icon-btn" href="${SITE}" aria-label="${tx('nav.siteLabel')}" title="${tx('nav.siteLabel')}">${ico.globe}</a>
          <button class="icon-btn" data-act="lang" aria-label="${tx('nav.langLabel')}" lang="${lang === 'ar' ? 'en' : 'ar'}" style="width:auto;padding:0 12px;border-radius:999px;font-size:14px">${tx('nav.lang')}</button>
          <button class="icon-btn" data-act="theme" aria-label="${tx(theme() === 'dark' ? 'nav.toLight' : 'nav.toDark')}">${theme() === 'dark' ? ico.sun : ico.moon}</button>
        </div>
        <button class="who who--side" data-act="switch" aria-label="${tx('nav.switchUser')}"><span class="avatar">${esc(initials(name))}</span><span><b>${esc(name)}</b><small>${esc(sub)}</small></span></button>
      </div>
    </aside>
    <div class="shell__main">
    <header class="top">
      <a class="brand" href="#${homePath()}" aria-label="SoleSense">${mark()}<span>SoleSense<small>${s.role === 'clinician' ? 'CLINIC' : 'HOME'}</small></span></a>
      <nav class="top__nav" aria-label="Main">${nav}</nav>
      <div class="top__end">
        <a class="devpill${devOn ? ' is-on' : ''}" href="#/device"><i></i><span>${devOn ? esc(db.device.name) : tx('device.sim')}</span></a>
        <button class="icon-btn" data-act="lang" aria-label="${tx('nav.langLabel')}" lang="${lang === 'ar' ? 'en' : 'ar'}" style="width:auto;padding:0 12px;border-radius:999px;font-size:14px">${tx('nav.lang')}</button>
        <button class="icon-btn" data-act="theme" aria-label="${tx(theme() === 'dark' ? 'nav.toLight' : 'nav.toDark')}">${theme() === 'dark' ? ico.sun : ico.moon}</button>
        <button class="who" data-act="switch" aria-label="${tx('nav.switchUser')}" style="background:none;cursor:pointer;color:inherit"><span><b>${esc(name)}</b><small>${esc(sub)}</small></span><span class="avatar">${esc(initials(name))}</span></button>
      </div>
    </header>
    <main class="view" tabindex="-1"></main>
    </div>
    <nav class="tabs" aria-label="Main">${tabs}</nav>`
}

// ── Start: choose who is using the app ──────────────────────────
function renderStart(): void {
  app.classList.remove('has-side')
  const clin = db.clinicians.map((c) => `<option value="${c.id}">${esc(c.name)} · ${esc(c.title)}</option>`).join('')
  const pats = db.patients.filter((p) => p.homeLinked).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
  app.innerHTML = `
    <main class="start">
      <div class="start__inner">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <span class="brand">${mark()}<span>SoleSense<small>BY BATLABS</small></span></span>
          <span style="display:flex;gap:8px">
            <button class="icon-btn" data-act="lang" aria-label="${tx('nav.langLabel')}" style="width:auto;padding:0 12px;border-radius:999px;font-size:14px">${tx('nav.lang')}</button>
            <button class="icon-btn" data-act="theme" aria-label="${tx(theme() === 'dark' ? 'nav.toLight' : 'nav.toDark')}">${theme() === 'dark' ? ico.sun : ico.moon}</button>
          </span>
        </div>
        <div>
          <span class="label">${tx('start.label')}</span>
          <h1 class="display" style="margin-top:14px">${tx('start.title')}</h1>
          <p style="margin-top:18px;font-size:20px">${tx('start.lede')}</p>
        </div>
        <div class="roles">
          <form class="role" data-role="clinician">
            ${ico.people}<b>${tx('start.clinician')}</b><p>${tx('start.clinicianDesc')}</p>
            <label class="field"><span>${tx('start.pickClinician')}</span><select name="id">${clin}</select></label>
            <button class="btn btn--solid" type="submit">${tx('start.go')}</button>
          </form>
          <form class="role" data-role="home">
            ${ico.home}<b>${tx('start.home')}</b><p>${tx('start.homeDesc')}</p>
            <label class="field"><span>${tx('start.pickPatient')}</span><select name="id">${pats}</select></label>
            <button class="btn btn--solid" type="submit">${tx('start.go')}</button>
          </form>
        </div>
        <div class="banner">${tx('start.noPasswords')} ${tx('start.sample')}</div>
        <div class="start__foot"><span>${tx('app.notMedical')}</span><span style="display:flex;gap:18px"><a href="${SITE}">${tx('nav.site')}</a><button class="link" data-act="reset">${tx('start.reset')}</button></span></div>
      </div>
    </main>`
  app.querySelectorAll<HTMLFormElement>('form.role').forEach((f) => f.addEventListener('submit', (e) => {
    e.preventDefault()
    const id = (f.elements.namedItem('id') as HTMLSelectElement).value
    db.session = f.dataset.role === 'clinician' ? { role: 'clinician', clinicianId: id } : { role: 'home', patientId: id }
    save()
    go(homePath())
    route()
  }))
}

// ── Global actions ──────────────────────────────────────────────
app.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')
  if (!b) return
  const act = b.dataset.act
  if (act === 'lang') { setLang(lang === 'ar' ? 'en' : 'ar'); route() }
  else if (act === 'theme') toggleTheme()
  else if (act === 'switch') { db.session = null; save(); location.hash = '#/'; route() }
  else if (act === 'reset') { resetAll(); toast(t('start.resetDone')); route() }
})

applyLang()
// Keep the top bar's device pill in step with the connection.
device.on(() => {
  const on = device.link !== 'sim'
  const want = on ? db.device.name : t('device.sim')
  const pill = app.querySelector<HTMLElement>('.devpill')
  if (pill) {
    pill.classList.toggle('is-on', on)
    const label = pill.querySelector('span')
    if (label && label.textContent !== want) label.textContent = want
  }
  const card = app.querySelector<HTMLElement>('.devcard')
  if (card) {
    card.classList.toggle('is-on', on)
    const b = card.querySelector('b')
    if (b && b.textContent !== want) b.textContent = want
    const st = card.querySelector('[data-devstate]')
    const txt = !on ? t('device.notConnected') : device.run && device.run.phase !== 'done' && device.run.phase !== 'stopped' ? t('run.label') : t('device.connected') + ' · ' + (device.link === 'ble' ? 'Bluetooth' : 'USB') + (device.fwVersion ? ' · fw ' + device.fwVersion : '')
    if (st && st.textContent !== txt) st.textContent = txt
  }
})
window.addEventListener('hashchange', route)
// Re-render the open screen when data changes elsewhere (another tab).
window.addEventListener('storage', (e) => { if (e.key === 'ss.app.v1') location.reload() })
subscribe(() => { /* screens re-render themselves where needed */ })
route()
