import React from 'react'
import { tgConfirm, appPrompt, formatHijriDate } from '@/lib/utils'
import { Link, useParams } from 'wouter'
import { useQuery, useMutation } from 'convex/react'
import { api } from '@halakabot/db'
import type { User } from '@halakabot/db'
import { toast } from 'sonner'
import { callBot } from '~/lib/bot-api'
import { ArrowRight, MoreVertical, Plus, UserPlus, UserSearch, Pencil, Copy, AtSign, Send, Eye, Lock, LockOpen, MessageSquare, Hash, X, Tags, DoorClosed, DoorOpen, ClipboardList, ClipboardPlus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTelegramAuthContext, useSelectedChannel } from '~/contexts/TelegramAuthContext'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Loader } from '~/components/Loader'
import { UserList } from '~/components/UserList'
import { AddUserModal } from '~/components/AddUserModal'
import { RegisterUserModal } from '~/components/RegisterUserModal'
import { EditNotesModal } from '~/components/EditNotesModal'
import { EditScoreModal } from '~/components/EditScoreModal'
import { CompensationModal } from '~/components/CompensationModal'
import { StartNewSessionModal } from '~/components/StartNewSessionModal'
import { UnlockSessionModal } from '~/components/UnlockSessionModal'
import { DeleteSessionModal } from '~/components/DeleteSessionModal'
import { AddSupervisorModal } from '~/components/AddSupervisorModal'
import { adminActionErrorMessage } from '~/components/AdminPasscodeNotice'
import { BulkSessionTypeModal } from '~/components/BulkSessionTypeModal'
import { ManualListModal, type ManualListMode } from '~/components/ManualListModal'
import { PostMessagesView } from '~/components/PostMessagesView'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import type { SessionType } from '~/components/SplitButton'

function formatUserList(users: User[], isDone: boolean = false): string {
  return users
    .map((user, index) => {
      const displayName = user.realName || user.telegramName
      const username = user.username ? `@${user.username}` : ''
      const userId = `(${user.id})`
      const arabicNumber = (index + 1).toLocaleString('ar-EG')
      const notesLabel = user.notes ? ` - ${user.notes}` : ''
      const carriedOverLabel = user.carriedOver ? ' (من الحلقة السابقة)' : ''
      const sessionTypeLabel = user.sessionType ? ` - ${user.sessionType}` : ''
      const doneIcon = isDone ? '✅ ' : ''
      return `ـ ${arabicNumber}. ${doneIcon}${displayName}${notesLabel} ${username} ${userId}${carriedOverLabel}${sessionTypeLabel} ـ`
    })
    .join('\n')
}

function formatRealNames(activeUsers: User[], completedUsers: User[], flower: string = DEFAULT_FLOWER): string {
  const allUsers = [...completedUsers, ...activeUsers]
  return allUsers
    .map((user, index) => {
      const arabicNumber = (index + 1).toLocaleString('ar-EG')
      const name = user.realName || user.telegramName
      // Done-ness is a property of the individual turn, not the user. Derive it
      // from the entry's list membership (completed entries come first) so a user
      // with two turns — one done, one still active — doesn't show ✅ on both.
      const isDone = index < completedUsers.length
      const notesLabel = user.notes ? ` - ${user.notes}` : ''
      // Format compensation dates if present
      let activityLabel = ''
      if (user.compensatingForDates && user.compensatingForDates.length > 0) {
        const formattedDates = user.compensatingForDates
          .map(timestamp => {
            const date = new Date(timestamp)
            return date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' })
          })
          .join('، ')
        activityLabel = ` (تعويض: ${formattedDates})`
      } else if (user.sessionType === 'تلاوة' || user.sessionType === 'تسميع' || user.sessionType === 'مراجعة') {
        activityLabel = ` (${user.sessionType})`
      }
      const skipLabel = !isDone && user.wasSkipped
        ? ` 🗣️`
        : ''
      const doneIcon = isDone ? ' ✅' : ''
      return `${arabicNumber}. ${name}${notesLabel}${activityLabel}${skipLabel}${doneIcon}`
    })
    .join('\n')
}

const FLOWER_OPTIONS = ['🌸', '🌺', '🌼', '🌻', '🦋', '❤️', '💛', '💜', '🎉', '👏'] as const
const DEFAULT_FLOWER = '🌸'
const FLOWER_STORAGE_KEY = 'halaqa-selected-flower'

// Single toast id so queueing/progress/result replace each other in place
const SEND_LIST_TOAST_ID = 'send-participant-list'

// Where an external (manual list) halaqa was held, for the session picker
const PLATFORM_LABELS: Record<string, string> = {
  zoom: 'زوم',
  telegram: 'تيليجرام',
  // No longer offered; kept so halaqas saved with them still show a label
  meet: 'جوجل ميت',
  other: 'أخرى',
}

