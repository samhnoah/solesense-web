// The app talks to one Device, whatever carries it: the simulator, a USB cable
// to the bench firmware (Chrome and Edge on a computer), Bluetooth on Chrome and
// Edge, and Wi-Fi in the phone app (phase 3).
// Every command the screens can send is listed in docs/DEVICE_PROTOCOL.md.

import { bleSupported } from '../test/source'
import { db, save } from './store'
import { SerialLink, serialSupported } from './serial'
import { BleLink } from './ble'
import { NativeBleLink, isNative } from './ble-native'
import type { Wire, WireHandlers } from './wire'
import type { Force } from './store'

export type Link = 'sim' | 'usb' | 'ble' | 'wifi'
export type Command = 'setTarget' | 'vibrate' | 'stopVibrate' | 'tare' | 'calibrate' | 'identify' | 'syncSd' | 'status'

/** Result of one spot on the device test: 1 felt, 0 not felt, 2 skipped. */
export type SpotValue = 0 | 1 | 2
export type RunPhase = 'switchFil' | 'switchLeg' | 'press' | 'reached' | 'ask' | 'zero' | 'done' | 'stopped'
/** The device-driven test as the firmware reports it (`@` events). f: 0..2 = 1, 10, 75 gf. l: 0 right, 1 left. s: spot 1..4. */
export interface Run {
  legs: number
  fil: number
  total: number
  phase: RunPhase
  step: { f: number; l: number; s: number; n: number } | null
  switchTo: { fil?: number; leg?: number } | null
  results: Record<string, { v: SpotValue; gf: number }>
  lastGf: number
  startedAt: number
  /** Filament in use now (0..2), kept across foot switches. */
  fNow: number
  /** Per filament (firmware v0.4.6 `@mode`): auto = the device detects the press itself; false = click mode,
   *  the filament is lighter than the sensor can see, so the clinician confirms when it bends. floor: smallest gf the sensor tells from noise. */
  mode: Record<number, { auto: boolean; floor: number }>
}
export const runKey = (f: number, l: number, s: number) => `${f}-${l}-${s}`
export const FIL_GF = [1, 10, 75] as const

export interface LogEntry { at: number; cmd: Command | 'device'; arg?: string; ok: boolean; note?: string }

type Listener = () => void

class Device {
  link: Link = 'sim'
  force = 0
  target: Force = 10
  vibrating = false
  connecting = false
  error: '' | 'unsupported' | 'failed' = ''
  /** USB: the firmware sends no gf until it has a calibration table. */
  uncalibrated = false
  /** USB: change in Hall output from tare, mV. */
  dmv = 0
  log: LogEntry[] = []
  /** Test options held on the device (firmware v0.4): feet 1 right, 2 left, 3 both; filaments 1, 2, 4 = 1, 10, 75 gf. */
  cfg = { legs: 3, fil: 7 }
  /** Bluetooth switch on the device (from `@cfg bt=`). */
  btOn = true
  /** Device id / address reported by the browser, phone or device. */
  linkId = ''
  /** Firmware version the device reports. */
  fwVersion = ''
  private calIn: { n: number; ok: boolean; pts: { gf: number; dmv: number }[] } | null = null
  /** Set when the app put its saved calibration back onto the device. */
  calRestored = false
  /** What the device screen is showing: home, settings, test, cal. */
  devState = 'home'
  run: Run | null = null
  private eventListeners = new Set<(name: string, kv: Record<string, string>) => void>()
  private holding = false
  private raf = 0
  private last = 0
  private vibTimer = 0
  private wire: Wire | null = null
  private lineListeners = new Set<(line: string) => void>()
  private listeners = new Set<Listener>()

  /** True when a real device (USB cable or Bluetooth) is connected. */
  get isFw(): boolean { return this.link === 'usb' || this.link === 'ble' }

  readonly bleSupported = bleSupported
  readonly usbSupported = serialSupported

