import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { api, type Id } from '@halakabot/db'
import { toast } from 'sonner'
import { BellRing, Trash2 } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Loader } from '~/components/Loader'
import { FollowUpDialog } from '~/components/FollowUpDialog'
import { useSelectedChannel } from '~/contexts/TelegramAuthContext'
import { errorText, tgConfirm } from '@/lib/utils'
import { formatMoment } from '@/lib/days'

const KIND_LABELS: Record<string, { label: string; className: string }> = {
  followup: { label: 'متابعة', className: 'bg-orange-500/15 text-orange-700 dark:text-orange-300' },
  reply: { label: 'تم الرد', className: 'bg-green-500/15 text-green-700 dark:text-green-300' },
}

/** Admins' notes on a student in this course. */
export function StudentNotes({ userId }: { userId: number }) {
  const { chatId } = useSelectedChannel()
  const data = useQuery(api.attendance.getStudentNotes, { chatId, userId })
  const addNote = useMutation(api.attendance.addNote)
  const deleteNote = useMutation(api.attendance.deleteNote)
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    try {
      await addNote({ chatId, userId, text })
      setText('')
    } catch (error) {
      toast.error(errorText(error, 'تعذر حفظ الملاحظة'))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (noteId: Id<'studentNotes'>) => {
    if (!(await tgConfirm('حذف هذه الملاحظة؟'))) return
    try {
      await deleteNote({ chatId, noteId })
    } catch (error) {
      toast.error(errorText(error, 'تعذر حذف الملاحظة'))
    }
  }

  return (
      <Card className="mb-6">
        <CardContent className="p-6">
          <h2 className="text-2xl font-bold text-foreground mb-4">📝 ملاحظات</h2>
          <div className="space-y-2 mb-4">
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="اكتبي ملاحظة عن الطالبة…"
              rows={2}
              dir="rtl"
            />
            <Button size="sm" onClick={save} disabled={saving || !text.trim()}>
              إضافة ملاحظة
            </Button>
          </div>
          {data === undefined ? (
            <div className="flex justify-center py-4">
              <Loader />
            </div>
          ) : data.notes.length === 0 ? (
            <p className="text-muted-foreground text-sm">لا توجد ملاحظات</p>
          ) : (
            <ul className="space-y-3">
              {data.notes.map((note) => {
                const kind = KIND_LABELS[note.kind]
                return (
                  <li key={note.noteId} className="rounded-lg border p-3">
                    <div className="flex items-start gap-2">
                      <p className="flex-1 whitespace-pre-wrap">{note.text}</p>
                      {note.isMine && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground"
                          onClick={() => remove(note.noteId)}
                          aria-label="حذف الملاحظة"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {kind && <Badge className={`${kind.className} border-0`}>{kind.label}</Badge>}
                      <span>{formatMoment(note.createdAt)}</span>
                      {note.authorName && <span>· {note.authorName}</span>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </CardContent>
      </Card>
  )
}

/** Shown at the top of her page while she is under follow-up (بانتظار الرد). */
export function FollowUpBanner({ userId, name }: { userId: number; name: string }) {
  const { chatId } = useSelectedChannel()
  const data = useQuery(api.attendance.getStudentNotes, { chatId, userId })
  const [replying, setReplying] = useState(false)
  if (data?.followUpSince == null) return null
  return (
    <div className="mb-6 rounded-lg border border-orange-500/40 bg-orange-500/10 p-4 flex flex-wrap items-center gap-3">
      <BellRing className="h-5 w-5 text-orange-600 flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="font-bold">بانتظار الرد</p>
        <p className="text-sm text-muted-foreground">تم التواصل {formatMoment(data.followUpSince)}</p>
      </div>
      <Button size="sm" variant="outline" onClick={() => setReplying(true)}>
        تم الرد
      </Button>
      <FollowUpDialog
        target={replying ? { userId, name, mode: 'reply' } : null}
        onClose={() => setReplying(false)}
      />
    </div>
  )
}
