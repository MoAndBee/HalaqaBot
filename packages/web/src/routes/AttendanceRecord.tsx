import { useState } from 'react'
import { Link } from 'wouter'
import { useQuery } from 'convex/react'
import { api } from '@halakabot/db'
import { ArrowRight, BellRing, CalendarDays, Check, ChevronLeft, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Loader } from '~/components/Loader'
import { StudentStats } from '~/components/StudentStats'
import { FollowUpDialog, type FollowUpMode } from '~/components/FollowUpDialog'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { AdminFilterSelect, AssigneeBadge, useAdminFilter } from '~/components/AdminFilter'
import { filterByAdmin } from '@/lib/admin-filter'
import { addDays, formatDay, formatFullDay, formatMoment, todayKey, type DayKey } from '@/lib/days'
import {
  FOLLOW_UP_DAYS,
  computeDailyAttendance,
  computeFollowUpList,
  type DayAttendance,
  type DayStudent,
} from '@/lib/follow-up'

// سجل الحضور: who to follow up on for absences, and who attended each day.
// Rules: lib/follow-up.ts and docs/follow-up.md.

const DAILY_PAGE = 14

const shortDay = (day: DayKey) => formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' })

export default function AttendanceRecord() {
  const [tab, setTab] = useState('follow-up')
  const [openStudent, setOpenStudent] = useState<number | null>(null)

  if (openStudent !== null) {
    return <StudentStats userId={openStudent} onBack={() => setOpenStudent(null)} />
  }

  return (
    <div className="p-6 md:p-8 h-full flex flex-col">
      <div className="mb-4">
        <Link href="/">
          <Button variant="ghost" size="sm" className="mb-4 gap-2">
            <ArrowRight className="h-4 w-4" />
            <span>العودة للصفحة الرئيسية</span>
          </Button>
        </Link>
        <h1 className="text-3xl font-black text-foreground mb-1">سجل الحضور</h1>
      </div>

      <Tabs value={tab} onValueChange={setTab} dir="rtl" className="flex-1 min-h-0 flex flex-col">
        <TabsList className="self-start mb-4">
          <TabsTrigger value="follow-up">متابعة الغياب</TabsTrigger>
          <TabsTrigger value="daily">الحضور اليومي</TabsTrigger>
        </TabsList>
        <TabsContent value="follow-up" className="flex-1 min-h-0 overflow-auto mt-0">
          <FollowUpTab onOpenStudent={setOpenStudent} />
        </TabsContent>
        <TabsContent value="daily" className="flex-1 min-h-0 overflow-auto mt-0">
          <DailyTab onOpenStudent={setOpenStudent} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

// ---------------------------------------------------------------------------

function FollowUpTab({ onOpenStudent }: { onOpenStudent: (userId: number) => void }) {
  const { chatId } = useSelectedChannel()
  const today = todayKey()
  const data = useQuery(api.attendance.getCourseAttendance, {
    chatId,
    fromDay: addDays(today, -FOLLOW_UP_DAYS),
  })
  const [dialog, setDialog] = useState<{ userId: number; name: string; mode: FollowUpMode } | null>(null)
  const { filter, setFilter, me, admins, nameOf } = useAdminFilter(chatId, data?.roster)

  if (data === undefined || filter === undefined || admins === undefined) {
    return (
      <div className="flex justify-center py-12">
        <Loader />
      </div>
    )
  }

  const { window, absent, waiting } = computeFollowUpList(
    { ...data, roster: filterByAdmin(data.roster, filter, me) },
    today
  )
  const windowText = `${shortDay(window[0])} – ${shortDay(window[window.length - 1])}`
  // «مع فلانة» on students who aren't the viewer's own
  const assigneeOf = new Map(data.roster.map((s) => [s.userId, s.assignedAdminId ?? null]))
  const assigneeBadge = (userId: number) => {
    const adminId = assigneeOf.get(userId) ?? null
    if (me !== null && adminId === me) return null
    return <AssigneeBadge adminId={adminId} me={me} name={nameOf(adminId)} />
  }

  return (
    <div className="space-y-6">
      <FollowUpDialog target={dialog} onClose={() => setDialog(null)} />
      <AdminFilterSelect filter={filter} onChange={setFilter} admins={admins} me={me} students={data.roster} />

      <Card>
        <CardContent className="p-6">
          <h3 className="text-lg font-bold text-foreground mb-1 flex items-center gap-2">
            <X className="h-5 w-5 text-red-600" />
            <span>غابت آخر {FOLLOW_UP_DAYS.toLocaleString('ar-EG')} أيام</span>
            <Badge variant="secondary">{absent.length.toLocaleString('ar-EG')}</Badge>
          </h3>
          <p className="text-sm text-muted-foreground mb-4">{windowText}</p>
          {absent.length === 0 ? (
            <p className="text-muted-foreground">لا توجد طالبات غابت الأيام الثلاثة 🎉</p>
          ) : (
            <ul className="space-y-2">
              {absent.map((s) => (
                <li
                  key={s.userId}
                  className="flex flex-wrap items-center gap-2 rounded-lg border p-2 bg-red-500/5 border-red-500/20"
                >
                  <StudentLink student={s} onOpen={onOpenStudent} wrapActions />
                  <div className="flex items-center gap-2 ms-auto">
                    {assigneeBadge(s.userId)}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDialog({ userId: s.userId, name: s.name, mode: 'contact' })}
                    >
                      تم التواصل
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-6">
          <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
            <BellRing className="h-5 w-5 text-orange-600" />
            <span>بانتظار الرد</span>
            <Badge variant="secondary">{waiting.length.toLocaleString('ar-EG')}</Badge>
          </h3>
          {waiting.length === 0 ? (
            <p className="text-muted-foreground">لا توجد طالبات بانتظار الرد</p>
          ) : (
            <ul className="space-y-2">
              {waiting.map((s) => (
                <li key={s.userId} className="rounded-lg border p-2 bg-orange-500/5 border-orange-500/30">
                  <div className="flex flex-wrap items-center gap-2">
                    <StudentLink student={s} onOpen={onOpenStudent} wrapActions />
                    <div className="flex items-center gap-2 ms-auto">
                      {assigneeBadge(s.userId)}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDialog({ userId: s.userId, name: s.name, mode: 'reply' })}
                      >
                        تم الرد
                      </Button>
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 pr-1">
                    تم التواصل {formatMoment(s.followUpSince!)}
                  </p>
                  {s.followUpNote && (
                    <p className="text-sm mt-1 pr-1 whitespace-pre-wrap">{s.followUpNote.text}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <p className="text-xs text-muted-foreground">
        تظهر الطالبة إذا غابت كل يوم من الأيام الثلاثة السابقة لليوم. يُحسب حضور اليوم بتسميع أو اختبار في
        حلقة ذلك اليوم أو تعويض عنه، والغياب بعذر لا يُحسب غياباً. الاختبار الفائت يُحسب غياباً. بعد «تم الرد» لا
        تظهر الطالبة إلا إذا غابت ثلاثة أيام جديدة.
      </p>
    </div>
  )
}

// wrapActions: in a flex-wrap row, a name too long to sit beside the row's
// actions takes its own line and pushes them below, instead of being squeezed.
function StudentLink({
  student,
  onOpen,
  wrapActions = false,
}: {
  student: DayStudent
  onOpen: (userId: number) => void
  wrapActions?: boolean
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(student.userId)}
      className={`${wrapActions ? 'grow basis-auto max-w-full' : 'flex-1'} min-w-0 flex items-start gap-1 text-right hover:underline`}
    >
      <span className="min-w-0 break-words font-medium">{student.name}</span>
      <ChevronLeft className="h-4 w-4 mt-1 text-muted-foreground flex-shrink-0" />
    </button>
  )
}

// ---------------------------------------------------------------------------

function DailyTab({ onOpenStudent }: { onOpenStudent: (userId: number) => void }) {
  const { chatId } = useSelectedChannel()
  const today = todayKey()
  const [dayCount, setDayCount] = useState(DAILY_PAGE)
  const [selected, setSelected] = useState<DayKey | null>(null)
  const fromDay = addDays(today, -(dayCount - 1))
  const data = useQuery(api.attendance.getCourseAttendance, { chatId, fromDay })
  const { filter, setFilter, me, admins } = useAdminFilter(chatId, data?.roster)

  if (data === undefined || filter === undefined || admins === undefined) {
    return (
      <div className="flex justify-center py-12">
        <Loader />
      </div>
    )
  }

  const days: DayKey[] = []
  for (let i = 0; i < dayCount; i++) days.push(addDays(today, -i))
  const attendance = computeDailyAttendance({ ...data, roster: filterByAdmin(data.roster, filter, me) }, days)
  const filterSelect = (
    <AdminFilterSelect filter={filter} onChange={setFilter} admins={admins} me={me} students={data.roster} />
  )
  const selectedDay = selected ? attendance.find((d) => d.day === selected) : undefined

  if (selectedDay) {
    return (
      <div className="space-y-4">
        {filterSelect}
        <DayDetail day={selectedDay} isToday={selectedDay.day === today} onBack={() => setSelected(null)} onOpenStudent={onOpenStudent} />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {filterSelect}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {attendance.map((day) => (
          <Card
            key={day.day}
            className="cursor-pointer transition-all hover:shadow-lg hover:scale-[1.02]"
            onClick={() => setSelected(day.day)}
          >
            <CardContent className="p-6">
              <div className="flex items-center gap-3 mb-3">
                <div className="flex-shrink-0 w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                  <CalendarDays className="h-5 w-5 text-primary" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-foreground truncate">
                    {formatDay(day.day, { weekday: 'long' })}
                    {day.day === today && <span className="text-sm text-muted-foreground"> (اليوم)</span>}
                  </h3>
                  <p className="text-sm text-muted-foreground truncate">
                    {formatDay(day.day, { year: 'numeric', month: 'long', day: 'numeric' })}
                  </p>
                </div>
              </div>
              <DayCounts day={day} />
            </CardContent>
          </Card>
        ))}
      </div>
      {dayCount < 84 && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => setDayCount(dayCount + DAILY_PAGE)}>
            عرض المزيد
          </Button>
        </div>
      )}
    </div>
  )
}

function DayCounts({ day }: { day: DayAttendance }) {
  return (
    <div className="flex flex-wrap gap-3 text-sm">
      <span className="flex items-center gap-1 text-green-600 font-medium">
        <Check className="h-4 w-4" />
        {day.attended.length.toLocaleString('ar-EG')} حضرن
      </span>
      <span className="flex items-center gap-1 text-yellow-600 font-medium">
        <RefreshCw className="h-4 w-4" />
        {day.compensated.length.toLocaleString('ar-EG')} عوّضن
      </span>
      {day.excused.length > 0 && (
        <span className="flex items-center gap-1 text-sky-600 font-medium">
          <ShieldCheck className="h-4 w-4" />
          {day.excused.length.toLocaleString('ar-EG')} بعذر
        </span>
      )}
      <span className="flex items-center gap-1 text-red-600 font-medium">
        <X className="h-4 w-4" />
        {day.absent.length.toLocaleString('ar-EG')} لم يحضرن
      </span>
    </div>
  )
}

function DayDetail({
  day,
  isToday,
  onBack,
  onOpenStudent,
}: {
  day: DayAttendance
  isToday: boolean
  onBack: () => void
  onOpenStudent: (userId: number) => void
}) {
  const sections = [
    { title: 'حضرن', icon: Check, color: 'text-green-600', box: 'bg-green-500/5 border-green-500/30', students: day.attended, empty: 'لا يوجد حضور في هذا اليوم' },
    { title: 'عوّضن', icon: RefreshCw, color: 'text-yellow-600', box: 'bg-yellow-500/5 border-yellow-500/30', students: day.compensated, empty: 'لا توجد تعويضات لهذا اليوم' },
    { title: 'غياب بعذر', icon: ShieldCheck, color: 'text-sky-600', box: 'bg-sky-500/5 border-sky-500/30', students: day.excused, empty: 'لا يوجد غياب بعذر' },
    { title: 'لم يحضرن', icon: X, color: 'text-red-600', box: 'bg-red-500/5 border-red-500/20', students: day.absent, empty: 'حضرت جميع الطالبات 🎉' },
  ]
  return (
    <div className="space-y-6">
      <div>
        <Button variant="ghost" size="sm" onClick={onBack} className="mb-2 gap-2">
          <ArrowRight className="h-4 w-4" />
          <span>رجوع</span>
        </Button>
        <h2 className="text-lg md:text-xl font-bold text-foreground/80">
          {formatFullDay(day.day)}
          {isToday && <span className="text-sm text-muted-foreground"> (اليوم، لم ينتهِ بعد)</span>}
        </h2>
      </div>
      {sections.map(({ title, icon: Icon, color, box, students, empty }) => (
        <Card key={title}>
          <CardContent className="p-6">
            <h3 className="text-lg font-bold text-foreground mb-4 flex items-center gap-2">
              <Icon className={`h-5 w-5 ${color}`} />
              <span>{title}</span>
              <Badge variant="secondary">{students.length.toLocaleString('ar-EG')}</Badge>
            </h3>
            {students.length === 0 ? (
              <p className="text-muted-foreground">{empty}</p>
            ) : (
              <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {students.map((s) => (
                  <li key={s.userId} className={`flex flex-col gap-1 rounded-lg border p-2 ${box}`}>
                    <span className="flex items-start gap-2 min-w-0">
                      <Icon className={`h-4 w-4 mt-1 flex-shrink-0 ${color}`} />
                      <StudentLink student={s} onOpen={onOpenStudent} />
                    </span>
                    {'performedAt' in s && (
                      <span className="text-xs text-muted-foreground pr-6">
                        عوّضت {formatMoment((s as { performedAt: number }).performedAt)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
