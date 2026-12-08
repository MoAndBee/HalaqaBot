import { useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@halakabot/db'
import { toast } from 'sonner'
import { UserCheck } from 'lucide-react'
import { AdminPicker } from '~/components/AdminFilter'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { AssignStudentsDialog, type AssignTarget } from '~/components/AssignStudentsDialog'

/**
 * مسؤولة الشؤون on a student's page: who follows up with her, changeable by
 * any admin. When she is another admin's student, a short reminder says so;
 * it doesn't stop anyone acting on her. Changing it takes the admin passcode
 * (docs/responsible-admin.md).
 */
export function ResponsibleAdminCard({ userId, name: studentName }: { userId: number; name: string }) {
  const { chatId } = useSelectedChannel()
  const assignment = useQuery(api.assignment.getStudentAssignment, { chatId, userId })
  const course = useQuery(api.assignment.getCourseAdmins, { chatId })
  // The new choice, waiting for the admin passcode; the picker keeps showing
  // the saved one until it is confirmed
  const [confirming, setConfirming] = useState<AssignTarget | null>(null)

  // Removed from the course: nothing to assign
  if (!assignment || !course || !assignment.enrolled) return null

  const current = assignment.assignedAdminId
  const name = course.admins.find((a) => a.userId === current)?.name ?? null
  const isOthers = current !== null && current !== course.me

  const change = (adminId: number | null) => {
    if (adminId === current) return
    setConfirming({
      userIds: [userId],
      studentName,
      adminId,
      adminName: course.admins.find((a) => a.userId === adminId)?.name ?? null,
    })
  }

  return (
    <div className="mb-6 rounded-lg border p-4 flex flex-wrap items-center gap-3">
      <UserCheck className="h-5 w-5 text-primary flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="font-bold">مسؤولة الشؤون</p>
        <p className="text-sm text-muted-foreground">
          {current === null
            ? 'لم تُحدد لها مسؤولة شؤون بعد'
            : isOthers
              ? `هذه الطالبة مع ${name}، ويمكنكِ متابعتها أيضاً`
              : 'هذه الطالبة معكِ'}
        </p>
      </div>
      <AdminPicker value={current} onChange={change} admins={course.admins} me={course.me} />
      <AssignStudentsDialog
        target={confirming}
        chatId={chatId}
        onClose={() => setConfirming(null)}
        onDone={() => {
          toast.success(confirming?.adminId === null ? 'أصبحت بدون مسؤولة شؤون' : 'تم تغيير مسؤولة الشؤون')
          setConfirming(null)
        }}
      />
    </div>
  )
}
