import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'wouter'
import { useQuery } from 'convex/react'
import { api } from '@halakabot/db'
import { toast } from 'sonner'
import { ArrowRight, CheckSquare, Copy, Search, Square, User, UserMinus, UserPlus, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Loader } from '~/components/Loader'
import { StudentStats } from '~/components/StudentStats'
import { AddStudentModal } from '~/components/AddStudentModal'
import { RemoveStudentModal } from '~/components/RemoveStudentModal'
import { foldArabic } from '~/lib/manual-list'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { AdminFilterSelect, AdminPicker, AssigneeBadge, useAdminFilter } from '~/components/AdminFilter'
import { filterByAdmin, studentCount } from '@/lib/admin-filter'
import { AssignStudentsDialog, type AssignTarget } from '~/components/AssignStudentsDialog'

const fold = (value: string) => foldArabic(value.toLowerCase())

export default function Students() {
  const { chatId } = useSelectedChannel()
  const roster = useQuery(api.students.getRoster, { chatId })
  const [searchQuery, setSearchQuery] = useState('')
  const [duplicatesOnly, setDuplicatesOnly] = useState(false)
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null)
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [toRemove, setToRemove] = useState<{ userId: number; name: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const { filter, setFilter, me, admins, nameOf } = useAdminFilter(chatId, roster)
  // توزيع الطالبات: pick students, then give them to one admin
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [assignTo, setAssignTo] = useState<number | null | undefined>(undefined)
  // Waiting for the admin passcode
  const [confirming, setConfirming] = useState<AssignTarget | null>(null)

  useEffect(() => {
    if (!selectedUserId) inputRef.current?.focus()
  }, [selectedUserId])

  const duplicateCount = useMemo(
    () => roster?.filter((s) => s.duplicateKey !== null).length ?? 0,
    [roster]
  )

  const query = fold(searchQuery.trim())

  // The roster arrives alphabetical; the duplicates view keeps each pair together.
  // Search covers the whole course, whatever the «عرض» filter.
  const shown = useMemo(() => {
    if (!roster || filter === undefined) return undefined
    let list = (query ? roster : filterByAdmin(roster, filter, me)).filter(
      (s) =>
        !query ||
        [s.name, s.telegramName, s.username ?? ''].some((field) => fold(field).includes(query))
    )
    if (duplicatesOnly) {
      list = list
        .filter((s) => s.duplicateKey !== null)
        .sort((a, b) => a.duplicateKey!.localeCompare(b.duplicateKey!, 'ar') || a.name.localeCompare(b.name, 'ar'))
    }
    return list
  }, [roster, query, duplicatesOnly, filter, me])

  const toggleSelected = (userId: number) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(userId)) next.delete(userId)
      else next.add(userId)
      return next
    })

  const stopSelecting = () => {
    setSelecting(false)
    setSelected(new Set())
    setAssignTo(undefined)
  }

  const assign = () => {
    if (assignTo === undefined || selected.size === 0) return
    setConfirming({ userIds: [...selected], adminId: assignTo, adminName: nameOf(assignTo) })
  }

  const assigned = (count: number) => {
    const who = confirming?.adminId == null ? 'بدون مسؤولة شؤون' : `مع ${confirming.adminName ?? 'مسؤولة الشؤون'}`
    toast.success(`${studentCount(count)} الآن ${who}`)
    setConfirming(null)
    stopSelecting()
  }

  if (selectedUserId) {
    return <StudentStats userId={selectedUserId} onBack={() => setSelectedUserId(null)} />
  }

  return (
    <div className="p-6 md:p-8 h-full flex flex-col">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm" className="mb-4 gap-2">
            <ArrowRight className="h-4 w-4" />
            <span>العودة للصفحة الرئيسية</span>
          </Button>
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-black text-foreground">
            الطالبات
            {roster && <span className="mr-2 text-lg font-bold text-muted-foreground">({roster.length})</span>}
          </h1>
          <Button className="gap-2" onClick={() => setIsAddOpen(true)}>
            <UserPlus className="h-4 w-4" />
            إضافة طالبة
          </Button>
        </div>
      </div>

      <div className="relative mb-3">
        <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
        <Input
          ref={inputRef}
          type="text"
          placeholder="ابحث عن طالبة بالاسم أو المعرف..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pr-12 text-lg h-12"
        />
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        {filter !== undefined && admins && roster && (
          <AdminFilterSelect filter={filter} onChange={setFilter} admins={admins} me={me} students={roster} />
        )}
        <Button
          variant={selecting ? 'default' : 'outline'}
          size="sm"
          className="gap-2"
          aria-pressed={selecting}
          onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
        >
          <CheckSquare className="h-4 w-4" />
          توزيع الطالبات
        </Button>
        <Button
          variant={duplicatesOnly ? 'default' : 'outline'}
          size="sm"
          className="gap-2"
          aria-pressed={duplicatesOnly}
          onClick={() => setDuplicatesOnly((on) => !on)}
          disabled={duplicateCount === 0 && !duplicatesOnly}
        >
          <Copy className="h-4 w-4" />
          حسابات مكررة ({duplicateCount})
        </Button>
      </div>
      <p className="mb-4 text-xs text-muted-foreground min-h-4">
        {query
          ? 'البحث في كل طالبات الدورة'
          : selecting
            ? 'اضغطي على الطالبات لتحديدهن، ثم اختاري مسؤولة الشؤون في الأسفل'
            : null}
      </p>

      <div className="flex-1 min-h-0 overflow-auto">
        {!shown ? (
          <div className="flex justify-center py-12">
            <Loader />
          </div>
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center">
            <User className="h-16 w-16 text-muted-foreground mb-4 opacity-50" />
            <p className="text-xl text-muted-foreground">
              {roster!.length === 0
                ? 'لا توجد طالبات في هذه الدورة بعد'
                : query || duplicatesOnly
                  ? 'لا يوجد نتائج'
                  : 'لا توجد طالبات في هذا العرض'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {shown.map((student) => (
              <Card
                key={student.userId}
                className={`cursor-pointer transition-all hover:shadow-lg ${
                  selecting && selected.has(student.userId) ? 'ring-2 ring-primary' : ''
                }`}
                role={selecting ? 'checkbox' : undefined}
                aria-checked={selecting ? selected.has(student.userId) : undefined}
                onClick={() => (selecting ? toggleSelected(student.userId) : setSelectedUserId(student.userId))}
              >
                <CardContent className="p-5">
                  <div className="flex items-start gap-3">
                    <div className="flex-shrink-0 w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                      {!selecting ? (
                        <User className="h-6 w-6 text-primary" />
                      ) : selected.has(student.userId) ? (
                        <CheckSquare className="h-6 w-6 text-primary" />
                      ) : (
                        <Square className="h-6 w-6 text-muted-foreground" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-lg font-bold text-foreground mb-1 truncate">{student.name}</h3>
                      <p className="text-sm text-muted-foreground mb-2 truncate">
                        {student.isManual ? 'مسجلة يدوياً' : student.telegramName}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {student.username && (
                          <Badge variant="secondary" className="text-xs">@{student.username}</Badge>
                        )}
                        <AssigneeBadge adminId={student.assignedAdminId} me={me} name={nameOf(student.assignedAdminId)} />
                        {student.duplicateKey !== null && (
                          <Badge className="text-xs border-transparent bg-amber-500/15 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400 shadow-none">
                            حساب مكرر محتمل
                          </Badge>
                        )}
                      </div>
                    </div>
                    {!selecting && <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`إزالة ${student.name} من الدورة`}
                      title="إزالة من الدورة"
                      onClick={(e) => {
                        e.stopPropagation()
                        setToRemove({ userId: student.userId, name: student.name })
                      }}
                    >
                      <UserMinus className="h-4 w-4" />
                    </Button>}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {selecting && (
        <div className="sticky bottom-0 -mx-6 md:-mx-8 mt-3 border-t bg-background/95 backdrop-blur px-6 md:px-8 py-3 flex flex-wrap items-center gap-2">
          <span className="font-bold">تم تحديد {selected.size.toLocaleString('ar-EG')}</span>
          {shown && shown.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setSelected((prev) =>
                  shown.every((s) => prev.has(s.userId))
                    ? new Set([...prev].filter((id) => !shown.some((s) => s.userId === id)))
                    : new Set([...prev, ...shown.map((s) => s.userId)])
                )
              }
            >
              {shown.every((s) => selected.has(s.userId)) ? 'إلغاء تحديد المعروضات' : 'تحديد المعروضات'}
            </Button>
          )}
          <div className="flex-1" />
          {admins && <AdminPicker value={assignTo} onChange={setAssignTo} admins={admins} me={me} />}
          <Button onClick={assign} disabled={selected.size === 0 || assignTo === undefined}>
            تعيين
          </Button>
          <Button variant="ghost" size="icon" aria-label="إلغاء التوزيع" onClick={stopSelecting}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      )}

      <AssignStudentsDialog target={confirming} chatId={chatId} onClose={() => setConfirming(null)} onDone={assigned} />
      <AddStudentModal isOpen={isAddOpen} onClose={() => setIsAddOpen(false)} chatId={chatId} />
      <RemoveStudentModal student={toRemove} chatId={chatId} onClose={() => setToRemove(null)} />
    </div>
  )
}
