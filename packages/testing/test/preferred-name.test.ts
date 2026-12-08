/**
 * A supervisor's preferred name can only be changed by herself, and only from
 * a halaqa she supervises. The bot may change anyone's.
 */
import { describe, expect, test } from "bun:test";
import { api } from "@halakabot/db";
import { createConvexEmulator } from "../src/convex-emulator";

const CHANNEL = -100301;
const CHAT = -100401;
const SUPERVISOR = 301;
const OTHER_ADMIN = 302;
const POST = 1;

const DENIED = "غير مصرح";
const NOT_A_SUPERVISOR = "يمكن لمشرفات الحلقة فقط تعديل أسمائهن";

async function fixture() {
  const { t } = await createConvexEmulator();
  await t.run(async (ctx) => {
    await ctx.db.insert("channels", {
      channelId: CHANNEL, chatId: CHAT, isActive: true, createdAt: 1, updatedAt: 1,
    });
    for (const userId of [SUPERVISOR, OTHER_ADMIN]) {
      await ctx.db.insert("channelAdmins", {
        channelId: CHANNEL, userId, status: "administrator", firstName: `Admin ${userId}`, updatedAt: 1,
      });
    }
    await ctx.db.insert("sessions", {
      chatId: CHAT, postId: POST, sessionNumber: 1, teacherName: "",
      supervisorUserIds: [SUPERVISOR], createdAt: 1,
    });
    // A halaqa from before multi-supervisor support, with only the old field set
    await ctx.db.insert("sessions", {
      chatId: CHAT, postId: POST, sessionNumber: 2, teacherName: "",
      supervisorUserId: OTHER_ADMIN, createdAt: 1,
    });
  });
  return {
    t,
    supervisor: t.withIdentity({ subject: String(SUPERVISOR) }),
    otherAdmin: t.withIdentity({ subject: String(OTHER_ADMIN) }),
    bot: t.withIdentity({ subject: "bot" }),
  };
}

function rename(userId: number, preferredName: string, sessionNumber = 1, postId = POST) {
  return { channelId: CHANNEL, chatId: CHAT, postId, sessionNumber, userId, preferredName };
}

async function nameOf(t: Awaited<ReturnType<typeof fixture>>["t"], userId: number) {
  return t.run(async (ctx) => {
    const row = await ctx.db
      .query("channelAdmins")
      .withIndex("by_channel_user", (q) => q.eq("channelId", CHANNEL).eq("userId", userId))
      .first();
    return row?.preferredName ?? null;
  });
}

describe("updateAdminPreferredName", () => {
  test("a supervisor renames herself from her halaqa", async () => {
    const { t, supervisor } = await fixture();
    await supervisor.mutation(api.mutations.updateAdminPreferredName, rename(SUPERVISOR, "أم محمد"));
    expect(await nameOf(t, SUPERVISOR)).toBe("أم محمد");
  });

  test("a supervisor of a halaqa from before multiple supervisors renames herself", async () => {
    const { t, otherAdmin } = await fixture();
    await otherAdmin.mutation(api.mutations.updateAdminPreferredName, rename(OTHER_ADMIN, "أم علي", 2));
    expect(await nameOf(t, OTHER_ADMIN)).toBe("أم علي");
  });

  test("a supervisor can't rename another admin", async () => {
    const { t, supervisor } = await fixture();
    await expect(
      supervisor.mutation(api.mutations.updateAdminPreferredName, rename(OTHER_ADMIN, "x")),
    ).rejects.toThrow(DENIED);
    expect(await nameOf(t, OTHER_ADMIN)).toBeNull();
  });

  test("an admin who doesn't supervise the halaqa can't rename herself from it", async () => {
    const { t, otherAdmin } = await fixture();
    await expect(
      otherAdmin.mutation(api.mutations.updateAdminPreferredName, rename(OTHER_ADMIN, "x")),
    ).rejects.toThrow(NOT_A_SUPERVISOR);
    // Nor from a halaqa that doesn't exist yet
    await expect(
      otherAdmin.mutation(api.mutations.updateAdminPreferredName, rename(OTHER_ADMIN, "x", 1, 999)),
    ).rejects.toThrow(NOT_A_SUPERVISOR);
    expect(await nameOf(t, OTHER_ADMIN)).toBeNull();
  });

  test("the bot may rename any admin", async () => {
    const { t, bot } = await fixture();
    await bot.mutation(api.mutations.updateAdminPreferredName, rename(OTHER_ADMIN, "من البوت"));
    expect(await nameOf(t, OTHER_ADMIN)).toBe("من البوت");
  });
});
