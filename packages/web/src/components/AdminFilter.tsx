import { useQuery } from 'convex/react'
import { api } from '@halakabot/db'
import { UserCheck, Users } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  adminsWithStudents,
  decodeAdminFilter,
  encodeAdminFilter,
  filterByAdmin,
  resolveAdminFilter,
  useStoredAdminFilter,
  type AdminFilter,
  type Assignable,
  type CourseAdmin,
} from '@/lib/admin-filter'

// مسؤولة الشؤون in the UI: the «عرض» filter, the «مع فلانة» badge and the
// picker used to assign. See docs/responsible-admin.md.

const NONE = 'none'

/**
 * The course's admins and the view this admin is looking at. `filter` is
 * undefined until both the admins and the students have loaded.
 */
export function useAdminFilter(chatId: number, students: Assignable[] | undefined) {
  const data = useQuery(api.assignment.getCourseAdmins, { chatId })
  const [stored, setFilter] = useStoredAdminFilter(chatId)
  const me = data?.me ?? null
  const admins = data?.admins
  const filter =
    admins && students ? resolveAdminFilter(stored, students, me, admins) : undefined
  const nameOf = (id: number | null | undefined) =>
    id == null ? null : (admins?.find((a) => a.userId === id)?.name ?? null)
  return { filter, setFilter, me, admins, nameOf }
}

export function AdminFilterSelect({
  filter,
  onChange,
  admins,
  me,
  students,
}: {
  filter: AdminFilter
  onChange: (filter: AdminFilter) => void
  admins: CourseAdmin[]
  me: number | null
  students: Assignable[]
}) {
  const count = (f: AdminFilter) => filterByAdmin(students, f, me).length.toLocaleString('ar-EG')
  const others = adminsWithStudents(admins, students).filter((a) => a.userId !== me)
  return (
    <div className="flex items-center gap-2">
      <Users className="h-4 w-4 text-muted-foreground shrink-0" />
      <span className="text-sm text-muted-foreground shrink-0">عرض:</span>
      <Select
        dir="rtl"
        value={encodeAdminFilter(filter)}
        onValueChange={(value) => {
          const next = decodeAdminFilter(value)
          if (next !== null) onChange(next)
        }}
      >
        <SelectTrigger className="w-auto min-w-[10rem] gap-2" aria-label="عرض طالبات">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {me !== null && admins.some((a) => a.userId === me) && (
            <SelectItem value="mine">طالباتي ({count('mine')})</SelectItem>
          )}
          <SelectItem value="all">الكل ({count('all')})</SelectItem>
          <SelectItem value="unassigned">غير موزعة ({count('unassigned')})</SelectItem>
          {others.length > 0 && <SelectSeparator />}
          {others.map((a) => (
            <SelectItem key={a.userId} value={String(a.userId)}>
              {a.name} ({count(a.userId)})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** «مع فلانة» on a student, or «غير موزعة». Says «معي» for the viewer's own. */
export function AssigneeBadge({ adminId, me, name }: { adminId: number | null | undefined; me: number | null; name: string | null }) {
  if (adminId == null || name === null) {
    return (
      <Badge variant="outline" className="text-xs text-muted-foreground font-normal">
        غير موزعة
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="text-xs font-normal gap-1">
      <UserCheck className="h-3 w-3" />
      {adminId === me ? 'معي' : `مع ${name}`}
    </Badge>
  )
}

/** Choose an admin of the course, or nobody (null). */
export function AdminPicker({
  value,
  onChange,
  admins,
  me,
  placeholder = 'اختاري مسؤولة الشؤون',
  disabled,
}: {
  value: number | null | undefined
  onChange: (adminId: number | null) => void
  admins: CourseAdmin[]
  me: number | null
  placeholder?: string
  disabled?: boolean
}) {
  return (
    <Select
      dir="rtl"
      value={value === undefined ? undefined : value === null ? NONE : String(value)}
      onValueChange={(v) => onChange(v === NONE ? null : Number(v))}
      disabled={disabled}
    >
      <SelectTrigger className="min-w-[10rem]" aria-label="مسؤولة الشؤون">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {admins.map((a) => (
          <SelectItem key={a.userId} value={String(a.userId)}>
            {a.name}
            {a.userId === me ? ' (أنا)' : ''}
          </SelectItem>
        ))}
        <SelectSeparator />
        <SelectItem value={NONE}>بدون مسؤولة شؤون</SelectItem>
      </SelectContent>
    </Select>
  )
}
