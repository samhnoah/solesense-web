// Prototype data store. Everything lives in this browser's localStorage.
// Phase 2 replaces load/save with Supabase; the shapes below are the tables.

export type Foot = 'right' | 'left'
export type SiteKey = 'hallux' | 'mth1' | 'mth3' | 'mth5'
export type Force = 1 | 10 | 75
export type Tri = 'yes' | 'no' | 'unknown'

export interface Clinic { id: string; name: string; city: string }
export interface Clinician { id: string; name: string; title: string; clinicId: string }

export interface Patient {
  id: string
  clinicId: string
  clinicianId: string | null
  /** Short code a home user enters to link their account with this record. */
  invite: string
  name: string
  birthYear: number | null
  sex: 'female' | 'male' | ''
  phone: string
  email: string
  diabetesType: 'type1' | 'type2' | 'other' | ''
  diagnosedYear: number | null
  hba1c: number | null
  hba1cDate: string
  history: {
    ulcer: boolean
    amputation: boolean
    deformity: boolean
    /** Peripheral artery disease, assessed by the clinician. */
    pad: Tri
    /** End-stage kidney disease. */
    esrd: boolean
    footwear: string
  }
  notes: string
  /** Has a home account linked to this record. */
  homeLinked: boolean
  createdAt: string
  sample?: boolean
}

export interface SiteResult {
  /** Felt at each force; missing = not tested. */
  f: Partial<Record<Force, boolean>>
  /** 128 Hz vibration felt. */
  vib?: boolean
  /** Peak force recorded on each press, in gf. */
  peak?: Partial<Record<Force, number>>
}

export interface TestRecord {
  id: string
  patientId: string
  at: string
  operator: 'clinician' | 'home'
  operatorName: string
  mode: 'quick' | 'full'
  device: 'sim' | 'usb' | 'ble' | 'wifi'
  sites: Record<Foot, Partial<Record<SiteKey, SiteResult>>>
  /** Answer to "Any wound, blister, redness or swelling on the feet?" */
  wound: boolean | null
  note: string
}

export interface Alert {
  id: string
  patientId: string
  testId: string | null
  at: string
  kind: 'wound' | 'newLoss' | 'riskUp'
  read: boolean
}

export type Session =
  | { role: 'clinician'; clinicianId: string }
  | { role: 'home'; patientId: string }
  | null

export interface DeviceState {
  name: string
  serial: string
  firmware: string
  battery: number
  head: 'pressure' | 'vibration'
  calibratedAt: string
  /** Copy of the device's calibration table, so the app can put it back if the device loses it. */
  calBackup?: { gf: number; dmv: number }[]
  cassette: 'soft' | 'standard' | 'stiff'
  sdRecords: number
  lastSync: string
}

export interface Data {
  v: 1
  clinics: Clinic[]
  clinicians: Clinician[]
  patients: Patient[]
  tests: TestRecord[]
  alerts: Alert[]
  device: DeviceState
  session: Session
}

const KEY = 'ss.app.v1'

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4)
const code = () => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('')

type Listener = () => void
const listeners = new Set<Listener>()
export function subscribe(fn: Listener): () => void { listeners.add(fn); return () => listeners.delete(fn) }

export let db: Data = load()

function load(): Data {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const d = JSON.parse(raw) as Data
      if (d && d.v === 1) return d
    }
  } catch { /* storage unavailable or corrupt: start fresh */ }
  return seed()
}

export function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify(db)) } catch { /* private mode: keep in memory */ }
  listeners.forEach((fn) => fn())
}

export function resetAll(): void {
  db = seed()
  save()
}

