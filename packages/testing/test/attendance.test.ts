import { describe, expect, test } from "bun:test";
import { api } from "@halakabot/db";
import { createConvexEmulator } from "../src/convex-emulator";

const CHANNEL = -100502;
const CHAT = -100602;
const OTHER_CHAT = -100603;
const ADMIN = 411;
const ADMIN_2 = 412;
const OUTSIDER = 413;
const STUDENT = 421;
const REMOVED = 422;

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();

async function fixture() {
  const { t } = await createConvexEmulator();
  await t.run(async (ctx) => {
    await ctx.db.insert("channels", {
      channelId: CHANNEL, chatId: CHAT, isActive: true, createdAt: 1, updatedAt: 1,
    });
    for (const userId of [STUDENT, REMOVED]) {
      await ctx.db.insert("users", { userId, telegramName: `S${userId}`, updatedAt: 1 } as never);
    }
    await ctx.db.insert("channelStudents", { chatId: CHAT, userId: STUDENT, source: "activity", addedAt: 1 });
    await ctx.db.insert("channelStudents", {
      chatId: CHAT, userId: REMOVED, source: "activity", addedAt: 1, removedAt: 2,
    });
    // A post made yesterday evening; its turn was finished after midnight
    await ctx.db.insert("posts", { chatId: CHAT, postId: 10, createdAt: NOW - DAY });
    const row = { chatId: CHAT, postId: 10, sessionNumber: 1, createdAt: NOW - DAY };
    await ctx.db.insert("participationHistory", {
      ...row, userId: STUDENT, sessionType: "تسميع", completedAt: NOW - DAY + 3600000,
    });
    await ctx.db.insert("participationHistory", {
      ...row, userId: STUDENT, sessionType: "تلاوة", completedAt: NOW - DAY + 3600000,
    });
    // Too old for the range
    await ctx.db.insert("participationHistory", {
      ...row, postId: 9, userId: STUDENT, sessionType: "تسميع", completedAt: NOW - 30 * DAY,
    });
    await ctx.db.insert("participationHistory", {
      ...row, chatId: OTHER_CHAT, userId: STUDENT, sessionType: "تسميع", completedAt: NOW - DAY,
    });
  });
  const bot = t.withIdentity({ subject: "bot" });
  await bot.mutation(api.mutations.syncChannelAdmins, {
    channelId: CHANNEL,
    admins: [
      { userId: ADMIN, status: "administrator", firstName: "منى" },
      { userId: ADMIN_2, status: "administrator", firstName: "سارة" },
    ],
  });
  return {
    t,
    admin: t.withIdentity({ subject: String(ADMIN) }),
    admin2: t.withIdentity({ subject: String(ADMIN_2) }),
    outsider: t.withIdentity({ subject: String(OUTSIDER) }),
  };
}

const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString().slice(0, 10);

describe("course attendance", () => {
  test("the active roster and this course's recent attendance rows, with their post time", async () => {
    const { admin } = await fixture();
    const data = await admin.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(5) });
    expect(data.roster.map((s) => s.userId)).toEqual([STUDENT]);
    expect(data.participations).toEqual([
      {
        userId: STUDENT, sessionType: "تسميع", completedAt: NOW - DAY + 3600000,
        postCreatedAt: NOW - DAY, compensatingForDates: null,
      },
    ]);
  });

  test("refuses outsiders and ranges that are too long", async () => {
    const { admin, outsider } = await fixture();
    await expect(outsider.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(3) }))
      .rejects.toThrow("غير مصرح");
    await expect(admin.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(400) }))
      .rejects.toThrow("طويلة");
  });

  test("student participations carry their post time", async () => {
    const { admin } = await fixture();
    const rows = await admin.query(api.queries.getUserParticipations, { userId: STUDENT, chatId: CHAT });
    expect(rows.find((r) => r.postId === 10)?.postCreatedAt).toBe(NOW - DAY);
    expect(rows.find((r) => r.postId === 9)?.postCreatedAt).toBeNull();
  });
});

