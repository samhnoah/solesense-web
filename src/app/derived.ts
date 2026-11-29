import { dueDate, riskOf, summarize, type Risk } from './rules'
import { db, lastTest, testsOf, type Patient } from './store'
import { fmtNum, t } from './i18n'
import { esc } from './ui'

export interface Status {
  risk: Risk | null
  padUnknown: boolean
  last?: ReturnType<typeof lastTest>
  due: Date | null
  /** Positive when overdue, negative when due in the future. */
  overdueDays: number | null
}

export function status(p: Patient): Status {
  const last = lastTest(p.id)
  const r = riskOf(p, last)
  const due = dueDate(p, last)
  const overdueDays = due ? Math.floor((Date.now() - due.getTime()) / 86400000) : null
  return { risk: r.risk, padUnknown: r.padUnknown, last, due, overdueDays }
}

export function riskChip(risk: Risk | null): string {
  const k = risk == null ? 'na' : String(risk)
  const label = risk == null ? t('risk.shortNa') : t(`risk.short${risk}`)
  return `<span class="risk risk--${k}"><i></i>${esc(label)}</span>`
}

export function dueText(s: Status): string {
  if (s.overdueDays == null) return `<span class="tag">${esc(t('dash.noTest'))}</span>`
  if (s.overdueDays > 0) return `<span class="tag tag--bad">${esc(t('dash.overdue', { n: fmtNum(s.overdueDays) }))}</span>`
  if (s.overdueDays === 0) return `<span class="tag tag--warn">${esc(t('dash.dueToday'))}</span>`
  const n = -s.overdueDays
  return `<span class="tag${n <= 14 ? ' tag--warn' : ''}">${esc(t('dash.dueIn', { n: fmtNum(n) }))}</span>`
}

export interface AttentionItem { p: Patient; why: string; level: 'bad' | 'warn'; at: string }

/** Why a patient needs attention, most urgent first: unread alerts, then overdue or never tested. */
export function attention(patients: Patient[]): AttentionItem[] {
  const out: AttentionItem[] = []
  for (const p of patients) {
    const alerts = db.alerts.filter((a) => a.patientId === p.id && !a.read)
    const kinds = new Set(alerts.map((a) => a.kind))
    const at = alerts[0]?.at ?? ''
    if (kinds.has('wound')) { out.push({ p, why: t('dash.why.wound'), level: 'bad', at }); continue }
    if (kinds.has('newLoss')) { out.push({ p, why: t('dash.why.newLoss'), level: 'bad', at }); continue }
    if (kinds.has('riskUp')) { out.push({ p, why: t('dash.why.riskUp'), level: 'bad', at }); continue }
    const s = status(p)
    if (s.overdueDays != null && s.overdueDays > 0) out.push({ p, why: t('dash.why.overdue', { n: fmtNum(s.overdueDays) }), level: 'warn', at: '' })
    else if (!s.last) out.push({ p, why: t('dash.why.never'), level: 'warn', at: '' })
  }
  return out.sort((a, b) => (a.level === b.level ? b.at.localeCompare(a.at) : a.level === 'bad' ? -1 : 1))
}

/** Points for the trend chart: per test, spots felt at 10 gf and vibration felt (each out of 8). */
export function trend(pid: string) {
  return testsOf(pid).slice().reverse().map((x) => {
    const s = summarize(x)
    return { at: x.at, felt: s.felt10, tested: s.tested, vib: s.vibTested - s.vibMissed, vibTested: s.vibTested }
  })
}

export function age(p: Patient): number | null { return p.birthYear ? new Date().getFullYear() - p.birthYear : null }
