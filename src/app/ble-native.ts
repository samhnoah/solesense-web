// Bluetooth Low Energy inside the phone app (Capacitor). The Android and iPhone
// web views have no Web Bluetooth, so the app uses the Capacitor BLE plugin
// instead. Same Nordic UART service, same text protocol as src/app/ble.ts.

import { parseLine } from './wire'
import type { Wire, WireHandlers } from './wire'

const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e' // app -> device
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e' // device -> app
const CHUNK = 20

/** True inside the Capacitor phone app. */
export const isNative: boolean = typeof window !== 'undefined'
  && !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()

export class NativeBleLink implements Wire {
  name = 'SoleSense'
  private id = ''
  private closing = false
  private buf = ''
  private decoder = new TextDecoder()
  private queue: Promise<void> = Promise.resolve()
  private ble!: typeof import('@capacitor-community/bluetooth-le').BleClient

  constructor(private h: WireHandlers) {}

  async open(): Promise<void> {
    const { BleClient } = await import('@capacitor-community/bluetooth-le')
    this.ble = BleClient
    await BleClient.initialize({ androidNeverForLocation: true })
    if (!(await BleClient.isEnabled())) {
      try { await BleClient.requestEnable() } catch { /* declined */ }
      if (!(await BleClient.isEnabled())) throw new Error('Bluetooth is off on this phone. Turn it on, then connect again.')
    }
    const dev = await BleClient.requestDevice({ services: [NUS_SERVICE] })
    this.id = dev.deviceId
    this.name = dev.name || 'SoleSense'
    await BleClient.connect(this.id, () => { if (!this.closing) this.h.onClose() })
    await BleClient.startNotifications(this.id, NUS_SERVICE, NUS_TX, (v) => this.onData(v))
    await this.send('s')
  }

  private onData(v: DataView): void {
    this.buf += this.decoder.decode(v, { stream: true })
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (line) parseLine(line, this.h)
    }
  }

  send(cmd: string): Promise<void> {
    const bytes = new TextEncoder().encode(cmd + '\n')
    this.queue = this.queue.then(async () => {
      if (!this.id) return
      for (let i = 0; i < bytes.length; i += CHUNK) {
        const part = bytes.slice(i, i + CHUNK)
        await this.ble.write(this.id, NUS_SERVICE, NUS_RX, new DataView(part.buffer, part.byteOffset, part.byteLength))
      }
    }).catch(() => { /* link lost: onClose follows */ })
    return this.queue
  }

  async close(): Promise<void> {
    this.closing = true
    try { await this.ble?.disconnect(this.id) } catch { /* ignore */ }
    this.id = ''
  }
}
