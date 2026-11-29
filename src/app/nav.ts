import { db, clinician, patient } from './store'

export function go(path: string): void { location.hash = '#' + path }

/** Alerts for patients in the signed-in clinician's clinic, newest first. */
export function myAlerts() {
  const s = db.session
  if (s?.role !== 'clinician') return []
  const me = clinician(s.clinicianId)
  return db.alerts.filter((a) => patient(a.patientId)?.clinicId === me?.clinicId).sort((a, b) => b.at.localeCompare(a.at))
}

/** Patients the signed-in clinician can see: everyone in their clinic. */
export function myPatients() {
  const s = db.session
  if (s?.role !== 'clinician') return []
  const me = clinician(s.clinicianId)
  return db.patients.filter((p) => p.clinicId === me?.clinicId)
}
