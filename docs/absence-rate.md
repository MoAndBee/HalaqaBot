# نسبة الغياب (absence rate)

Shown in the stats card under a student's calendar (الطالبات → a student), for
the month shown in the calendar. The logic is in
`packages/web/src/lib/absence.ts` (tests in `absence.test.ts`); keep this page
and that file in step.

## What counts

The month is split into **units**. Each unit is either an ordinary day or an
exam.

- **Every calendar day is a halaqa day.** There are no break days. A day with
  no activity at all in the course still counts.
- **Which day.** A participation belongs to the day its **post** was made
  (halaqas are organised by post), in Egypt time, for every admin wherever
  she lives. A تسميع finished after midnight still counts for the post's day.
- **Ordinary day.** She attended if, that day, she did **تسميع** or **اختبار**,
  or a **تعويض** covers it (`compensatingForDates`). A تعويض counts for the
  days it makes up, not for the day it was done, like the attendance record.
  تلاوة, مراجعة, دعم and تطبيق alone don't count as attending.
- **Exam.** An exam is **one unit**, however many days it spans. She attended
  if she did **اختبار** on any one of its days. تسميع and تعويض don't count
  for an exam, and she doesn't need تسميع on an exam's days.
  - Admins mark which days make up one exam on the exams page (الاختبارات →
    تحديد أيام اختبار واحد), and give it a name. A day belongs to at most one
    exam.
  - Any day with an اختبار in the course that no admin marked is a **one-day
    exam**.

نسبة الغياب = missed units ÷ counted units.

The card on the student page shows الأيام المحسوبة (counted units), then a bar
and three tiles that split them into في الوقت, تعويض and غياب. Each tile gives
a count and its share of the counted units, so the counts add up to الأيام
المحسوبة and the shares to 100%. The غياب share is نسبة الغياب. Below them are
the excused days (not counted) and the list of missed days and exams.

A تعويض day is a day she attended **only** through a تعويض: it was made up
later.

- Exams are in the denominator: an exam she sat counts as attending on time.
  An exam can't be made up, so a تعويض for an exam day doesn't count.
- A تعويض covering several days counts once per day it covers.
- A day she also did تسميع or اختبار on isn't a تعويض day.
- It counts in the month of the day it makes up, not the day it was done.
- It uses the same counted days as نسبة الغياب (not today, not before her
  first participation, not after removal).

## غياب بعذر (excused absence)

On her calendar, an admin can click a day she missed, or today or any later
day (to excuse it ahead of time), and record **غياب بعذر** with an optional
reason. Stored in `excusedAbsences`, one row per day.

- An excused day she didn't attend is left out entirely: neither present nor
  absent, so it lowers the number of counted days. The card lists these days.
- Attending wins: if she does تسميع or اختبار that day, or a تعويض later
  covers it, the day counts as attended. The excuse stays recorded (and shows
  on the calendar dialog) until an admin removes it.
- Exams can't be excused. A marked exam's days are refused; an excuse on a day
  that later turns out to be an exam day is ignored.
- It also keeps the day off the follow-up list (docs/follow-up.md).

## What isn't counted

- **Today is never counted.** Only days before today, so nobody shows as absent
  while the day is still going.
- **An exam is counted only once its last day has passed**, and it counts in
  the month of its **last** day. An exam held on Nov 30 and Dec 1 appears in
  December's rate, even if she sat it on Nov 30.
- **Days after `removedAt` aren't counted.** Nothing from the day she was
  removed from the roster (`channelStudents.removedAt`) onward counts. If she
  is re-added, `removedAt` is cleared and that gap counts as absences. This is
  accepted for now; fixing it needs a history of removals.
- **Nothing before her first participation** in the course (of any type)
  counts, so a student who joined mid-month isn't absent before she joined.
  An exam counts if any of its days falls in her counted period. A student on
  the roster who **never took part** counts from the day she joined it
  (`channelStudents.addedAt`), so her page shows the same missed days that put
  her on the follow-up list.

## Time zone

Days are Egypt days (`Africa/Cairo`, daylight saving included), the day each
participation's post was made, so every admin sees the same days wherever she
lives. A تعويض date is the calendar day the picker stored (as UTC midnight).
Clock times, like when a تعويض was done or a note was written, are shown in
the viewer's own time zone. Marked exam days and excused days are stored as
`"YYYY-MM-DD"` strings. The day logic is in `packages/web/src/lib/days.ts`.

## Exams page

The exams page lists exams, not days: a marked exam with all its days, and each
unmarked exam day on its own. Opening one shows every student who sat it across
its days (with the day, for multi-day exams). Copying results
(نسخ نتائج الاختبار) and pasting scores (إدخال الدرجات دفعة واحدة) both work on
the whole exam. A student the paste adds is filed under the exam's busiest
halaqa.

## Cost

The student page reads her own history (`by_user` index) with each row's post,
her excused days, the course's marked exams, and only the shown month's
اختبار rows through the
`participationHistory.by_chat_type_completed` index. It doesn't scan the
course's whole history.