describe("notes", () => {
  test("admins add notes; only the author may delete hers", async () => {
    const { admin, admin2 } = await fixture();
    const noteId = await admin.mutation(api.attendance.addNote, { chatId: CHAT, userId: STUDENT, text: "  أرسلت لها  " });
    const seenByOther = await admin2.query(api.attendance.getStudentNotes, { chatId: CHAT, userId: STUDENT });
    expect(seenByOther.notes).toMatchObject([{ noteId, text: "أرسلت لها", kind: "note", authorName: "منى", isMine: false }]);

    await expect(admin2.mutation(api.attendance.deleteNote, { chatId: CHAT, noteId })).rejects.toThrow("ملاحظاتك فقط");
    await admin.mutation(api.attendance.deleteNote, { chatId: CHAT, noteId });
    expect((await admin.query(api.attendance.getStudentNotes, { chatId: CHAT, userId: STUDENT })).notes).toEqual([]);
  });

  test("rejects an empty note and outsiders", async () => {
    const { admin, outsider } = await fixture();
    await expect(admin.mutation(api.attendance.addNote, { chatId: CHAT, userId: STUDENT, text: " " })).rejects.toThrow("نص");
    await expect(outsider.mutation(api.attendance.addNote, { chatId: CHAT, userId: STUDENT, text: "x" }))
      .rejects.toThrow("غير مصرح");
  });
});

describe("follow-up", () => {
  test("تم التواصل then تم الرد, each with a note", async () => {
    const { admin } = await fixture();
    await admin.mutation(api.attendance.markFollowUp, { chatId: CHAT, userId: STUDENT, text: "تم التواصل" });
    await expect(admin.mutation(api.attendance.markFollowUp, { chatId: CHAT, userId: STUDENT, text: "مرة أخرى" }))
      .rejects.toThrow("بالفعل");

    let data = await admin.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(3) });
    expect(data.roster[0].followUpSince).not.toBeNull();
    expect(data.roster[0].followUpNote?.text).toBe("تم التواصل");

    await admin.mutation(api.attendance.resolveFollowUp, { chatId: CHAT, userId: STUDENT, text: "ردت" });
    data = await admin.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(3) });
    expect(data.roster[0]).toMatchObject({ followUpSince: null, followUpNote: null });
    expect(data.roster[0].followUpResolvedAt).not.toBeNull();

    const notes = await admin.query(api.attendance.getStudentNotes, { chatId: CHAT, userId: STUDENT });
    expect(notes.followUpSince).toBeNull();
    expect(notes.notes.map((n) => n.kind).sort()).toEqual(["followup", "reply"]);
    await expect(admin.mutation(api.attendance.resolveFollowUp, { chatId: CHAT, userId: STUDENT, text: "x" }))
      .rejects.toThrow("لا توجد متابعة");
  });

  test("not for a student removed from the course", async () => {
    const { admin } = await fixture();
    await expect(admin.mutation(api.attendance.markFollowUp, { chatId: CHAT, userId: REMOVED, text: "x" }))
      .rejects.toThrow();
  });
});

describe("excused absences", () => {
  test("excuse a past or future day, change the reason, remove it", async () => {
    const { admin } = await fixture();
    await admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: "2026-12-01", reason: "مريضة" });
    await admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: "2099-01-01" });
    await admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: "2026-12-01", reason: "سفر" });
    const days = await admin.query(api.attendance.getExcusedDays, { chatId: CHAT, userId: STUDENT });
    expect(days.map((d) => [d.day, d.reason, d.createdByName])).toEqual([
      ["2026-12-01", "سفر", "منى"],
      ["2099-01-01", null, "منى"],
    ]);

    await admin.mutation(api.attendance.unexcuseDay, { chatId: CHAT, userId: STUDENT, day: "2026-12-01" });
    expect((await admin.query(api.attendance.getExcusedDays, { chatId: CHAT, userId: STUDENT })).map((d) => d.day))
      .toEqual(["2099-01-01"]);
  });

  test("not on a marked exam day, and not a malformed day", async () => {
    const { admin } = await fixture();
    await admin.mutation(api.exams.saveExam, { chatId: CHAT, name: "الجزء ١", days: ["2026-12-02"] });
    await expect(admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: "2026-12-02" }))
      .rejects.toThrow("يوم اختبار");
    await expect(admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: "2/12/2026" }))
      .rejects.toThrow("تاريخ");
  });

  test("excused days in range come with the course attendance", async () => {
    const { admin } = await fixture();
    await admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: daysAgo(1) });
    await admin.mutation(api.attendance.excuseDay, { chatId: CHAT, userId: STUDENT, day: daysAgo(10) });
    const data = await admin.query(api.attendance.getCourseAttendance, { chatId: CHAT, fromDay: daysAgo(3) });
    expect(data.excused).toEqual([{ userId: STUDENT, day: daysAgo(1) }]);
  });
});
