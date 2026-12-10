import { useEffect, useRef, useState } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@halakabot/db'
import { Loader2, UserCheck } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { AdminPasscodeNotice, adminActionErrorMessage } from '~/components/AdminPasscodeNotice'
import { studentCount } from '@/lib/admin-filter'

export interface AssignTarget {
  userIds: number[]
  /** Her name when there is one student, for the description */
  studentName?: string
  adminId: number | null
  adminName: string | null
}

/**
 * Confirm giving students to a مسؤولة الشؤون (or to nobody) with the admin
 * passcode, like the app's other administrative actions. Calls onDone with how
 * many were assigned.
 */
export function AssignStudentsDialog({
  target,
  chatId,
  onClose,
  onDone,
}: {
  target: AssignTarget | null
  chatId: number
  onClose: () => void
  onDone: (count: number) => void
}) {
  const [passcode, setPasscode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const assignStudents = useMutation(api.assignment.assignStudents)

  useEffect(() => {
    if (!target) return
    setPasscode('')
    setError('')
    setTimeout(() => inputRef.current?.focus(), 100)
  }, [target])

  const confirm = async () => {
    if (!target) return
    if (!passcode.trim()) {
      setError('الرجاء إدخال رمز الحماية')
      return
    }
    setBusy(true)
    setError('')
    try {
      const count = await assignStudents({ chatId, userIds: target.userIds, adminId: target.adminId, passcode })
      onDone(count)
    } catch (err) {
      setError(adminActionErrorMessage(err, 'تعذر التعيين'))
    } finally {
      setBusy(false)
    }
  }

  const who = target?.studentName ?? (target ? studentCount(target.userIds.length) : '')

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-md top-[10%] translate-y-0 sm:top-[50%] sm:translate-y-[-50%] max-h-[80vh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserCheck className="h-5 w-5" />
            {target?.adminId === null ? 'إزالة مسؤولة الشؤون' : 'تعيين مسؤولة الشؤون'}
          </DialogTitle>
          <DialogDescription>
            {target?.adminId === null ? (
              <>
                تصبح <span className="font-semibold text-foreground">{who}</span> بدون مسؤولة شؤون.
              </>
            ) : (
              <>
                تصبح <span className="font-semibold text-foreground">{who}</span> مع{' '}
                <span className="font-semibold text-foreground">{target?.adminName}</span>.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <AdminPasscodeNotice />
          <Input
            ref={inputRef}
            type="password"
            value={passcode}
            onChange={(e) => {
              setPasscode(e.target.value)
              setError('')
            }}
            onKeyDown={(e) => e.key === 'Enter' && confirm()}
            placeholder="أدخل رمز الحماية"
            disabled={busy}
            className={error ? 'border-red-500' : ''}
          />
          {error && <p className="text-sm text-red-500">{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button onClick={confirm} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'تعيين'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
