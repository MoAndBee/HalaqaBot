// Which day a participation belongs to. Halaqas are organised by post: a
// participation belongs to the day its post was made, in Egypt time, whatever
// the viewer's own time zone. So every admin sees the same days. Clock times
// (when a turn was done, when a note was written) are shown in the viewer's
// own time zone. See docs/absence-rate.md.

/** A calendar day, "YYYY-MM-DD". Sorts chronologically as a string. */
export type DayKey = string

export const HALAQA_TIME_ZONE = 'Africa/Cairo'

const cairoParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: HALAQA_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The day a moment falls on in Egypt time. */
export function cairoDayKey(timestamp: number): DayKey {
  const parts = cairoParts.formatToParts(new Date(timestamp))
  const get = (type: string) => parts.find((p) => p.type === type)!.value
  return `${get('year')}-${get('month')}-${get('day')}`
}

/**
 * The day a تعويض date stands for. The compensation picker stores the chosen
 * calendar day as UTC midnight.
 */
export function compensationDayKey(timestamp: number): DayKey {
  return new Date(timestamp).toISOString().slice(0, 10)
}

/** The halaqa day of a participation: its post's day, else the day it was done. */
export function participationDay(p: { completedAt: number; postCreatedAt?: number | null }): DayKey {
  return cairoDayKey(p.postCreatedAt ?? p.completedAt)
}

export function todayKey(now = Date.now()): DayKey {
  return cairoDayKey(now)
}

export function makeDayKey(year: number, month0: number, day: number): DayKey {
  return `${year}-${String(month0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function addDays(day: DayKey, n: number): DayKey {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** Format a day for display. The day is a date, not a moment: no time zone shifts it. */
export function formatDay(day: DayKey, options: Intl.DateTimeFormatOptions): string {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('ar-EG', { ...options, timeZone: 'UTC' })
}

export const formatFullDay = (day: DayKey) =>
  formatDay(day, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })

/** A moment in the viewer's own time zone, with the time. */
export function formatMoment(timestamp: number): string {
  return new Date(timestamp).toLocaleString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}
