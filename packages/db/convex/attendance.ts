import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { DataModel, Doc } from "./_generated/dataModel";
import type { GenericDatabaseReader } from "convex/server";
import { requireChatAccess, requireStudentAccess, type Caller } from "./auth";
import { studentDisplayName } from "./enrollment";
import { activeAssignee, courseAdmins } from "./assignment";

// سجل الحضور (attendance record): the absence follow-up list, the daily
// attendance tab, student notes and excused absences (غياب بعذر).
//
// Days are worked out in the web app (packages/web/src/lib/days.ts): a
// participation belongs to the day its post was made, in Egypt time. These
// functions return each row's post time for that. See docs/follow-up.md and
// docs/absence-rate.md.

type Db = GenericDatabaseReader<DataModel>;

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest history the daily tab may ask for */
const MAX_RANGE_MS = 120 * DAY_MS;
const MAX_TEXT = 2000;

// Types that make or cover attendance: تسميع and اختبار on the day, تعويض for
// the days it makes up.
const ATTENDANCE_TYPES = ["تسميع", "اختبار", "تعويض"] as const;

function checkDay(day: string): string {
  if (!DAY_KEY.test(day)) throw new ConvexError(`تاريخ غير صالح: ${day}`);
  return day;
}

/** Start of a "YYYY-MM-DD" day in UTC, minus a day: safely before it in Egypt time. */
function safelyBefore(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) - DAY_MS;
}

function cleanText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new ConvexError("اكتبي نص الملاحظة");
  if (trimmed.length > MAX_TEXT) throw new ConvexError("الملاحظة طويلة جداً");
  return trimmed;
}

function authorOf(caller: Caller): number | undefined {
  return caller.kind === "user" ? caller.userId : undefined;
}

/** Post time of each (chatId, postId), for the day a participation belongs to. */
export async function postTimes(db: Db, rows: { chatId: number; postId: number }[]) {
  const keys = new Map<string, { chatId: number; postId: number }>();
  for (const r of rows) keys.set(`${r.chatId}:${r.postId}`, r);
  const times = new Map<string, number>();
  await Promise.all(
    [...keys].map(async ([key, { chatId, postId }]) => {
      const post = await db
        .query("posts")
        .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
        .first();
      if (post) times.set(key, post.createdAt);
    }),
  );
  return (r: { chatId: number; postId: number }) => times.get(`${r.chatId}:${r.postId}`) ?? null;
}

async function adminNames(db: Db, ids: (number | undefined)[]) {
  const names = new Map<number, string>();
  await Promise.all(
    [...new Set(ids.filter((id): id is number => id !== undefined))].map(async (id) => {
      const rows = await db
        .query("channelAdmins")
        .withIndex("by_user", (q) => q.eq("userId", id))
        .collect();
      for (const admin of rows) {
        const name =
          admin.preferredName || `${admin.firstName || ""} ${admin.lastName || ""}`.trim();
        if (name) {
          names.set(id, name);
          if (admin.preferredName) break;
        }
      }
    }),
  );
  return names;
}

async function enrollmentOf(db: Db, chatId: number, userId: number) {
  const rows = await db
    .query("channelStudents")
    .withIndex("by_chat_user", (q) => q.eq("chatId", chatId).eq("userId", userId))
    .collect();
  return rows.find((r) => r.removedAt === undefined) ?? rows[0] ?? null;
}

/**
 * What both tabs of سجل الحضور need, for the days from fromDay on: the course
 * roster, every تسميع / اختبار / تعويض completed since then (with its post's
 * time), the marked exams, and the excused days. اختبار rows also reach back
 * to the first day of any marked exam still running into the range, so a
 * multi-day exam sat before the range still counts.
 */