  on(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  /** Every `#` message line the firmware sends, as it arrives. */
  onLine(fn: (line: string) => void): () => void { this.lineListeners.add(fn); return () => this.lineListeners.delete(fn) }
  /** Every `@` event from the device, after the device model has been updated. */
  onEvent(fn: (name: string, kv: Record<string, string>) => void): () => void { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn) }
  private emit() { this.listeners.forEach((fn) => fn()) }

  /** Firmware commands for the USB link (sole-sense/firmware/README.md). */
  private static USB: Partial<Record<Command, (arg?: string) => string>> = {
    tare: () => 't', status: () => 's', calibrate: (a) => `p ${a}`, syncSd: () => 'g',
  }

  private send(cmd: Command, arg?: string): boolean {
    let ok = this.link === 'sim'
    let note: string | undefined
    if (this.isFw) {
      const f = Device.USB[cmd]
      if (f) { void this.wire?.send(f(arg)); ok = true; note = f(arg) }
      else note = 'not in firmware v0'
    } else if (!ok) note = 'protocol v2' // Bluetooth v1 carries force readings only
    this.log.unshift({ at: Date.now(), cmd, arg, ok, note })
    this.log = this.log.slice(0, 40)
    return ok
  }

  /** Raw firmware command over USB or Bluetooth (l list, w save, x clear, P <gf> replace a point). */
  usbCommand(c: string): void {
    if (!this.isFw) return
    void this.wire?.send(c)
    this.log.unshift({ at: Date.now(), cmd: 'device', arg: c, ok: true, note: c })
    this.emit()
  }

  private handlers(): WireHandlers {
    return {
      onReading: (gf, dmv) => {
        this.dmv = dmv
        this.uncalibrated = gf === null
        this.force = gf === null ? 0 : Math.max(0, gf)
        this.emit()
      },
      onMessage: (line) => {
        this.log.unshift({ at: Date.now(), cmd: 'device', ok: true, note: line })
        this.log = this.log.slice(0, 60)
        const head = line.match(/head[=:]\s*(\w+)/i)
        if (head) { db.device.head = /vib/i.test(head[1]) ? 'vibration' : 'pressure'; save() }
        this.lineListeners.forEach((fn) => fn(line))
        this.emit()
      },
      onEvent: (name, kv) => { this.applyEvent(name, kv); this.eventListeners.forEach((fn) => fn(name, kv)); this.emit() },
      onClose: () => this.onDisconnected(),
    }
  }

  private applyEvent(name: string, kv: Record<string, string>): void {
    const n = (k: string) => Number(kv[k])
    const r = this.run
    switch (name) {
      case 'cfg': if ('legs' in kv) this.cfg = { legs: n('legs'), fil: n('fil') }; if ('bt' in kv) this.btOn = n('bt') !== 0; break
      case 'cal': this.calIn = { n: n('n'), ok: n('ok') === 1, pts: [] }; if (this.calIn.n === 0) this.calLost(); break
      case 'calpt':
        if (this.calIn) {
          this.calIn.pts.push({ gf: n('gf'), dmv: n('dmv') })
          if (this.calIn.pts.length === this.calIn.n && this.calIn.ok) { db.device.calBackup = this.calIn.pts; db.device.calibratedAt = new Date().toISOString(); save(); this.uncalibrated = false }
        }
        break
      case 'link': this.linkId = kv.id ?? ''; this.fwVersion = kv.fw ?? ''; break
      case 'state': this.devState = kv.state ?? Object.keys(kv)[0] ?? 'home'; break
      case 'start':
        this.run = { legs: n('legs'), fil: n('fil'), total: n('of'), phase: 'switchFil', step: null, switchTo: null, results: {}, lastGf: 0, startedAt: Date.now(), fNow: 0, mode: {} }
        break
      case 'switch':
        if (r) { r.step = null; if ('fil' in kv) { r.phase = 'switchFil'; r.switchTo = { fil: n('fil') }; r.fNow = n('fil') } else { r.phase = 'switchLeg'; r.switchTo = { leg: n('leg') } } }
        break
      case 'step': if (r) { r.phase = 'press'; r.switchTo = null; r.step = { f: n('f'), l: n('l'), s: n('s'), n: n('n') }; r.fNow = n('f'); r.total = n('of') } break
      case 'reached': if (r) { r.phase = 'reached'; r.lastGf = n('gf') } break
      case 'ask': if (r) r.phase = 'ask'; break
      case 'mode': if (r) r.mode[n('fil')] = { auto: n('auto') === 1, floor: n('floor') }; break
      case 'zero': if (r) r.phase = 'zero'; break
      case 'result': if (r) r.results[runKey(n('f'), n('l'), n('s'))] = { v: n('v') as SpotValue, gf: n('gf') }; break
      case 'done': if (r) r.phase = 'done'; break
      case 'stop': if (r) r.phase = 'stopped'; break
    }
  }

