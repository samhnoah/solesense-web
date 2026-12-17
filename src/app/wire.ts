// What a firmware link (USB cable or Bluetooth) looks like to the app. Both
// carry the same text protocol: `dmV:<n>,gf:<n>` readings at 20 Hz, `#` lines
// for messages, and one-letter commands ending in a newline.

export interface WireHandlers {
  onReading(gf: number | null, dmv: number): void
  onMessage(line: string): void
  onClose(): void
}

export interface Wire {
  send(cmd: string): Promise<void>
  close(): Promise<void>
}

export function parseLine(line: string, h: WireHandlers): void {
  if (line.startsWith('#')) { h.onMessage(line.replace(/^#\s?/, '')); return }
  const m = line.match(/dmV:(-?[\d.]+)(?:,gf:(-?[\d.]+))?/)
  if (m) h.onReading(m[2] !== undefined ? Number(m[2]) : null, Number(m[1]))
}
