// What a firmware link (USB cable or Bluetooth) looks like to the app. Both
// carry the same text protocol: `dmV:<n>,gf:<n>` readings at 20 Hz, `#` lines
// for messages, and one-letter commands ending in a newline.

export interface WireHandlers {
  /** over: the reading is past the top of the device's calibration table (gf is then the top value). */
  onReading(gf: number | null, dmv: number, over?: boolean): void
  onMessage(line: string): void
  onClose(): void
  /** Structured events from firmware v0.4: `@name key=value ...` */
  onEvent?(name: string, kv: Record<string, string>): void
}

export interface Wire {
  send(cmd: string): Promise<void>
  close(): Promise<void>
}

export function parseLine(line: string, h: WireHandlers): void {
  if (line.startsWith('@')) {
    const [name, ...rest] = line.slice(1).trim().split(/\s+/)
    const kv: Record<string, string> = {}
    for (const part of rest) { const i = part.indexOf('='); if (i > 0) kv[part.slice(0, i)] = part.slice(i + 1); else kv[part] = '1' }
    h.onEvent?.(name, kv)
    return
  }
  if (line.startsWith('#')) { h.onMessage(line.replace(/^#\s?/, '')); return }
  const m = line.match(/dmV:(-?[\d.]+)(?:,gf:(-?[\d.]+))?(,over:1)?/)
  if (m) h.onReading(m[2] !== undefined ? Number(m[2]) : null, Number(m[1]), !!m[3])
}
