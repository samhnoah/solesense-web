// Side view of the slim SoleSense pressure head pressing the sole, scrubbed by
// scroll. The filament stays straight: the hand's push flexes the two printed
// spiral springs in the barrel, the magnet on the carriage moves toward the Hall sensor, and
// the reading climbs until the device says 10 g is reached. The device screen
// beside the figure shows what the person holding it sees.
//
// Travel and spring deflection are drawn larger than life so they can be seen.

const TARGET = 10
const TOL = 1.5
const STEPS = [
  'The straight filament touches the skin. The screen reads zero.',
  'The hand pushes on. The filament stays straight; the springs inside the head give, and the screen counts up.',
  '10 g reached. The screen and a beep tell the hand to hold still.',
  'Held for one second, the press is recorded with its exact force. A plain filament would have bent and said nothing more.',
]

// Phases by scroll progress: approach, load, hold, recorded.
const P_CONTACT = 0.12
const P_REACHED = 0.58
const P_RECORDED = 0.8

export function mountBuckle(canvas: HTMLCanvasElement, gfEl: HTMLElement, noteEl: HTMLElement, stepsEl: HTMLElement) {
  const ctx = canvas.getContext('2d')!
  let p = 0
  let shown = -1
  let dpr = 1
  let W = 0
  let H = 0

  const steps = Array.from(stepsEl.children) as HTMLElement[]
  const oled = gfEl.closest<HTMLElement>('.oled')
  const oState = oled?.querySelector<HTMLElement>('[data-oled-state]')
  const oMsg = oled?.querySelector<HTMLElement>('[data-oled-msg]')
  const oFill = oled?.querySelector<HTMLElement>('[data-oled-fill]')
  const oHold = oled?.querySelector<HTMLElement>('[data-oled-hold]')

  function resize() {
    const r = canvas.getBoundingClientRect()
    dpr = Math.min(window.devicePixelRatio, 2)
    canvas.width = Math.round(r.width * dpr)
    canvas.height = Math.round(r.height * dpr)
    W = canvas.width
    H = canvas.height
    draw()
  }

  function state(q: number) {
    if (q < P_CONTACT) return { phase: 0, f: 0, hold: 0, approach: 1 - q / P_CONTACT }
    if (q < P_REACHED) {
      const x = (q - P_CONTACT) / (P_REACHED - P_CONTACT)
      return { phase: 1, f: TARGET * x, hold: 0, approach: 0 }
    }
    const t = q * 40
    const f = TARGET + 0.18 * Math.sin(t * 2.3) + 0.08 * Math.sin(t * 5.1)
    if (q < P_RECORDED) return { phase: 2, f, hold: (q - P_REACHED) / (P_RECORDED - P_REACHED), approach: 0 }
    // Recorded: the screen freezes on the value it saved.
    return { phase: 3, f: TARGET, hold: 1, approach: 0 }
  }

  function draw() {
    const c = ctx
    c.clearRect(0, 0, W, H)
    const u = W / 1000 // design units: 1000 × 625
    const s = state(p)
    const f = s.f
    const inBand = Math.abs(f - TARGET) <= TOL
    const AMBER = '#ffb547'
    const TEAL = '#3ce8cf'

    // ── left: the head on the sole ─────────────────────────
    const sx = 270 * u
    const skinY = 470 * u
    const dimple = (f / 15) * 14 * u
    const shift = s.approach * 70 * u // lift during the approach
    const tipY = skinY + dimple * 0.95 - shift
    const L = 200 * u // filament, carriage to tip (rigid)
    const d = (f / 15) * 46 * u // spring deflection, exaggerated
    const noseH = 46 * u
    // Carriage bottom sits L above the tip; the housing sits d further down
    // relative to the carriage because the spring has given way.
    const carAbs = tipY - L
    const noseY = carAbs + 34 * u + d + 26 * u + noseH

    // skin
    const skin = c.createLinearGradient(0, skinY - 10 * u, 0, H)
    skin.addColorStop(0, 'rgba(255,190,160,.22)')
    skin.addColorStop(0.15, 'rgba(255,140,110,.10)')
    skin.addColorStop(1, 'rgba(40,20,20,0)')
    const skinPath = (close: boolean) => {
      c.beginPath()
      if (close) { c.moveTo(0, H); c.lineTo(0, skinY) }
      for (let i = 0; i <= 60; i++) {
        const xx = (i / 60) * 560 * u
        const dd = Math.exp(-(((xx - sx) / (40 * u)) ** 2)) * dimple
        if (i === 0 && !close) c.moveTo(xx, skinY + dd)
        else c.lineTo(xx, skinY + dd)
      }
      if (close) { c.lineTo(560 * u, H); c.closePath() }
    }
    c.fillStyle = skin; skinPath(true); c.fill()
    c.strokeStyle = 'rgba(255,200,170,.6)'; c.lineWidth = 1.5 * u; skinPath(false); c.stroke()
    if (f > 0.5) {
      for (let i = 1; i <= 3; i++) {
        c.strokeStyle = inBand ? `rgba(60,232,207,${0.25 / i})` : `rgba(255,181,71,${(0.22 * f) / 10 / i})`
        c.lineWidth = 1.2 * u
        c.beginPath()
        c.ellipse(sx, tipY + 6 * u, 22 * u * i * (0.6 + f / 25), 7 * u * i, 0, 0, Math.PI)
        c.stroke()
      }
    }

    // housing: body and nose, moving down with the hand
    const bodyW = 104 * u
    const noseW = 52 * u
    const bodyBottom = noseY - noseH
    c.fillStyle = 'rgba(230,236,233,.94)'
    c.beginPath()
    c.roundRect(sx - bodyW / 2, bodyBottom - 330 * u, bodyW, 330 * u, 16 * u)
    c.fill()
    c.beginPath()
    c.moveTo(sx - noseW / 2, bodyBottom)
    c.lineTo(sx + noseW / 2, bodyBottom)
    c.lineTo(sx + noseW / 2 - 10 * u, noseY)
    c.lineTo(sx - noseW / 2 + 10 * u, noseY)
    c.closePath()
    c.fill()
    
    // cutaway window
    const winX = sx - bodyW / 2 + 16 * u
    const winW = bodyW - 32 * u
    const winBottom = bodyBottom - 26 * u
    const winTop = winBottom - 200 * u
    c.fillStyle = 'rgba(6,14,13,.92)'
    c.beginPath(); c.roundRect(winX, winTop, winW, winBottom - winTop, 8 * u); c.fill()
    c.save()
    c.beginPath(); c.roundRect(winX, winTop, winW, winBottom - winTop, 8 * u); c.clip()

    // Hall sensor, fixed to the housing
    const hallY = winTop + 26 * u
    c.fillStyle = '#1b2423'
    c.fillRect(sx - 18 * u, hallY - 10 * u, 36 * u, 12 * u)

    // carriage with magnet, moving up into the head as the spring compresses
    const carTop = winBottom - 96 * u - d
    const carBottom = winBottom - 34 * u - d
    c.fillStyle = '#5aa9ff'
    c.beginPath(); c.roundRect(sx - 13 * u, carTop, 26 * u, carBottom - carTop, 5 * u); c.fill()
    c.fillStyle = '#c9cecd'
    c.fillRect(sx - 9 * u, carTop - 14 * u, 18 * u, 14 * u)
    // the gap the sensor reads
    const gapTop = hallY + 2 * u
    const gapBot = carTop - 14 * u
    c.strokeStyle = inBand ? TEAL : AMBER
    c.lineWidth = 1.2 * u
    c.setLineDash([3 * u, 3 * u])
    c.beginPath(); c.moveTo(sx - 20 * u, gapTop); c.lineTo(sx - 20 * u, gapBot); c.stroke()
    c.setLineDash([])

    // the two printed spiral springs, seen edge-on: each rim is clamped in the
    // barrel, each hub moves with the carriage, so the arms dish as it rises
    c.strokeStyle = TEAL
    c.lineWidth = 3 * u
    for (const hubY of [carTop + 14 * u, carBottom - 10 * u]) {
      const restY = hubY + d
      c.beginPath()
      c.moveTo(winX + 2 * u, restY)
      c.bezierCurveTo(sx - winW * 0.3, restY, sx - 22 * u, hubY, sx - 13 * u, hubY)
      c.moveTo(winX + winW - 2 * u, restY)
      c.bezierCurveTo(sx + winW * 0.3, restY, sx + 22 * u, hubY, sx + 13 * u, hubY)
      c.stroke()
      c.fillStyle = TEAL
      c.fillRect(winX, restY - 3 * u, 6 * u, 6 * u)
      c.fillRect(winX + winW - 6 * u, restY - 3 * u, 6 * u, 6 * u)
    }
    c.restore()
    c.fillStyle = 'rgba(182,198,194,.9)'
    c.font = `${11 * u}px ui-monospace, Menlo, monospace`
    const lx = sx + bodyW / 2 + 12 * u
    c.fillText('HALL SENSOR', lx, hallY)
    c.fillText('MAGNET', lx, carTop - 4 * u)
    c.fillText('SPIRAL SPRINGS', lx, carBottom - 10 * u)

    // straight filament: carriage to tip, through the nose
    const filTop = carBottom
    const filTopY = Math.min(filTop, winBottom)
    c.strokeStyle = AMBER
    c.lineWidth = 3 * u
    c.shadowColor = 'rgba(255,170,60,.8)'
    c.shadowBlur = 12 * u
    c.beginPath(); c.moveTo(sx, filTopY); c.lineTo(sx, tipY); c.stroke()
    c.shadowBlur = 0

    c.font = `${12 * u}px ui-monospace, Menlo, monospace`
    c.fillStyle = 'rgba(182,198,194,.85)'
    const label = s.phase === 0 ? 'APPROACH' : s.phase === 1 ? 'PRESSING · FILAMENT STRAIGHT' : s.phase === 2 ? 'HOLD' : 'RECORDED'
    c.fillText(label, sx + 16 * u, tipY - 40 * u)

    // ── right: force vs travel ───────────────────
    const gx = 600 * u
    const gy = 90 * u
    const gw = 360 * u
    const gh = 400 * u
    const yOf = (g: number) => gy + gh - (g / 15) * gh
    const xOf = (t: number) => gx + t * gw
    c.strokeStyle = 'rgba(150,235,215,.22)'
    c.lineWidth = 1 * u
    c.beginPath(); c.moveTo(gx, gy); c.lineTo(gx, gy + gh); c.lineTo(gx + gw, gy + gh); c.stroke()
    c.fillStyle = 'rgba(134,154,151,.9)'
    c.font = `${11 * u}px ui-monospace, Menlo, monospace`
    for (const g of [0, 5, 10, 15]) {
      c.fillText(String(g), gx - 26 * u, yOf(g) + 4 * u)
      c.strokeStyle = 'rgba(150,235,215,.07)'
      c.beginPath(); c.moveTo(gx, yOf(g)); c.lineTo(gx + gw, yOf(g)); c.stroke()
    }
    c.fillText('FORCE, G', gx, gy - 18 * u)
    c.fillText('TIME →', gx + gw - 50 * u, gy + gh + 26 * u)
    // target band
    c.fillStyle = 'rgba(60,232,207,.08)'
    c.fillRect(gx, yOf(TARGET + TOL), gw, yOf(TARGET - TOL) - yOf(TARGET + TOL))
    c.setLineDash([5 * u, 6 * u])
    c.strokeStyle = 'rgba(60,232,207,.6)'
    c.beginPath(); c.moveTo(gx, yOf(TARGET)); c.lineTo(gx + gw, yOf(TARGET)); c.stroke()
    c.setLineDash([])
    c.fillStyle = 'rgba(60,232,207,.9)'
    c.fillText('10 G', gx + gw + 8 * u, yOf(TARGET) + 4 * u)

    // trace up to now: rise, then held in the band
    const T = (q: number) => Math.max(0, Math.min(1, (q - P_CONTACT) / (1 - P_CONTACT)))
    if (p >= P_CONTACT) {
      c.lineWidth = 2.5 * u
      const n = Math.max(1, Math.round(T(p) * 160))
      for (let k = 1; k <= n; k++) {
        const q0 = P_CONTACT + ((k - 1) / 160) * (1 - P_CONTACT)
        const q1 = P_CONTACT + (k / 160) * (1 - P_CONTACT)
        const f0 = state(q0).f
        const f1 = state(q1).f
        c.strokeStyle = Math.abs(f1 - TARGET) <= TOL ? TEAL : AMBER
        c.beginPath(); c.moveTo(xOf(T(q0)), yOf(f0)); c.lineTo(xOf(T(q1)), yOf(f1)); c.stroke()
      }
      const col = inBand ? TEAL : AMBER
      c.fillStyle = col
      c.beginPath(); c.arc(xOf(T(p)), yOf(f), 5 * u, 0, 6.283); c.fill()
      c.strokeStyle = inBand ? 'rgba(60,232,207,.4)' : 'rgba(255,181,71,.35)'
      c.beginPath(); c.arc(xOf(T(p)), yOf(f), 11 * u, 0, 6.283); c.stroke()
      // where it was reached
      if (p >= P_REACHED) {
        const rx = xOf(T(P_REACHED))
        c.strokeStyle = 'rgba(60,232,207,.5)'
        c.setLineDash([3 * u, 4 * u])
        c.beginPath(); c.moveTo(rx, yOf(TARGET)); c.lineTo(rx, gy + gh); c.stroke()
        c.setLineDash([])
        c.fillStyle = 'rgba(60,232,207,.95)'
        c.fillText('REACHED', rx + 6 * u, yOf(TARGET) + 22 * u)
        if (p >= P_RECORDED) {
          const ex = xOf(T(P_RECORDED))
          c.fillText('HELD 1 S · RECORDED', Math.min(ex, gx + gw - 150 * u), yOf(TARGET) - 14 * u)
        }
      }
    }

    // ── device screen ─────────────────────────
    gfEl.textContent = f.toFixed(1)
    if (oled) {
      oled.classList.toggle('is-band', inBand && s.phase >= 2)
      oled.classList.toggle('is-done', s.phase === 3)
      if (oFill) oFill.style.width = `${Math.min(100, (f / 15) * 100)}%`
      if (oHold) oHold.style.width = `${s.hold * 100}%`
      if (oState) oState.textContent = ['READY', 'PRESS', 'HOLD', 'DONE'][s.phase]
      if (oMsg) oMsg.textContent = s.phase === 0 ? 'TARGET 10.0 GF' : s.phase === 1 ? `${(TARGET - f).toFixed(1)} TO GO` : s.phase === 2 ? `HOLD ${(s.hold).toFixed(1)} S` : '✓ RECORDED'
    }
    if (s.phase !== shown) {
      shown = s.phase
      noteEl.textContent = STEPS[s.phase]
      steps.forEach((li, i) => li.classList.toggle('is-on', i <= s.phase))
    }
  }

  new ResizeObserver(resize).observe(canvas)
  resize()
  return { setProgress(v: number) { p = Math.max(0, Math.min(1, v)); draw() } }
}
