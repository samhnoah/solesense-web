// ═══════════════════════════════════════════════════════════════
// CLINICAL RULES — DRAFT, FOR REVIEW BY THE SOLESENSE TEAM
//
// Everything the app concludes from a test lives in this file:
// how a site is graded, what counts as loss of protective sensation
// (LOPS), the IWGDF risk category, when the next test is due, and
// which alerts are raised. Suggestion wording lives in the message
// files under `advice`. Change the rules here, not in the screens.
//
// Source for the risk table: IWGDF 2023 prevention guideline
// (Bus et al., Diabetes Metab Res Rev 2024;40:e3651).
// ═══════════════════════════════════════════════════════════════

import type { Foot, Force, Patient, SiteKey, SiteResult, TestRecord } from './store'

export const FEET: Foot[] = ['right', 'left']
export const SITES: SiteKey[] = ['hallux', 'mth1', 'mth3', 'mth5']

/** Force band in gf a press must stay inside, and for how long, to count. */
export const BAND: Record<Force, { tol: number; holdMs: number }> = {
  1: { tol: 0.3, holdMs: 1000 },
  10: { tol: 1.5, holdMs: 1000 },
  75: { tol: 7.5, holdMs: 1000 },
}

/**
 * Order of presses at one site.
 * quick: 10 gf first; if felt, 1 gf (fine touch); if not felt, 75 gf (deep pressure). Two presses per site.
 * full: 10, 1 and 75 gf at every site. Three presses per site.
 */
export function nextForce(mode: 'quick' | 'full', f: Partial<Record<Force, boolean>>): Force | null {
  if (f[10] === undefined) return 10
  if (mode === 'quick') {
    if (f[10] && f[1] === undefined) return 1
    if (!f[10] && f[75] === undefined) return 75
    return null
  }
  if (f[1] === undefined) return 1
  if (f[75] === undefined) return 75
  return null
}

export type Grade = 'normal' | 'reduced' | 'lops' | 'absent' | 'untested'

/** Sensation grade at one site. */
export function grade(r?: SiteResult): Grade {
  if (!r || r.f[10] === undefined) return 'untested'
  if (r.f[10]) return r.f[1] === false ? 'reduced' : 'normal'
  return r.f[75] === false ? 'absent' : 'lops'
}

export interface Summary {
  /** Loss of protective sensation on either foot. */
  lops: boolean
  /** Sites tested / felt at 10 gf. */
  tested: number
  felt10: number
  vibTested: number
  vibMissed: number
  grades: Record<Foot, Record<SiteKey, Grade>>
}

/**
 * LOPS (team decision, review): any site where 10 gf is not felt,
 * or 128 Hz vibration not felt at the big toe of either foot.
 */
export function summarize(t: TestRecord): Summary {
  let tested = 0, felt10 = 0, vibTested = 0, vibMissed = 0
  let lops = false
  const grades = { right: {}, left: {} } as Summary['grades']
  for (const foot of FEET) for (const s of SITES) {
    const r = t.sites[foot]?.[s]
    const g = grade(r)
    grades[foot][s] = g
    if (g !== 'untested') { tested++; if (r!.f[10]) felt10++ }
    if (g === 'lops' || g === 'absent') lops = true
    if (r?.vib !== undefined) { vibTested++; if (!r.vib) { vibMissed++; if (s === 'hallux') lops = true } }
  }
  return { lops, tested, felt10, vibTested, vibMissed, grades }
}

export type Risk = 0 | 1 | 2 | 3

export interface RiskResult {
  risk: Risk | null
  /** PAD not yet assessed, so the category may be an underestimate. */
  padUnknown: boolean
  /** Months until the next screening, from the IWGDF table (shortest end of each range). */
  intervalMonths: number | null
  reasons: string[]
}

/** IWGDF 2023 risk category from the latest test and the patient's record. */
export function riskOf(p: Patient, t?: TestRecord): RiskResult {
  if (!t) return { risk: null, padUnknown: p.history.pad === 'unknown', intervalMonths: null, reasons: [] }
  const { lops } = summarize(t)
  const pad = p.history.pad === 'yes'
  const h = p.history
  const reasons: string[] = []
  if (lops) reasons.push('lops')
  if (pad) reasons.push('pad')
  if (h.deformity) reasons.push('deformity')
  if (h.ulcer) reasons.push('ulcer')
  if (h.amputation) reasons.push('amputation')
  if (h.esrd) reasons.push('esrd')
  let risk: Risk
  if (!lops && !pad) risk = 0
  else if (h.ulcer || h.amputation || h.esrd) risk = 3
  else if ((lops && pad) || (lops && h.deformity) || (pad && h.deformity)) risk = 2
  else risk = 1
  return { risk, padUnknown: h.pad === 'unknown', intervalMonths: INTERVAL[risk], reasons }
}

export const INTERVAL: Record<Risk, number> = { 0: 12, 1: 6, 2: 3, 3: 1 }

export function dueDate(p: Patient, t?: TestRecord): Date | null {
  if (!t) return null
  const r = riskOf(p, t)
  if (r.intervalMonths == null) return null
  const d = new Date(t.at)
  d.setMonth(d.getMonth() + r.intervalMonths)
  return d
}

export type AlertKind = 'wound' | 'newLoss' | 'riskUp'

/** Alerts raised for the patient's clinician when a new test is saved. */
export function alertsFor(p: Patient, t: TestRecord, previous?: TestRecord): AlertKind[] {
  const out: AlertKind[] = []
  if (t.wound) out.push('wound')
  const now = summarize(t)
  const before = previous ? summarize(previous) : null
  if (now.lops && (!before || !before.lops)) out.push('newLoss')
  else if (before && now.felt10 < before.felt10) out.push('newLoss')
  const rNow = riskOf(p, t).risk
  const rBefore = previous ? riskOf(p, previous).risk : null
  if (rNow != null && rBefore != null && rNow > rBefore) out.push('riskUp')
  return out
}

/** Keys into messages `advice.*`, most urgent first. */
export function adviceKeys(r: RiskResult, t: TestRecord): string[] {
  const keys: string[] = []
  if (t.wound) keys.push('wound')
  if (r.risk != null) keys.push(`r${r.risk}`)
  if (r.padUnknown) keys.push('padUnknown')
  keys.push('prototype')
  return keys
}
