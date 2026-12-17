// USB link to the bench firmware (sole-sense/firmware/solesense_pressure), over
// the Web Serial API in Chrome and Edge on a computer. The firmware streams
// `dmV:<n>,gf:<n>` lines at 20 Hz (or `dmV:<n>` alone before calibration),
// prints `#` lines for messages, and takes one-letter commands ending in a
// newline: t tare, p <gf> add a calibration point, l list, w save, s status.

interface SerialPortLike {
  open(o: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
}
interface SerialLike { requestPort(): Promise<SerialPortLike> }

export const serialSupported = typeof navigator !== 'undefined' && 'serial' in navigator

export interface SerialHandlers {
  onReading(gf: number | null, dmv: number): void
  onMessage(line: string): void
  onClose(): void
}

export class SerialLink {
  private port: SerialPortLike | null = null
  private reader: ReadableStreamDefaultReader<string> | null = null
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private closing = false

  constructor(private h: SerialHandlers) {}

  async open(): Promise<void> {
    const serial = (navigator as unknown as { serial: SerialLike }).serial
    this.port = await serial.requestPort()
    await this.port.open({ baudRate: 115200 })
    this.writer = this.port.writable!.getWriter()
    const decoder = new TextDecoderStream()
    void this.port.readable!.pipeTo(decoder.writable as unknown as WritableStream<Uint8Array>).catch(() => {})
    this.reader = decoder.readable.getReader()
    void this.loop()
    // The firmware streams readings from power-on; ask for one status line.
    await this.send('s')
  }

  private async loop(): Promise<void> {
    let buf = ''
    try {
      for (;;) {
        const { value, done } = await this.reader!.read()
        if (done) break
        buf += value
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (line) this.parse(line)
        }
      }
    } catch { /* port lost */ }
    if (!this.closing) this.h.onClose()
  }

  private parse(line: string): void {
    if (line.startsWith('#')) { this.h.onMessage(line.replace(/^#\s?/, '')); return }
    const m = line.match(/dmV:(-?[\d.]+)(?:,gf:(-?[\d.]+))?/)
    if (m) this.h.onReading(m[2] !== undefined ? Number(m[2]) : null, Number(m[1]))
  }

  async send(cmd: string): Promise<void> {
    if (!this.writer) return
    await this.writer.write(new TextEncoder().encode(cmd + '\n'))
  }

  async close(): Promise<void> {
    this.closing = true
    try { await this.reader?.cancel() } catch { /* ignore */ }
    try { this.writer?.releaseLock() } catch { /* ignore */ }
    try { await this.port?.close() } catch { /* ignore */ }
    this.port = null
  }
}