export const getCourseAttendance = query({
  args: { chatId: v.number(), fromDay: v.string() },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    const fromDay = checkDay(args.fromDay);
    const since = safelyBefore(fromDay);
    if (Date.now() - since > MAX_RANGE_MS) throw new ConvexError("المدة طويلة جداً");

    const [enrollments, exams, excused] = await Promise.all([
      ctx.db
        .query("channelStudents")
        .withIndex("by_chat", (q) => q.eq("chatId", args.chatId))
        .collect(),
      ctx.db
        .query("exams")
        .withIndex("by_chat", (q) => q.eq("chatId", args.chatId))
        .collect(),
      ctx.db
        .query("excusedAbsences")
        .withIndex("by_chat_day", (q) => q.eq("chatId", args.chatId).gte("day", fromDay))
        .collect(),
    ]);

    const examSince = Math.min(
      since,
      ...exams
        .filter((e) => e.days[e.days.length - 1] >= fromDay)
        .map((e) => safelyBefore(e.days[0])),
    );
    const rowsByType = await Promise.all(
      ATTENDANCE_TYPES.map((type) =>
        ctx.db
          .query("participationHistory")
          .withIndex("by_chat_type_completed", (q) =>
            q
              .eq("chatId", args.chatId)
              .eq("sessionType", type)
              .gte("completedAt", type === "اختبار" ? examSince : since),
          )
          .collect(),
      ),
    );
    const rows = rowsByType.flat();
    const postTime = await postTimes(ctx.db, rows);

    const active = enrollments.filter((e) => e.removedAt === undefined);
    const adminIds = new Set((await courseAdmins(ctx.db, args.chatId)).map((a) => a.userId));
    const users = await Promise.all(
      active.map((e) =>
        ctx.db
          .query("users")
          .withIndex("by_user_id", (q) => q.eq("userId", e.userId))
          .first(),
      ),
    );

    // The note written when each student under follow-up was contacted
    const followUpNotes = new Map<number, Doc<"studentNotes">>();
    await Promise.all(
      active
        .filter((e) => e.followUpSince !== undefined)
        .map(async (e) => {
          const notes = await ctx.db
            .query("studentNotes")
            .withIndex("by_chat_user", (q) => q.eq("chatId", args.chatId).eq("userId", e.userId))
            .collect();
          const latest = notes
            .filter((n) => n.kind === "followup")
            .sort((a, b) => b.createdAt - a.createdAt)[0];
          if (latest) followUpNotes.set(e.userId, latest);
        }),
    );

    const roster = active.flatMap((e, i) => {
      const user = users[i];
      if (!user) return [];
      const note = followUpNotes.get(e.userId);
      return [
        {
          userId: e.userId,
          name: studentDisplayName(user),
          addedAt: e.addedAt,
          followUpSince: e.followUpSince ?? null,
          followUpResolvedAt: e.followUpResolvedAt ?? null,
          followUpNote: note ? { text: note.text, createdAt: note.createdAt } : null,
          assignedAdminId: activeAssignee(e, adminIds),
        },
      ];
    });

    return {
      roster,
      participations: rows.map((r) => ({
        userId: r.userId,
        sessionType: r.sessionType,
        completedAt: r.completedAt,
        postCreatedAt: postTime(r),
        compensatingForDates: r.compensatingForDates ?? null,
      })),
      exams: exams.map((e) => ({ name: e.name, days: e.days })),
      excused: excused.map((x) => ({ userId: x.userId, day: x.day })),
    };
  },
});

// ---------------------------------------------------------------------------
// Notes

/** Her notes in this course, newest first, and whether she is under follow-up. */
export const getStudentNotes = query({
  args: { chatId: v.number(), userId: v.number() },
  handler: async (ctx, args) => {
    const caller = await requireStudentAccess(ctx, args.userId, args.chatId);
    const [notes, enrollment] = await Promise.all([
      ctx.db
        .query("studentNotes")
        .withIndex("by_chat_user", (q) => q.eq("chatId", args.chatId).eq("userId", args.userId))
        .collect(),
      enrollmentOf(ctx.db, args.chatId, args.userId),
    ]);
    const names = await adminNames(
      ctx.db,
      notes.map((n) => n.authorId),
    );
    const me = authorOf(caller);
    return {
      followUpSince: enrollment?.followUpSince ?? null,
      notes: notes
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((n) => ({
          noteId: n._id,
          text: n.text,
          kind: n.kind,
          createdAt: n.createdAt,
          authorName: n.authorId !== undefined ? (names.get(n.authorId) ?? null) : null,
          isMine: n.authorId !== undefined && n.authorId === me,
        })),
    };
  },
});

export const addNote = mutation({
  args: { chatId: v.number(), userId: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    const caller = await requireStudentAccess(ctx, args.userId, args.chatId);
    return await ctx.db.insert("studentNotes", {
      chatId: args.chatId,
      userId: args.userId,
      text: cleanText(args.text),
      kind: "note",
      authorId: authorOf(caller),
      createdAt: Date.now(),
    });
  },
});

/** Only the admin who wrote a note may delete it. */
export const deleteNote = mutation({
  args: { chatId: v.number(), noteId: v.id("studentNotes") },
  handler: async (ctx, args) => {
    const caller = await requireChatAccess(ctx, args.chatId);
    const note = await ctx.db.get(args.noteId);
    if (!note || note.chatId !== args.chatId) throw new ConvexError("الملاحظة غير موجودة");
    if (caller.kind !== "bot" && note.authorId !== caller.userId) {
      throw new ConvexError("يمكن حذف ملاحظاتك فقط");
    }
    await ctx.db.delete(args.noteId);
  },
});