// ── Queries ─────────────────────────────────────────────────────
export const patient = (id: string) => db.patients.find((p) => p.id === id)
export const clinician = (id: string | null) => db.clinicians.find((c) => c.id === id)
export const clinic = (id: string) => db.clinics.find((c) => c.id === id)
export const testsOf = (pid: string) => db.tests.filter((t) => t.patientId === pid).sort((a, b) => b.at.localeCompare(a.at))
export const lastTest = (pid: string) => testsOf(pid)[0]
export const test = (id: string) => db.tests.find((t) => t.id === id)

export function newPatient(clinicId: string, clinicianId: string | null): Patient {
  return {
    id: uid('p_'), clinicId, clinicianId, invite: code(), name: '', birthYear: null, sex: '', phone: '', email: '',
    diabetesType: '', diagnosedYear: null, hba1c: null, hba1cDate: '',
    history: { ulcer: false, amputation: false, deformity: false, pad: 'unknown', esrd: false, footwear: '' },
    notes: '', homeLinked: false, createdAt: new Date().toISOString(),
  }
}

// ── Sample data ─────────────────────────────────────────────────
// Fictional people for demonstrating the prototype. Not real patients.
function seed(): Data {
  const clinics: Clinic[] = [
    { id: 'c1', name: 'Al Noor Diabetes Clinic (sample)', city: 'Abu Dhabi' },
    { id: 'c2', name: 'Corniche Foot Care (sample)', city: 'Abu Dhabi' },
  ]
  const clinicians: Clinician[] = [
    { id: 'u1', name: 'Dr Layla Haddad', title: 'Diabetologist', clinicId: 'c1' },
    { id: 'u2', name: 'Omar Siddiqui', title: 'Diabetes nurse', clinicId: 'c1' },
    { id: 'u3', name: 'Dr Priya Menon', title: 'Podiatrist', clinicId: 'c2' },
  ]
  const day = 86400000
  const ago = (d: number) => new Date(Date.now() - d * day).toISOString()
  const mk = (o: Partial<Patient> & Pick<Patient, 'name'>): Patient => ({ ...newPatient('c1', 'u1'), sample: true, createdAt: ago(400), ...o, history: { ...newPatient('c1', 'u1').history, ...(o.history ?? {}) } })
  const patients: Patient[] = [
    mk({ id: 'p1', name: 'Ahmed Al Mansoori', birthYear: 1961, sex: 'male', diabetesType: 'type2', diagnosedYear: 2004, hba1c: 8.9, hba1cDate: ago(40).slice(0, 10), phone: '+971 50 000 0001', history: { ulcer: true, amputation: false, deformity: true, pad: 'yes', esrd: false, footwear: 'Custom insoles since 2023' }, homeLinked: true, invite: 'AHM4K2' }),
    mk({ id: 'p2', name: 'Fatima Rahman', birthYear: 1972, sex: 'female', diabetesType: 'type2', diagnosedYear: 2012, hba1c: 7.4, hba1cDate: ago(70).slice(0, 10), history: { ulcer: false, amputation: false, deformity: false, pad: 'no', esrd: false, footwear: '' }, homeLinked: true, invite: 'FTR8QW' }),
    mk({ id: 'p3', name: 'John Peterson', birthYear: 1958, sex: 'male', diabetesType: 'type2', diagnosedYear: 1999, hba1c: 7.9, hba1cDate: ago(20).slice(0, 10), history: { ulcer: false, amputation: false, deformity: true, pad: 'unknown', esrd: false, footwear: '' }, invite: 'JPT3ZD' }),
    mk({ id: 'p4', name: 'Mariam Khalid', birthYear: 1989, sex: 'female', diabetesType: 'type1', diagnosedYear: 2001, hba1c: 6.8, hba1cDate: ago(30).slice(0, 10), history: { ulcer: false, amputation: false, deformity: false, pad: 'no', esrd: false, footwear: '' }, invite: 'MKH7RT' }),
    mk({ id: 'p5', name: 'Rajesh Nair', birthYear: 1955, sex: 'male', diabetesType: 'type2', diagnosedYear: 1995, hba1c: 9.6, hba1cDate: ago(15).slice(0, 10), history: { ulcer: true, amputation: true, deformity: true, pad: 'yes', esrd: true, footwear: 'Therapeutic shoes' }, clinicianId: 'u2', invite: 'RJN5PX' }),
    mk({ id: 'p6', name: 'Sara Haddad', birthYear: 1980, sex: 'female', diabetesType: 'type2', diagnosedYear: 2019, hba1c: null, history: { ulcer: false, amputation: false, deformity: false, pad: 'unknown', esrd: false, footwear: '' }, clinicianId: 'u2', invite: 'SHD2LM', createdAt: ago(3) }),
    mk({ id: 'p7', name: 'Ali Hassan', birthYear: 1966, sex: 'male', clinicId: 'c2', clinicianId: 'u3', diabetesType: 'type2', diagnosedYear: 2008, hba1c: 8.1, hba1cDate: ago(50).slice(0, 10), history: { ulcer: false, amputation: false, deformity: true, pad: 'no', esrd: false, footwear: '' }, invite: 'AHS9VB' }),
  ]

  const S = (r: boolean[], vib: boolean[] = [true, true, true, true]) => {
    // r: felt at 10 gf for hallux, mth1, mth3, mth5. Quick protocol: felt -> 1 gf tried, not felt -> 75 gf tried.
    const keys: SiteKey[] = ['hallux', 'mth1', 'mth3', 'mth5']
    const o: Partial<Record<SiteKey, SiteResult>> = {}
    keys.forEach((k, i) => { o[k] = { f: r[i] ? { 10: true, 1: i % 2 === 0 } : { 10: false, 75: i !== 0 }, vib: vib[i] } })
    return o
  }
  const T = (id: string, pid: string, d: number, right: Partial<Record<SiteKey, SiteResult>>, left: Partial<Record<SiteKey, SiteResult>>, operator: 'clinician' | 'home' = 'clinician', wound: boolean | null = false): TestRecord =>
    ({ id, patientId: pid, at: ago(d), operator, operatorName: operator === 'home' ? 'Family member' : 'Dr Layla Haddad', mode: 'quick', device: 'sim', sites: { right, left }, wound, note: '' })
  const ok = [true, true, true, true]
  const tests: TestRecord[] = [
    T('t1', 'p1', 380, S(ok), S([true, true, false, true])),
    T('t2', 'p1', 200, S([false, true, true, true], [false, true, true, true]), S([true, false, false, true])),
    T('t3', 'p1', 2, S([false, false, true, false], [false, false, true, true]), S([false, false, false, true], [false, true, true, true]), 'home', true),
    T('t4', 'p2', 300, S(ok), S(ok)),
    T('t5', 'p2', 9, S(ok), S([true, true, true, false]), 'home'),
    T('t6', 'p3', 420, S([true, false, true, true]), S(ok)),
    T('t7', 'p4', 120, S(ok), S(ok)),
    T('t8', 'p5', 95, S([false, false, false, false], [false, false, false, false]), S([false, false, true, false], [false, false, false, true])),
    T('t9', 'p7', 60, S([true, true, false, true]), S(ok)),
  ]
  const alerts: Alert[] = [
    { id: 'a1', patientId: 'p1', testId: 't3', at: ago(2), kind: 'wound', read: false },
    { id: 'a2', patientId: 'p1', testId: 't3', at: ago(2), kind: 'riskUp', read: false },
    { id: 'a3', patientId: 'p2', testId: 't5', at: ago(9), kind: 'newLoss', read: false },
  ]
  return {
    v: 1, clinics, clinicians, patients, tests, alerts,
    device: { name: 'SoleSense-07A2', serial: 'SS-P01-0007', firmware: 'not installed (simulated)', battery: 82, head: 'pressure', calibratedAt: ago(12), cassette: 'standard', sdRecords: 9, lastSync: ago(1) },
    session: null,
  }
}