  /** Change the test options on the device (feet bits, filament bits). The device answers with its own `@cfg`. */
  setConfig(legs: number, fil: number): void {
    if (!this.isFw || legs < 1 || fil < 1) return
    this.cfg = { legs, fil }
    void this.wire?.send(`S ${legs} ${fil}`)
    this.emit()
  }
  /** The device reports an empty calibration table: put back the copy this app saved, if it has one. */
  private calLost(): void {
    const pts = db.device.calBackup
    if (!this.isFw || !pts || pts.length === 0) return
    void (async () => {
      await this.wire?.send('x')
      for (const p of pts) await this.wire?.send(`A ${p.gf} ${p.dmv}`)
      await this.wire?.send('w')
      this.calRestored = true
      this.emit()
    })()
  }
  /** Switch Bluetooth off on the device. The link drops; turn it on again from the device's Settings. */
  bluetoothOff(): void { if (this.isFw) void this.wire?.send('B 0') }
  /** Ask the device to drop this link, then close it here too. */
  disconnectFromDevice(): void { if (this.isFw) void this.wire?.send('D'); setTimeout(() => this.disconnect(), 250) }
  /** Start the test on the device. Same as choosing Start test on its screen. */
  startTest(): void {
    // Show the run at once; the device's own `@start` replaces this as soon as it answers.
    this.run = { legs: this.cfg.legs, fil: this.cfg.fil, total: 0, phase: 'switchFil', step: null, switchTo: null, results: {}, lastGf: 0, startedAt: Date.now(), fNow: 0, mode: {} }
    this.fwCmd('T')
    this.emit()
    const mine = this.run
    setTimeout(() => {
      if (this.run === mine && this.devState === 'home') { this.run = null; this.emit(); this.startNoAnswer?.() }
    }, 2500)
  }
  /** Called when the device did not start a test after Start (set by the Run page). */
  startNoAnswer?: () => void
  /** Answer "felt it?" for the spot the device is asking about. */
  answer(felt: boolean): void { this.fwCmd(felt ? 'Y' : 'N') }
  /** Continue after a filament or foot switch, or skip the current spot. */
  next(): void { this.fwCmd('K') }
  /** "It bent": the clinician saw the filament bend. Confirms the press (click mode, or when the sensor misses it). */
  bent(): void { this.fwCmd('R') }
  stopTest(): void { this.fwCmd('Q') }
  clearRun(): void { this.run = null; this.emit() }
  private fwCmd(c: string): void { if (this.isFw) void this.wire?.send(c) }

