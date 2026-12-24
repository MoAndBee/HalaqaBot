import { describe, expect, test } from 'bun:test'
import { computeMonthlyAbsence, type AbsenceInput, type AbsenceParticipation } from './absence'
import { cairoDayKey } from './days'

// Egypt time (UTC+2 outside summer), mid-morning like real halaqas
const at = (month: number, d: number, hour = 8) => Date.UTC(2026, month - 1, d, hour - 2)

const tasmee = (month: number, d: number): AbsenceParticipation => ({
  completedAt: at(month, d),
  sessionType: 'تسميع',
})
const exam = (month: number, d: number): AbsenceParticipation => ({
  completedAt: at(month, d),
  sessionType: 'اختبار',
})
const makeUp = (doneMonth: number, doneDay: number, ...forDays: [number, number][]): AbsenceParticipation => ({
  completedAt: at(doneMonth, doneDay),
  sessionType: 'تعويض',
  // The compensation picker stores the chosen day as UTC midnight
  compensatingForDates: forDays.map(([m, d]) => Date.UTC(2026, m - 1, d)),
})

// November 2026, viewed on Nov 11: Nov 1..10 are countable
// Exam times by anyone in the course, turned into days like the student page does
const base = ({ courseExamTimes = [], ...over }: Partial<AbsenceInput> & { courseExamTimes?: number[] }): AbsenceInput => ({
  year: 2026,
  month: 10,
  today: '2026-11-11',
  participations: [],
  markedExams: [],
  removedAt: null,
  ...over,
  courseExamDays: courseExamTimes.map(cairoDayKey),
})

const everyDay = (from: number, to: number, skip: number[] = []) => {
  const out: AbsenceParticipation[] = []
  for (let d = from; d <= to; d++) if (!skip.includes(d)) out.push(tasmee(11, d))
  return out
}

describe('cairoDayKey', () => {
  test('pads month and day', () => {
    expect(cairoDayKey(at(3, 5))).toBe('2026-03-05')
  })
})

describe('ordinary days', () => {
  test('every calendar day before today counts; today does not', () => {
    const r = computeMonthlyAbsence(base({ participations: everyDay(1, 11, [4, 7]) }))
    expect(r.required).toBe(10)
    expect(r.absent).toBe(2)
    expect(r.rate).toBeCloseTo(0.2)
  })

  test('تلاوة or مراجعة alone is an absence', () => {
    const r = computeMonthlyAbsence(
      base({
        participations: [
          ...everyDay(1, 10, [5]),
          { completedAt: at(11, 5), sessionType: 'تلاوة' },
        ],
      })
    )
    expect(r.absent).toBe(1)
  })

  test('a تعويض covers the day it makes up, not the day it was done', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...everyDay(1, 10, [3, 6]), makeUp(11, 6, [11, 3])] })
    )
    // Nov 3 made up; Nov 6 (when the make-up was done) still missed
    expect(r.absent).toBe(1)
    expect(r.units.find((u) => !u.present)?.days).toEqual(['2026-11-06'])
  })

  test('nothing before her first participation counts', () => {
    const r = computeMonthlyAbsence(base({ participations: everyDay(6, 10) }))
    expect(r.required).toBe(5)
    expect(r.absent).toBe(0)
  })

  test('nothing from the day she was removed counts', () => {
    const r = computeMonthlyAbsence(
      base({ participations: everyDay(1, 4), removedAt: at(11, 6, 15) })
    )
    // Nov 1..5 count, Nov 5 missed
    expect(r.required).toBe(5)
    expect(r.absent).toBe(1)
  })

  test('no participations at all: nothing to report', () => {
    const r = computeMonthlyAbsence(base({}))
    expect(r.rate).toBeNull()
  })

  test('never took part: counts from the day she joined the roster', () => {
    const r = computeMonthlyAbsence(base({ joinedAt: at(11, 8) }))
    expect(r.units.filter((u) => !u.present).flatMap((u) => u.days)).toEqual([
      '2026-11-08',
      '2026-11-09',
      '2026-11-10',
    ])
    expect(r.rate).toBe(1)
  })

  test('once she took part, joining the roster earlier does not matter', () => {
    const r = computeMonthlyAbsence(base({ participations: everyDay(6, 10), joinedAt: at(11, 1) }))
    expect(r.required).toBe(5)
  })

  test('other months are not counted', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [tasmee(10, 30), ...everyDay(1, 10)] })
    )
    expect(r.required).toBe(10)
  })
})

