import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { api } from '@halakabot/db'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Loader } from '~/components/Loader'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { FollowUpBanner, StudentNotes } from '~/components/StudentNotes'
import { ResponsibleAdminCard } from '~/components/ResponsibleAdmin'
import {
  SESSION_TYPES,
  SESSION_TYPE_ABBREVIATIONS,
  SESSION_TYPE_COLORS,
  SESSION_TYPE_ORDER,
} from '@/lib/session-types'
import { computeMonthlyAbsence, courseExams } from '@/lib/absence'
import {
  cairoDayKey,
  compensationDayKey,
  formatFullDay,
  makeDayKey,
  participationDay,
  todayKey,
  type DayKey,
} from '@/lib/days'
import { errorText } from '@/lib/utils'

const DAY_MS = 24 * 60 * 60 * 1000

const fullDate = (timestamp: number) =>
  new Date(timestamp).toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

// A moment, in the viewer's own time zone
const fullDateTime = (timestamp: number) =>
  new Date(timestamp).toLocaleString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

interface StudentStatsProps {
  userId: number
  onBack: () => void
}

interface Participation {
  completedAt: number
  postCreatedAt?: number | null
  sessionType: string
  chatId: number
  postId: number
  sessionNumber: number
  notes?: string | null
  score?: number | null
  compensatingForDates?: number[] | null
}

