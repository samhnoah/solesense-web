// The app talks to one Device, whatever carries it: the simulator, a USB cable
// to the bench firmware (Chrome and Edge on a computer), Bluetooth on Chrome and
// Edge, and Wi-Fi in the phone app (phase 3).
// Every command the screens can send is listed in docs/DEVICE_PROTOCOL.md.

import { BLE_FORCE_CHAR, BLE_SERVICE, bleSupported } from '../test/source'
import { db, save } from './store'
import { SerialLink, serialSupported } from './serial'
import type { Force } from './store'

export type Link = 'sim' | 'usb' | 'ble' | 'wifi'
export type Command = 'setTarget' | 'vibrate' | 'stopVibrate' | 'tare' | 'calibrate' | 'identify' | 'syncSd' | 'status'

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
  private holding = false
  private raf = 0
  private last = 0
  private vibTimer = 0
  private gatt: BluetoothRemoteGATTServer | null = null
  private usb: SerialLink | null = null
  private listeners = new Set<Listener>()

  readonly bleSupported = bleSupported
  readonly usbSupported = serialSupported

  on(fn: Listener): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  private emit() { this.listeners.forEach((fn) => fn()) }

  /** Firmware commands for the USB link (sole-sense/firmware/README.md). */
  private static USB: Partial<Record<Command, (arg?: string) => string>> = {
    tare: () => 't', status: () => 's', calibrate: (a) => `p ${a}`, syncSd: () => 'g',
  }

  private send(cmd: Command, arg?: string): boolean {
    let ok = this.link === 'sim'
    let note: string | undefined
    if (this.link === 'usb') {
      const f = Device.USB[cmd]
      if (f) { void this.usb?.send(f(arg)); ok = true; note = f(arg) }
      else note = 'not in firmware v0'
    } else if (!ok) note = 'protocol v2' // Bluetooth v1 carries force readings only
    this.log.unshift({ at: Date.now(), cmd, arg, ok, note })
    this.log = this.log.slice(0, 40)
    return ok
  }

  /** Raw firmware command over USB (calibration: l list, w save, x clear). */
  usbCommand(c: string): void {
    if (this.link !== 'usb') return
    void this.usb?.send(c)
    this.log.unshift({ at: Date.now(), cmd: 'device', arg: c, ok: true, note: c })
    this.emit()
  }

  async connectUsb(): Promise<void> {
    this.error = ''
    if (!serialSupported) { this.error = 'unsupported'; this.emit(); return }
    this.connecting = true
    this.emit()
    const link = new SerialLink({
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
        this.emit()
      },
      onClose: () => this.onDisconnected(),
    })
    try {
      await link.open()
      this.usb = link
      this.link = 'usb'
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

  async connectBle(): Promise<void> {
    this.error = ''
    if (!bleSupported) { this.error = 'unsupported'; this.emit(); return }
    this.connecting = true
    this.emit()
    try {
      const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [BLE_SERVICE] }] })
      dev.addEventListener('gattserverdisconnected', this.onDisconnected)
      this.gatt = await dev.gatt!.connect()
      const ch = await (await this.gatt.getPrimaryService(BLE_SERVICE)).getCharacteristic(BLE_FORCE_CHAR)
      ch.addEventListener('characteristicvaluechanged', this.onForce)
      await ch.startNotifications()
      this.link = 'ble'
      db.device.name = dev.name || 'SoleSense'
      save()
    } catch {
      this.error = 'failed'
      this.onDisconnected()
    } finally {
      this.connecting = false
      this.emit()
    }
  }

  disconnect(): void { this.gatt?.disconnect(); void this.usb?.close(); this.onDisconnected() }

  private onForce = (e: Event) => {
    const v = (e.target as BluetoothRemoteGATTCharacteristic).value
    if (!v || v.byteLength < 4) return
    const gf = v.getFloat32(0, true)
    if (Number.isFinite(gf)) { this.force = Math.max(0, gf); this.emit() }
  }

  private onDisconnected = () => { this.gatt = null; this.usb = null; this.link = 'sim'; this.force = 0; this.uncalibrated = false; this.emit() }
}

export const device = new Device()