describe('marked exam over two days', () => {
  const markedExams = [{ name: 'اختبار الجزء ٣', days: ['2026-11-07', '2026-11-08'] }]
  const courseExamTimes = [at(11, 7), at(11, 8)]
  const ordinary = everyDay(1, 10, [7, 8])

  test('sat on day 1: present, no تسميع needed on day 2', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...ordinary, exam(11, 7)], markedExams, courseExamTimes })
    )
    // 8 ordinary days + 1 exam
    expect(r.required).toBe(9)
    expect(r.absent).toBe(0)
    const unit = r.units.find((u) => u.kind === 'exam')!
    expect(unit.name).toBe('اختبار الجزء ٣')
    expect(unit.days).toEqual(['2026-11-07', '2026-11-08'])
  })

  test('sat on day 2: present', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...ordinary, exam(11, 8)], markedExams, courseExamTimes })
    )
    expect(r.absent).toBe(0)
  })

  test('sat on neither: one absence, not two', () => {
    const r = computeMonthlyAbsence(base({ participations: ordinary, markedExams, courseExamTimes }))
    expect(r.required).toBe(9)
    expect(r.absent).toBe(1)
  })

  test('تسميع on an exam day does not count as sitting the exam', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...ordinary, tasmee(11, 7), tasmee(11, 8)], markedExams, courseExamTimes })
    )
    expect(r.absent).toBe(1)
  })

  test('a تعويض covering an exam day does not count', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...ordinary, makeUp(11, 9, [11, 7])], markedExams, courseExamTimes })
    )
    expect(r.absent).toBe(1)
  })

  test('not counted until its last day has passed', () => {
    const r = computeMonthlyAbsence(
      base({ today: '2026-11-08', participations: everyDay(1, 6), markedExams, courseExamTimes })
    )
    // Nov 1..6 only; the exam ends today
    expect(r.required).toBe(6)
    expect(r.units.some((u) => u.kind === 'exam')).toBe(false)
  })
})

describe('unmarked exam days', () => {
  test('each is a one-day exam where only اختبار counts', () => {
    const r = computeMonthlyAbsence(
      base({
        participations: [...everyDay(1, 10), exam(11, 4)],
        courseExamTimes: [at(11, 4), at(11, 5, 9), at(11, 5, 11)],
      })
    )
    // 8 ordinary days + two one-day exams; she did only تسميع on Nov 5
    expect(r.required).toBe(10)
    expect(r.absent).toBe(1)
    expect(r.units.find((u) => !u.present)).toMatchObject({ kind: 'exam', days: ['2026-11-05'] })
  })

  test('a day with both تسميع and اختبار in the course is an exam day', () => {
    const r = computeMonthlyAbsence(
      base({ participations: everyDay(1, 10), courseExamTimes: [at(11, 9)] })
    )
    expect(r.units.find((u) => u.days.includes('2026-11-09'))).toMatchObject({
      kind: 'exam',
      present: false,
    })
  })
})

describe('exam across two months', () => {
  const markedExams = [{ name: 'نهاية الشهر', days: ['2026-10-31', '2026-11-01'] }]
  const courseExamTimes = [at(10, 31), at(11, 1)]
  const participations = [exam(10, 31), ...everyDay(2, 10)]

  test('counts in the month of its last day', () => {
    const nov = computeMonthlyAbsence(base({ participations, markedExams, courseExamTimes }))
    expect(nov.units.filter((u) => u.kind === 'exam')).toHaveLength(1)
    expect(nov.absent).toBe(0)

    const oct = computeMonthlyAbsence(
      base({ month: 9, participations, markedExams, courseExamTimes })
    )
    expect(oct.units).toHaveLength(0)
  })
})

