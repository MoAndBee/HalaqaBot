import { describe, expect, test } from "bun:test";
import { api } from "../../db/convex/_generated/api";
import { createConvexEmulator } from "../src/convex-emulator";

// مسؤولة الشؤون (docs/responsible-admin.md)

const CHANNEL = -100701;
const CHAT = -100801;
const OTHER_CHANNEL = -100702;
const OTHER_CHAT = -100802;
const SARA = 701; // admin of CHANNEL
const MARYAM = 702; // admin of CHANNEL
const OUTSIDER = 703; // admin of OTHER_CHANNEL only
const BOT = 704; // the bot itself, an admin of CHANNEL
const FATIMA = 711;
const HUDA = 712;
const AMNA = 713;
const POST = 9;
const PASSCODE = "adminunlock311225";

async function fixture() {
  const { t } = await createConvexEmulator();
  await t.run(async (ctx) => {
    await ctx.db.insert("channels", { channelId: CHANNEL, chatId: CHAT, isActive: true, createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("channels", { channelId: OTHER_CHANNEL, chatId: OTHER_CHAT, isActive: true, createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("channelAdmins", { channelId: CHANNEL, userId: SARA, status: "creator", firstName: "سارة", updatedAt: 1 });
    await ctx.db.insert("channelAdmins", {
      channelId: CHANNEL, userId: MARYAM, status: "administrator", firstName: "Maryam", preferredName: "مريم", updatedAt: 1,
    });
    await ctx.db.insert("channelAdmins", {
      channelId: CHANNEL, userId: BOT, status: "administrator", firstName: "Halaqa Bot", isBot: true, updatedAt: 1,
    });
    await ctx.db.insert("channelAdmins", { channelId: OTHER_CHANNEL, userId: OUTSIDER, status: "creator", firstName: "Out", updatedAt: 1 });
    for (const [userId, name] of [[FATIMA, "فاطمة علي"], [HUDA, "هدى رمضان"], [AMNA, "آمنة خالد"]] as const) {
      await ctx.db.insert("users", { userId, telegramName: name, realName: name, updatedAt: 1 });
    }
  });
  const bot = t.withIdentity({ subject: "bot" });
  for (const userId of [FATIMA, HUDA, AMNA]) {
    await bot.mutation(api.mutations.addUserToList, { chatId: CHAT, postId: POST, userId, sessionType: "تلاوة" });
  }
  const sara = t.withIdentity({ subject: String(SARA) });
  const maryam = t.withIdentity({ subject: String(MARYAM) });
  const outsider = t.withIdentity({ subject: String(OUTSIDER) });
  return { t, bot, sara, maryam, outsider };
}

const assignees = async (caller: any) =>
  Object.fromEntries(
    (await caller.query(api.students.getRoster, { chatId: CHAT })).map(
      (s: { userId: number; assignedAdminId: number | null }) => [s.userId, s.assignedAdminId],
    ),
  );

describe("responsible admin", () => {
  test("lists the course's current admins, not bots, and says which one is the caller", async () => {
    const { sara, outsider } = await fixture();
    expect(await sara.query(api.assignment.getCourseAdmins, { chatId: CHAT })).toEqual({
      me: SARA,
      admins: [
        { userId: SARA, name: "سارة" },
        { userId: MARYAM, name: "مريم" },
      ],
    });
    await expect(outsider.query(api.assignment.getCourseAdmins, { chatId: CHAT })).rejects.toThrow("غير مصرح");
  });

  test("students start unassigned; any admin can assign in bulk and reassign", async () => {
    const { sara, maryam } = await fixture();
    expect(await assignees(sara)).toEqual({ [FATIMA]: null, [HUDA]: null, [AMNA]: null });

    await sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA, HUDA], adminId: SARA });
    expect(await assignees(maryam)).toEqual({ [FATIMA]: SARA, [HUDA]: SARA, [AMNA]: null });

    // Not a lock: Maryam takes over one of Sara's students
    await maryam.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [HUDA], adminId: MARYAM });
    expect(await assignees(sara)).toEqual({ [FATIMA]: SARA, [HUDA]: MARYAM, [AMNA]: null });

    await sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA], adminId: null });
    expect((await assignees(sara))[FATIMA]).toBeNull();
  });

  test("the attendance roster and her page carry the same assignment", async () => {
    const { sara } = await fixture();
    await sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [AMNA], adminId: MARYAM });
    const data = await sara.query(api.attendance.getCourseAttendance, {
      chatId: CHAT,
      fromDay: new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10),
    });
    const amna = data.roster.find((s: { userId: number }) => s.userId === AMNA);
    expect(amna.assignedAdminId).toBe(MARYAM);
    expect(await sara.query(api.assignment.getStudentAssignment, { chatId: CHAT, userId: AMNA })).toEqual({
      enrolled: true,
      assignedAdminId: MARYAM,
    });
  });

  test("only to an admin of this course, and only students on its roster", async () => {
    const { sara, outsider, t } = await fixture();
    await expect(
      sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA], adminId: OUTSIDER }),
    ).rejects.toThrow("يمكن التعيين لإداريات الدورة فقط");
    await expect(
      sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA], adminId: BOT }),
    ).rejects.toThrow("يمكن التعيين لإداريات الدورة فقط");
    await expect(
      outsider.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA], adminId: OUTSIDER }),
    ).rejects.toThrow("غير مصرح");
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("channelStudents")
        .withIndex("by_chat_user", (q) => q.eq("chatId", CHAT).eq("userId", HUDA))
        .first();
      await ctx.db.patch(row!._id, { removedAt: 5 });
    });
    await expect(
      sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA, HUDA], adminId: SARA }),
    ).rejects.toThrow("بعض الطالبات لسن في قائمة هذه الدورة");
    // All or nothing
    expect((await assignees(sara))[FATIMA]).toBeNull();
  });

  test("needs the admin passcode", async () => {
    const { sara } = await fixture();
    await expect(
      sara.mutation(api.assignment.assignStudents, { chatId: CHAT, userIds: [FATIMA], adminId: SARA, passcode: "wrong" }),
    ).rejects.toThrow("رمز الحماية غير صحيح");
    expect((await assignees(sara))[FATIMA]).toBeNull();
  });

  test("a removed admin's students count as unassigned until reassigned", async () => {
    const { sara, t } = await fixture();
    await sara.mutation(api.assignment.assignStudents, { passcode: PASSCODE, chatId: CHAT, userIds: [FATIMA], adminId: MARYAM });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("channelAdmins")
        .withIndex("by_channel_user", (q) => q.eq("channelId", CHANNEL).eq("userId", MARYAM))
        .first();
      await ctx.db.patch(row!._id, { removedAt: 5 });
    });
    expect((await assignees(sara))[FATIMA]).toBeNull();
    expect((await sara.query(api.assignment.getCourseAdmins, { chatId: CHAT })).admins).toEqual([
      { userId: SARA, name: "سارة" },
    ]);
  });
});