export function StudentStats({ userId, onBack }: StudentStatsProps) {
  // Convex only shows a student through a chat this admin runs.
  const { chatId } = useSelectedChannel()
  const user = useQuery(api.queries.getUser, { userId, chatId })
  const participations = useQuery(api.queries.getUserParticipations, { userId, chatId })
  const [currentDate, setCurrentDate] = useState(new Date())
  // Only the shown month's exam days are needed. Days are Egypt days, so ask
  // with a day's margin each side; the absence rules keep the month's own.
  const absenceInputs = useQuery(api.exams.getAbsenceInputs, {
    userId,
    chatId,
    from: Date.UTC(currentDate.getFullYear(), currentDate.getMonth(), 1) - DAY_MS,
    to: Date.UTC(currentDate.getFullYear(), currentDate.getMonth() + 1, 1) + DAY_MS,
  })
  const excusedRows = useQuery(api.attendance.getExcusedDays, { chatId, userId })
  const excuseDay = useMutation(api.attendance.excuseDay)
  const unexcuseDay = useMutation(api.attendance.unexcuseDay)
  const [selectedDay, setSelectedDay] = useState<DayKey | null>(null)
  const [excuseReason, setExcuseReason] = useState('')
  const [savingExcuse, setSavingExcuse] = useState(false)

  // Loading state - queries haven't returned yet
  if (user === undefined || participations === undefined) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader />
      </div>
    )
  }

  // User not found in database
  if (!user) {
    return (
      <div className="p-6 md:p-8 h-full flex flex-col">
        <Button variant="ghost" size="sm" onClick={onBack} className="mb-4 gap-2">
          <ArrowRight className="h-4 w-4" />
          <span>رجوع</span>
        </Button>
        <div className="flex flex-col items-center justify-center flex-1 text-center">
          <h2 className="text-2xl font-bold text-foreground mb-2">الطالبة غير موجودة</h2>
          <p className="text-muted-foreground">لم يتم العثور على بيانات هذه الطالبة</p>
        </div>
      </div>
    )
  }

  // Get current month and year
  const year = currentDate.getFullYear()
  const month = currentDate.getMonth()

  // Get first day of month and number of days
  const firstDayOfMonth = new Date(year, month, 1)
  const lastDayOfMonth = new Date(year, month + 1, 0)
  const daysInMonth = lastDayOfMonth.getDate()
  const startingDayOfWeek = firstDayOfMonth.getDay() // 0 = Sunday, 6 = Saturday

  // Adjust for RTL: In Arabic, week starts on Saturday (6)
  // We want Sat=0, Sun=1, Mon=2, ..., Fri=6
  const adjustedStartingDay = (startingDayOfWeek + 1) % 7

  // Group participations by day: a participation belongs to its post's day,
  // a تعويض to the days it makes up
  const participationsByDate: Record<DayKey, Participation[]> = {}
  const addTo = (key: DayKey, p: Participation) => {
    if (!participationsByDate[key]) participationsByDate[key] = []
    participationsByDate[key].push(p)
  }
  participations.forEach((p) => {
    if (p.compensatingForDates && p.compensatingForDates.length > 0) {
      p.compensatingForDates.forEach((t) => addTo(compensationDayKey(t), p))
    } else {
      addTo(participationDay(p), p)
    }
  })

  // Sort participations within each day by type for visual consistency
  Object.keys(participationsByDate).forEach((dateKey) => {
    participationsByDate[dateKey].sort((a, b) => {
      const orderA = SESSION_TYPE_ORDER[a.sessionType] || 999
      const orderB = SESSION_TYPE_ORDER[b.sessionType] || 999
      return orderA - orderB
    })
  })

  // Navigate months
  const goToPreviousMonth = () => {
    setCurrentDate(new Date(year, month - 1, 1))
  }

  const goToNextMonth = () => {
    setCurrentDate(new Date(year, month + 1, 1))
  }

  const goToCurrentMonth = () => {
    setCurrentDate(new Date())
  }

  const today = todayKey()
  const excusedByDay = new Map((excusedRows ?? []).map((x) => [x.day, x]))
  const courseExamDays = absenceInputs?.examTimes.map(cairoDayKey) ?? []
  const { examOf } = courseExams(absenceInputs?.exams ?? [], courseExamDays)
  const absence =
    absenceInputs && excusedRows
      ? computeMonthlyAbsence({
          year,
          month,
          today,
          participations,
          courseExamDays,
          markedExams: absenceInputs.exams,
          removedAt: absenceInputs.removedAt,
          excusedDays: excusedRows.map((x) => x.day),
        })
      : null
  const missedUnits = absence?.units.filter((u) => !u.present) ?? []
  // Ordinary days she missed this month: these can be excused
  const missedDays = new Set(
    missedUnits.filter((u) => u.kind === 'day').map((u) => u.days[0])
  )
  // A day she can be excused for: a missed ordinary day, or today or later
  // (ahead of time). Not an exam day, and not once she attended.
  const attendedOn = (key: DayKey) =>
    (participationsByDate[key] ?? []).some(
      (p) => p.sessionType === 'تسميع' || p.sessionType === 'اختبار' || !!p.compensatingForDates?.length
    )
  // An excuse that counts: she didn't attend, and it isn't an exam day
  const isExcused = (key: DayKey) => excusedByDay.has(key) && !examOf.has(key) && !attendedOn(key)
  const canExcuse = (key: DayKey) =>
    absence !== null && !examOf.has(key) && !attendedOn(key) && (missedDays.has(key) || key >= today)

  const saveExcuse = async (key: DayKey) => {
    setSavingExcuse(true)
    try {
      await excuseDay({ chatId, userId, day: key, reason: excuseReason.trim() || undefined })
      toast.success('تم تسجيل الغياب بعذر')
      setSelectedDay(null)
    } catch (error) {
      toast.error(errorText(error, 'تعذر الحفظ'))
    } finally {
      setSavingExcuse(false)
    }
  }

  const removeExcuse = async (key: DayKey) => {
    setSavingExcuse(true)
    try {
      await unexcuseDay({ chatId, userId, day: key })
      toast.success('تم إلغاء العذر')
      setSelectedDay(null)
    } catch (error) {
      toast.error(errorText(error, 'تعذر الحفظ'))
    } finally {
      setSavingExcuse(false)
    }
  }

  const openDay = (key: DayKey) => {
    setExcuseReason('')
    setSelectedDay(key)
  }
  const percent = (fraction: number) =>
    `${Math.round(fraction * 100).toLocaleString('ar-EG')}٪`
  // The month split three ways. Rounded so the parts add up to the big
  // numbers: on time + تعويض = نسبة الحضور, and that + غياب = 100٪
  const split =
    absence && absence.rate !== null
      ? (() => {
          const absent = Math.round(absence.rate * 100)
          const compensated = Math.round((absence.compensatedDays / absence.required) * 100)
          return { onTime: 100 - absent - compensated, compensated, absent }
        })()
      : null
  const pct = (n: number) => `${n.toLocaleString('ar-EG')}٪`
  // Arabic day names (starting from Saturday)
  const dayNames = ['سبت', 'أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة']
  // "خميس ٥": the card already names the month. An exam's days can fall in
  // the previous month, so those keep their month.
  const chipDate = (key: string) => {
    const [y, m, d] = key.split('-').map(Number)
    const date = new Date(y, m - 1, d)
    const weekday = dayNames[(date.getDay() + 1) % 7]
    const otherMonth = y !== year || m - 1 !== month
    return `${weekday} ${d.toLocaleString('ar-EG')}${
      otherMonth ? ` ${date.toLocaleDateString('ar-EG', { month: 'long' })}` : ''
    }`
  }

  // Arabic month names
  const monthName = currentDate.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' })


  // Build calendar grid
  const calendarDays = []

  // Add empty cells for days before the first of the month
  for (let i = 0; i < adjustedStartingDay; i++) {
    calendarDays.push(null)
  }

  // Add days of the month
  for (let day = 1; day <= daysInMonth; day++) {
    calendarDays.push(day)
  }

  return (
    <div className="p-6 md:p-8 h-full flex flex-col">
      {/* Header */}
      <div className="mb-6">
        <Button variant="ghost" size="sm" onClick={onBack} className="mb-4 gap-2">
          <ArrowRight className="h-4 w-4" />
          <span>رجوع</span>
        </Button>

        <div className="flex items-center gap-3 mb-2">
          <h1 className="text-3xl font-black text-foreground">
            {user.realName || user.telegramName}
          </h1>
          {user.username && (
            <Badge variant="secondary">@{user.username}</Badge>
          )}
        </div>
        <p className="text-muted-foreground">{user.telegramName}</p>
      </div>

      {/* Calendar Section */}
      <div className="flex-1 min-h-0 overflow-auto">
        <ResponsibleAdminCard userId={userId} name={user.realName || user.telegramName} />
        <FollowUpBanner userId={userId} name={user.realName || user.telegramName} />
        <Card className="mb-6">
          <CardContent className="p-6">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold text-foreground">📅 سجل المشاركات</h2>
            </div>

            {/* Month Navigation */}
            <div className="flex items-center justify-between mb-6">
              <Button variant="outline" size="sm" onClick={goToPreviousMonth}>
                <ChevronRight className="h-4 w-4" />
              </Button>

              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold">{monthName}</h3>
                <Button variant="ghost" size="sm" onClick={goToCurrentMonth}>
                  اليوم
                </Button>
              </div>

              <Button variant="outline" size="sm" onClick={goToNextMonth}>
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </div>

            {/* Calendar Grid */}
            <div>
              {/* Day names header */}
              <div className="grid grid-cols-7 gap-2 mb-2">
                {dayNames.map((day) => (
                  <div
                    key={day}
                    className="text-center text-sm font-bold text-muted-foreground py-2"
                  >
                    {day}
                  </div>
                ))}
              </div>

              {/* Calendar days */}
              <div className="grid grid-cols-7 gap-2">
                {calendarDays.map((day, index) => {
                  if (day === null) {
                    return <div key={`empty-${index}`} className="aspect-square" />
                  }

                  const dateKey = makeDayKey(year, month, day)
                  const dayParticipations = participationsByDate[dateKey] || []
                  const hasParticipations = dayParticipations.length > 0
                  const isToday = dateKey === today
                  const isMissed = missedDays.has(dateKey)
                  const excused = isExcused(dateKey)
                  const clickable = hasParticipations || excusedByDay.has(dateKey) || canExcuse(dateKey)

                  return (
                    <button
                      type="button"
                      key={day}
                      disabled={!clickable}
                      onClick={() => openDay(dateKey)}
                      className={`
                        rounded-lg border-2 p-0.5 sm:p-1 flex flex-col items-center min-w-0
                        transition-all min-h-[60px] disabled:cursor-default
                        ${isToday ? 'border-primary' : isMissed ? 'border-red-400/50' : 'border-border'}
                        ${isMissed ? 'bg-red-500/5' : hasParticipations ? 'bg-muted/30' : 'bg-background'}
                        ${clickable ? 'hover:scale-105 cursor-pointer' : ''}
                      `}
                    >
                      <div className="text-xs font-medium mb-1">
                        {day.toLocaleString('ar-EG')}
                      </div>
                      {hasParticipations && (
                        <div className="flex flex-col gap-0.5 w-full items-stretch">
                          {dayParticipations.map((p, idx) => {
                            const showScore = p.sessionType === 'اختبار' && p.score != null
                            return (
                              <div
                                key={idx}
                                className={`text-[11px] leading-4 sm:text-xs sm:leading-5 rounded text-white font-medium whitespace-nowrap overflow-hidden text-center ${
                                  SESSION_TYPE_COLORS[p.sessionType] || 'bg-gray-500'
                                }`}
                              >
                                <span className="md:hidden">
                                  {SESSION_TYPE_ABBREVIATIONS[p.sessionType] ?? p.sessionType}
                                </span>
                                <span className="hidden md:inline">
                                  {p.sessionType}
                                  {showScore && ` ${p.score!.toLocaleString('ar-EG')}`}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      )}
                      {excused && (
                        <div className="w-full text-[11px] leading-4 sm:text-xs sm:leading-5 rounded bg-sky-600 text-white font-medium text-center">
                          بعذر
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>

              {/* Legend */}
              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-sm">
                {SESSION_TYPES.map((type) => (
                  <span key={type} className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 text-xs leading-5 text-white font-medium ${SESSION_TYPE_COLORS[type]}`}
                    >
                      {SESSION_TYPE_ABBREVIATIONS[type]}
                    </span>
                    <span className="text-muted-foreground">{type}</span>
                  </span>
                ))}
                <span className="flex items-center gap-1.5">
                  <span className="rounded px-1.5 text-xs leading-5 text-white font-medium bg-sky-600">بعذر</span>
                  <span className="text-muted-foreground">غياب بعذر</span>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-4 w-4 rounded border-2 border-red-400/50 bg-red-500/5" />
                  <span className="text-muted-foreground">غياب</span>
                </span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                اضغطي على اليوم لعرض التفاصيل، أو لتسجيل غياب بعذر في يوم غابته أو يوم قادم
              </p>
            </div>
          </CardContent>
        </Card>

        {/* Day details */}
        <Dialog
          open={selectedDay !== null}
          onOpenChange={(open) => !open && setSelectedDay(null)}
        >
          <DialogContent dir="rtl" className="max-h-[85vh] overflow-y-auto">
            <DialogHeader className="text-right sm:text-right">
              <DialogTitle>{selectedDay !== null && formatFullDay(selectedDay)}</DialogTitle>
            </DialogHeader>
            <ul className="space-y-3">
              {selectedDay !== null &&
                (participationsByDate[selectedDay] || []).map((p, idx) => {
                  const isCompensation = !!p.compensatingForDates?.length
                  return (
                    <li key={idx} className="rounded-lg border p-3 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`rounded px-2 text-sm leading-6 text-white font-bold ${
                            SESSION_TYPE_COLORS[p.sessionType] || 'bg-gray-500'
                          }`}
                        >
                          {p.sessionType}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          الحلقة {p.sessionNumber.toLocaleString('ar-EG')}
                        </span>
                        {p.score != null && (
                          <Badge variant="secondary">
                            الدرجة: {p.score.toLocaleString('ar-EG')}
                          </Badge>
                        )}
                      </div>
                      {isCompensation && (
                        <p className="text-sm text-muted-foreground">
                          تعويض، أُدّي يوم {fullDate(p.completedAt)}
                        </p>
                      )}
                      {p.notes && <p className="text-sm whitespace-pre-wrap">{p.notes}</p>}
                    </li>
                  )
                })}
            </ul>
            {selectedDay !== null && excusedByDay.has(selectedDay) ? (
              <div className="rounded-lg border border-sky-600/40 bg-sky-500/10 p-3 space-y-2">
                <p className="font-bold">غياب بعذر</p>
                {excusedByDay.get(selectedDay)!.reason && (
                  <p className="text-sm whitespace-pre-wrap">{excusedByDay.get(selectedDay)!.reason}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {fullDateTime(excusedByDay.get(selectedDay)!.createdAt)}
                  {excusedByDay.get(selectedDay)!.createdByName && ` · ${excusedByDay.get(selectedDay)!.createdByName}`}
                </p>
                {!isExcused(selectedDay) && (
                  <p className="text-xs text-muted-foreground">
                    لا يُحتسب هذا العذر: حضرت في هذا اليوم أو هو يوم اختبار.
                  </p>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => removeExcuse(selectedDay)}
                  disabled={savingExcuse}
                >
                  إلغاء العذر
                </Button>
              </div>
            ) : (
              selectedDay !== null &&
              canExcuse(selectedDay) && (
                <div className="rounded-lg border p-3 space-y-2">
                  <p className="font-bold">{selectedDay >= today ? 'غياب بعذر مسبقاً' : 'لم تحضر هذا اليوم'}</p>
                  <Textarea
                    value={excuseReason}
                    onChange={(e) => setExcuseReason(e.target.value)}
                    placeholder="السبب (اختياري)"
                    rows={2}
                    dir="rtl"
                  />
                  <Button size="sm" onClick={() => saveExcuse(selectedDay)} disabled={savingExcuse}>
                    تسجيل غياب بعذر
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    الغياب بعذر لا يُحسب في نسبة الغياب ولا في قائمة المتابعة.
                  </p>
                </div>
              )
            )}
          </DialogContent>
        </Dialog>

        {/* Absence rate for the month shown above. Rules: lib/absence.ts */}
        <Card>
          <CardContent className="p-6">
            <h2 className="text-2xl font-bold text-foreground mb-1">📊 نسبة الغياب</h2>
            <p className="text-sm text-muted-foreground mb-4">{monthName}</p>
            {absence === null ? (
              <div className="flex justify-center py-6">
                <Loader />
              </div>
            ) : absence.rate === null ? (
              <p className="text-center py-6 text-muted-foreground">لا توجد أيام محسوبة في هذا الشهر</p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border p-4 text-center">
                    <div className="text-3xl font-black text-destructive">{pct(split!.absent)}</div>
                    <div className="text-sm text-muted-foreground">نسبة الغياب</div>
                  </div>
                  <div className="rounded-lg border p-4 text-center">
                    <div className="text-3xl font-black text-green-600">{pct(split!.onTime + split!.compensated)}</div>
                    <div className="text-sm text-muted-foreground">نسبة الحضور</div>
                  </div>
                </div>
                {/* في الوقت + تعويض + غياب = 100٪ */}
                <div>
                  <div
                    className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={`في الوقت ${pct(split!.onTime)}، تعويض ${pct(split!.compensated)}، غياب ${pct(split!.absent)}`}
                  >
                    <div className="bg-green-600" style={{ width: `${split!.onTime}%` }} />
                    <div className="bg-yellow-500" style={{ width: `${split!.compensated}%` }} />
                    <div className="bg-destructive/70" style={{ width: `${split!.absent}%` }} />
                  </div>
                  <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-green-600" />
                      في الوقت {pct(split!.onTime)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-yellow-500" />
                      تعويض {pct(split!.compensated)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full bg-destructive/70" />
                      غياب {pct(split!.absent)}
                    </span>
                  </div>
                </div>
                <p className="text-center font-medium">
                  غابت {absence.absent.toLocaleString('ar-EG')} من {absence.required.toLocaleString('ar-EG')}
                </p>
                {absence.compensationRate !== null && (
                  <p className="text-center text-sm">
                    <span className="font-bold text-yellow-600">{percent(absence.compensationRate)}</span>{' '}
                    من حضورها كان بالتعويض ({absence.compensatedDays.toLocaleString('ar-EG')} من{' '}
                    {absence.present.toLocaleString('ar-EG')})
                  </p>
                )}
                {absence.excusedDays.length > 0 && (
                  <div>
                    <h3 className="font-bold mb-2">
                      غياب بعذر ({absence.excusedDays.length.toLocaleString('ar-EG')})
                    </h3>
                    <ul className="flex flex-wrap gap-1.5 text-sm">
                      {absence.excusedDays.map((d) => (
                        <li key={d} className="rounded-md px-2 leading-7 text-white font-medium bg-sky-600">
                          {chipDate(d)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {missedUnits.length > 0 && (
                  <div>
                    <h3 className="font-bold mb-2">الغياب</h3>
                    <ul className="flex flex-wrap gap-1.5 text-sm">
                      {missedUnits.map((u) =>
                        u.kind === 'exam' ? (
                          <li
                            key={u.days.join(',')}
                            className={`rounded-md px-2 leading-7 text-white font-medium ${SESSION_TYPE_COLORS['اختبار']}`}
                          >
                            {u.name ?? 'اختبار'}: {u.days.map(chipDate).join(' أو ')}
                          </li>
                        ) : (
                          <li key={u.days[0]} className="rounded-md border bg-muted/40 px-2 leading-7">
                            {chipDate(u.days[0])}
                          </li>
                        )
                      )}
                    </ul>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  كل يوم قبل اليوم يُحسب، ويوم المشاركة هو يوم منشور الحلقة. يحضر اليوم بتسميع أو اختبار أو تعويض عنه، والغياب بعذر لا يُحسب. الاختبار يُحسب مرة واحدة ولو امتد عدة أيام، ويكفي أن تختبر في أحد أيامه، ولا يُحسب إلا بعد انتهاء آخر أيامه. نسبة التعويض: الأيام التي حضرتها بالتعويض فقط مقسومة على كل ما حضرته، والاختبار الذي اختبرته يُحسب حضورًا في الوقت.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="mt-6">
          <StudentNotes userId={userId} />
        </div>
      </div>
    </div>
  )
}
