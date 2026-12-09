import { useState } from 'react'

// مسؤولة الشؤون: filter الطالبات and سجل الحضور by the admin who follows up
// with each student. A filter, not a lock: every option is open to every
// admin. See docs/responsible-admin.md.

/** طالباتي, الكل, غير موزعة, or one admin's Telegram user ID */
export type AdminFilter = 'mine' | 'all' | 'unassigned' | number

export interface CourseAdmin {
  userId: number
  name: string
}

export interface Assignable {
  assignedAdminId?: number | null
}

/**
 * The view to open with when the admin hasn't picked one on this device:
 * طالباتي if she has students, else الكل (a head supervisor with none, or
 * before anyone was distributed) so she never lands on an empty page.
 */
export function defaultAdminFilter(students: Assignable[], me: number | null): AdminFilter {
  return me !== null && students.some((s) => s.assignedAdminId === me) ? 'mine' : 'all'
}

/**
 * The admins the «عرض» filter offers by name: only those who have at least one
 * student, so a long list of admins doesn't bury the ones that matter.
 */
export function adminsWithStudents(admins: CourseAdmin[], students: Assignable[]): CourseAdmin[] {
  const assigned = new Set(students.map((s) => s.assignedAdminId ?? null))
  return admins.filter((a) => assigned.has(a.userId))
}

/**
 * A stored choice that no longer applies (an admin who left the course, or who
 * no longer has any students) falls back to the default.
 */
export function resolveAdminFilter(
  stored: AdminFilter | null,
  students: Assignable[],
  me: number | null,
  admins: CourseAdmin[],
): AdminFilter {
  if (stored === null) return defaultAdminFilter(students, me)
  if (typeof stored === 'number' && !adminsWithStudents(admins, students).some((a) => a.userId === stored)) {
    return defaultAdminFilter(students, me)
  }
  if (stored === 'mine' && me === null) return 'all'
  return stored
}

export function matchesAdminFilter(student: Assignable, filter: AdminFilter, me: number | null): boolean {
  const assigned = student.assignedAdminId ?? null
  switch (filter) {
    case 'all':
      return true
    case 'unassigned':
      return assigned === null
    case 'mine':
      return me !== null && assigned === me
    default:
      return assigned === filter
  }
}

export function filterByAdmin<T extends Assignable>(students: T[], filter: AdminFilter, me: number | null): T[] {
  return filter === 'all' ? students : students.filter((s) => matchesAdminFilter(s, filter, me))
}

export function adminFilterLabel(filter: AdminFilter, admins: CourseAdmin[]): string {
  if (filter === 'mine') return 'طالباتي'
  if (filter === 'all') return 'الكل'
  if (filter === 'unassigned') return 'غير موزعة'
  return admins.find((a) => a.userId === filter)?.name ?? 'مسؤولة الشؤون'
}

/** "طالبة واحدة", "طالبتان", "٣ طالبات", "١١ طالبة": Arabic number agreement */
export function studentCount(n: number): string {
  if (n === 1) return 'طالبة واحدة'
  if (n === 2) return 'طالبتان'
  const num = n.toLocaleString('ar-EG')
  const rest = n % 100
  return rest >= 3 && rest <= 10 ? `${num} طالبات` : `${num} طالبة`
}

// Select values are strings
export const encodeAdminFilter = (filter: AdminFilter): string => String(filter)
export function decodeAdminFilter(value: string | null): AdminFilter | null {
  if (value === 'mine' || value === 'all' || value === 'unassigned') return value
  if (value === null || value.trim() === '') return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

const storageKey = (chatId: number) => `halaqabot.adminFilter.${chatId}`

function readStored(chatId: number): AdminFilter | null {
  try {
    return decodeAdminFilter(localStorage.getItem(storageKey(chatId)))
  } catch {
    return null
  }
}

/**
 * The admin's chosen view for this course, remembered on this device and
 * shared by الطالبات and سجل الحضور. null until she picks one.
 */
export function useStoredAdminFilter(chatId: number): [AdminFilter | null, (filter: AdminFilter) => void] {
  const [state, setState] = useState<{ chatId: number; filter: AdminFilter | null }>(() => ({
    chatId,
    filter: readStored(chatId),
  }))
  const filter = state.chatId === chatId ? state.filter : readStored(chatId)
  const setFilter = (next: AdminFilter) => {
    setState({ chatId, filter: next })
    try {
      localStorage.setItem(storageKey(chatId), encodeAdminFilter(next))
    } catch {
      // localStorage may be unavailable; the choice still holds on this page.
    }
  }
  return [filter, setFilter]
}
