import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api } from '@halakabot/db'
import { toast } from 'sonner'
import { UserCheck } from 'lucide-react'
import { AdminPicker } from '~/components/AdminFilter'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { errorText } from '@/lib/utils'

/**
 * المشرفة المسؤولة on a student's page: who follows up with her, changeable by
 * any admin. When she is another admin's student, a short reminder says so;
 * it doesn't stop anyone acting on her (docs/responsible-admin.md).
 */
export function ResponsibleAdminCard({ userId }: { userId: number }) {
  const { chatId } = useSelectedChannel()
  const assignment = useQuery(api.assignment.getStudentAssignment, { chatId, userId })
  const course = useQuery(api.assignment.getCourseAdmins, { chatId })
  const assignStudents = useMutation(api.assignment.assignStudents)
  const [saving, setSaving] = useState(false)

  // Removed from the course: nothing to assign
  if (!assignment || !course || !assignment.enrolled) return null

  const current = assignment.assignedAdminId
  const name = course.admins.find((a) => a.userId === current)?.name ?? null
  const isOthers = current !== null && current !== course.me

  const change = async (adminId: number | null) => {
    if (adminId === current) return
    setSaving(true)
    try {
      await assignStudents({ chatId, userIds: [userId], adminId })
      toast.success(adminId === null ? 'أصبحت بدون مشرفة' : 'تم تغيير المشرفة المسؤولة')
    } catch (error) {
      toast.error(errorText(error, 'تعذر تغيير المشرفة'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mb-6 rounded-lg border p-4 flex flex-wrap items-center gap-3">
      <UserCheck className="h-5 w-5 text-primary flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="font-bold">المشرفة المسؤولة</p>
        <p className="text-sm text-muted-foreground">
          {current === null
            ? 'لم تُحدد مشرفة لها بعد'
            : isOthers
              ? `هذه الطالبة مع ${name}، ويمكنكِ متابعتها أيضاً`
              : 'هذه الطالبة معكِ'}
        </p>
      </div>
      <AdminPicker value={current} onChange={change} admins={course.admins} me={course.me} disabled={saving} />
    </div>
  )
}
