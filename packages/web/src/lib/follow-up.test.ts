import { describe, expect, test } from 'bun:test'
import { computeDailyAttendance, computeFollowUpList, type CourseAttendance, type RosterStudent } from './follow-up'

// Egypt time (UTC+2 in December)
const at = (d: number, hour = 8) => Date.UTC(2026, 11, d, hour - 2)
const TODAY = '2026-12-10' // window: Dec 7, 8, 9

const student = (userId: number, over: Partial<RosterStudent> = {}): RosterStudent => ({
  userId,
  name: `طالبة ${userId}`,
  addedAt: at(1),
  followUpSince: null,
  followUpResolvedAt: null,
  followUpNote: null,
  ...over,
})
const did = (userId: number, sessionType: string, d: number) => ({
  userId,
  sessionType,
  completedAt: at(d),
  postCreatedAt: at(d, 7),
})
const makeUp = (userId: number, doneDay: number, ...forDays: number[]) => ({
  userId,
  sessionType: 'تعويض',
  completedAt: at(doneDay),
  postCreatedAt: at(doneDay, 7),
  compensatingForDates: forDays.map((d) => Date.UTC(2026, 11, d)),
})

const course = (over: Partial<CourseAttendance>): CourseAttendance => ({
  roster: [student(1)],
  participations: [],
  exams: [],
  excused: [],
  ...over,
})
const absentIds = (data: CourseAttendance, today = TODAY) =>
  computeFollowUpList(data, today).absent.map((s) => s.userId)

describe('follow-up list', () => {
  test('the window is the three days before today', () => {
    expect(computeFollowUpList(course({}), TODAY).window).toEqual(['2026-12-07', '2026-12-08', '2026-12-09'])
  })

  test('listed only when absent all three days', () => {
    const data = course({
      roster: [student(1), student(2), student(3)],
      participations: [did(2, 'تسميع', 8), did(3, 'تسميع', 10), did(1, 'تسميع', 6)],
    })
    // 3 attended only today, which doesn't count
    expect(absentIds(data)).toEqual([1, 3])
  })

  test('تلاوة alone is an absence; اختبار and تعويض count as attending', () => {
    const data = course({
      roster: [student(1), student(2), student(3)],
      participations: [did(1, 'تلاوة', 8), did(2, 'اختبار', 8), makeUp(3, 10, 9)],
    })
    // Dec 8 has an exam: 1 missed it (absent all three days)
    expect(absentIds(data)).toEqual([1])
  })

  test('an excused day breaks the streak', () => {
    expect(absentIds(course({ excused: [{ userId: 1, day: '2026-12-08' }] }))).toEqual([])
  })

  test('a missed exam counts; an excuse on an exam day does not', () => {
    const data = course({
      roster: [student(1), student(2)],
      participations: [did(2, 'اختبار', 8)],
      excused: [{ userId: 1, day: '2026-12-08' }],
    })
    expect(absentIds(data)).toEqual([1])
  })

  test('a multi-day exam sat before the window is not an absence', () => {
    const data = course({
      roster: [student(1), student(2)],
      exams: [{ name: 'الجزء ١', days: ['2026-12-06', '2026-12-07'] }],
      participations: [did(1, 'اختبار', 6)],
    })
    // 1 missed Dec 8 and 9 but sat the exam that covers Dec 7
    expect(absentIds(data)).toEqual([2])
  })

  test('an exam still running is not an absence yet', () => {
    const data = course({ exams: [{ name: 'أ', days: ['2026-12-09', '2026-12-10'] }] })
    expect(absentIds(data)).toEqual([])
  })

  test('days before she joined don\'t count', () => {
    expect(absentIds(course({ roster: [student(1, { addedAt: at(8) })] }))).toEqual([])
    expect(absentIds(course({ roster: [student(1, { addedAt: at(7, 20) })] }))).toEqual([1])
  })

  test('a student who never attended is listed', () => {
    expect(absentIds(course({}))).toEqual([1])
  })

  test('after تم الرد, absences up to that day no longer count', () => {
    const resolvedOn8 = course({ roster: [student(1, { followUpResolvedAt: at(8, 15) })] })
    expect(absentIds(resolvedOn8)).toEqual([])
    // Three new absent days after the reply put her back
    expect(absentIds(resolvedOn8, '2026-12-12')).toEqual([1])
  })

  test('a student under follow-up is listed apart, whatever her attendance', () => {
    const data = course({
      roster: [student(1, { followUpSince: at(5) }), student(2, { followUpSince: at(3) }), student(3)],
      participations: [did(1, 'تسميع', 9)],
    })
    const list = computeFollowUpList(data, TODAY)
    expect(list.absent.map((s) => s.userId)).toEqual([3])
    expect(list.waiting.map((s) => s.userId)).toEqual([2, 1])
  })

  test('a participation counts on its post\'s day', () => {
    // Post on Dec 9 at 23:00, turn done at 00:30 on Dec 10
    const late = { userId: 1, sessionType: 'تسميع', completedAt: at(10, 0) + 1800000, postCreatedAt: at(9, 23) }
    expect(absentIds(course({ participations: [late] }))).toEqual([])
  })
})

describe('daily attendance', () => {
  test('sorts each day into attended, made up, excused and absent', () => {
    const data = course({
      roster: [student(1), student(2), student(3), student(4), student(5, { addedAt: at(9) })],
      participations: [did(1, 'تسميع', 8), makeUp(2, 9, 8), did(4, 'تلاوة', 8)],
      excused: [{ userId: 3, day: '2026-12-08' }],
    })
    const [dec9, dec8] = computeDailyAttendance(data, ['2026-12-08', '2026-12-09'])
    expect(dec8.day).toBe('2026-12-08')
    expect(dec8.attended.map((s) => s.userId)).toEqual([1])
    expect(dec8.compensated).toEqual([{ userId: 2, name: 'طالبة 2', performedAt: at(9) }])
    expect(dec8.excused.map((s) => s.userId)).toEqual([3])
    // 5 joined on Dec 9
    expect(dec8.absent.map((s) => s.userId)).toEqual([4])
    expect(dec9.absent.map((s) => s.userId)).toEqual([1, 2, 3, 4, 5])
  })

  test('an excuse doesn\'t apply on an exam day', () => {
    const data = course({
      roster: [student(1), student(2)],
      participations: [did(2, 'اختبار', 8)],
      excused: [{ userId: 1, day: '2026-12-08' }],
    })
    const [dec8] = computeDailyAttendance(data, ['2026-12-08'])
    expect(dec8.absent.map((s) => s.userId)).toEqual([1])
  })
})
