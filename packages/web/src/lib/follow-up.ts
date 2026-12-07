// سجل الحضور: the absence follow-up list and the daily attendance tab.
// Rules for admins are in docs/follow-up.md; keep the two in step.
//
// Follow-up list (متابعة الغياب):
// - The window is the FOLLOW_UP_DAYS days before today (today never counts).
// - She is listed when she was absent on every day of the window.
// - Ordinary day: absent unless she did تسميع or اختبار that day, a تعويض
//   covers it, or an admin excused it (غياب بعذر).
// - Exam day: absent unless she sat that exam on any of its days. An exam that
//   hasn't ended yet doesn't count as an absence. Exams can't be excused.
// - Days before she joined the course (channelStudents.addedAt) don't count,
//   nor days up to the day her last follow-up was closed (تم الرد).
// - A student under follow-up (تم التواصل) is listed apart, whatever her
//   attendance, until an admin closes it.

import { activityOf, courseExams, type AbsenceParticipation, type MarkedExam } from './absence'
import { addDays, cairoDayKey, compensationDayKey, participationDay, type DayKey } from './days'

export const FOLLOW_UP_DAYS = 3

const EXAM = 'اختبار'

export interface CourseParticipation extends AbsenceParticipation {
  userId: number
}

export interface RosterStudent {
  userId: number
  name: string
  addedAt: number
  followUpSince: number | null
  followUpResolvedAt: number | null
  followUpNote: { text: string; createdAt: number } | null
  // المشرفة المسؤولة (lib/admin-filter.ts); null for غير موزعة
  assignedAdminId?: number | null
}

export interface CourseAttendance {
  roster: RosterStudent[]
  participations: CourseParticipation[]
  exams: MarkedExam[]
  excused: { userId: number; day: DayKey }[]
}

export interface AbsentStudent {
  userId: number
  name: string
  missedDays: DayKey[]
}

export interface FollowUpList {
  window: DayKey[]
  /** Absent every day of the window, not under follow-up */
  absent: AbsentStudent[]
  /** Under follow-up, oldest first */
  waiting: RosterStudent[]
}

function byUser<T extends { userId: number }>(rows: T[]) {
  const map = new Map<number, T[]>()
  for (const row of rows) {
    const list = map.get(row.userId)
    if (list) list.push(row)
    else map.set(row.userId, [row])
  }
  return map
}

function courseExamDays(participations: CourseParticipation[]): DayKey[] {
  return participations.filter((p) => p.sessionType === EXAM).map(participationDay)
}

export function computeFollowUpList(data: CourseAttendance, today: DayKey): FollowUpList {
  const window: DayKey[] = []
  for (let i = FOLLOW_UP_DAYS; i >= 1; i--) window.push(addDays(today, -i))

  const { examOf } = courseExams(data.exams, courseExamDays(data.participations))
  const participationsOf = byUser(data.participations)
  const excusedOf = byUser(data.excused)

  const absent: AbsentStudent[] = []
  const waiting: RosterStudent[] = []

  for (const student of data.roster) {
    if (student.followUpSince !== null) {
      waiting.push(student)
      continue
    }
    const start = cairoDayKey(student.addedAt)
    const resolved =
      student.followUpResolvedAt !== null ? cairoDayKey(student.followUpResolvedAt) : null
    const { attended, examined, compensated } = activityOf(participationsOf.get(student.userId) ?? [])
    const excused = new Set((excusedOf.get(student.userId) ?? []).map((x) => x.day))

    const missed = (day: DayKey) => {
      if (day < start || (resolved !== null && day <= resolved)) return false
      const exam = examOf.get(day)
      if (exam) {
        if (exam.days[exam.days.length - 1] >= today) return false // still running
        return !exam.days.some((d) => examined.has(d))
      }
      return !attended.has(day) && !compensated.has(day) && !excused.has(day)
    }

    if (window.every(missed)) {
      absent.push({ userId: student.userId, name: student.name, missedDays: window })
    }
  }

  absent.sort((a, b) => a.name.localeCompare(b.name, 'ar'))
  waiting.sort((a, b) => a.followUpSince! - b.followUpSince!)
  return { window, absent, waiting }
}

// ---------------------------------------------------------------------------
// Daily attendance

export interface DayStudent {
  userId: number
  name: string
}

export interface DayAttendance {
  day: DayKey
  attended: DayStudent[]
  /** Covered by a تعويض, with when it was done */
  compensated: (DayStudent & { performedAt: number })[]
  /** Absent with an excuse (not on exam days) */
  excused: DayStudent[]
  absent: DayStudent[]
}

/**
 * Who attended each day, newest first. A raw daily log: a day counts as
 * attended with a تسميع or اختبار that day. Students count from the day they
 * joined the course.
 */
export function computeDailyAttendance(data: CourseAttendance, days: DayKey[]): DayAttendance[] {
  const examDays = new Set([...data.exams.flatMap((e) => e.days), ...courseExamDays(data.participations)])
  const attended = new Map<DayKey, Set<number>>()
  const compensated = new Map<DayKey, Map<number, number>>()
  const add = <V>(map: Map<DayKey, V>, day: DayKey, make: () => V) => {
    let value = map.get(day)
    if (!value) map.set(day, (value = make()))
    return value
  }
  for (const p of data.participations) {
    if (p.compensatingForDates && p.compensatingForDates.length > 0) {
      for (const t of p.compensatingForDates) {
        const covered = add(compensated, compensationDayKey(t), () => new Map<number, number>())
        covered.set(p.userId, Math.min(covered.get(p.userId) ?? Infinity, p.completedAt))
      }
    } else if (p.sessionType === 'تسميع' || p.sessionType === EXAM) {
      add(attended, participationDay(p), () => new Set<number>()).add(p.userId)
    }
  }
  const excused = new Set(data.excused.map((x) => `${x.userId}:${x.day}`))
  const roster = [...data.roster]
    .map((s) => ({ ...s, start: cairoDayKey(s.addedAt) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'))

  return [...days].sort().reverse().map((day) => {
    const result: DayAttendance = { day, attended: [], compensated: [], excused: [], absent: [] }
    for (const s of roster) {
      const student = { userId: s.userId, name: s.name }
      const performedAt = compensated.get(day)?.get(s.userId)
      if (attended.get(day)?.has(s.userId)) result.attended.push(student)
      else if (performedAt !== undefined) result.compensated.push({ ...student, performedAt })
      else if (day < s.start) continue
      else if (!examDays.has(day) && excused.has(`${s.userId}:${day}`)) result.excused.push(student)
      else result.absent.push(student)
    }
    return result
  })
}
