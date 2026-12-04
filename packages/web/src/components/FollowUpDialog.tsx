import { useEffect, useState } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@halakabot/db'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { errorText } from '@/lib/utils'

export type FollowUpMode = 'contact' | 'reply'

const todayText = () =>
  new Date().toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' })

const defaults: Record<FollowUpMode, { title: string; text: () => string; action: string }> = {
  contact: {
    title: 'تم التواصل',
    text: () => `تم التواصل بتاريخ ${todayText()} وتحتاج متابعة`,
    action: 'حفظ ومتابعة',
  },
  reply: {
    title: 'تم الرد',
    text: () => `تم الرد بتاريخ ${todayText()}`,
    action: 'حفظ وإنهاء المتابعة',
  },
}

interface FollowUpDialogProps {
  /** Who and which step; null when closed */
  target: { userId: number; name: string; mode: FollowUpMode } | null
  onClose: () => void
}

/**
 * تم التواصل (start a follow-up) or تم الرد (close it). Either one saves a
 * note on the student, pre-filled and editable.
 */
export function FollowUpDialog({ target, onClose }: FollowUpDialogProps) {
  const { chatId } = useSelectedChannel()
  const markFollowUp = useMutation(api.attendance.markFollowUp)
  const resolveFollowUp = useMutation(api.attendance.resolveFollowUp)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (target) setText(defaults[target.mode].text())
  }, [target])

  if (!target) return null
  const { title, action } = defaults[target.mode]

  const save = async () => {
    setSaving(true)
    try {
      const args = { chatId, userId: target.userId, text }
      if (target.mode === 'contact') await markFollowUp(args)
      else await resolveFollowUp(args)
      toast.success('تم الحفظ')
      onClose()
    } catch (error) {
      toast.error(errorText(error, 'تعذر الحفظ'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent dir="rtl">
        <DialogHeader className="text-right sm:text-right">
          <DialogTitle>
            {title}: {target.name}
          </DialogTitle>
          <DialogDescription>تُحفظ هذه الملاحظة في صفحة الطالبة.</DialogDescription>
        </DialogHeader>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} dir="rtl" />
        <DialogFooter className="gap-2 sm:justify-start">
          <Button onClick={save} disabled={saving || !text.trim()}>
            {action}
          </Button>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            إلغاء
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