describe('نسبة التعويض', () => {
  test('days made up ÷ days attended; one تعويض covering two days counts twice', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...everyDay(1, 10, [2, 3, 6]), makeUp(11, 5, [11, 2], [11, 3])] })
    )
    // Attended 9 of 10 (Nov 6 missed), 2 of them through تعويض
    expect(r.present).toBe(9)
    expect(r.compensatedDays).toBe(2)
    expect(r.compensationRate).toBeCloseTo(2 / 9)
    expect(r.units.filter((u) => u.compensated).map((u) => u.days[0])).toEqual([
      '2026-11-02',
      '2026-11-03',
    ])
  })

  test('a sat exam counts as attended on time; a تعويض for an exam day does not count', () => {
    const markedExams = [{ name: 'اختبار', days: ['2026-11-07', '2026-11-08'] }]
    const r = computeMonthlyAbsence(
      base({
        participations: [...everyDay(1, 10, [4, 7, 8]), exam(11, 8), makeUp(11, 9, [11, 4], [11, 7])],
        markedExams,
        courseExamTimes: [at(11, 8)],
      })
    )
    // 8 ordinary days + 1 exam, all attended; only Nov 4 through تعويض
    expect(r.present).toBe(9)
    expect(r.compensatedDays).toBe(1)
    expect(r.compensationRate).toBeCloseTo(1 / 9)
  })

  test('a day she also did تسميع on is not a تعويض day', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [...everyDay(1, 10), makeUp(11, 6, [11, 3])] })
    )
    expect(r.compensatedDays).toBe(0)
    expect(r.compensationRate).toBe(0)
  })

  test('nothing attended: no rate', () => {
    const r = computeMonthlyAbsence(
      base({ participations: [{ completedAt: at(11, 1), sessionType: 'تلاوة' }] })
    )
    expect(r.present).toBe(0)
    expect(r.compensationRate).toBeNull()
  })

  test('a تعويض done this month for last month counts in last month', () => {
    const participations = [tasmee(10, 30), ...everyDay(1, 10), makeUp(11, 2, [10, 31])]
    expect(computeMonthlyAbsence(base({ participations })).compensatedDays).toBe(0)
    const oct = computeMonthlyAbsence(base({ month: 9, participations }))
    expect(oct.present).toBe(2)
    expect(oct.compensatedDays).toBe(1)
    expect(oct.compensationRate).toBeCloseTo(0.5)
  })
})

describe('halaqa day', () => {
  test('a participation belongs to its post\'s day, even when done after midnight', () => {
    // Post on Nov 4 evening, turn finished 00:30 on Nov 5 (Egypt time)
    const late: AbsenceParticipation = {
      completedAt: at(11, 5, 0) + 30 * 60 * 1000,
      postCreatedAt: at(11, 4, 21),
      sessionType: 'تسميع',
    }
    const r = computeMonthlyAbsence(base({ participations: [...everyDay(1, 10, [4, 5]), late] }))
    expect(r.units.filter((u) => !u.present).map((u) => u.days[0])).toEqual(['2026-11-05'])
  })

  test('days are Egypt days: 23:30 Egypt time stays on that day', () => {
    expect(cairoDayKey(at(11, 4, 23) + 30 * 60 * 1000)).toBe('2026-11-04')
    expect(cairoDayKey(at(11, 5, 0) + 30 * 60 * 1000)).toBe('2026-11-05')
  })
})

describe('غياب بعذر', () => {
  test('an excused day she missed is neither present nor absent', () => {
    const r = computeMonthlyAbsence(
      base({ participations: everyDay(1, 10, [4, 7]), excusedDays: ['2026-11-04'] })
    )
    expect(r.required).toBe(9)
    expect(r.absent).toBe(1)
    expect(r.excusedDays).toEqual(['2026-11-04'])
  })

  test('attending wins over an excuse, a تعويض included', () => {
    const r = computeMonthlyAbsence(
      base({
        participations: [...everyDay(1, 10, [4]), makeUp(11, 9, [11, 4])],
        excusedDays: ['2026-11-04', '2026-11-06'],
      })
    )
    expect(r.required).toBe(10)
    expect(r.absent).toBe(0)
    expect(r.excusedDays).toEqual([])
  })

  test('an exam day can\'t be excused', () => {
    const r = computeMonthlyAbsence(
      base({
        participations: everyDay(1, 10, [8]),
        courseExamTimes: [at(11, 8)],
        excusedDays: ['2026-11-08'],
      })
    )
    expect(r.absent).toBe(1)
    expect(r.excusedDays).toEqual([])
  })

  test('excused days outside the counted period are ignored', () => {
    const r = computeMonthlyAbsence(
      base({ participations: everyDay(3, 10), excusedDays: ['2026-11-01', '2026-11-11', '2026-11-20'] })
    )
    expect(r.excusedDays).toEqual([])
  })
})