// ---------------------------------------------------------------------------
// Follow-up

async function activeEnrollment(db: Db, chatId: number, userId: number) {
  const enrollment = await enrollmentOf(db, chatId, userId);
  if (!enrollment || enrollment.removedAt !== undefined) {
    throw new ConvexError("الطالبة ليست في هذه الدورة");
  }
  return enrollment;
}

/** تم التواصل: she was contacted; she stays on the list until she replies. */
export const markFollowUp = mutation({
  args: { chatId: v.number(), userId: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    const caller = await requireStudentAccess(ctx, args.userId, args.chatId);
    const text = cleanText(args.text);
    const enrollment = await activeEnrollment(ctx.db, args.chatId, args.userId);
    if (enrollment.followUpSince !== undefined) throw new ConvexError("تمت متابعتها بالفعل");
    const now = Date.now();
    await ctx.db.patch(enrollment._id, { followUpSince: now });
    await ctx.db.insert("studentNotes", {
      chatId: args.chatId,
      userId: args.userId,
      text,
      kind: "followup",
      authorId: authorOf(caller),
      createdAt: now,
    });
  },
});

/** تم الرد: she replied; she leaves the list until she misses 3 more days. */
export const resolveFollowUp = mutation({
  args: { chatId: v.number(), userId: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    const caller = await requireStudentAccess(ctx, args.userId, args.chatId);
    const text = cleanText(args.text);
    const enrollment = await activeEnrollment(ctx.db, args.chatId, args.userId);
    if (enrollment.followUpSince === undefined) throw new ConvexError("لا توجد متابعة مفتوحة");
    const now = Date.now();
    await ctx.db.patch(enrollment._id, { followUpSince: undefined, followUpResolvedAt: now });
    await ctx.db.insert("studentNotes", {
      chatId: args.chatId,
      userId: args.userId,
      text,
      kind: "reply",
      authorId: authorOf(caller),
      createdAt: now,
    });
  },
});

// ---------------------------------------------------------------------------
// Excused absences

/** Her excused days in this course, with the reason and who marked each. */
export const getExcusedDays = query({
  args: { chatId: v.number(), userId: v.number() },
  handler: async (ctx, args) => {
    await requireStudentAccess(ctx, args.userId, args.chatId);
    const rows = await ctx.db
      .query("excusedAbsences")
      .withIndex("by_chat_user_day", (q) => q.eq("chatId", args.chatId).eq("userId", args.userId))
      .collect();
    const names = await adminNames(
      ctx.db,
      rows.map((r) => r.createdBy),
    );
    return rows.map((r) => ({
      day: r.day,
      reason: r.reason ?? null,
      createdAt: r.createdAt,
      createdByName: r.createdBy !== undefined ? (names.get(r.createdBy) ?? null) : null,
    }));
  },
});

/**
 * غياب بعذر for one day, past or future. A marked exam's day can't be
 * excused; an unmarked exam day is only known once it happens, so the absence
 * rules ignore an excuse on any exam day.
 */
export const excuseDay = mutation({
  args: {
    chatId: v.number(),
    userId: v.number(),
    day: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const caller = await requireStudentAccess(ctx, args.userId, args.chatId);
    const day = checkDay(args.day);
    const reason = args.reason?.trim() || undefined;
    if (reason && reason.length > MAX_TEXT) throw new ConvexError("السبب طويل جداً");
    await activeEnrollment(ctx.db, args.chatId, args.userId);

    const exams = await ctx.db
      .query("exams")
      .withIndex("by_chat", (q) => q.eq("chatId", args.chatId))
      .collect();
    const exam = exams.find((e) => e.days.includes(day));
    if (exam) throw new ConvexError(`لا يمكن احتساب غياب بعذر في يوم اختبار («${exam.name}»)`);

    const existing = await ctx.db
      .query("excusedAbsences")
      .withIndex("by_chat_user_day", (q) =>
        q.eq("chatId", args.chatId).eq("userId", args.userId).eq("day", day),
      )
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { reason });
      return;
    }
    await ctx.db.insert("excusedAbsences", {
      chatId: args.chatId,
      userId: args.userId,
      day,
      reason,
      createdBy: authorOf(caller),
      createdAt: Date.now(),
    });
  },
});

export const unexcuseDay = mutation({
  args: { chatId: v.number(), userId: v.number(), day: v.string() },
  handler: async (ctx, args) => {
    await requireStudentAccess(ctx, args.userId, args.chatId);
    const rows = await ctx.db
      .query("excusedAbsences")
      .withIndex("by_chat_user_day", (q) =>
        q.eq("chatId", args.chatId).eq("userId", args.userId).eq("day", checkDay(args.day)),
      )
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
  },
});
