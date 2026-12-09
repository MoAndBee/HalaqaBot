import { describe, expect, test } from 'bun:test'
import {
  decodeAdminFilter,
  defaultAdminFilter,
  encodeAdminFilter,
  adminsWithStudents,
  filterByAdmin,
  resolveAdminFilter,
  studentCount,
} from './admin-filter'

const SARA = 1
const MARYAM = 2
const HIND = 3
const admins = [
  { userId: SARA, name: 'سارة' },
  { userId: MARYAM, name: 'مريم' },
  { userId: HIND, name: 'هند' },
]
const students = [
  { userId: 10, assignedAdminId: SARA },
  { userId: 11, assignedAdminId: MARYAM },
  { userId: 12, assignedAdminId: null },
  { userId: 13 },
]
const ids = (list: { userId: number }[]) => list.map((s) => s.userId)

describe('admin filter', () => {
  test('طالباتي, one admin, غير موزعة and الكل', () => {
    expect(ids(filterByAdmin(students, 'mine', SARA))).toEqual([10])
    expect(ids(filterByAdmin(students, MARYAM, SARA))).toEqual([11])
    expect(ids(filterByAdmin(students, 'unassigned', SARA))).toEqual([12, 13])
    expect(ids(filterByAdmin(students, 'all', SARA))).toEqual([10, 11, 12, 13])
    expect(filterByAdmin(students, 'mine', null)).toEqual([])
  })

  test('opens on طالباتي only for an admin who has students', () => {
    expect(defaultAdminFilter(students, SARA)).toBe('mine')
    expect(defaultAdminFilter(students, 99)).toBe('all')
    expect(defaultAdminFilter(students, null)).toBe('all')
  })

  test('the filter names only admins who have students', () => {
    expect(ids(adminsWithStudents(admins, students))).toEqual([SARA, MARYAM])
    expect(adminsWithStudents(admins, [])).toEqual([])
  })

  test('a stored choice wins, unless its admin left the course or has no students', () => {
    expect(resolveAdminFilter(HIND, students, SARA, admins)).toBe('mine')
    expect(resolveAdminFilter(HIND, students, 99, admins)).toBe('all')
    expect(resolveAdminFilter('unassigned', students, SARA, admins)).toBe('unassigned')
    expect(resolveAdminFilter(MARYAM, students, SARA, admins)).toBe(MARYAM)
    expect(resolveAdminFilter(77, students, SARA, admins)).toBe('mine')
    expect(resolveAdminFilter(null, students, 99, admins)).toBe('all')
    expect(resolveAdminFilter('mine', students, null, admins)).toBe('all')
  })

  test('counts students with Arabic number agreement', () => {
    expect([1, 2, 3, 10, 11, 100, 103].map(studentCount)).toEqual([
      'طالبة واحدة', 'طالبتان', '٣ طالبات', '١٠ طالبات', '١١ طالبة', '١٠٠ طالبة', '١٠٣ طالبات',
    ])
  })

  test('round-trips through a string', () => {
    for (const f of ['mine', 'all', 'unassigned', SARA] as const) {
      expect(decodeAdminFilter(encodeAdminFilter(f))).toBe(f)
    }
    expect(decodeAdminFilter('nonsense')).toBeNull()
    expect(decodeAdminFilter(null)).toBeNull()
  })
})