  async connectUsb(): Promise<void> {
    this.error = ''
    if (!serialSupported) { this.error = 'unsupported'; this.emit(); return }
    this.connecting = true
    this.emit()
    const link = new SerialLink(this.handlers())
    try {
      await link.open()
      this.wire = link
      this.link = 'usb'
      setTimeout(() => void this.wire?.send('C Web app (USB)'), 300)
      setTimeout(() => void this.wire?.send('G'), 500)
      db.device.name = 'SoleSense (USB)'
      db.device.firmware = 'solesense_pressure (bench)'
      save()
    } catch {
      this.error = 'failed'
    } finally {
      this.connecting = false
      this.emit()
    }
  }

  /** Bluetooth Low Energy to firmware v0.3+ (Nordic UART service). */
  async connectBle(): Promise<void> {
    this.error = ''
    if (!bleSupported) { this.error = 'unsupported'; this.emit(); return }
    this.connecting = true
    this.emit()
    const link: BleLink | NativeBleLink = isNative ? new NativeBleLink(this.handlers()) : new BleLink(this.handlers())
    try {
      await link.open()
      this.wire = link
      this.link = 'ble'
      setTimeout(() => void this.wire?.send(`C ${isNative ? 'Phone app' : 'Web app'}`), 450)
      setTimeout(() => void this.wire?.send('G'), 700)
      db.device.name = `${link.name} (Bluetooth)`
      db.device.firmware = 'solesense_pressure (bench)'
      save()
    } catch {
      this.error = 'failed'
      void link.close()
    } finally {
      this.connecting = false
      this.emit()
    }
  }

  setTarget(f: Force): void { this.target = f; this.send('setTarget', `${f}`) }

  /** Simulated press: while held, force eases toward the target with a little hand tremor. */
  hold(down: boolean): void {
    if (this.link !== 'sim') return
    this.holding = down
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick) }
  }

  private tick = (now: number) => {
    const dt = Math.min(0.05, (now - this.last) / 1000)
    this.last = now
    const s = now / 1000
    if (this.holding) {
      const k = this.target
      const goal = k * (1.012 + 0.03 * Math.sin(s * 6.3) + 0.014 * Math.sin(s * 17.1))
      this.force += (goal - this.force) * (1 - Math.exp(-dt * 2.8))
    } else {
      this.force *= Math.exp(-dt * 8)
      if (this.force < 0.02) this.force = 0
    }
    this.emit()
    if (this.holding || this.force > 0) this.raf = requestAnimationFrame(this.tick)
    else this.raf = 0
  }

  release(): void {
    this.holding = false
    if (this.link === 'sim' && !this.raf) { this.force = 0; this.emit() }
  }

  vibrate(ms = 2500): Promise<void> {
    this.send('vibrate', `128Hz ${ms}ms`)
    this.vibrating = true
    this.emit()
    clearTimeout(this.vibTimer)
    return new Promise((res) => {
      this.vibTimer = window.setTimeout(() => { this.vibrating = false; this.emit(); res() }, ms)
    })
  }

  stopVibrate(): void { clearTimeout(this.vibTimer); this.vibrating = false; this.send('stopVibrate'); this.emit() }

  setHead(h: 'pressure' | 'vibration'): void { db.device.head = h; save(); this.emit() }

  tare(): void { this.send('tare'); this.force = 0; this.emit() }

  calibrate(gf?: number): void {
    if (this.send('calibrate', gf != null ? String(gf) : undefined)) { db.device.calibratedAt = new Date().toISOString(); save() }
    this.emit()
  }

  identify(): void { this.send('identify'); this.emit() }

  /** Pull test records from the SD card. The simulated card holds only what the app already has. */
  syncSd(): number {
    this.send('syncSd')
    db.device.lastSync = new Date().toISOString()
    db.device.sdRecords = db.tests.length
    save()
    this.emit()
    return db.tests.length
  }

  disconnect(): void { void this.wire?.close(); this.onDisconnected() }

  private onDisconnected = () => { this.wire = null; this.link = 'sim'; this.fwVersion = ''; this.force = 0; this.uncalibrated = false; this.run = null; this.devState = 'home'; this.emit() }
}

export const device = new Device()
