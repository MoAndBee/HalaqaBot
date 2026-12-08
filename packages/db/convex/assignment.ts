/**
 * مسؤولة الشؤون: each student on a course's roster can have one admin who
 * follows up with her (channelStudents.assignedAdminId). The web app uses it to
 * filter الطالبات and سجل الحضور to "my students". It is a filter, not a lock:
 * every admin of the course still sees and acts on every student, so admins
 * can cover for each other. See docs/responsible-admin.md.
 */
import { mutation, query } from "./_generated/server";
import { ConvexError, v } from "convex/values";
import type { GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "./_generated/dataModel";
import { requireChatAccess, requireStudentAccess } from "./auth";
import { getEnrollment } from "./enrollment";
import { ADMIN_PASSCODE } from "./mutations";

type Db = GenericDatabaseReader<DataModel>;

/** Most students one call may assign: a whole course's first distribution. */
const MAX_ASSIGN = 1000;

function adminName(admin: Doc<"channelAdmins">): string {
  return (
    admin.preferredName ||
    `${admin.firstName || ""} ${admin.lastName || ""}`.trim() ||
    (admin.username ? `@${admin.username}` : `#${admin.userId}`)
  );
}

/**
 * The current admins of the course whose discussion group (or channel) is
 * chatId, alphabetically. Removed admins are left out: their students count
 * as غير موزعة until someone reassigns them. Bots (the bot itself is a channel
 * admin) are left out too: they're in channelAdmins but can't follow anyone up.
 */
export async function courseAdmins(db: Db, chatId: number): Promise<{ userId: number; name: string }[]> {
  const byChat = await db
    .query("channels")
    .withIndex("by_chat", (q) => q.eq("chatId", chatId))
    .collect();
  const byChannel = await db
    .query("channels")
    .withIndex("by_channel", (q) => q.eq("channelId", chatId))
    .collect();
  const admins = new Map<number, string>();
  for (const channel of [...byChat, ...byChannel]) {
    if (!channel.isActive) continue;
    const rows = await db
      .query("channelAdmins")
      .withIndex("by_channel", (q) => q.eq("channelId", channel.channelId))
      .collect();
    for (const row of rows) {
      if (row.removedAt !== undefined || row.isBot || admins.has(row.userId)) continue;
      admins.set(row.userId, adminName(row));
    }
  }
  return [...admins]
    .map(([userId, name]) => ({ userId, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar") || a.userId - b.userId);
}

/**
 * Her responsible admin as the app shows it: null when unset or when that
 * admin is no longer an admin of the course.
 */
export function activeAssignee(
  enrollment: Pick<Doc<"channelStudents">, "assignedAdminId"> | null,
  adminIds: Set<number>,
): number | null {
  const id = enrollment?.assignedAdminId;
  return id !== undefined && adminIds.has(id) ? id : null;
}

/** The course's admins to filter and assign by, and which of them is the caller. */
export const getCourseAdmins = query({
  args: { chatId: v.number() },
  returns: v.object({
    me: v.union(v.number(), v.null()),
    admins: v.array(v.object({ userId: v.number(), name: v.string() })),
  }),
  handler: async (ctx, args) => {
    const caller = await requireChatAccess(ctx, args.chatId);
    return {
      me: caller.kind === "user" ? caller.userId : null,
      admins: await courseAdmins(ctx.db, args.chatId),
    };
  },
});

/** One student's responsible admin in this course, for her page. */
export const getStudentAssignment = query({
  args: { chatId: v.number(), userId: v.number() },
  returns: v.object({
    enrolled: v.boolean(),
    assignedAdminId: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    await requireStudentAccess(ctx, args.userId, args.chatId);
    const enrollment = await getEnrollment(ctx, args.chatId, args.userId);
    const admins = await courseAdmins(ctx.db, args.chatId);
    const active = enrollment !== null && enrollment.removedAt === undefined;
    return {
      enrolled: active,
      assignedAdminId: active ? activeAssignee(enrollment, new Set(admins.map((a) => a.userId))) : null,
    };
  },
});

/**
 * Give these students (on this course's roster) to one admin of the course, or
 * to nobody (adminId null). Guarded by the admin passcode, like the app's other
 * administrative actions: only whoever holds it distributes students.
 */
export const assignStudents = mutation({
  args: {
    chatId: v.number(),
    userIds: v.array(v.number()),
    adminId: v.union(v.number(), v.null()),
    passcode: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const caller = await requireChatAccess(ctx, args.chatId);
    if (args.passcode !== ADMIN_PASSCODE) throw new ConvexError("رمز الحماية غير صحيح");
    const userIds = [...new Set(args.userIds)];
    if (userIds.length === 0) throw new ConvexError("اختاري طالبة واحدة على الأقل");
    if (userIds.length > MAX_ASSIGN) throw new ConvexError("عدد الطالبات كبير جداً");
    if (args.adminId !== null) {
      const admins = await courseAdmins(ctx.db, args.chatId);
      if (!admins.some((a) => a.userId === args.adminId)) {
        throw new ConvexError("يمكن التعيين لإداريات الدورة فقط");
      }
    }

    const now = Date.now();
    const by = caller.kind === "user" ? caller.userId : undefined;
    const enrollments = await Promise.all(userIds.map((id) => getEnrollment(ctx, args.chatId, id)));
    if (enrollments.some((e) => !e || e.removedAt !== undefined)) {
      throw new ConvexError("بعض الطالبات لسن في قائمة هذه الدورة");
    }
    for (const enrollment of enrollments) {
      if (enrollment!.assignedAdminId === (args.adminId ?? undefined)) continue;
      await ctx.db.patch(enrollment!._id, {
        assignedAdminId: args.adminId ?? undefined,
        assignedAt: now,
        assignedBy: by,
      });
    }
    return userIds.length;
  },
});
