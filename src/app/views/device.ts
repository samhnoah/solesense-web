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
                ${on ? `<button class="btn" data-dis>${tx('device.disconnect')}</button>` : device.bleSupported ? `<button class="btn btn--solid" data-ble>${device.connecting ? tx('test.connecting') : tx('device.connectBle')}</button>` : ''}
                <button class="btn" disabled title="${tx('device.wifiSoon')}">${tx('device.connectWifi')}</button>
              </div>
            </div>
            ${on ? '' : `<p class="banner" style="margin-top:16px">${tx('device.simHelp')}</p>`}
            ${!device.bleSupported ? `<p class="muted" style="margin-top:10px;font-size:15px">${tx('test.bleNo')} ${tx('device.wifiSoon')}</p>` : ''}
            ${device.error === 'failed' ? `<p class="muted" style="margin-top:10px">${tx('test.bleFail')}</p>` : ''}
          </section>
          <section class="panel">
            <dl class="kv">
              <dt>${tx('device.battery')}</dt><dd><span class="battery"><i><u style="width:${Math.max(4, d.battery * 0.26)}px"></u></i>${fmtNum(d.battery)}%</span></dd>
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
            <div class="meter"><div class="meter__read"><b class="num" data-read dir="ltr">${fmtNum(device.force, 1)}</b><span>gf</span></div>
              <div class="meter__bar"><div class="meter__fill" data-fill style="width:0"></div></div></div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
              ${on ? '' : `<button class="btn hold-btn" data-press>${tx('test.holdSim')}</button>`}
              <button class="btn" data-tare>${tx('device.tare')}</button>
              <button class="btn" data-vib>${ico.wave}${tx('device.vibrate')}</button>
            </div>
          </section>
          <section class="panel">
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <button class="btn" data-sync>${tx('device.syncNow')}</button>
              <button class="btn" data-cal>${tx('device.calibrate')}</button>
              <button class="btn" data-id title="${tx('device.identifyHelp')}">${tx('device.identify')}</button>
            </div>
            <p class="muted" style="margin-top:12px;font-size:15px">${tx('device.calHelp')}</p>
          </section>
          <section class="panel"><div class="panel__head"><h2>${tx('device.log')}</h2></div>
            ${device.log.length ? `<ul class="rows" dir="ltr" style="font-family:var(--mono);font-size:13px">${device.log.slice(0, 12).map((l) => `<li style="grid-template-columns:auto 1fr auto;padding:8px 0"><span class="muted">${new Date(l.at).toLocaleTimeString('en-GB')}</span><span>${esc(l.cmd)}${l.arg ? ` <span class="muted">${esc(l.arg)}</span>` : ''}</span><span class="tag ${l.ok ? 'tag--ok' : 'tag--warn'}">${l.ok ? 'sim ok' : esc(l.note ?? '')}</span></li>`).join('')}</ul>` : `<p class="empty">${tx('device.logEmpty')}</p>`}
          </section>
        </div>
      </div>`
    bind()
  }
  const bind = () => {
    el.querySelector('[data-ble]')?.addEventListener('click', async () => { await device.connectBle(); draw() })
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
  const off = device.on(() => {
    const r = el.querySelector<HTMLElement>('[data-read]')
    const f = el.querySelector<HTMLElement>('[data-fill]')
    if (r) r.textContent = fmtNum(device.force, 1)
    if (f) f.style.width = `${Math.min(100, (device.force / 16) * 100)}%`
  })
  draw()
  return () => { off(); device.hold(false) }
}