export default function PostDetail() {
  const params = useParams<{ chatId: string; postId: string }>()
  const chatId = Number(params.chatId)
  const postId = Number(params.postId)

  // Get current admin user and selected channel from Telegram auth
  const { user: telegramUser } = useTelegramAuthContext()
  const { channelId: CHANNEL_ID } = useSelectedChannel()

  const [selectedSession, setSelectedSession] = React.useState<number | undefined>(undefined)
  const [selectedFlower, setSelectedFlower] = React.useState<string>(DEFAULT_FLOWER)
  const [isAddUserModalOpen, setIsAddUserModalOpen] = React.useState(false)
  const [isRegisterUserModalOpen, setIsRegisterUserModalOpen] = React.useState(false)
  const [isEditNotesModalOpen, setIsEditNotesModalOpen] = React.useState(false)
  const [isStartNewSessionModalOpen, setIsStartNewSessionModalOpen] = React.useState(false)
  const [isUnlockModalOpen, setIsUnlockModalOpen] = React.useState(false)
  const [isDeleteSessionModalOpen, setIsDeleteSessionModalOpen] = React.useState(false)
  const [isAddSupervisorModalOpen, setIsAddSupervisorModalOpen] = React.useState(false)
  const [isBulkSessionTypeModalOpen, setIsBulkSessionTypeModalOpen] = React.useState(false)
  // Which manual list flow is open: replacing this session's list, or adding an external halaqa
  const [manualListMode, setManualListMode] = React.useState<ManualListMode | null>(null)
  const [activeTab, setActiveTab] = React.useState<'turns' | 'messages'>('turns')
  const [notesModalState, setNotesModalState] = React.useState<{
    entryId: string
    currentNotes?: string | null
    userName: string
  } | null>(null)
  const [isEditScoreModalOpen, setIsEditScoreModalOpen] = React.useState(false)
  const [scoreModalState, setScoreModalState] = React.useState<{
    entryId: string
    currentScore?: number | null
    userName: string
  } | null>(null)
  // The participant list send in flight, if any. A new send waits for it, so
  // two sends never race; each replaces the previous list, so the newest stays.
  const sendingListRef = React.useRef<Promise<boolean> | null>(null)
  const [isCompensationModalOpen, setIsCompensationModalOpen] = React.useState(false)
  const [compensationModalState, setCompensationModalState] = React.useState<{
    entryId: string
    userName: string
    sessionType: SessionType
    currentDates?: number[] | null
  } | null>(null)

  // Load selected flower from localStorage on mount
  React.useEffect(() => {
    const savedFlower = localStorage.getItem(FLOWER_STORAGE_KEY)
    if (savedFlower && FLOWER_OPTIONS.includes(savedFlower as any)) {
      setSelectedFlower(savedFlower)
    }
  }, [])

  // Save selected flower to localStorage when it changes
  const handleFlowerChange = (flower: string) => {
    setSelectedFlower(flower)
    localStorage.setItem(FLOWER_STORAGE_KEY, flower)
  }

  const data = useQuery(api.queries.getUserList, { chatId, postId, sessionNumber: selectedSession })
  const availableSessions = useQuery(api.queries.getAvailableSessions, { chatId, postId })
  const carryOverCount = useQuery(api.queries.getCarryOverCount, { chatId, postId }) ?? 0
  const postDetails = useQuery(api.queries.getPostDetails, { chatId, postId })
  const sessionInfo = useQuery(
    api.queries.getSessionInfo,
    data?.currentSession ? { chatId, postId, sessionNumber: data.currentSession } : 'skip'
  )
  // Fetch supervisor name for the current session (comma-separated if multiple)
  const supervisorName = useQuery(
    api.queries.getSessionSupervisorName,
    data?.currentSession ? { chatId, postId, sessionNumber: data.currentSession, channelId: CHANNEL_ID } : 'skip'
  )
  // Fetch individual supervisors list for the manage-admins UI
  const supervisors = useQuery(
    api.queries.getSessionSupervisors,
    data?.currentSession ? { chatId, postId, sessionNumber: data.currentSession, channelId: CHANNEL_ID } : 'skip'
  )
  // Only a supervisor of the shown session may edit her own preferred name
  const isCurrentUserSupervisor =
    !!telegramUser && !!supervisors?.some((s) => s.userId === telegramUser.id)
  // Channel admins who can still be added as supervisors (only while the picker is open)
  const addableSupervisors = useQuery(
    api.queries.getAddableSupervisors,
    isAddSupervisorModalOpen && data?.currentSession
      ? { chatId, postId, sessionNumber: selectedSession ?? data.currentSession, channelId: CHANNEL_ID }
      : 'skip'
  )
  // Fetch current admin's display name (for editing their preferred name)
  const currentAdminName = useQuery(
    api.queries.getAdminDisplayName,
    telegramUser ? { userId: telegramUser.id, channelId: CHANNEL_ID } : 'skip'
  )
  const updatePosition = useMutation(api.mutations.updateUserPosition)
  const removeUser = useMutation(api.mutations.removeUserFromList)
  const removeCompletedUser = useMutation(api.mutations.removeCompletedUser)
  const completeUserTurn = useMutation(api.mutations.completeUserTurn)
  const skipUserTurn = useMutation(api.mutations.skipUserTurn)
  const unskipUserTurn = useMutation(api.mutations.unskipUserTurn)
  const updateSessionType = useMutation(api.mutations.updateSessionType)
  const updateTurnQueueSessionType = useMutation(api.mutations.updateTurnQueueSessionType)
  const updateUserRealName = useMutation(api.mutations.updateUserRealName)
  const updateUserNotes = useMutation(api.mutations.updateUserNotes)
  const updateTurnQueueNotes = useMutation(api.mutations.updateTurnQueueNotes)
  const updateParticipationScore = useMutation(api.mutations.updateParticipationScore)
  const updateTurnQueueScore = useMutation(api.mutations.updateTurnQueueScore)
  const startNewSession = useMutation(api.mutations.startNewSession)
  const addUserAtPosition = useMutation(api.mutations.addUserAtPosition)
  const addUserToList = useMutation(api.mutations.addUserToList)
  const updateSessionTeacher = useMutation(api.mutations.updateSessionTeacher)
  const updateSessionSupervisor = useMutation(api.mutations.updateSessionSupervisor)
  const updateAdminPreferredName = useMutation(api.mutations.updateAdminPreferredName)
  const registerUser = useMutation(api.mutations.registerUser)
  const assignSessionSupervisor = useMutation(api.mutations.assignSessionSupervisor)
  const addSessionSupervisor = useMutation(api.mutations.addSessionSupervisor)
  const addSessionSupervisorWithPasscode = useMutation(api.mutations.addSessionSupervisorWithPasscode)
  const removeSessionSupervisor = useMutation(api.mutations.removeSessionSupervisor)
  const takeOverSession = useMutation(api.mutations.takeOverSession)
  const setTurnQueueCompensation = useMutation(api.mutations.setTurnQueueCompensation)
  const updateParticipationCompensation = useMutation(api.mutations.updateParticipationCompensation)
  const bulkUpdateTurnQueueSessionType = useMutation(api.mutations.bulkUpdateTurnQueueSessionType)
  const lockSession = useMutation(api.mutations.lockSession)
  const unlockSession = useMutation(api.mutations.unlockSession)
  const deleteSession = useMutation(api.mutations.deleteSession)

  // Sends the list through the bot. Resolves once it's posted in the chat;
  // returns false (after reporting why) if that failed.
  const sendParticipantList = async (sessionNumber: number): Promise<boolean> => {
    const previous = sendingListRef.current
    const send = (async () => {
      await previous
      toast.loading('جاري إرسال قائمة الأسماء...', { id: SEND_LIST_TOAST_ID })
      try {
        await callBot('/api/participant-list', {
          chatId,
          postId,
          sessionNumber,
          flower: selectedFlower,
        })
        toast.success('تم إرسال قائمة الأسماء!', { id: SEND_LIST_TOAST_ID })
        return true
      } catch (error: any) {
        toast.error(error?.message || 'فشل إرسال قائمة الأسماء', { id: SEND_LIST_TOAST_ID })
        console.error('Send participant list failed:', error)
        return false
      }
    })()
    sendingListRef.current = send
    try {
      return await send
    } finally {
      if (sendingListRef.current === send) sendingListRef.current = null
    }
  }

  // Auto-assign supervisor on first page load if no supervisor is assigned (Option A).
  // Gate on the actual supervisor list (not the resolved display name — a name
  // lookup miss must not trigger a takeover) and never touch locked sessions.
  React.useEffect(() => {
    const autoAssign = async () => {
      if (
        telegramUser &&
        data?.currentSession &&
        supervisors !== undefined &&
        supervisors.length === 0 &&
        sessionInfo !== undefined &&
        !sessionInfo?.isLocked
      ) {
        try {
          const result = await assignSessionSupervisor({
            chatId,
            postId,
            sessionNumber: data.currentSession,
            supervisorUserId: telegramUser.id,
          })
          if (!result?.alreadyAssigned) {
            console.log(`Auto-assigned supervisor ${telegramUser.id} to session ${data.currentSession}`)
            toast.success('تم تعيينك كمشرفة لهذه الحلقة')
          }
        } catch (error) {
          console.error('Failed to auto-assign supervisor:', error)
        }
      }
    }
    autoAssign()
  }, [telegramUser, data?.currentSession, supervisors, sessionInfo, assignSessionSupervisor, chatId, postId])

  const handleReorder = async (entryId: string, newPosition: number) => {
    await updatePosition({ entryId, newPosition })
  }

  const handleDelete = async (entryId: string) => {
    await removeUser({ entryId })
  }

  const handleDeleteCompleted = async (entryId: string) => {
    await removeCompletedUser({ entryId })
  }

  // Returns false when completion was deferred (modal opened) so the list
  // component can roll back its optimistic update
  const handleComplete = async (entryId: string, sessionType: SessionType): Promise<boolean> => {
    const user = data?.activeUsers.find((u: User) => u.entryId === entryId)
    if (!user) return false

    // If user has compensation dates set, always use 'تعويض' as session type
    const finalSessionType = (user.isCompensation && user.compensatingForDates && user.compensatingForDates.length > 0)
      ? 'تعويض'
      : sessionType

    // If sessionType is compensation and dates are NOT set, open modal to select dates
    if (finalSessionType === 'تعويض' && (!user.compensatingForDates || user.compensatingForDates.length === 0)) {
      setCompensationModalState({
        entryId,
        userName: user.realName || user.telegramName,
        sessionType: finalSessionType,
        currentDates: user.compensatingForDates || null,
      })
      setIsCompensationModalOpen(true)
      return false
    }

    // Complete the turn (with or without compensation)
    await completeUserTurn({
      entryId,
      sessionType: finalSessionType,
      isCompensation: finalSessionType === 'تعويض',
      compensatingForDates: finalSessionType === 'تعويض' ? user.compensatingForDates : undefined,
    })
    return true
  }

  const handleSkip = async (entryId: string) => {
    await skipUserTurn({ entryId })
  }

  const handleUnskip = async (entryId: string) => {
    await unskipUserTurn({ entryId })
  }

  const handleUpdateSessionType = async (entryId: string, sessionType: SessionType) => {
    // Find if this is an active user or completed user
    const activeUser = data?.activeUsers.find((u: User) => u.entryId === entryId)
    const completedUser = data?.completedUsers.find((u: User) => u.entryId === entryId)
    const user = activeUser || completedUser
    if (!user) return

    // If changing TO تعويض, open compensation modal to select dates
    if (sessionType === 'تعويض') {
      setCompensationModalState({
        entryId,
        userName: user.realName || user.telegramName,
        sessionType: null as any, // null indicates this is not a completion flow
        currentDates: user.compensatingForDates || null,
      })
      setIsCompensationModalOpen(true)
      return
    }

    // For other session types, update directly
    try {
      if (activeUser) {
        // Use turnQueue mutation for active users
        await updateTurnQueueSessionType({ entryId, sessionType })
      } else {
        // Use participationHistory mutation for completed users
        await updateSessionType({ entryId, sessionType })
      }
    } catch (error) {
      console.error('Error updating session type:', error)
      toast.error('فشل تحديث نوع الجلسة')
    }
  }

  const handleUpdateDisplayName = async (userId: number, realName: string) => {
    await updateUserRealName({ userId, realName, chatId })
  }

  const handleOpenEditNotes = (entryId: string, currentNotes?: string | null) => {
    const user = [...data.activeUsers, ...data.completedUsers].find(u => u.entryId === entryId)
    if (!user) return

    setNotesModalState({
      entryId,
      currentNotes,
      userName: user.realName || user.telegramName,
    })
    setIsEditNotesModalOpen(true)
  }

  const handleSaveNotes = async (notes: string) => {
    if (!notesModalState) return

    try {
      // Determine if this is an active user or completed user
      const activeUser = data?.activeUsers.find((u: User) => u.entryId === notesModalState.entryId)
      const completedUser = data?.completedUsers.find((u: User) => u.entryId === notesModalState.entryId)

      if (activeUser) {
        // Use turnQueue mutation for active users
        await updateTurnQueueNotes({
          entryId: notesModalState.entryId as any,
          notes,
        })
      } else if (completedUser) {
        // Use participationHistory mutation for completed users
        await updateUserNotes({
          entryId: notesModalState.entryId as any,
          notes,
        })
      }
      toast.success('تم حفظ الملاحظات!')
    } catch (error) {
      console.error('Failed to save notes:', error)
      toast.error('فشل حفظ الملاحظات')
      throw error
    }
  }

  const handleOpenEditScore = (entryId: string, currentScore?: number | null) => {
    const user = [...data.activeUsers, ...data.completedUsers].find(u => u.entryId === entryId)
    if (!user) return

    setScoreModalState({
      entryId,
      currentScore,
      userName: user.realName || user.telegramName,
    })
    setIsEditScoreModalOpen(true)
  }

  const handleSaveScore = async (score: number | null) => {
    if (!scoreModalState) return

    try {
      // Determine if this is an active user or completed user
      const activeUser = data?.activeUsers.find((u: User) => u.entryId === scoreModalState.entryId)
      const completedUser = data?.completedUsers.find((u: User) => u.entryId === scoreModalState.entryId)

      if (activeUser) {
        await updateTurnQueueScore({
          entryId: scoreModalState.entryId as any,
          score,
        })
      } else if (completedUser) {
        await updateParticipationScore({
          entryId: scoreModalState.entryId as any,
          score,
        })
      }
      toast.success('تم حفظ الدرجة!')
    } catch (error) {
      console.error('Failed to save score:', error)
      toast.error('فشل حفظ الدرجة')
      throw error
    }
  }

  const handleSaveCompensation = async (dates: number[]) => {
    if (!compensationModalState) return

    try {
      // Determine if this is an active user or completed user
      const activeUser = data?.activeUsers.find((u: User) => u.entryId === compensationModalState.entryId)
      const completedUser = data?.completedUsers.find((u: User) => u.entryId === compensationModalState.entryId)

      // If sessionType is defined and it's from handleComplete, this is a completion flow
      if (compensationModalState.sessionType && activeUser) {
        // Complete the turn with compensation dates
        await completeUserTurn({
          entryId: compensationModalState.entryId,
          sessionType: compensationModalState.sessionType,
          isCompensation: true,
          compensatingForDates: dates,
        })
        toast.success('تم إتمام الدور بنجاح!')
        setIsCompensationModalOpen(false)
        setCompensationModalState(null)
      } else if (activeUser) {
        // This is setting compensation for an active user (from session type dropdown or setCompensation)
        await setTurnQueueCompensation({
          entryId: compensationModalState.entryId as any, // entryId is already a convex ID
          isCompensation: true,
          compensatingForDates: dates,
        })
        toast.success('تم تحديد تواريخ التعويض!')

        // Give Convex a moment to refetch the query before closing the modal
        setTimeout(() => {
          setIsCompensationModalOpen(false)
          setCompensationModalState(null)
        }, 100)
      } else if (completedUser) {
        // This is setting compensation for a completed user (from session type dropdown)
        await updateParticipationCompensation({
          entryId: compensationModalState.entryId as any, // entryId is already a convex ID
          isCompensation: true,
          compensatingForDates: dates,
        })
        toast.success('تم تحديد تواريخ التعويض!')

        // Give Convex a moment to refetch the query before closing the modal
        setTimeout(() => {
          setIsCompensationModalOpen(false)
          setCompensationModalState(null)
        }, 100)
      }
    } catch (error) {
      console.error('Failed to save compensation:', error)
      toast.error('فشل حفظ التعويض')
      throw error
    }
  }

  const handleSetCompensationDates = (entryId: string, currentDates?: number[] | null) => {
    const user = data?.activeUsers.find((u: User) => u.entryId === entryId)
    if (!user) return

    setCompensationModalState({
      entryId,
      userName: user.realName || user.telegramName,
      sessionType: null as any, // null indicates this is not a completion flow
      currentDates,
    })
    setIsCompensationModalOpen(true)
  }

  const handleAddTurnAfter3 = async (userId: number, currentPosition: number | undefined) => {
    try {
      await addUserAtPosition({
        chatId,
        postId,
        userId,
        currentPosition,
        turnsToWait: 3,
        sessionNumber: data?.currentSession,
      })
      toast.success('تم إضافة الدور!')
    } catch (error) {
      console.error('Failed to add turn:', error)
      toast.error('فشل إضافة الدور')
    }
  }

  const handleAddUser = async (userId: number) => {
    try {
      await addUserToList({
        chatId,
        postId,
        userId,
        sessionNumber: data?.currentSession,
      })
      toast.success('تم إضافة المستخدم!')
      setIsAddUserModalOpen(false)
    } catch (error) {
      toast.error('فشل إضافة المستخدم')
      console.error('Failed to add user:', error)
    }
  }

  const handleRegisterUser = async (name: string, passcode: string) => {
    try {
      await registerUser({ name, passcode, chatId })
      toast.success('تم تسجيل المستخدم بنجاح!')
      setIsRegisterUserModalOpen(false)
    } catch (error: any) {
      // Error will be displayed in the modal
      throw error
    }
  }

  const handleCopyList = async () => {
    if (!data || !postDetails) return

    const activeList = formatUserList(data.activeUsers, false)
    const completedList = formatUserList(data.completedUsers, true)

    const date = new Date(postDetails.createdAt)
    const formattedDate = date.toLocaleDateString('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })

    let fullMessage = `${formatHijriDate(date)}\n`
    fullMessage += `${formattedDate}\n`
    if (sessionInfo?.teacherName) {
      fullMessage += `المعلمة: ${sessionInfo.teacherName}\n`
    }
    if (supervisorName) {
      fullMessage += `المشرفة: ${supervisorName}\n`
    }
    fullMessage += '\n'

    if (activeList) {
      fullMessage += `📋 القائمة:\n\n${activeList}`
    }
    if (completedList) {
      fullMessage += `\n\n✅ المنتهون:\n\n${completedList}`
    }

    try {
      await navigator.clipboard.writeText(fullMessage)
      toast.success('تم النسخ إلى الحافظة!')
    } catch (error) {
      toast.error('فشل النسخ')
      console.error('Copy failed:', error)
    }
  }

  const handleCopyTelegramNames = async () => {
    if (!data || !postDetails) return

    const date = new Date(postDetails.createdAt)
    const formattedDate = date.toLocaleDateString('ar-EG', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })

    // Create flower border
    const flowerBorder = `ه${selectedFlower}`.repeat(7)

    let fullMessage = `${flowerBorder}\n`
    fullMessage += `${formatHijriDate(date)}\n`
    fullMessage += `${formattedDate}\n`
    if (sessionInfo?.teacherName) {
      fullMessage += `المعلمة: ${sessionInfo.teacherName}\n`
    }
    if (supervisorName) {
      fullMessage += `المشرفة: ${supervisorName}\n`
    }
    fullMessage += `ـــــــــــــــــــــــ\n`
    fullMessage += formatRealNames(data.activeUsers, data.completedUsers, selectedFlower)
    fullMessage += `\n${flowerBorder}`

    try {
      await navigator.clipboard.writeText(fullMessage)
      toast.success('تم نسخ الأسماء الحقيقية!')
    } catch (error) {
      toast.error('فشل النسخ')
      console.error('Copy failed:', error)
    }
  }

  const handleSendParticipantList = async () => {
    if (!data) return

    // A closed (locked) halaqa is final — its list must not be re-published.
    if (sessionInfo?.isLocked) {
      toast.error('الحلقة مغلقة، لا يمكن إرسال قائمة الأسماء')
      return
    }

    await sendParticipantList(selectedSession ?? data.currentSession)
  }

  const handleStartNewSession = () => {
    setIsStartNewSessionModalOpen(true)
  }

  const handleStartNewSessionSubmit = async (teacherName: string) => {
    if (!data || !telegramUser) return

    // Close modal first to dismiss keyboard
    setIsStartNewSessionModalOpen(false)

    // Wait for keyboard to dismiss
    await new Promise(resolve => setTimeout(resolve, 300))

    if (carryOverCount > 0) {
      const confirmed = await tgConfirm(
        `يوجد ${carryOverCount.toLocaleString('ar-EG')} ${carryOverCount === 1 ? 'مشترك لم ينته' : 'مشتركين لم ينتهوا'} في الحلقة الحالية.\n\nهل تريد نقلهم إلى الحلقة الجديدة؟`
      )

      try {
        const result = await startNewSession({
          chatId,
          postId,
          teacherName,
          supervisorUserId: telegramUser.id, // assign current admin as supervisor
          carryOverIncomplete: confirmed
        })
        setSelectedSession(result.newSessionNumber)

        if (confirmed) {
          toast.success(`تم بدء الحلقة رقم ${result.newSessionNumber.toLocaleString('ar-EG')} ونقل ${carryOverCount.toLocaleString('ar-EG')} ${carryOverCount === 1 ? 'مشترك' : 'مشتركين'}!`)
        } else {
          toast.success(`تم بدء الحلقة رقم ${result.newSessionNumber.toLocaleString('ar-EG')}!`)
        }
      } catch (error) {
        toast.error('فشل بدء الحلقة الجديدة')
        console.error('Start new session failed:', error)
      }
    } else {
      try {
        const result = await startNewSession({
          chatId,
          postId,
          teacherName,
          supervisorUserId: telegramUser.id, // assign current admin as supervisor
          carryOverIncomplete: false
        })
        setSelectedSession(result.newSessionNumber)
        toast.success(`تم بدء الحلقة رقم ${result.newSessionNumber.toLocaleString('ar-EG')}!`)
      } catch (error) {
        toast.error('فشل بدء الحلقة الجديدة')
        console.error('Start new session failed:', error)
      }
    }
  }

  const handleEditTeacherName = async () => {
    if (!data) return

    const currentSession = selectedSession ?? data.currentSession
    const currentTeacherName = sessionInfo?.teacherName || ''

    const teacherName = await appPrompt('أدخل اسم المعلم/المعلمة:', currentTeacherName)

    if (teacherName === null) return

    if (teacherName.trim() === '') {
      toast.error('يجب إدخال اسم المعلمة')
      return
    }

    try {
      await updateSessionTeacher({
        chatId,
        postId,
        sessionNumber: currentSession,
        teacherName: teacherName.trim(),
      })
      toast.success('تم تحديث اسم المعلمة!')
    } catch (error) {
      toast.error('فشل تحديث اسم المعلمة')
      console.error('Update teacher name failed:', error)
    }
  }

  const handleEditSupervisorName = async () => {
    if (!telegramUser || !data || !isCurrentUserSupervisor) return

    const currentSession = selectedSession ?? data.currentSession

    // Use current admin's name as default
    const currentName = currentAdminName || ''

    const newName = await appPrompt('تعديل الاسم المفضل (سيظهر في جميع الحلقات):', currentName)

    if (newName === null) return

    if (newName.trim() === '') {
      toast.error('يجب إدخال الاسم المفضل')
      return
    }

    try {
      // Save to channelAdmins table as preferredName (affects all sessions)
      await updateAdminPreferredName({
        channelId: CHANNEL_ID,
        userId: telegramUser.id,
        preferredName: newName.trim(),
        chatId,
        postId,
        sessionNumber: currentSession,
      })

      toast.success('تم تحديث الاسم المفضل!')
    } catch (error) {
      toast.error('فشل تحديث الاسم المفضل')
      console.error('Update preferred name failed:', error)
    }
  }

  const handleAddMeAsSupervisor = async () => {
    if (!data || !telegramUser) return

    const currentSession = selectedSession ?? data.currentSession

    const confirmed = await tgConfirm('هل تريد إضافة نفسك كمشرفة لهذه الحلقة؟')

    if (!confirmed) return

    try {
      await addSessionSupervisor({
        chatId,
        postId,
        sessionNumber: currentSession,
        supervisorUserId: telegramUser.id,
      })

      toast.success('تمت إضافتك كمشرفة!')
    } catch (error) {
      toast.error('فشل إضافتك كمشرفة')
      console.error('Add me as supervisor failed:', error)
    }
  }

  const handleAddSupervisor = async (supervisorUserId: number, passcode: string) => {
    if (!data) return

    const currentSession = selectedSession ?? data.currentSession

    await addSessionSupervisorWithPasscode({
      channelId: CHANNEL_ID,
      chatId,
      postId,
      sessionNumber: currentSession,
      supervisorUserId,
      passcode,
    })

    toast.success('تمت إضافة المشرفة!')
  }

  const handleRemoveSupervisor = async (userId: number) => {
    if (!data) return

    const confirmed = await tgConfirm('هل تريد إزالة هذه المشرفة؟')
    if (!confirmed) return

    const currentSession = selectedSession ?? data.currentSession

    try {
      await removeSessionSupervisor({
        chatId,
        postId,
        sessionNumber: currentSession,
        supervisorUserId: userId,
      })

      toast.success('تمت إزالة المشرفة!')
    } catch (error: any) {
      // Server throws a human-readable Arabic error when only one supervisor remains
      toast.error(adminActionErrorMessage(error, 'فشل إزالة المشرفة'))
      console.error('Remove supervisor failed:', error)
    }
  }

  const handleLockSession = async () => {
    if (!data) return

    const currentSession = selectedSession ?? data.currentSession

    // Locking is allowed with unscored exams; their scores can still be
    // entered from the exams page afterwards, so point there.
    const unscoredExams = data.completedUsers.filter(
      (user) => user.sessionType === 'اختبار' && user.score == null
    ).length
    const unscoredWarning = unscoredExams > 0
      ? `\n\nتنبيه: يوجد ${unscoredExams.toLocaleString('ar-EG')} اختبار بدون درجة. يمكن إدخال الدرجات لاحقاً من صفحة الاختبارات.`
      : ''

    // Ask for confirmation before locking
    const confirmed = await tgConfirm(
      `هل أنت متأكد من إغلاق الحلقة رقم ${currentSession.toLocaleString('ar-EG')}؟\n\n` +
      'بعد الإغلاق، لن تتمكن من تعديل أي بيانات في هذه الحلقة إلا بعد فتحها بكلمة المرور.' +
      unscoredWarning
    )

    if (!confirmed) return

    try {
      await lockSession({
        chatId,
        postId,
        sessionNumber: currentSession,
        lockedBy: 'manual',
      })
      toast.success('تم إغلاق الحلقة بنجاح!')
    } catch (error: any) {
      toast.error(adminActionErrorMessage(error, 'فشل إغلاق الحلقة'))
      console.error('Lock session failed:', error)
    }
  }

  const handleUnlockSession = async (passcode: string) => {
    if (!data) return

    const currentSession = selectedSession ?? data.currentSession

    try {
      await unlockSession({
        chatId,
        postId,
        sessionNumber: currentSession,
        passcode,
      })
      toast.success('تم فتح الحلقة بنجاح!')
    } catch (error: any) {
      // Shown inside the modal
      throw error
    }
  }

  const handleDeleteSession = async (passcode: string) => {
    if (!data) return

    const sessionToDelete = selectedSession ?? data.currentSession
    await deleteSession({
      chatId,
      postId,
      sessionNumber: sessionToDelete,
      passcode,
    })

    toast.success(`تم حذف الحلقة رقم ${sessionToDelete.toLocaleString('ar-EG')}`)
    // Fall back to whichever halaqa is now current
    setSelectedSession(undefined)
  }

  const handleToggleRegistrationClosed = async () => {
    if (!data) return

    const currentSession = selectedSession ?? data.currentSession
    const nextValue = !sessionInfo?.registrationClosed

    try {
      // Goes through the bot: reopening also deletes the closed-registration image.
      await callBot('/api/registration', {
        chatId,
        postId,
        sessionNumber: currentSession,
        registrationClosed: nextValue,
      })
    } catch (error: any) {
      toast.error(error?.message || 'فشل تحديث حالة التسجيل')
      console.error('Toggle registration closed failed:', error)
      return
    }

    // When closing registration, also (re)send the list so the closed-registration
    // image is pushed to the chat immediately — same as clicking إرسال قائمة الأسماء.
    if (nextValue && !(await sendParticipantList(currentSession))) {
      toast.error('تم إغلاق تسجيل الأدوار، لكن فشل إرسال القائمة', { id: SEND_LIST_TOAST_ID })
      return
    }

    toast.success(nextValue ? 'تم إغلاق تسجيل الأدوار' : 'تم فتح تسجيل الأدوار')
  }

  const handleBulkUpdateSessionType = async (entryIds: string[], sessionType: SessionType) => {
    try {
      await bulkUpdateTurnQueueSessionType({ entryIds: entryIds as any[], sessionType })
      toast.success(`تم تحديث نوع المشاركة لـ ${entryIds.length.toLocaleString('ar-EG')} مشترك`)
    } catch (error) {
      toast.error('فشل تحديث نوع المشاركة')
      console.error('Bulk update session type failed:', error)
      throw error
    }
  }

  const handleAddFromMessages = async (userId: number, sessionType: string | undefined, messageId: number, autoReact: boolean) => {
    try {
      await addUserToList({
        chatId,
        postId,
        userId,
        sessionNumber: data?.currentSession,
        sessionType,
      })
      toast.success('تم إضافة المستخدم!')
      // Detect and store the participant's real name from this message,
      // regardless of the auto-react toggle (mirrors the admin 👌 reaction).
      callBot('/api/detect-name', { chatId, postId, messageId }).catch(() => {})
      // The ❤ reaction stays gated behind the auto-react toggle.
      if (autoReact) {
        callBot('/api/react', { chatId, postId, messageId }).catch(() => {})
      }
    } catch (error: any) {
      toast.error(adminActionErrorMessage(error, 'فشل إضافة المستخدم'))
      throw error
    }
  }

  if (!data) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader />
      </div>
    )
  }

  // Count unique users (some users may have multiple participation types)
  const uniqueUserIds = new Set([
    ...data.activeUsers.map(u => u.id),
    ...data.completedUsers.map(u => u.id)
  ])
  const totalUsers = uniqueUserIds.size

  return (
    <div className="p-3 sm:p-6 md:p-8 h-full flex flex-col">
      <div className="mb-3 sm:mb-4 md:mb-6">
        <Link href="/halaqas">
          <Button variant="ghost" size="sm" className="mb-2 sm:mb-3 md:mb-4 gap-2">
            <ArrowRight className="h-4 w-4" />
            <span>العودة للحلقات</span>
          </Button>
        </Link>

        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-1">
              {postDetails?.createdAt && (
                <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-foreground">
                  {new Date(postDetails.createdAt).toLocaleDateString('ar-EG', {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  })}
                </h1>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
              {availableSessions && availableSessions.length >= 1 && (
                <Select
                  value={(selectedSession ?? data.currentSession).toString()}
                  onValueChange={(val) => setSelectedSession(Number(val))}
                >
                  <SelectTrigger className="w-auto min-w-[140px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {availableSessions.map((session: { sessionNumber: number; teacherName?: string | null; supervisorName?: string | null; origin?: string | null; platform?: string | null }) => (
                      <SelectItem key={session.sessionNumber} value={session.sessionNumber.toString()}>
                        الحلقة {session.sessionNumber.toLocaleString('ar-EG')}
                        {session.teacherName && ` (${session.teacherName})`}
                        {session.origin === 'external' && ` · ${PLATFORM_LABELS[session.platform ?? ''] ?? 'قائمة يدوية'}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon">
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuItem onClick={handleStartNewSession}>
                  <Plus className="h-4 w-4 ml-2" />
                  بدء حلقة جديدة
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setManualListMode('create')}
                  disabled={!postDetails || !telegramUser}
                >
                  <ClipboardPlus className="h-4 w-4 ml-2" />
                  إضافة حلقة بقائمة يدوية
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setManualListMode('replace')}
                  disabled={sessionInfo?.isLocked || !postDetails || !telegramUser}
                >
                  <ClipboardList className="h-4 w-4 ml-2" />
                  تعديل الحلقة بقائمة يدوية
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={handleEditTeacherName}
                  disabled={sessionInfo?.isLocked}
                >
                  <Pencil className="h-4 w-4 ml-2" />
                  تعديل اسم المعلمة
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setIsBulkSessionTypeModalOpen(true)}
                  disabled={sessionInfo?.isLocked || !data?.activeUsers?.length}
                >
                  <Tags className="h-4 w-4 ml-2" />
                  تعديل نوع المشاركة للكل
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {sessionInfo?.isLocked ? (
                  <DropdownMenuItem onClick={() => setIsUnlockModalOpen(true)}>
                    <LockOpen className="h-4 w-4 ml-2" />
                    فتح الحلقة
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onClick={handleLockSession}>
                    <Lock className="h-4 w-4 ml-2" />
                    إنهاء الحلقة
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={handleToggleRegistrationClosed}
                  disabled={sessionInfo?.isLocked}
                >
                  {sessionInfo?.registrationClosed ? (
                    <>
                      <DoorOpen className="h-4 w-4 ml-2" />
                      فتح تسجيل الأدوار
                    </>
                  ) : (
                    <>
                      <DoorClosed className="h-4 w-4 ml-2" />
                      إغلاق تسجيل الأدوار
                    </>
                  )}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setIsAddUserModalOpen(true)}
                  disabled={sessionInfo?.isLocked}
                >
                  <UserSearch className="h-4 w-4 ml-2" />
                  إضافة مستخدم يدوياً
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setIsRegisterUserModalOpen(true)}
                >
                  <UserPlus className="h-4 w-4 ml-2" />
                  تسجيل مستخدم جديد
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => { navigator.clipboard.writeText(postId.toString()); toast.success('تم نسخ معرف المنشور') }}>
                  <Hash className="h-4 w-4 ml-2" />
                  نسخ معرف المنشور
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => { navigator.clipboard.writeText(chatId.toString()); toast.success('تم نسخ معرف المحادثة') }}>
                  <MessageSquare className="h-4 w-4 ml-2" />
                  نسخ معرف المحادثة
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleCopyTelegramNames}>
                  <Copy className="h-4 w-4 ml-2" />
                  نسخ قائمة الأسماء
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={handleSendParticipantList}
                  disabled={sessionInfo?.isLocked || sessionInfo?.origin === 'external'}
                >
                  <Send className="h-4 w-4 ml-2" />
                  إرسال قائمة الأسماء
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <span className="ml-2">{selectedFlower}</span>
                    اختيار الزينة
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {FLOWER_OPTIONS.map((flower) => (
                      <DropdownMenuItem
                        key={flower}
                        onClick={() => handleFlowerChange(flower)}
                      >
                        <span className="ml-2">{flower}</span>
                        {flower === selectedFlower && '✓'}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setIsDeleteSessionModalOpen(true)}
                  className="text-red-600 focus:text-red-600 dark:text-red-500 dark:focus:text-red-500"
                >
                  <Trash2 className="h-4 w-4 ml-2" />
                  حذف الحلقة
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <div className="text-right flex items-center gap-2">
              <div>
                <div className="text-xs sm:text-sm text-muted-foreground">حضور</div>
                <div className="text-lg sm:text-xl md:text-2xl font-bold text-foreground">{totalUsers}</div>
              </div>
              <Link href={`/posts/${chatId}/${postId}/summary`}>
                <Button variant="ghost" size="icon" title="عرض ملخص المشاركة">
                  <Eye className="h-5 w-5" />
                </Button>
              </Link>
            </div>
            </div>
            <div className="flex flex-col gap-1 text-xs sm:text-sm text-muted-foreground" dir="rtl">
              <div className="flex items-center gap-2">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-6 w-6">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {isCurrentUserSupervisor && (
                      <DropdownMenuItem
                        onClick={handleEditSupervisorName}
                        disabled={sessionInfo?.isLocked}
                      >
                        <Pencil className="h-4 w-4 ml-2" />
                        تعديل الاسم المفضل
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      onClick={handleAddMeAsSupervisor}
                      disabled={sessionInfo?.isLocked}
                    >
                      <UserPlus className="h-4 w-4 ml-2" />
                      أضفني كمشرفة
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setIsAddSupervisorModalOpen(true)}
                      disabled={sessionInfo?.isLocked}
                    >
                      <UserPlus className="h-4 w-4 ml-2" />
                      أضف مشرفة
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <span className="font-medium">المشرفات:</span>
              </div>
              {supervisors && supervisors.length > 0 ? (
                <div className="flex flex-col gap-0.5 pr-8">
                  {supervisors.map((s) => (
                    <div key={s.userId} className="flex items-center gap-1">
                      <button
                        onClick={() => handleRemoveSupervisor(s.userId)}
                        disabled={sessionInfo?.isLocked || supervisors.length <= 1}
                        className="text-muted-foreground hover:text-destructive disabled:opacity-40 transition-colors p-0.5 rounded"
                        title="إزالة المشرفة"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      <span>{s.name}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="pr-8 text-muted-foreground/60">لم يتم تعيين مشرفة</span>
              )}
            </div>
            {sessionInfo?.isLocked && (
              <div className="flex items-center gap-1.5 text-xs sm:text-sm text-amber-600 dark:text-amber-400 text-right">
                <Lock className="h-3.5 w-3.5" />
                <span>الحلقة مغلقة</span>
              </div>
            )}
          </div>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'turns' | 'messages')} className="flex-1 min-h-0 flex flex-col">
        <TabsList className="w-full mb-2" dir="rtl">
          <TabsTrigger value="turns" className="flex-1">الأدوار</TabsTrigger>
          <TabsTrigger value="messages" className="flex-1">الرسائل</TabsTrigger>
        </TabsList>

        <TabsContent value="turns" className="flex-1 min-h-0 overflow-auto mt-0">
          <UserList
            chatId={chatId}
            postId={postId}
            activeUsers={data.activeUsers}
            completedUsers={data.completedUsers}
            onReorder={handleReorder}
            onDelete={handleDelete}
            onDeleteCompleted={handleDeleteCompleted}
            onComplete={handleComplete}
            onSkip={handleSkip}
            onUnskip={handleUnskip}
            onUpdateSessionType={handleUpdateSessionType}
            onUpdateDisplayName={handleUpdateDisplayName}
            onAddTurnAfter3={handleAddTurnAfter3}
            onEditNotes={handleOpenEditNotes}
            onEditScore={handleOpenEditScore}
            onSetCompensation={handleSetCompensationDates}
            isLocked={sessionInfo?.isLocked || false}
          />
        </TabsContent>

        <TabsContent value="messages" className="flex-1 min-h-0 overflow-hidden mt-0">
          <PostMessagesView
            chatId={chatId}
            postId={postId}
            onAddToQueue={handleAddFromMessages}
            isLocked={sessionInfo?.isLocked || false}
          />
        </TabsContent>
      </Tabs>

      <AddUserModal
        isOpen={isAddUserModalOpen}
        onClose={() => setIsAddUserModalOpen(false)}
        onAdd={handleAddUser}
      />

      <RegisterUserModal
        isOpen={isRegisterUserModalOpen}
        onClose={() => setIsRegisterUserModalOpen(false)}
        onRegister={handleRegisterUser}
      />

      <EditNotesModal
        isOpen={isEditNotesModalOpen}
        onClose={() => setIsEditNotesModalOpen(false)}
        onSave={handleSaveNotes}
        currentNotes={notesModalState?.currentNotes}
        userName={notesModalState?.userName || ''}
      />

      <EditScoreModal
        isOpen={isEditScoreModalOpen}
        onClose={() => {
          setIsEditScoreModalOpen(false)
          setScoreModalState(null)
        }}
        onSave={handleSaveScore}
        currentScore={scoreModalState?.currentScore}
        userName={scoreModalState?.userName || ''}
      />

      <CompensationModal
        isOpen={isCompensationModalOpen}
        onClose={() => {
          setIsCompensationModalOpen(false)
          setCompensationModalState(null)
        }}
        onSave={handleSaveCompensation}
        currentDates={compensationModalState?.currentDates}
        userName={compensationModalState?.userName || ''}
      />

      <StartNewSessionModal
        isOpen={isStartNewSessionModalOpen}
        onClose={() => setIsStartNewSessionModalOpen(false)}
        onStart={handleStartNewSessionSubmit}
      />

      {manualListMode && postDetails && telegramUser && (
        <ManualListModal
          isOpen
          onClose={() => setManualListMode(null)}
          mode={manualListMode}
          chatId={chatId}
          postId={postId}
          channelId={CHANNEL_ID}
          sessionNumber={selectedSession ?? data.currentSession}
          existingCount={data.activeUsers.length + data.completedUsers.length}
          halaqaTimestamp={postDetails.createdAt}
          appliedBy={telegramUser.id}
          onApplied={(sessionNumber) => setSelectedSession(sessionNumber)}
        />
      )}

      <UnlockSessionModal
        isOpen={isUnlockModalOpen}
        onClose={() => setIsUnlockModalOpen(false)}
        onUnlock={handleUnlockSession}
        sessionNumber={selectedSession ?? data.currentSession}
      />

      <AddSupervisorModal
        isOpen={isAddSupervisorModalOpen}
        onClose={() => setIsAddSupervisorModalOpen(false)}
        onAdd={handleAddSupervisor}
        sessionNumber={selectedSession ?? data.currentSession}
        candidates={addableSupervisors}
      />

      <DeleteSessionModal
        isOpen={isDeleteSessionModalOpen}
        onClose={() => setIsDeleteSessionModalOpen(false)}
        onDelete={handleDeleteSession}
        sessionNumber={selectedSession ?? data.currentSession}
        participantCount={data.activeUsers.length + data.completedUsers.length}
      />

      <BulkSessionTypeModal
        isOpen={isBulkSessionTypeModalOpen}
        onClose={() => setIsBulkSessionTypeModalOpen(false)}
        onConfirm={handleBulkUpdateSessionType}
        activeUsers={data.activeUsers}
      />

    </div>
  )
}
