import { ago, fmtDate, fmtNum, t } from '../i18n'
import { db } from '../store'
import { device } from '../device'
import { esc, ico, toast, tx } from '../ui'

export function deviceView(el: HTMLElement): () => void {
  const draw = () => {
    const d = db.device
    const on = device.link !== 'sim'
    el.innerHTML = `
      <div class="head"><div><span class="label">${tx('device.label')}</span><h1 class="display">${tx('device.title')}</h1></div></div>
      <div class="grid grid--patient">
        <div class="stack">
          <section class="panel">
            <div class="dev-hero">
              <span class="dev-hero__dot${on ? ' is-on' : ''}">${ico.device}</span>
              <div><b style="font-weight:500;font-size:20px">${esc(d.name)}</b><br><span class="muted">${on ? tx('device.connected') : tx('device.sim')}</span></div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${on ? `<button class="btn" data-dis>${tx('device.disconnect')}</button>` : `
                  ${device.usbSupported ? `<button class="btn btn--solid" data-usb>${device.connecting ? tx('test.connecting') : tx('device.connectUsb')}</button>` : ''}
                  ${device.bleSupported ? `<button class="btn" data-ble>${tx('device.connectBle')}</button>` : ''}`}
              </div>
            </div>
            ${on ? '' : `<p class="banner" style="margin-top:16px">${tx('device.simHelp')}</p><p class="muted" style="margin-top:10px;font-size:15px">${device.usbSupported ? tx('device.usbHelp') : tx('device.usbNo')} ${tx('device.wifiSoon')}</p>`}
            ${device.isFw && device.uncalibrated ? `<p class="banner banner--bad" style="margin-top:16px">${tx('device.uncal')}</p>` : ''}
            ${device.error === 'failed' ? `<p class="muted" style="margin-top:10px">${tx('test.bleFail')}</p>` : ''}
          </section>
          <section class="panel">
            <dl class="kv">
              <dt>${tx('device.battery')}</dt><dd>${device.isFw ? '—' : `<span class="battery"><i><u style="width:${Math.max(4, d.battery * 0.26)}px"></u></i>${fmtNum(d.battery)}%</span>`}</dd>
              <dt>${tx('device.head')}</dt><dd>${tx(`device.${d.head}`)}</dd>
              <dt>${tx('device.cassette')}</dt><dd>${tx(`device.${d.cassette}`)}</dd>
              <dt>${tx('device.firmware')}</dt><dd>${esc(d.firmware)}</dd>
              <dt>${tx('device.serial')}</dt><dd dir="ltr" style="text-align:start">${esc(d.serial)}</dd>
              <dt>${tx('device.calibration')}</dt><dd>${esc(fmtDate(d.calibratedAt))} <span class="muted">· ${esc(ago(d.calibratedAt))}</span></dd>
              <dt>${tx('device.sd')}</dt><dd>${fmtNum(d.sdRecords)}</dd>
              <dt>${tx('device.sync')}</dt><dd>${esc(ago(d.lastSync))}</dd>
            </dl>
          </section>
        </div>
        <div class="stack">
          <section class="panel">
            <div class="panel__head"><h2>${tx('device.live')}</h2><span class="label">${tx(`device.${d.head}`)}</span></div>
            <div class="meter"><div class="meter__read"><b class="num" data-read dir="ltr">${fmtNum(device.force, 1)}</b><span>gf</span>${device.isFw ? `<span class="muted" style="margin-inline-start:auto">${tx('device.dmv')} <span data-dmv dir="ltr">${fmtNum(device.dmv, 1)}</span> mV</span>` : ''}</div>
              <div class="meter__bar"><div class="meter__fill" data-fill style="width:0"></div></div></div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
              ${on ? '' : `<button class="btn hold-btn" data-press>${tx('test.holdSim')}</button>`}
              <button class="btn" data-tare>${tx('device.tare')}</button>
            </div>
          </section>
          <section class="panel">
            <div class="panel__head"><h2>${tx('cal.title')}</h2></div>
            <p style="font-size:15px">${tx('cal.intro')}</p>
            <div style="margin-top:14px"><a class="btn btn--solid" href="#/calibrate">${tx('cal.open')}</a></div>
          </section>
          ${device.isFw ? `<form class="panel" data-calform novalidate>
            <div class="panel__head"><h2>${tx('device.calTitle')}</h2></div>
            <p style="font-size:15px">${tx('device.calSteps')}</p>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:start">
              <button type="button" class="btn" data-tare2>${tx('device.tare')}</button>
              <label class="field" style="flex:1 1 140px"><span class="sr">${tx('device.calLoad')}</span><input type="number" name="gf" step="0.1" min="0.1" inputmode="decimal" placeholder="${tx('device.calLoad')}" dir="ltr"><span class="err" hidden></span></label>
              <button type="submit" class="btn btn--solid">${tx('device.calAdd')}</button>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
              <button type="button" class="btn btn--sm" data-cmd="l">${tx('device.calList')}</button>
              <button type="button" class="btn btn--sm" data-cmd="w">${tx('device.calSave')}</button>
            </div>
          </form>` : ''}
          <section class="panel">
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <button class="btn" data-sync>${tx('device.syncNow')}</button>
              ${device.isFw ? '' : `<button class="btn" data-cal>${tx('device.calibrate')}</button>`}
              <button class="btn" data-id title="${tx('device.identifyHelp')}">${tx('device.identify')}</button>
            </div>
            ${device.isFw ? '' : `<p class="muted" style="margin-top:12px;font-size:15px">${tx('device.calHelp')}</p>`}
          </section>
          <section class="panel"><div class="panel__head"><h2>${tx(device.isFw ? 'device.messages' : 'device.log')}</h2></div>
            ${device.log.length ? `<ul class="rows" dir="ltr" style="font-family:var(--mono);font-size:13px">${device.log.slice(0, 14).map((l) => `<li style="grid-template-columns:auto 1fr auto;padding:8px 0"><span class="muted">${new Date(l.at).toLocaleTimeString('en-GB')}</span><span>${l.cmd === 'device' ? esc(l.note ?? '') : `${esc(l.cmd)}${l.arg ? ` <span class="muted">${esc(l.arg)}</span>` : ''}`}</span>${l.cmd === 'device' ? '<span></span>' : `<span class="tag ${l.ok ? 'tag--ok' : 'tag--warn'}">${l.ok ? (device.isFw ? 'sent' : 'sim ok') : esc(l.note ?? '')}</span>`}</li>`).join('')}</ul>` : `<p class="empty">${tx('device.logEmpty')}</p>`}
          </section>
        </div>
      </div>`
    bind()
  }
  const bind = () => {
    el.querySelector('[data-ble]')?.addEventListener('click', async () => { await device.connectBle(); draw() })
    el.querySelector('[data-usb]')?.addEventListener('click', async () => { await device.connectUsb(); draw() })
    el.querySelector('[data-tare2]')?.addEventListener('click', () => { device.tare(); toast(t('device.tared')); draw() })
    el.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((b) => b.addEventListener('click', () => { device.usbCommand(b.dataset.cmd!); draw() }))
    const cal = el.querySelector<HTMLFormElement>('[data-calform]')
    cal?.addEventListener('submit', (e) => {
      e.preventDefault()
      const inp = cal.querySelector<HTMLInputElement>('input[name=gf]')!
      const err = cal.querySelector<HTMLElement>('.err')!
      const gf = Number(inp.value)
      if (!(gf > 0)) { err.textContent = t('device.calBad'); err.hidden = false; inp.focus(); return }
      device.calibrate(gf)
      toast(t('device.calAdded', { gf: fmtNum(gf, 1) }))
      draw()
    })
    cal?.addEventListener('input', () => { cal.querySelector<HTMLElement>('.err')!.hidden = true })
    el.querySelector('[data-dis]')?.addEventListener('click', () => { device.disconnect(); draw() })
    el.querySelector('[data-tare]')?.addEventListener('click', () => { device.tare(); toast(t('device.tared')); draw() })
    el.querySelector('[data-vib]')?.addEventListener('click', () => { void device.vibrate(1500).then(draw); draw() })
    el.querySelector('[data-sync]')?.addEventListener('click', () => { const n = device.syncSd(); toast(t('device.synced', { n: fmtNum(n) })); draw() })
    el.querySelector('[data-cal]')?.addEventListener('click', () => { device.calibrate(); toast(t('device.calibrated')); draw() })
    el.querySelector('[data-id]')?.addEventListener('click', () => { device.identify(); draw() })
    const pb = el.querySelector<HTMLElement>('[data-press]')
    if (pb) {
      device.setTarget(10)
      const up = () => { pb.classList.remove('is-down'); device.hold(false) }
      pb.addEventListener('pointerdown', (e) => { e.preventDefault(); pb.classList.add('is-down'); device.hold(true) })
      pb.addEventListener('pointerup', up); pb.addEventListener('pointerleave', up); pb.addEventListener('pointercancel', up)
    }
  }
  let logLen = device.log.length
  const off = device.on(() => {
    if (device.log.length !== logLen && !el.querySelector('input:focus')) { logLen = device.log.length; draw(); return }
    const r = el.querySelector<HTMLElement>('[data-read]')
    const f = el.querySelector<HTMLElement>('[data-fill]')
    if (r) r.textContent = fmtNum(device.force, 1)
    const dm = el.querySelector<HTMLElement>('[data-dmv]')
    if (dm) dm.textContent = fmtNum(device.dmv, 1)
    if (f) f.style.width = `${Math.min(100, (device.force / 16) * 100)}%`
  })
  draw()
  return () => { off(); device.hold(false) }
}
