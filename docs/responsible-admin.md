# مسؤولة الشؤون: each student's responsible admin

Each student on a course's roster can have one admin who follows up with her
(`channelStudents.assignedAdminId`). The backend is
`packages/db/convex/assignment.ts` (tests in
`packages/testing/test/responsible-admin.test.ts`); the filter logic is
`packages/web/src/lib/admin-filter.ts` (tests in `admin-filter.test.ts`).

## A filter, not a lock

Every admin of the course still sees every student and can do everything with
her: open her page, add notes, mark تم التواصل / تم الرد, excuse a day, add
her to a halaqa. Notes and follow-up marks already record who wrote them, so
the responsible admin sees who else contacted her student. This is so admins
can cover for each other, and so a wrong assignment never hides a student.

## Who can be assigned

- One admin per student per course. A student in two courses can have a
  different admin in each.
- Only current admins of the course (`channelAdmins` without `removedAt`),
  and not bots: Telegram lists the bot itself as a channel admin, so the sync
  keeps its row with `isBot` set and it is left out of these options.
  When an admin is removed in Telegram, her students show as غير موزعة until
  someone reassigns them; her old assignment is kept in the row but ignored.
- Assigning or reassigning takes the admin passcode, like the app's other
  administrative actions (adding or removing a student, deleting a halaqa):
  any admin may see and filter, but only whoever holds the passcode
  distributes students. Both places ask for it in the same dialog
  (`AssignStudentsDialog`), and the server checks it.
  `assignStudents` is all-or-nothing: one student who isn't on the roster fails
  the whole call.

## Where it shows

- **الطالبات:** a «عرض» filter: طالباتي, الكل, غير موزعة, then each other
  admin who has students, each with its count (admins with none are left out
  of the filter but still offered when assigning). Each card shows «مع فلانة», «معي» or «غير
  موزعة». Search ignores the filter and covers the whole course.
  **توزيع الطالبات** turns on selection: tap students (or تحديد المعروضات),
  choose an admin or بدون مسؤولة شؤون, then تعيين and the passcode.
- **Her page:** the مسؤولة الشؤون card, to change her admin (with the passcode;
  cancelling keeps the saved one). If she belongs
  to another admin it says so («هذه الطالبة مع فلانة، ويمكنكِ متابعتها
  أيضاً»).
- **سجل الحضور:** the same filter at the top of both tabs. In متابعة الغياب,
  students who aren't the viewer's own show «مع فلانة» or «غير موزعة».

## Which view opens

The choice is remembered per course on the device (`localStorage`), shared by
both pages. With no choice yet, the page opens on طالباتي if the admin has at
least one student, else on الكل (a head supervisor with none, or before
students are distributed). A remembered admin who has left the course falls
back to that default.
