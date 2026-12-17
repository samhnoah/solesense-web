// Bluetooth Low Energy link to the bench firmware (v0.3 and later). The
// firmware advertises as "SoleSense" and carries the same text protocol as the
// USB cable over the Nordic UART service (NUS, a de facto serial-over-Bluetooth
// profile Nordic Semiconductor published around 2012): we write commands to RX
// and get text back as notifications on TX. Works in Chrome and Edge on a
// computer and on Android; iPhone Safari has no Web Bluetooth.

import { parseLine } from './wire'
import type { Wire, WireHandlers } from './wire'

export const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e' // app -> device
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e' // device -> app
const CHUNK = 20 // fits the default 23-byte BLE packet

export class BleLink implements Wire {
  name = 'SoleSense'
  private rx: BluetoothRemoteGATTCharacteristic | null = null
  private dev: BluetoothDevice | null = null
  private closing = false
  private buf = ''
  private decoder = new TextDecoder()
  private queue: Promise<void> = Promise.resolve()

  constructor(private h: WireHandlers) {}

  async open(): Promise<void> {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [NUS_SERVICE] }] })
    this.dev = dev
    this.name = dev.name || 'SoleSense'
    dev.addEventListener('gattserverdisconnected', () => { if (!this.closing) this.h.onClose() })
    const gatt = await dev.gatt!.connect()
    const svc = await gatt.getPrimaryService(NUS_SERVICE)
    this.rx = await svc.getCharacteristic(NUS_RX)
    const tx = await svc.getCharacteristic(NUS_TX)
    tx.addEventListener('characteristicvaluechanged', this.onData)
    await tx.startNotifications()
    await this.send('s')
  }

  private onData = (e: Event) => {
    const v = (e.target as BluetoothRemoteGATTCharacteristic).value
    if (!v) return
    this.buf += this.decoder.decode(v, { stream: true })
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (line) parseLine(line, this.h)
    }
  }

  /** Commands are queued so two quick clicks never interleave their bytes. */
  send(cmd: string): Promise<void> {
    const bytes = new TextEncoder().encode(cmd + '\n')
    this.queue = this.queue.then(async () => {
      if (!this.rx) return
      for (let i = 0; i < bytes.length; i += CHUNK) await this.rx.writeValue(bytes.slice(i, i + CHUNK))
    }).catch(() => { /* link lost: onClose follows */ })
    return this.queue
  }

  async close(): Promise<void> {
    this.closing = true
    try { this.dev?.gatt?.disconnect() } catch { /* ignore */ }
    this.rx = null
  }
}
