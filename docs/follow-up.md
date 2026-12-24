# سجل الحضور: follow-up on absences

The attendance record page (الرئيسية → سجل الحضور) has two tabs. The logic is
in `packages/web/src/lib/follow-up.ts` (tests in `follow-up.test.ts`), the
backend in `packages/db/convex/attendance.ts`. Keep this page and those files
in step. Days follow the rules in docs/absence-rate.md: a participation belongs
to its post's day in Egypt time, and today never counts.

Both tabs have the «عرض» filter by مسؤولة الشؤون (طالباتي, الكل, غير
موزعة, an admin): see docs/responsible-admin.md.

## متابعة الغياب (follow-up list)

### غابت آخر ٣ أيام

A student on the course roster is listed when she was absent on **each** of
the three days before today.

- **Ordinary day:** absent unless she did تسميع or اختبار that day, a تعويض
  covers it, or an admin excused it (غياب بعذر).
- **Exam day:** absent unless she sat that exam on any of its days (a
  multi-day exam sat on another of its days is not an absence). An exam that
  hasn't ended yet is not an absence. Exams can't be excused.
- Days before she joined the course (`channelStudents.addedAt`) don't count. A
  student who joined but never attended is listed.
- Students removed from the course aren't listed. Someone added to a halaqa by
  mistake leaves the roster when that turn is deleted, if it was her only tie
  to the course (`unenrollIfOnlyTurn` in `packages/db/convex/enrollment.ts`).

**تم التواصل** opens a dialog with an editable note, pre-filled «تم التواصل
بتاريخ … وتحتاج متابعة». Saving adds it to her notes and moves her to the
section below (`channelStudents.followUpSince`).

### بانتظار الرد

Students marked تم التواصل, oldest first, whatever their attendance, with the
note written when they were contacted. **تم الرد** opens a dialog with an
editable note, pre-filled «تم الرد بتاريخ …». Saving adds it to her notes,
clears the mark and records the day (`followUpResolvedAt`). Absences up to that
day no longer count: she is listed again only after three new absent days.

تم الرد is also on her page while she is marked. Marking تم التواصل is only
from the list.

## الحضور اليومي (daily attendance)

The last 14 days, newest first (عرض المزيد adds 14 more, up to 84). Each day
shows who attended (تسميع or اختبار that day), who made it up with a تعويض,
who was excused (not on exam days), and who was absent. Students count from
the day they joined the course. Today is shown as not finished.

## Notes

Her page (الطالبات → a student) has a ملاحظات card: notes by admins, newest
first, with the author and time (in the viewer's time zone). Any admin of the
course can add a note; only its author can delete it. Follow-up notes are
tagged متابعة / تم الرد. Notes belong to one course.

## Cost

Both tabs read the course roster, the marked exams, the excused days in range,
and only the تسميع / اختبار / تعويض rows completed since the first day shown,
through the `participationHistory.by_chat_type_completed` index (اختبار rows
reach back to the start of a marked exam still running into the range). They
never scan the course's whole history; the old page did, and stopped loading
once the history grew past Convex's read limits.
