// نسبة الغياب (absence rate) for one student in one calendar month.
// The rules are documented for admins in docs/absence-rate.md; keep the two in
// step.
//
// - Every calendar day is a halaqa day. Each day is one required unit, except
//   days that belong to an exam.
// - An exam is one unit however many days it spans. Admins mark multi-day
//   exams; any other day with an اختبار in the course is a one-day exam.
// - Ordinary day: present with a تسميع or اختبار that day, or a تعويض that
//   covers it.
// - Exam: present only with an اختبار on one of its days. تسميع and تعويض
//   don't count, and she doesn't need تسميع on exam days.
// - Today is never counted. An exam counts only once its last day has passed,
//   and in the month of its last day.
// - Nothing before her first participation in the course counts, nor anything
//   from the day she was removed from the roster. If she never took part, she
//   counts from the day she joined the roster, like the follow-up list.
// - غياب بعذر: an ordinary day an admin excused, and she didn't attend, is
//   left out: neither present nor absent. Exams can't be excused.
// - نسبة التعويض: the share of her attendance that came through a تعويض:
//   days attended only through a تعويض ÷ units attended (exams included; an
//   exam can't be made up, so a sat exam counts as on time). A day she also
//   did تسميع or اختبار on isn't a تعويض day.
//
// A participation belongs to the day its post was made, in Egypt time, for
// every viewer (lib/days.ts). A تعويض date is the calendar day the picker
// stored as UTC midnight.

import {
  compensationDayKey,
  cairoDayKey,
  participationDay,
  type DayKey,
} from './days'

export type { DayKey }

export interface AbsenceParticipation {
  completedAt: number
  /** When its post was made: the participation belongs to that day */
  postCreatedAt?: number | null
  sessionType: string
  compensatingForDates?: number[] | null
}

export interface MarkedExam {
  name: string
  days: DayKey[]
}

export interface AbsenceInput {
  year: number
  /** 0-based, like Date#getMonth */
  month: number
  today: DayKey
  /** Her participations in this course */
  participations: AbsenceParticipation[]
  /** Days with an اختبار by anyone in the course (other months are ignored) */
  courseExamDays: DayKey[]
  markedExams: MarkedExam[]
  /** When she joined the roster: where counting starts if she never took part */
  joinedAt?: number | null
  /** When she was removed from the roster, if she still is */
  removedAt: number | null
  /** Days an admin excused her absence (غياب بعذر) */
  excusedDays?: DayKey[]
}

export interface AbsenceUnit {
  kind: 'day' | 'exam'
  /** Name of a marked exam; unset for ordinary days and unmarked exam days */
  name?: string
  days: DayKey[]
  present: boolean
  /** Ordinary day attended only through a تعويض (no تسميع or اختبار that day) */
  compensated?: true
}

export interface AbsenceResult {
  units: AbsenceUnit[]
  required: number
  present: number
  absent: number
  /** absent ÷ required, 0..1; null when nothing is required */
  rate: number | null
  /** Units attended only through a تعويض (always ordinary days) */
  compensatedDays: number
  /** compensatedDays ÷ present, 0..1: the share of her attendance made up later; null when she attended nothing */
  compensationRate: number | null
  /** Counted days she missed with an excuse, left out of the units above */
  excusedDays: DayKey[]
}

const TASMEE = 'تسميع'
const EXAM = 'اختبار'

/** What she did, by day. */
export interface Activity {
  /** تسميع or اختبار that day */
  attended: Set<DayKey>
  /** اختبار that day */
  examined: Set<DayKey>
  /** Covered by a تعويض */
  compensated: Set<DayKey>
}

export function activityOf(participations: AbsenceParticipation[]): Activity {
  const activity: Activity = { attended: new Set(), examined: new Set(), compensated: new Set() }
  for (const p of participations) {
    if (p.compensatingForDates && p.compensatingForDates.length > 0) {
      // Same convention as the attendance record: a make-up counts toward the
      // days it covers, not the day it was done
      p.compensatingForDates.forEach((t) => activity.compensated.add(compensationDayKey(t)))
      continue
    }
    const day = participationDay(p)
    if (p.sessionType === TASMEE || p.sessionType === EXAM) activity.attended.add(day)
    if (p.sessionType === EXAM) activity.examined.add(day)
  }
  return activity
}

export interface Exam {
  name?: string
  /** Sorted ascending */
  days: DayKey[]
}

/** Marked exams, plus a one-day exam for every other day with an اختبار. */
export function courseExams(markedExams: MarkedExam[], courseExamDays: DayKey[]) {
  const exams: Exam[] = markedExams.map((e) => ({ name: e.name, days: [...e.days].sort() }))
  const examOf = new Map<DayKey, Exam>()
  for (const exam of exams) exam.days.forEach((d) => examOf.set(d, exam))
  for (const day of new Set(courseExamDays)) {
    if (!examOf.has(day)) {
      const exam = { days: [day] }
      exams.push(exam)
      examOf.set(day, exam)
    }
  }
  return { exams, examOf }
}

export function computeMonthlyAbsence(input: AbsenceInput): AbsenceResult {
  const { year, month, today, participations } = input

  const empty: AbsenceResult = {
    units: [],
    required: 0,
    present: 0,
    absent: 0,
    rate: null,
    compensatedDays: 0,
    compensationRate: null,
    excusedDays: [],
  }
  const start =
    participations.length > 0
      ? participations.map(participationDay).sort()[0]
      : input.joinedAt != null
        ? cairoDayKey(input.joinedAt)
        : null
  if (start === null) return empty

  const removedDay = input.removedAt !== null ? cairoDayKey(input.removedAt) : null
  const counts = (day: DayKey) => day >= start && (removedDay === null || day < removedDay)

  const { attended, examined, compensated } = activityOf(participations)
  const excused = new Set(input.excusedDays ?? [])
  const { exams, examOf } = courseExams(input.markedExams, input.courseExamDays)

  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`
  const units: AbsenceUnit[] = []
  const excusedDays: DayKey[] = []

  for (const exam of exams) {
    const last = exam.days[exam.days.length - 1]
    if (!last.startsWith(monthPrefix) || last >= today) continue
    const countedDays = exam.days.filter(counts)
    if (countedDays.length === 0) continue
    units.push({
      kind: 'exam',
      ...(exam.name !== undefined && { name: exam.name }),
      days: exam.days,
      present: exam.days.some((d) => examined.has(d)),
    })
  }

  const daysInMonth = new Date(year, month + 1, 0).getDate()
  for (let d = 1; d <= daysInMonth; d++) {
    const day = `${monthPrefix}${String(d).padStart(2, '0')}`
    if (day >= today || examOf.has(day) || !counts(day)) continue
    const present = attended.has(day) || compensated.has(day)
    if (!present && excused.has(day)) {
      excusedDays.push(day)
      continue
    }
    const onlyCompensated = !attended.has(day) && compensated.has(day)
    units.push({
      kind: 'day',
      days: [day],
      present,
      ...(onlyCompensated && { compensated: true as const }),
    })
  }

  units.sort((a, b) => (a.days[a.days.length - 1] < b.days[b.days.length - 1] ? -1 : 1))
  const present = units.filter((u) => u.present).length
  const required = units.length
  const compensatedDays = units.filter((u) => u.compensated).length
  return {
    units,
    required,
    present,
    absent: required - present,
    rate: required === 0 ? null : (required - present) / required,
    compensatedDays,
    compensationRate: present === 0 ? null : compensatedDays / present,
    excusedDays,
  }
}
