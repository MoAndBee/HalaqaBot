import { mutation, internalMutation } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import type { GenericMutationCtx } from "convex/server";
import type { DataModel } from "./_generated/dataModel";
import {
  findActiveAdmin,
  getCaller,
  requireAnyAdmin,
  requireBot,
  requireChannelAccess,
  requireChannelChatAccess,
  requireSelf,
  requireChatAccess,
  requireEntryAccess,
  requireStudentAccess,
  requireSupervisorCandidate,
} from "./auth";
import { EXTERNAL_SESSION_ORIGIN, pickCurrentSession } from "../src/sessionOrigin";
import { enrollStudent, normalizeName, requireAddableStudent, unenrollIfOnlyTurn } from "./enrollment";

// Passcode for admin-only actions (unlocking a halaqa, registering a user,
// deleting a halaqa). Checked server-side so the web app can't bypass it.
export const ADMIN_PASSCODE = "adminunlock311225";

/**
 * Parsing for Telegram message links (t.me/...).
 *
 * Two shapes matter for importing an old halaqa post:
 *
 *   - a link to the channel post itself, copied from the channel
 *       https://t.me/c/1234567890/456   (private channel)
 *       https://t.me/my_channel/456     (public channel)
 *
 *   - a link to the copy Telegram auto-forwards into the linked discussion
 *     group, copied from the post's comments
 *       https://t.me/c/9876543210/789
 *
 * The second one is what `posts.postId` actually stores, so it needs no
 * further lookup; the first has to be resolved to it by the bot.
 *
 * Forum/topic links carry an extra segment before the message id
 * (t.me/c/123/12/456) — the message id is always the last numeric segment.
 */

interface ParsedPostLink {
  /** Public link: the @username of the chat, lowercased, without the "@". */
  username?: string;
  /** Private link: the chat id in full Telegram form (-100…). */
  chatId?: number;
  /** The message this link points at. */
  messageId: number;
}

/** Segments that never precede a chat reference. */
const IGNORED_PREFIXES = new Set(["s"]);

/**
 * Parses a t.me message link. Returns null when the input is not a link to a
 * specific message (invite links, bare channel links, junk).
 */
function parsePostLink(raw: string): ParsedPostLink | null {
  if (!raw) return null;

  // Drop protocol, query string and fragment: ?comment=… and ?thread=… are
  // common on links copied from the comments view and carry nothing we need.
  let rest = raw.trim();
  rest = rest.replace(/^https?:\/\//i, "");
  rest = rest.split(/[?#]/)[0];

  const hostMatch = rest.match(/^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/(.+)$/i);
  if (!hostMatch) return null;

  const segments = hostMatch[1].split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2) return null;

  if (IGNORED_PREFIXES.has(segments[0].toLowerCase())) {
    segments.shift();
  }
  if (segments.length < 2) return null;

  // The message id is the trailing numeric segment.
  const messageId = Number(segments[segments.length - 1]);
  if (!Number.isInteger(messageId) || messageId <= 0) return null;

  const head = segments[0];

  if (head.toLowerCase() === "c") {
    // t.me/c/<internal id>/[<topic id>/]<message id>
    if (segments.length < 3) return null;
    const internalId = segments[1];
    if (!/^[1-9][0-9]*$/.test(internalId)) return null;
    // t.me/c links strip the "-100" prefix supergroups and channels carry, so
    // it is prepended back rather than added — the id's digit count varies.
    return { chatId: -Number(`100${internalId}`), messageId };
  }

  // t.me/<username>/[<topic id>/]<message id>
  if (!/^[a-zA-Z][a-zA-Z0-9_]{3,}$/.test(head)) return null;
  // Invite links (t.me/+abc, t.me/joinchat/abc) point at no message.
  if (head.toLowerCase() === "joinchat") return null;

  return { username: head.toLowerCase(), messageId };
}

/**
 * Upserts a post record. Inserts if new, or updates createdAt if an earlier
 * timestamp is found (so the post always reflects the earliest known activity).
 */
async function upsertPost(
  ctx: GenericMutationCtx<DataModel>,
  chatId: number,
  postId: number,
  createdAt: number
): Promise<void> {
  const existing = await ctx.db
    .query("posts")
    .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
    .first();

  if (!existing) {
    await ctx.db.insert("posts", { chatId, postId, createdAt });
  } else if (createdAt < existing.createdAt) {
    await ctx.db.patch(existing._id, { createdAt });
  }
}

/**
 * Registers a post in the posts table without requiring a user to be added.
 * Used for auto-detecting turn registration posts from channel post content.
 */
export const registerPost = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    createdAt: v.number(),
  },
  handler: async (ctx, { chatId, postId, createdAt }) => {
    await requireBot(ctx);
    await upsertPost(ctx, chatId, postId, createdAt);
  },
});

/**
 * Helper function to check if a session is locked
 * Throws an error if the session is locked
 */
async function checkSessionLock(
  ctx: GenericMutationCtx<DataModel>,
  chatId: number,
  postId: number,
  sessionNumber: number
): Promise<void> {
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_chat_post_session", (q) =>
      q.eq("chatId", chatId).eq("postId", postId).eq("sessionNumber", sessionNumber)
    )
    .first();

  if (session?.isLocked) {
    throw new ConvexError("الحلقة مغلقة ولا يمكن تعديلها. الرجاء فتحها أولاً.");
  }
}

/**
 * Helper function to resequence active users to have contiguous positions [1, 2, 3, 4...]
 * This ensures frontend array indices always match database positions.
 */
async function resequenceActiveUsers(
  ctx: GenericMutationCtx<DataModel>,
  chatId: number,
  postId: number,
  sessionNumber: number
): Promise<void> {
  // Get all users in the turn queue for this session
  const activeUsers = await ctx.db
    .query("turnQueue")
    .withIndex("by_chat_post_session", (q) =>
      q.eq("chatId", chatId).eq("postId", postId).eq("sessionNumber", sessionNumber)
    )
    .collect();

  // Sort by position
  activeUsers.sort((a, b) => a.position - b.position);

  // Resequence positions to be [1, 2, 3, 4...]
  for (let i = 0; i < activeUsers.length; i++) {
    const expectedPosition = i + 1;
    if (activeUsers[i].position !== expectedPosition) {
      await ctx.db.patch(activeUsers[i]._id, { position: expectedPosition });
    }
  }
}

export const addMessageAuthor = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    user: v.object({
      id: v.number(),
      first_name: v.string(),
      last_name: v.optional(v.string()),
      username: v.optional(v.string()),
    }),
    messageText: v.optional(v.string()),
    channelId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    // Check if message author already exists
    const existing = await ctx.db
      .query("messageAuthors")
      .withIndex("by_chat_post_message", (q) =>
        q
          .eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("messageId", args.messageId)
      )
      .first();

    const now = Date.now();
    if (existing) {
      // Update existing record — preserve original createdAt so the backfill
      // (and any timestamp-based logic) always sees the first-seen time.
      await ctx.db.patch(existing._id, {
        userId: args.user.id,
        firstName: args.user.first_name,
        lastName: args.user.last_name,
        username: args.user.username,
        messageText: args.messageText,
        channelId: args.channelId,
      });
    } else {
      // Insert new record
      await ctx.db.insert("messageAuthors", {
        chatId: args.chatId,
        postId: args.postId,
        messageId: args.messageId,
        userId: args.user.id,
        firstName: args.user.first_name,
        lastName: args.user.last_name,
        username: args.user.username,
        messageText: args.messageText,
        channelId: args.channelId,
        createdAt: now,
      });
    }

    // Note: we intentionally do NOT call upsertPost here.
    // Posts should only be created when users are added to sessions (via addUserToQueue),
    // not for every message. Otherwise informational channel posts (with no participants)
    // pollute the posts table.

    // Also upsert to users table (only if user ID is valid)
    if (args.user.id !== 0) {
      // Construct telegramName
      const telegramName = args.user.last_name
        ? `${args.user.first_name} ${args.user.last_name}`
        : args.user.first_name;

      // Check if user already exists in users table
      const existingUser = await ctx.db
        .query("users")
        .withIndex("by_user_id", (q) => q.eq("userId", args.user.id))
        .first();

      if (existingUser) {
        // Update existing user (only update Telegram info, don't overwrite realName)
        await ctx.db.patch(existingUser._id, {
          username: args.user.username,
          telegramName: telegramName,
          updatedAt: Date.now(),
        });
      } else {
        // Insert new user (without realName for now, it will be populated later)
        await ctx.db.insert("users", {
          userId: args.user.id,
          username: args.user.username,
          telegramName: telegramName,
          updatedAt: Date.now(),
        });
      }
    }
  },
});

export const addUserToList = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    userId: v.number(),
    channelId: v.optional(v.number()),
    sessionNumber: v.optional(v.number()), // if not provided, use latest session
    sessionType: v.optional(v.string()), // "تلاوة", "تسميع", "تطبيق", "اختبار", or "تعويض"
    isCompensation: v.optional(v.boolean()), // true if this is a compensation turn
    compensatingForDates: v.optional(v.array(v.number())), // array of timestamps for dates being compensated
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireAddableStudent(ctx, args.userId, args.chatId);
    // Determine the session number to use
    let sessionNumber = args.sessionNumber;

    if (sessionNumber === undefined) {
      // Find latest session from sessions table
      const allSessions = await ctx.db
        .query("sessions")
        .withIndex("by_chat_post", (q) =>
          q.eq("chatId", args.chatId).eq("postId", args.postId)
        )
        .collect();

      // The current Telegram session — never an external (Zoom) one, even
      // if it was added more recently. No session yet means session 1.
      sessionNumber = pickCurrentSession(allSessions)?.sessionNumber ?? 1;
    }

    // Check if session is locked
    await checkSessionLock(ctx, args.chatId, args.postId, sessionNumber);

    // Get current users in turnQueue for this session
    const queueUsers = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId).eq("sessionNumber", sessionNumber)
      )
      .collect();

    // Check if user with same sessionType already exists in this session
    // Allow duplicates only for different sessionTypes (e.g., تلاوة vs تسميع)
    const existingEntry = queueUsers.find(
      (u) => u.userId === args.userId && u.sessionType === args.sessionType
    );

    if (existingEntry) {
      console.log(`User ${args.userId} with sessionType "${args.sessionType}" already in queue, skipping duplicate`);
      return false; // User already in queue with same session type
    }

    const maxPosition =
      queueUsers.length > 0
        ? Math.max(...queueUsers.map((u) => u.position))
        : 0;

    const addedAt = Date.now();
    await ctx.db.insert("turnQueue", {
      chatId: args.chatId,
      postId: args.postId,
      sessionNumber,
      userId: args.userId,
      position: maxPosition + 1,
      channelId: args.channelId,
      createdAt: addedAt,
      carriedOver: false, // This is a new addition, not carried over
      sessionType: args.sessionType,
      isCompensation: args.isCompensation,
      compensatingForDates: args.compensatingForDates,
    });

    // Track this post for efficient pagination
    await upsertPost(ctx, args.chatId, args.postId, addedAt);
    // Her first turn here puts her on the course roster (and back on it if she
    // was removed and signed up herself through the bot)
    await enrollStudent(ctx, args.chatId, args.userId, "activity");

    // Ensure the session exists in the sessions table
    const existingSession = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId).eq("sessionNumber", sessionNumber)
      )
      .first();

    if (!existingSession) {
      await ctx.db.insert("sessions", {
        chatId: args.chatId,
        postId: args.postId,
        sessionNumber,
        teacherName: "",
        createdAt: Date.now(),
      });
    }

    return true;
  },
});

export const addUserAtPosition = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    userId: v.number(),
    currentPosition: v.optional(v.number()), // For NOT DONE users: their current position. For DONE users: undefined
    turnsToWait: v.number(), // How many turns to wait (e.g., 3 means skip 3 users)
    channelId: v.optional(v.number()),
    sessionNumber: v.optional(v.number()),
    sessionType: v.optional(v.string()), // "تلاوة", "تسميع", "تطبيق", "اختبار", or "تعويض"
    isCompensation: v.optional(v.boolean()),
    compensatingForDates: v.optional(v.array(v.number())),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireAddableStudent(ctx, args.userId, args.chatId);
    // Determine the session number
    let sessionNumber = args.sessionNumber;
    if (sessionNumber === undefined) {
      // Find latest session from sessions table
      const allSessions = await ctx.db
        .query("sessions")
        .withIndex("by_chat_post", (q) =>
          q.eq("chatId", args.chatId).eq("postId", args.postId)
        )
        .collect();

      // The current Telegram session — never an external (Zoom) one, even
      // if it was added more recently. No session yet means session 1.
      sessionNumber = pickCurrentSession(allSessions)?.sessionNumber ?? 1;
    }

    // Check if session is locked
    await checkSessionLock(ctx, args.chatId, args.postId, sessionNumber);

    // Get all active users in the turn queue for this session
    const activeUsers = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId).eq("sessionNumber", sessionNumber)
      )
      .collect();

    // Sort by position
    activeUsers.sort((a, b) => a.position - b.position);

    let targetIndex: number;

    if (args.currentPosition !== undefined) {
      // Case 1 & 2: NOT DONE user
      // We need at least one active user to position relative to
      if (activeUsers.length === 0) {
        throw new Error("No active users in session");
      }

      // Find the index of the current user in the active users list
      const currentIndex = activeUsers.findIndex(u => u.position === args.currentPosition);

      if (currentIndex === -1) {
        throw new Error(`User at position ${args.currentPosition} not found in active users`);
      }

      // Calculate target index: skip turnsToWait active users after current
      // Example: currentIndex = 2, turnsToWait = 3 → targetIndex = 6 (insert after waiting for 3 users)
      targetIndex = Math.min(currentIndex + args.turnsToWait + 1, activeUsers.length);
    } else {
      // Case 3 & 4: DONE user
      // Insert at index 3 (4th position in active list, 0-indexed)
      // Allow adding even if active list is empty (they become first in line)
      targetIndex = Math.min(3, activeUsers.length);
    }

    // Create a temporary position (will be resequenced anyway)
    const tempPosition = activeUsers.length > 0
      ? Math.max(...activeUsers.map(u => u.position)) + 1
      : 1;

    // Insert the new user with a temporary position into turnQueue
    const newEntry = await ctx.db.insert("turnQueue", {
      chatId: args.chatId,
      postId: args.postId,
      sessionNumber,
      userId: args.userId,
      position: tempPosition,
      channelId: args.channelId,
      createdAt: Date.now(),
      carriedOver: false,
      sessionType: args.sessionType,
      isCompensation: args.isCompensation,
      compensatingForDates: args.compensatingForDates,
    });

    await enrollStudent(ctx, args.chatId, args.userId, "activity");

    // Get the newly inserted entry
    const insertedEntry = await ctx.db.get(newEntry);
    if (!insertedEntry) {
      throw new Error("Failed to retrieve inserted entry");
    }

    // Add the new entry to the active users array at the target index
    activeUsers.splice(targetIndex, 0, insertedEntry);

    // Resequence all active users (including the newly added one)
    for (let i = 0; i < activeUsers.length; i++) {
      await ctx.db.patch(activeUsers[i]._id, { position: i + 1 });
    }

    return true;
  },
});

export const clearUserList = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    // Delete from turnQueue
    const queueUsers = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .collect();

    for (const user of queueUsers) {
      await ctx.db.delete(user._id);
    }

    // Delete from participationHistory
    const completedUsers = await ctx.db
      .query("participationHistory")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .collect();

    for (const user of completedUsers) {
      await ctx.db.delete(user._id);
    }
  },
});

export const setLastListMessage = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    sessionNumber: v.optional(v.number()),
    channelId: v.optional(v.number()),
    registrationClosedImageMessageId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const existing = await ctx.db
      .query("lastListMessages")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        messageId: args.messageId,
        sessionNumber: args.sessionNumber,
        channelId: args.channelId,
        registrationClosedImageMessageId: args.registrationClosedImageMessageId,
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("lastListMessages", {
        chatId: args.chatId,
        postId: args.postId,
        messageId: args.messageId,
        sessionNumber: args.sessionNumber,
        channelId: args.channelId,
        registrationClosedImageMessageId: args.registrationClosedImageMessageId,
        updatedAt: Date.now(),
      });
    }

    // What this replaced, so a sender racing another one can clean up the
    // list the other sent (see BotActionsService.sendParticipantList).
    return existing
      ? {
          messageId: existing.messageId,
          sessionNumber: existing.sessionNumber,
          registrationClosedImageMessageId: existing.registrationClosedImageMessageId,
        }
      : null;
  },
});

export const clearLastListMessage = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const existing = await ctx.db
      .query("lastListMessages")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .first();

    if (existing) {
      await ctx.db.delete(existing._id);
    }
  },
});

export const storeClassification = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    messageText: v.optional(v.string()),
    containsName: v.boolean(),
    detectedNames: v.array(v.string()),
    activityType: v.optional(v.string()),
    channelId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const existing = await ctx.db
      .query("messageClassifications")
      .withIndex("by_chat_post_message", (q) =>
        q
          .eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("messageId", args.messageId)
      )
      .first();

    if (existing) {
      await ctx.db.patch(existing._id, {
        messageText: args.messageText,
        containsName: args.containsName,
        detectedNames: args.detectedNames,
        activityType: args.activityType,
        channelId: args.channelId,
        classifiedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("messageClassifications", {
        chatId: args.chatId,
        postId: args.postId,
        messageId: args.messageId,
        messageText: args.messageText,
        containsName: args.containsName,
        detectedNames: args.detectedNames,
        activityType: args.activityType,
        channelId: args.channelId,
        classifiedAt: Date.now(),
      });
    }

    // If names were detected, update the user's realName in users table
    // BUT only if the user doesn't already have a realName
    if (args.containsName && args.detectedNames.length > 0) {
      console.log(`[storeClassification] Names detected, attempting to update user realName...`);
      console.log(`   detectedNames:`, args.detectedNames);

      // Get the message author to find the userId
      const messageAuthor = await ctx.db
        .query("messageAuthors")
        .withIndex("by_chat_post_message", (q) =>
          q
            .eq("chatId", args.chatId)
            .eq("postId", args.postId)
            .eq("messageId", args.messageId)
        )
        .first();

      console.log(`   messageAuthor found: ${!!messageAuthor}, userId: ${messageAuthor?.userId}`);

      if (messageAuthor && messageAuthor.userId !== 0) {
        // Get existing user
        const existingUser = await ctx.db
          .query("users")
          .withIndex("by_user_id", (q) => q.eq("userId", messageAuthor.userId))
          .first();

        console.log(`   existingUser found: ${!!existingUser}, has realName: ${!!existingUser?.realName}, realNameVerified: ${!!existingUser?.realNameVerified}`);

        // Set realName if user exists AND (doesn't have a realName OR name is not verified)
        // This allows admin reactions to overwrite auto-detected names
        if (existingUser && (!existingUser.realName || !existingUser.realNameVerified)) {
          // Join all detected names to form full name, cleaning up commas
          const fullName = args.detectedNames
            .join(' ')
            .replace(/،/g, ' ') // Replace Arabic comma with space
            .replace(/,/g, ' ') // Replace English comma with space
            .replace(/\s+/g, ' ') // Replace multiple spaces with single space
            .trim();

          console.log(`   ✅ Updating user ${messageAuthor.userId} with realName: "${fullName}"`);

          await ctx.db.patch(existingUser._id, {
            realName: fullName,
            sourceMessageText: args.messageText,
            updatedAt: Date.now(),
          });

          console.log(`   ✅ realName updated successfully`);
        } else if (existingUser && existingUser.realName && existingUser.realNameVerified) {
          console.log(`   ⏭️ User already has verified realName: ${existingUser.realName}, skipping update`);
        } else {
          console.log(`   ⚠️ User not found in users table`);
        }
      } else if (!messageAuthor) {
        console.log(`   ⚠️ messageAuthor not found in database`);
      } else if (messageAuthor.userId === 0) {
        console.log(`   ⏭️ Skipping userId 0 (anonymous user)`);
      }
    }
  },
});

export const updateUserPosition = mutation({
  args: {
    entryId: v.id("turnQueue"),
    newPosition: v.number(),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const currentEntry = await ctx.db.get(args.entryId);

    if (!currentEntry) {
      throw new Error(`Entry not found`);
    }

    const sessionNumber = currentEntry.sessionNumber;

    // Check if session is locked
    await checkSessionLock(ctx, currentEntry.chatId, currentEntry.postId, sessionNumber);

    // Get all active users in the turn queue for this session
    const activeUsers = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", currentEntry.chatId).eq("postId", currentEntry.postId).eq("sessionNumber", sessionNumber)
      )
      .collect();

    // Sort by position
    activeUsers.sort((a, b) => a.position - b.position);

    // Find the current index in the active users array (0-indexed)
    const oldIndex = activeUsers.findIndex(u => u._id === args.entryId);
    if (oldIndex === -1) {
      throw new Error("Entry not found in active users");
    }

    // newPosition is the desired final position (1-indexed), convert to 0-indexed
    const newIndex = args.newPosition - 1;

    // Validate new position
    if (newIndex < 0 || newIndex >= activeUsers.length) {
      throw new Error(`Invalid position: ${args.newPosition}`);
    }

    if (oldIndex === newIndex) {
      return;
    }

    // Reorder the array using the same logic as frontend's arrayMove
    const [movedUser] = activeUsers.splice(oldIndex, 1);
    activeUsers.splice(newIndex, 0, movedUser);

    // Resequence all active users to [1, 2, 3, 4...]
    for (let i = 0; i < activeUsers.length; i++) {
      await ctx.db.patch(activeUsers[i]._id, { position: i + 1 });
    }
  },
});

export const removeUserFromList = mutation({
  args: {
    entryId: v.id("turnQueue"),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry to remove from turnQueue
    const entryToRemove = await ctx.db.get(args.entryId);

    if (!entryToRemove) {
      throw new Error(`Entry not found`);
    }

    const sessionNumber = entryToRemove.sessionNumber;

    // Check if session is locked
    await checkSessionLock(ctx, entryToRemove.chatId, entryToRemove.postId, sessionNumber);

    // Delete the entry
    await ctx.db.delete(args.entryId);

    // Resequence remaining active users to close the gap
    await resequenceActiveUsers(
      ctx,
      entryToRemove.chatId,
      entryToRemove.postId,
      sessionNumber
    );
    await unenrollIfOnlyTurn(ctx, entryToRemove);
  },
});

export const removeCompletedUser = mutation({
  args: {
    entryId: v.id("participationHistory"),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry to remove from participationHistory
    const entryToRemove = await ctx.db.get(args.entryId);

    if (!entryToRemove) {
      throw new Error(`Entry not found in participation history`);
    }

    // Delete the entry from participation history
    // No need to resequence since participationHistory doesn't use positions
    await ctx.db.delete(args.entryId);
    await unenrollIfOnlyTurn(ctx, entryToRemove);
  },
});

export const completeUserTurn = mutation({
  args: {
    entryId: v.id("turnQueue"),
    sessionType: v.string(), // "تلاوة", "تسميع", "تطبيق", "اختبار", or "تعويض"
    isCompensation: v.optional(v.boolean()), // Override/set compensation at completion
    compensatingForDates: v.optional(v.array(v.number())), // Override/set dates at completion
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    const sessionNumber = entry.sessionNumber;

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, sessionNumber);

    // Determine final compensation status and dates
    // Priority: explicit args > entry values
    const isCompensation = args.isCompensation !== undefined
      ? args.isCompensation
      : entry.isCompensation || false;
    const compensatingForDates = args.compensatingForDates !== undefined
      ? args.compensatingForDates
      : entry.compensatingForDates;

    // Validation: If marked as compensation (either sessionType or isCompensation), must have dates
    if ((args.sessionType === "تعويض" || isCompensation) && (!compensatingForDates || compensatingForDates.length === 0)) {
      throw new Error("Compensation participations must have at least one date selected");
    }

    // Get the post's creation date from the first message
    const firstMessage = await ctx.db
      .query("messageAuthors")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", entry.chatId).eq("postId", entry.postId)
      )
      .first();

    // Use post creation date as completedAt, fallback to current time if not found
    const completedAt = firstMessage?.createdAt ?? Date.now();

    // Remove from turnQueue
    await ctx.db.delete(args.entryId);

    // Add to participationHistory
    await ctx.db.insert("participationHistory", {
      chatId: entry.chatId,
      postId: entry.postId,
      sessionNumber,
      userId: entry.userId,
      sessionType: args.sessionType,
      notes: entry.notes,
      score: args.sessionType === 'اختبار' ? entry.score : undefined,
      channelId: entry.channelId,
      createdAt: entry.createdAt,
      completedAt,
      originalPosition: entry.position,
      carriedOver: entry.carriedOver,
      isCompensation,
      compensatingForDates,
    });

    // Resequence remaining active users to close the gap
    await resequenceActiveUsers(
      ctx,
      entry.chatId,
      entry.postId,
      sessionNumber
    );
  },
});

export const skipUserTurn = mutation({
  args: {
    entryId: v.id("turnQueue"),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const currentEntry = await ctx.db.get(args.entryId);

    if (!currentEntry) {
      throw new Error(`Entry not found`);
    }

    const sessionNumber = currentEntry.sessionNumber;

    // Check if session is locked
    await checkSessionLock(ctx, currentEntry.chatId, currentEntry.postId, sessionNumber);

    // Get all active users in the turn queue for this session
    const activeUsers = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", currentEntry.chatId).eq("postId", currentEntry.postId).eq("sessionNumber", sessionNumber)
      )
      .collect();

    // Sort by position
    activeUsers.sort((a, b) => a.position - b.position);

    if (activeUsers.length < 2) {
      throw new Error("Cannot skip turn - not enough active users");
    }

    // Find current user
    const currentIndex = activeUsers.findIndex((u) => u._id === args.entryId);
    if (currentIndex === -1) {
      throw new Error(`Entry not found or already completed`);
    }

    if (currentIndex >= activeUsers.length - 1) {
      throw new Error("Cannot skip - no next user available");
    }

    // Mark the user as skipped
    await ctx.db.patch(args.entryId, { wasSkipped: true });

    // Swap positions in the array
    [activeUsers[currentIndex], activeUsers[currentIndex + 1]] =
      [activeUsers[currentIndex + 1], activeUsers[currentIndex]];

    // Resequence all active users to reflect the swap
    for (let i = 0; i < activeUsers.length; i++) {
      await ctx.db.patch(activeUsers[i]._id, { position: i + 1 });
    }
  },
});

export const unskipUserTurn = mutation({
  args: {
    entryId: v.id("turnQueue"),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    const currentEntry = await ctx.db.get(args.entryId);

    if (!currentEntry) {
      throw new Error(`Entry not found`);
    }

    await checkSessionLock(ctx, currentEntry.chatId, currentEntry.postId, currentEntry.sessionNumber);

    await ctx.db.patch(args.entryId, { wasSkipped: false });
  },
});

export const updateSessionType = mutation({
  args: {
    entryId: v.id("participationHistory"),
    sessionType: v.string(), // "تلاوة", "تسميع", "تطبيق", "اختبار", or "تعويض"
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from participationHistory
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // If changing FROM تعويض to another type, clear compensation fields
    // If changing TO تعويض, keep existing compensation fields (they should be set via compensation modal)
    const isChangingFromCompensation = entry.isCompensation && args.sessionType !== 'تعويض';

    // Update session type
    await ctx.db.patch(args.entryId, {
      sessionType: args.sessionType,
      // Score only applies to اختبار — clear it when changing to another type
      ...(args.sessionType !== 'اختبار' && { score: undefined }),
      ...(isChangingFromCompensation && {
        isCompensation: false,
        compensatingForDates: undefined,
      }),
    });
  },
});

export const updateTurnQueueSessionType = mutation({
  args: {
    entryId: v.id("turnQueue"),
    sessionType: v.string(), // "تلاوة", "تسميع", "تطبيق", "اختبار", or "تعويض"
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found in turn queue`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // If changing FROM تعويض to another type, clear compensation fields
    // If changing TO تعويض, keep existing compensation fields (they should be set via compensation modal)
    const isChangingFromCompensation = entry.isCompensation && args.sessionType !== 'تعويض';

    // Update session type
    await ctx.db.patch(args.entryId, {
      sessionType: args.sessionType,
      // Score only applies to اختبار — clear it when changing to another type
      ...(args.sessionType !== 'اختبار' && { score: undefined }),
      ...(isChangingFromCompensation && {
        isCompensation: false,
        compensatingForDates: undefined,
      }),
    });
  },
});

export const bulkUpdateTurnQueueSessionType = mutation({
  args: {
    entryIds: v.array(v.id("turnQueue")),
    sessionType: v.string(),
  },
  handler: async (ctx, args) => {
    for (const entryId of args.entryIds) await requireEntryAccess(ctx, entryId);
    if (args.sessionType === 'تعويض') {
      throw new ConvexError('لا يمكن تعيين نوع التعويض بشكل جماعي');
    }

    for (const entryId of args.entryIds) {
      const entry = await ctx.db.get(entryId);
      if (!entry) continue;

      await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

      const isChangingFromCompensation = entry.isCompensation && args.sessionType !== 'تعويض';

      await ctx.db.patch(entryId, {
        sessionType: args.sessionType,
        ...(args.sessionType !== 'اختبار' && { score: undefined }),
        ...(isChangingFromCompensation && {
          isCompensation: false,
          compensatingForDates: undefined,
        }),
      });
    }
  },
});

export const updateUserRealName = mutation({
  args: {
    userId: v.number(),
    realName: v.string(),
    // The chat the admin is editing from; required for everyone but the bot.
    chatId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireStudentAccess(ctx, args.userId, args.chatId);
    // Find the user in the users table
    const user = await ctx.db
      .query("users")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .first();

    if (!user) {
      throw new Error(
        `User ${args.userId} not found in users table`
      );
    }

    // Update real name and mark as verified
    await ctx.db.patch(user._id, {
      realName: args.realName.trim() || undefined,
      realNameVerified: true,
      updatedAt: Date.now(),
    });
  },
});

/**
 * Ensure a user exists in the users table, creating a row from their Telegram
 * info if it's missing. This is a prerequisite for writing a realName (which
 * requires an existing row) so a detected name is never silently dropped.
 * Never touches realName/realNameVerified on existing rows.
 */
export const ensureUser = mutation({
  args: {
    userId: v.number(),
    telegramName: v.string(),
    username: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    // Hidden/privacy senders have no stable id — don't create a bogus row.
    if (args.userId === 0) {
      return { created: false };
    }

    const existing = await ctx.db
      .query("users")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .first();

    if (existing) {
      // Refresh Telegram-derived fields, but preserve realName/realNameVerified.
      await ctx.db.patch(existing._id, {
        telegramName: args.telegramName,
        username: args.username,
        updatedAt: Date.now(),
      });
      return { created: false };
    }

    // Insert a new row without a realName — it gets populated later
    // (admin 👌 reaction, /auto, or a manual edit).
    await ctx.db.insert("users", {
      userId: args.userId,
      username: args.username,
      telegramName: args.telegramName,
      updatedAt: Date.now(),
    });
    return { created: true };
  },
});

export const updateUserTelegramName = internalMutation({
  args: {
    userId: v.number(),
    telegramName: v.string(),
  },
  handler: async (ctx, args) => {
    // Find the user in the users table
    const user = await ctx.db
      .query("users")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .first();

    if (!user) {
      throw new Error(
        `User ${args.userId} not found in users table`
      );
    }

    // Update telegram name in users table
    await ctx.db.patch(user._id, {
      telegramName: args.telegramName.trim(),
      updatedAt: Date.now(),
    });
  },
});

export const updateUserNotes = mutation({
  args: {
    entryId: v.id("participationHistory"),
    notes: v.string(),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from participationHistory
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // Update notes (trim and set to undefined if empty)
    await ctx.db.patch(args.entryId, {
      notes: args.notes.trim() || undefined,
    });
  },
});

export const updateTurnQueueNotes = mutation({
  args: {
    entryId: v.id("turnQueue"),
    notes: v.string(),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // Update notes (trim and set to undefined if empty)
    await ctx.db.patch(args.entryId, {
      notes: args.notes.trim() || undefined,
    });
  },
});

export const updateParticipationScore = mutation({
  args: {
    entryId: v.id("participationHistory"),
    score: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    if (entry.sessionType !== 'اختبار') {
      throw new ConvexError("الدرجة متاحة فقط لمشاركات الاختبار");
    }

    await ctx.db.patch(args.entryId, {
      score: args.score ?? undefined,
    });
  },
});

export const updateTurnQueueScore = mutation({
  args: {
    entryId: v.id("turnQueue"),
    score: v.union(v.number(), v.null()),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    if (entry.sessionType !== 'اختبار') {
      throw new ConvexError("الدرجة متاحة فقط لمشاركات الاختبار");
    }

    await ctx.db.patch(args.entryId, {
      score: args.score ?? undefined,
    });
  },
});

/**
 * Saves a pasted batch of exam scores in one transaction.
 *
 * `updates` patches students who already have an اختبار record. `additions`
 * covers the rest: a teacher's pasted list regularly names a student who never
 * registered a turn in the exam halaqa, and rather than dropping her score we
 * create the اختبار participation it belongs to, filed against the same halaqa
 * and day as the records already on screen.
 */
export const bulkUpdateParticipationScores = mutation({
  args: {
    updates: v.array(
      v.object({
        entryId: v.id("participationHistory"),
        score: v.number(),
      })
    ),
    additions: v.optional(
      v.object({
        chatId: v.number(),
        postId: v.number(),
        sessionNumber: v.number(),
        channelId: v.optional(v.number()),
        // Timestamp the created participations are filed under, so they land
        // on the same exam day as the rest of that halaqa's records.
        completedAt: v.number(),
        entries: v.array(
          v.object({
            userId: v.number(),
            score: v.number(),
          })
        ),
      })
    ),
  },
  handler: async (ctx, args) => {
    for (const update of args.updates) await requireEntryAccess(ctx, update.entryId);
    if (args.additions) await requireChatAccess(ctx, args.additions.chatId);
    else if (args.updates.length === 0) await requireAnyAdmin(ctx);
    for (const update of args.updates) {
      const entry = await ctx.db.get(update.entryId);

      if (!entry) {
        throw new Error(`Entry not found`);
      }

      // No session lock check: exam scores stay editable from the exams page
      // after a halaqa is locked, since they usually arrive after it ends.
      // The lock still guards every other halaqa edit.

      if (entry.sessionType !== 'اختبار') {
        throw new ConvexError("الدرجة متاحة فقط لمشاركات الاختبار");
      }

      await ctx.db.patch(update.entryId, { score: update.score });
    }

    let added = 0;
    let skipped = 0;
    const addition = args.additions;

    if (addition && addition.entries.length > 0) {
      const { chatId, postId, sessionNumber, channelId, completedAt } = addition;

      const sessionHistory = await ctx.db
        .query("participationHistory")
        .withIndex("by_chat_post_session", (q) =>
          q.eq("chatId", chatId).eq("postId", postId).eq("sessionNumber", sessionNumber)
        )
        .collect();

      // A student who already carries an اختبار record here belongs to
      // `updates`; inserting for her again would list her twice on the day.
      const alreadyExamined = new Set(
        sessionHistory
          .filter((e) => e.sessionType === 'اختبار')
          .map((e) => e.userId)
      );

      const sessionQueue = await ctx.db
        .query("turnQueue")
        .withIndex("by_chat_post_session", (q) =>
          q.eq("chatId", chatId).eq("postId", postId).eq("sessionNumber", sessionNumber)
        )
        .collect();

      const now = Date.now();
      let consumedFromQueue = false;

      for (const entry of addition.entries) {
        await requireAddableStudent(ctx, entry.userId, chatId);
        if (alreadyExamined.has(entry.userId)) {
          skipped++;
          continue;
        }

        const user = await ctx.db
          .query("users")
          .withIndex("by_user_id", (q) => q.eq("userId", entry.userId))
          .first();

        if (!user) {
          throw new Error(`User ${entry.userId} not found`);
        }

        // She may be sitting in the queue for this very halaqa with her turn
        // not yet marked done. Completing that entry instead of inserting a
        // second one keeps her off the list twice.
        const queueEntry = sessionQueue.find(
          (q) => q.userId === entry.userId && q.sessionType === 'اختبار'
        );

        if (queueEntry) {
          await ctx.db.delete(queueEntry._id);
          consumedFromQueue = true;
        }

        await enrollStudent(ctx, chatId, entry.userId, "activity");
        await ctx.db.insert("participationHistory", {
          chatId,
          postId,
          sessionNumber,
          userId: entry.userId,
          sessionType: 'اختبار',
          notes: queueEntry?.notes,
          score: entry.score,
          channelId: queueEntry?.channelId ?? channelId,
          createdAt: queueEntry?.createdAt ?? now,
          completedAt,
          originalPosition: queueEntry?.position,
          carriedOver: queueEntry?.carriedOver ?? false,
          isCompensation: queueEntry?.isCompensation,
          compensatingForDates: queueEntry?.compensatingForDates,
        });

        alreadyExamined.add(entry.userId);
        added++;
      }

      if (consumedFromQueue) {
        await resequenceActiveUsers(ctx, chatId, postId, sessionNumber);
      }
    }

    return { updated: args.updates.length, added, skipped };
  },
});

export const setTurnQueueCompensation = mutation({
  args: {
    entryId: v.id("turnQueue"),
    isCompensation: v.boolean(),
    compensatingForDates: v.array(v.number()),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from turnQueue
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found in turn queue`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // Validation: if setting compensation, must have dates
    if (args.isCompensation && args.compensatingForDates.length === 0) {
      throw new Error("Compensation must have at least one date selected");
    }

    // Update compensation fields and sessionType
    await ctx.db.patch(args.entryId, {
      isCompensation: args.isCompensation,
      compensatingForDates: args.isCompensation ? args.compensatingForDates : undefined,
      sessionType: args.isCompensation ? 'تعويض' : entry.sessionType,
    });
  },
});

export const updateParticipationCompensation = mutation({
  args: {
    entryId: v.id("participationHistory"),
    isCompensation: v.boolean(),
    compensatingForDates: v.array(v.number()),
  },
  handler: async (ctx, args) => {
    await requireEntryAccess(ctx, args.entryId);
    // Get the entry from participationHistory
    const entry = await ctx.db.get(args.entryId);

    if (!entry) {
      throw new Error(`Entry not found in participation history`);
    }

    // Check if session is locked
    await checkSessionLock(ctx, entry.chatId, entry.postId, entry.sessionNumber);

    // Validation: if setting compensation, must have dates
    if (args.isCompensation && args.compensatingForDates.length === 0) {
      throw new Error("Compensation must have at least one date selected");
    }

    // Update compensation fields and sessionType
    await ctx.db.patch(args.entryId, {
      isCompensation: args.isCompensation,
      compensatingForDates: args.isCompensation ? args.compensatingForDates : undefined,
      sessionType: args.isCompensation ? 'تعويض' : entry.sessionType,
    });
  },
});

export const upsertUser = mutation({
  args: {
    userId: v.number(),
    username: v.optional(v.string()),
    telegramName: v.string(),
    realName: v.optional(v.string()),
    sourceMessageText: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    // Check if user already exists
    const existing = await ctx.db
      .query("users")
      .withIndex("by_user_id", (q) => q.eq("userId", args.userId))
      .first();

    if (existing) {
      // Update existing user
      await ctx.db.patch(existing._id, {
        username: args.username,
        telegramName: args.telegramName,
        realName: args.realName,
        sourceMessageText: args.sourceMessageText,
        updatedAt: Date.now(),
      });
      return { created: false, userId: args.userId };
    } else {
      // Insert new user
      await ctx.db.insert("users", {
        userId: args.userId,
        username: args.username,
        telegramName: args.telegramName,
        realName: args.realName,
        sourceMessageText: args.sourceMessageText,
        updatedAt: Date.now(),
      });
      return { created: true, userId: args.userId };
    }
  },
});

export const startNewSession = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    teacherName: v.string(), // name of the teacher for this session
    supervisorName: v.optional(v.string()), // DEPRECATED: kept for backward compatibility
    supervisorUserId: v.number(), // Telegram user ID of the admin starting this session
    carryOverIncomplete: v.optional(v.boolean()), // whether to carry over incomplete users
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireSupervisorCandidate(ctx, args.chatId, args.supervisorUserId);
    // Get all existing sessions for this post
    const allSessions = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .collect();

    // The Telegram session this one follows. External (Zoom) sessions are
    // never locked or carried over from here: they may run alongside it.
    const previousSession = pickCurrentSession(allSessions);
    const currentMaxSession = previousSession?.sessionNumber ?? 0;

    // With no Telegram session yet this is session 1, where the post's turns
    // already live (external sessions are never numbered 1). Otherwise the
    // next number past every session, external ones included.
    const newSessionNumber = previousSession
      ? Math.max(...allSessions.map(s => s.sessionNumber)) + 1
      : 1;

    // Auto-lock the previous session when starting a new one.
    // Skip locking if it still has an اختبار without a score, so the score
    // can be added later and the session locked manually.
    if (currentMaxSession > 0) {
      if (previousSession && !previousSession.isLocked) {
        const previousHistory = await ctx.db
          .query("participationHistory")
          .withIndex("by_chat_post_session", (q) =>
            q.eq("chatId", args.chatId)
              .eq("postId", args.postId)
              .eq("sessionNumber", currentMaxSession)
          )
          .collect();

        const hasUnscoredExam = previousHistory.some(
          (p) => p.sessionType === 'اختبار' && p.score === undefined
        );

        if (!hasUnscoredExam) {
          await ctx.db.patch(previousSession._id, {
            isLocked: true,
            lockedAt: Date.now(),
            lockedBy: "auto",
          });
        }
      }
    }

    // Store session metadata with teacher name and supervisor
    await ctx.db.insert("sessions", {
      chatId: args.chatId,
      postId: args.postId,
      sessionNumber: newSessionNumber,
      teacherName: args.teacherName,
      supervisorName: args.supervisorName, // deprecated, kept for backward compatibility
      supervisorUserId: args.supervisorUserId,
      supervisorUserIds: [args.supervisorUserId],
      createdAt: Date.now(),
    });

    // If carryOverIncomplete is true, copy incomplete users from previous session turnQueue
    if (args.carryOverIncomplete) {
      const previousQueueEntries = await ctx.db
        .query("turnQueue")
        .withIndex("by_chat_post_session", (q) =>
          q.eq("chatId", args.chatId).eq("postId", args.postId).eq("sessionNumber", currentMaxSession)
        )
        .collect();

      // Sort by position, excluding participants marked as skipped (🗣️)
      const entriesToCarryOver = previousQueueEntries
        .filter((entry) => !entry.wasSkipped)
        .sort((a, b) => a.position - b.position);

      // Copy to new session in turnQueue
      for (let i = 0; i < entriesToCarryOver.length; i++) {
        const entry = entriesToCarryOver[i];
        await ctx.db.insert("turnQueue", {
          chatId: args.chatId,
          postId: args.postId,
          sessionNumber: newSessionNumber,
          userId: entry.userId,
          position: i + 1,
          channelId: entry.channelId,
          createdAt: Date.now(),
          carriedOver: true,
          sessionType: entry.sessionType,
          isCompensation: entry.isCompensation,
          compensatingForDates: entry.compensatingForDates,
        });
      }
    }

    return { newSessionNumber, usersCarriedOver: args.carryOverIncomplete ? true : false };
  },
});

export const updateSessionTeacher = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    teacherName: v.string(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      // If session doesn't exist, create it with the teacher name and no supervisor name
      await ctx.db.insert("sessions", {
        chatId: args.chatId,
        postId: args.postId,
        sessionNumber: args.sessionNumber,
        teacherName: args.teacherName,
        createdAt: Date.now(),
      });
      return { created: true };
    }

    // Update the existing session's teacher name
    await ctx.db.patch(session._id, {
      teacherName: args.teacherName,
    });

    return { created: false };
  },
});

export const updateSessionSupervisor = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    supervisorName: v.string(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      // If session doesn't exist, create it with the supervisor name and no teacher name
      await ctx.db.insert("sessions", {
        chatId: args.chatId,
        postId: args.postId,
        sessionNumber: args.sessionNumber,
        teacherName: "", // Default empty teacher name (required field)
        supervisorName: args.supervisorName,
        createdAt: Date.now(),
      });
      return { created: true };
    }

    // Update the existing session's supervisor name
    await ctx.db.patch(session._id, {
      supervisorName: args.supervisorName,
    });

    return { created: false };
  },
});

export const lockSession = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    lockedBy: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      throw new Error("Session not found");
    }

    // Lock the session
    await ctx.db.patch(session._id, {
      isLocked: true,
      lockedAt: Date.now(),
      lockedBy: args.lockedBy || "manual",
    });

    return { success: true };
  },
});

export const unlockSession = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    passcode: v.string(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    if (args.passcode !== ADMIN_PASSCODE) {
      throw new ConvexError("رمز الحماية غير صحيح");
    }

    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      throw new Error("Session not found");
    }

    // Unlock the session
    await ctx.db.patch(session._id, {
      isLocked: false,
      lockedAt: undefined,
      lockedBy: undefined,
    });

    return { success: true };
  },
});

/**
 * Permanently delete one halaqa (session) of a post: its session row, its
 * turn queue, its participation history and the bot bookkeeping tied to it.
 * Admin-only, guarded by the passcode. The post itself always stays in the
 * halaqas list, even when this was its only halaqa.
 *
 * Messages already sent to Telegram (e.g. the participant list) are left
 * untouched; only the app's own records go.
 */
export const deleteSession = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    passcode: v.string(),
  },
  returns: v.object({ success: v.boolean(), deletedQueue: v.number(), deletedHistory: v.number() }),
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    if (args.passcode !== ADMIN_PASSCODE) {
      throw new ConvexError("رمز الحماية غير صحيح");
    }

    const { chatId, postId, sessionNumber } = args;
    const bySession = (q: any) =>
      q.eq("chatId", chatId).eq("postId", postId).eq("sessionNumber", sessionNumber);

    const sessionRows = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", bySession)
      .collect();
    const queueRows = await ctx.db
      .query("turnQueue")
      .withIndex("by_chat_post_session", bySession)
      .collect();
    const historyRows = await ctx.db
      .query("participationHistory")
      .withIndex("by_chat_post_session", bySession)
      .collect();
    const legacyRows = await ctx.db
      .query("userLists")
      .withIndex("by_chat_post_session", bySession)
      .collect();

    if (sessionRows.length === 0 && queueRows.length === 0 && historyRows.length === 0) {
      throw new ConvexError("الحلقة غير موجودة");
    }

    for (const row of [...sessionRows, ...queueRows, ...historyRows, ...legacyRows]) {
      await ctx.db.delete(row._id);
    }

    // The bot's record of the list message it last posted for this halaqa
    const listMessages = await ctx.db
      .query("lastListMessages")
      .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
      .collect();
    for (const row of listMessages) {
      if ((row.sessionNumber ?? 1) === sessionNumber) await ctx.db.delete(row._id);
    }

    // Bot tasks still waiting to run for this halaqa
    const tasks = await ctx.db
      .query("botTasks")
      .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
      .collect();
    for (const task of tasks) {
      if (task.sessionNumber === sessionNumber && task.status === "pending") {
        await ctx.db.delete(task._id);
      }
    }

    console.log(
      `Deleted halaqa ${sessionNumber} of post ${chatId}/${postId}: ` +
        `${queueRows.length} queued, ${historyRows.length} completed`
    );

    return {
      success: true,
      deletedQueue: queueRows.length,
      deletedHistory: historyRows.length,
    };
  },
});

export const setSessionRegistrationClosed = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    registrationClosed: v.boolean(),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      throw new Error("Session not found");
    }

    // A locked (ended) halaqa can't have its registration state changed — the
    // menu item is greyed out for the same reason.
    if (session.isLocked) {
      throw new ConvexError("لا يمكن تغيير حالة التسجيل: الحلقة مغلقة. الرجاء فتح الحلقة أولاً.");
    }

    const wasClosed = session.registrationClosed === true;
    const willBeClosed = args.registrationClosed;

    await ctx.db.patch(session._id, {
      registrationClosed: willBeClosed,
    });

    // When transitioning from closed -> open, the closed-registration image is
    // still in the chat. Stop tracking it and hand its message ID back so the
    // caller (the bot's web API) deletes it.
    let deleteMessageId: number | undefined;
    if (wasClosed && !willBeClosed) {
      const lastListMessage = await ctx.db
        .query("lastListMessages")
        .withIndex("by_chat_post", (q) =>
          q.eq("chatId", args.chatId).eq("postId", args.postId)
        )
        .first();

      // Only this session's image: the record may belong to another session's list.
      const sameSession =
        lastListMessage?.sessionNumber === undefined || lastListMessage.sessionNumber === args.sessionNumber;
      if (lastListMessage?.registrationClosedImageMessageId && sameSession) {
        deleteMessageId = lastListMessage.registrationClosedImageMessageId;
        await ctx.db.patch(lastListMessage._id, {
          registrationClosedImageMessageId: undefined,
          updatedAt: Date.now(),
        });
      }
    }

    return { success: true, deleteMessageId };
  },
});

/**
 * Sync channel administrators from Telegram to database
 * This is called periodically by the bot to keep the admin list up to date
 */
export const syncChannelAdmins = mutation({
  args: {
    channelId: v.number(),
    admins: v.array(
      v.object({
        userId: v.number(),
        status: v.string(), // "creator" or "administrator"
        firstName: v.optional(v.string()),
        lastName: v.optional(v.string()),
        username: v.optional(v.string()),
        isBot: v.optional(v.boolean()),
      })
    ),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const now = Date.now();

    // Get existing admins for this channel
    const existingAdmins = await ctx.db
      .query("channelAdmins")
      .withIndex("by_channel", (q) => q.eq("channelId", args.channelId))
      .collect();

    // Create a map of existing admins by userId for quick lookup
    const existingAdminMap = new Map(
      existingAdmins.map((admin) => [admin.userId, admin])
    );

    // Create a set of new admin user IDs
    const newAdminUserIds = new Set(args.admins.map((admin) => admin.userId));

    // Soft-remove admins that are no longer in the list: their row stays so
    // their name still shows on the halaqas they supervised.
    for (const existingAdmin of existingAdmins) {
      if (!newAdminUserIds.has(existingAdmin.userId) && existingAdmin.removedAt === undefined) {
        await ctx.db.patch(existingAdmin._id, { removedAt: now, updatedAt: now });
        console.log(`Removed admin ${existingAdmin.userId} from channel ${args.channelId}`);
      }
    }

    // Add or update admins
    for (const admin of args.admins) {
      const existing = existingAdminMap.get(admin.userId);

      if (existing) {
        // Update existing admin
        await ctx.db.patch(existing._id, {
          status: admin.status,
          firstName: admin.firstName,
          lastName: admin.lastName,
          username: admin.username,
          isBot: admin.isBot,
          removedAt: undefined, // an admin again: restore her access
          updatedAt: now,
        });
      } else {
        // Add new admin
        await ctx.db.insert("channelAdmins", {
          channelId: args.channelId,
          userId: admin.userId,
          status: admin.status,
          firstName: admin.firstName,
          lastName: admin.lastName,
          username: admin.username,
          isBot: admin.isBot,
          updatedAt: now,
        });
        console.log(`Added admin ${admin.userId} to channel ${args.channelId}`);
      }
    }

    console.log(`Synced ${args.admins.length} admins for channel ${args.channelId}`);
  },
});

/**
 * Upsert a channel registry row. Called by the bot's discovery hook when it
 * observes a channelId<->chatId pairing from traffic, so channels register
 * themselves without any manual setup. Existing rows are patched (fields are
 * only overwritten when a non-undefined value is supplied) to avoid clobbering
 * per-channel settings on every sighting.
 */
export const upsertChannel = mutation({
  args: {
    channelId: v.number(),
    chatId: v.number(),
    title: v.optional(v.string()),
    forwardChatId: v.optional(v.string()),
    autoReactionEmoji: v.optional(v.string()),
    webAppUrl: v.optional(v.string()),
    isActive: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const now = Date.now();

    const existing = await ctx.db
      .query("channels")
      .withIndex("by_channel", (q) => q.eq("channelId", args.channelId))
      .first();

    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      if (args.chatId !== undefined) patch.chatId = args.chatId;
      if (args.title !== undefined) patch.title = args.title;
      if (args.forwardChatId !== undefined) patch.forwardChatId = args.forwardChatId;
      if (args.autoReactionEmoji !== undefined) patch.autoReactionEmoji = args.autoReactionEmoji;
      if (args.webAppUrl !== undefined) patch.webAppUrl = args.webAppUrl;
      if (args.isActive !== undefined) patch.isActive = args.isActive;
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }

    const id = await ctx.db.insert("channels", {
      channelId: args.channelId,
      chatId: args.chatId,
      title: args.title,
      forwardChatId: args.forwardChatId,
      autoReactionEmoji: args.autoReactionEmoji,
      webAppUrl: args.webAppUrl,
      isActive: args.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    });
    console.log(`Discovered channel ${args.channelId} -> chat ${args.chatId}`);
    return id;
  },
});

export const updateAdminPreferredName = mutation({
  args: {
    channelId: v.number(),
    userId: v.number(),
    preferredName: v.string(),
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
  },
  handler: async (ctx, args) => {
    const caller = await requireChatAccess(ctx, args.chatId);
    // The name is stored on the channel's admin row, so that channel must be theirs too.
    await requireChannelAccess(ctx, args.channelId);
    // A supervisor may only rename herself (the bot may rename anyone)
    requireSelf(caller, args.userId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    // ...and only from a halaqa she supervises
    if (caller.kind === "user") {
      const session = await ctx.db
        .query("sessions")
        .withIndex("by_chat_post_session", (q) =>
          q.eq("chatId", args.chatId).eq("postId", args.postId).eq("sessionNumber", args.sessionNumber)
        )
        .first();
      if (!session || !getEffectiveSupervisorIds(session).includes(caller.userId)) {
        throw new ConvexError("يمكن لمشرفات الحلقة فقط تعديل أسمائهن");
      }
    }

    // Only a current admin of this channel can be renamed
    const admin = await findActiveAdmin(ctx, args.channelId, args.userId);

    if (!admin) {
      throw new Error(`Admin with userId ${args.userId} not found for channel ${args.channelId}`);
    }

    // Update the preferredName
    await ctx.db.patch(admin._id, {
      preferredName: args.preferredName,
    });

    console.log(`Updated preferred name for admin ${args.userId} in channel ${args.channelId}`);
  },
});

/**
 * Helper: get current supervisor IDs for a session, migrating from the old single-value field.
 */
function getEffectiveSupervisorIds(session: { supervisorUserIds?: number[]; supervisorUserId?: number }): number[] {
  if (session.supervisorUserIds && session.supervisorUserIds.length > 0) {
    return session.supervisorUserIds;
  }
  if (session.supervisorUserId) {
    return [session.supervisorUserId];
  }
  return [];
}

export const assignSessionSupervisor = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    supervisorUserId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireSupervisorCandidate(ctx, args.chatId, args.supervisorUserId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      // If session doesn't exist, create it with the supervisor
      await ctx.db.insert("sessions", {
        chatId: args.chatId,
        postId: args.postId,
        sessionNumber: args.sessionNumber,
        teacherName: "", // Default empty teacher name (required field)
        supervisorUserId: args.supervisorUserId, // keep for backward compat
        supervisorUserIds: [args.supervisorUserId],
        createdAt: Date.now(),
      });
      console.log(`Created session and assigned supervisor ${args.supervisorUserId}`);
      return { created: true };
    }

    const currentIds = getEffectiveSupervisorIds(session);

    // Only assign if no supervisor is currently set
    if (currentIds.length > 0) {
      console.log(`Session already has supervisors: ${currentIds.join(", ")}`);
      return { created: false, alreadyAssigned: true };
    }

    // Assign the supervisor
    await ctx.db.patch(session._id, {
      supervisorUserId: args.supervisorUserId,
      supervisorUserIds: [args.supervisorUserId],
    });

    console.log(`Assigned supervisor ${args.supervisorUserId} to session`);
    return { created: false, alreadyAssigned: false };
  },
});

/**
 * Add the current admin as an additional supervisor (used by تسلم الحلقة and أضفني كمشرفة).
 * Does nothing if the user is already in the list.
 */
/**
 * Append a supervisor to a halaqa's list, creating the halaqa if it does not
 * exist yet. Callers must authorize the request before calling this.
 */
async function appendSessionSupervisor(
  ctx: GenericMutationCtx<DataModel>,
  args: { chatId: number; postId: number; sessionNumber: number; supervisorUserId: number },
) {
  // Check if session is locked before any modifications
  await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

  // Find the session
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_chat_post_session", (q) =>
      q.eq("chatId", args.chatId)
        .eq("postId", args.postId)
        .eq("sessionNumber", args.sessionNumber)
    )
    .first();

  if (!session) {
    // Create session with this supervisor
    await ctx.db.insert("sessions", {
      chatId: args.chatId,
      postId: args.postId,
      sessionNumber: args.sessionNumber,
      teacherName: "",
      supervisorUserId: args.supervisorUserId,
      supervisorUserIds: [args.supervisorUserId],
      createdAt: Date.now(),
    });
    console.log(`Created session with supervisor ${args.supervisorUserId}`);
    return { added: true };
  }

  const currentIds = getEffectiveSupervisorIds(session);

  // Already in list – nothing to do
  if (currentIds.includes(args.supervisorUserId)) {
    console.log(`Supervisor ${args.supervisorUserId} already in list`);
    return { added: false, alreadyPresent: true };
  }

  const updatedIds = [...currentIds, args.supervisorUserId];
  await ctx.db.patch(session._id, {
    supervisorUserIds: updatedIds,
  });

  console.log(`Added supervisor ${args.supervisorUserId} to session. All: ${updatedIds.join(", ")}`);
  return { added: true };
}

export const addSessionSupervisor = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    supervisorUserId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireSupervisorCandidate(ctx, args.chatId, args.supervisorUserId);
    return appendSessionSupervisor(ctx, args);
  },
});

/**
 * Admin-only: add another channel admin as a supervisor of a halaqa. Guarded by
 * the admin passcode like the other admin actions, and the target must be an
 * admin of the channel that owns the discussion.
 */
export const addSessionSupervisorWithPasscode = mutation({
  args: {
    channelId: v.number(),
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    supervisorUserId: v.number(),
    passcode: v.string(),
  },
  handler: async (ctx, args) => {
    await requireChannelChatAccess(ctx, args.channelId, args.chatId);
    if (args.passcode !== ADMIN_PASSCODE) {
      throw new ConvexError("رمز الحماية غير صحيح");
    }

    const target = await findActiveAdmin(ctx, args.channelId, args.supervisorUserId);
    if (!target) {
      throw new ConvexError("يمكن إضافة المشرفات من إداريات القناة فقط");
    }

    return appendSessionSupervisor(ctx, args);
  },
});

/**
 * Remove a supervisor from the list. Throws if removing would leave zero supervisors.
 */
export const removeSessionSupervisor = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    supervisorUserId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      throw new Error("Session not found");
    }

    const currentIds = getEffectiveSupervisorIds(session);

    if (currentIds.length <= 1) {
      throw new ConvexError("يجب أن تبقى مشرفة واحدة على الأقل");
    }

    const updatedIds = currentIds.filter((id) => id !== args.supervisorUserId);
    await ctx.db.patch(session._id, {
      supervisorUserIds: updatedIds,
    });

    console.log(`Removed supervisor ${args.supervisorUserId}. Remaining: ${updatedIds.join(", ")}`);
    return { removed: true };
  },
});

export const takeOverSession = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    newSupervisorUserId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    await requireSupervisorCandidate(ctx, args.chatId, args.newSupervisorUserId);
    // Check if session is locked before any modifications
    await checkSessionLock(ctx, args.chatId, args.postId, args.sessionNumber);

    // Find the session
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_chat_post_session", (q) =>
        q.eq("chatId", args.chatId)
          .eq("postId", args.postId)
          .eq("sessionNumber", args.sessionNumber)
      )
      .first();

    if (!session) {
      // If session doesn't exist, create it with the new supervisor
      await ctx.db.insert("sessions", {
        chatId: args.chatId,
        postId: args.postId,
        sessionNumber: args.sessionNumber,
        teacherName: "", // Default empty teacher name (required field)
        supervisorUserId: args.newSupervisorUserId,
        supervisorUserIds: [args.newSupervisorUserId],
        createdAt: Date.now(),
      });
      console.log(`Created session with supervisor ${args.newSupervisorUserId}`);
      return { created: true };
    }

    const currentIds = getEffectiveSupervisorIds(session);

    // Already in list – nothing to do
    if (currentIds.includes(args.newSupervisorUserId)) {
      console.log(`Supervisor ${args.newSupervisorUserId} already in list`);
      return { added: false, alreadyPresent: true };
    }

    const updatedIds = [...currentIds, args.newSupervisorUserId];
    await ctx.db.patch(session._id, {
      supervisorUserIds: updatedIds,
    });

    console.log(`Session taken over: added ${args.newSupervisorUserId}. All supervisors: ${updatedIds.join(", ")}`);
    return { created: false, added: true };
  },
});

export const registerUser = mutation({
  args: {
    name: v.string(),
    passcode: v.string(),
    // Discussion group she is being registered into. Without it she has no
    // channel affiliation at all until her first turn, which is what kept
    // manually registered users out of every channel-scoped search.
    chatId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (args.chatId !== undefined) await requireChatAccess(ctx, args.chatId);
    else await requireBot(ctx);
    if (args.passcode !== ADMIN_PASSCODE) {
      throw new ConvexError("رمز الحماية غير صحيح");
    }

    const trimmedName = args.name.trim();
    if (!trimmedName) {
      throw new Error("Name cannot be empty");
    }

    const allUsers = await ctx.db.query("users").collect();

    // The same name may exist in another course: that is a different roster.
    // Within this course (removed students included, who should be added back
    // rather than registered twice) the name must be new.
    const sameName = (u: (typeof allUsers)[number]) => {
      const wanted = normalizeName(trimmedName);
      return normalizeName(u.realName ?? "") === wanted || normalizeName(u.telegramName) === wanted;
    };
    if (args.chatId !== undefined) {
      const chatId = args.chatId;
      const enrolled = await ctx.db
        .query("channelStudents")
        .withIndex("by_chat", (q) => q.eq("chatId", chatId))
        .collect();
      const usersById = new Map(allUsers.map((u) => [u.userId, u]));
      const clash = enrolled.find((e) => {
        const u = usersById.get(e.userId);
        return u !== undefined && sameName(u);
      });
      if (clash) {
        throw new ConvexError(
          clash.removedAt === undefined
            ? "طالبة بهذا الاسم موجودة بالفعل في هذه الدورة"
            : "طالبة بهذا الاسم محذوفة من هذه الدورة، أعيدي إضافتها من صفحة الطالبات"
        );
      }
    } else if (allUsers.some(sameName)) {
      throw new ConvexError("مستخدم بهذا الاسم موجود بالفعل");
    }

    // Generate a unique negative userId for manually registered users
    // Start from -1 and go down to avoid conflicts with Telegram user IDs
    const manualUserIds = allUsers
      .map((u) => u.userId)
      .filter((id) => id < 0);
    const minUserId = manualUserIds.length > 0 ? Math.min(...manualUserIds) : 0;
    const newUserId = minUserId - 1;

    // Create the new user
    await ctx.db.insert("users", {
      userId: newUserId,
      username: undefined,
      telegramName: "مسجل يدوياً", // Placeholder to indicate no Telegram account
      realName: trimmedName,
      realNameVerified: true, // Manually registered users are pre-verified
      sourceMessageText: undefined,
      homeChatId: args.chatId,
      updatedAt: Date.now(),
    });
    if (args.chatId !== undefined) {
      const caller = await getCaller(ctx);
      await enrollStudent(ctx, args.chatId, newUserId, "manual", caller.kind === "user" ? caller.userId : undefined);
    }

    console.log(`Manually registered user: ${trimmedName} with userId ${newUserId}`);
    return { userId: newUserId, name: trimmedName };
  },
});

// Internal: upsert a single post record, used by the backfill action
export const upsertPostRecord = internalMutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    createdAt: v.number(),
  },
  handler: async (ctx, args) => {
    await upsertPost(ctx, args.chatId, args.postId, args.createdAt);
  },
});

/**
 * Requests the import of an old halaqa post from a Telegram link.
 *
 * Posts published before the bot became a channel admin never arrived as an
 * automatic forward, so nothing registered them. The admin pastes the post's
 * link here; the actual lookup needs the Telegram API, so this only records the
 * request. The bot's /api/import-post endpoint calls this and queues the lookup;
 * the bot resolves the link to the post's message id in the discussion group and
 * calls completePostImport.
 *
 * A link to the discussion-group copy already carries that message id, but a
 * link copied from the channel carries the channel's own id, which the bot has
 * to search for — both are accepted.
 */
export const requestPostImport = mutation({
  args: {
    chatId: v.number(),
    channelId: v.optional(v.number()),
    link: v.string(),
    requestedBy: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const parsed = parsePostLink(args.link);
    if (!parsed) {
      throw new ConvexError(
        "الرابط غير صالح. انسخي رابط المنشور من تيليجرام (مثال: https://t.me/c/1234567890/456)"
      );
    }

    // Nothing to do if this post is already in the list.
    if (parsed.chatId === args.chatId) {
      const existingPost = await ctx.db
        .query("posts")
        .withIndex("by_chat_post", (q) =>
          q.eq("chatId", args.chatId).eq("postId", parsed.messageId)
        )
        .first();
      if (existingPost) {
        return {
          importId: null,
          status: "completed" as const,
          postId: existingPost.postId,
          alreadyExists: true,
        };
      }
    }

    const importId = await ctx.db.insert("postImports", {
      chatId: args.chatId,
      channelId: args.channelId,
      link: args.link.trim(),
      linkChatId: parsed.chatId,
      linkUsername: parsed.username,
      linkMessageId: parsed.messageId,
      status: "pending",
      requestedBy: args.requestedBy,
      createdAt: Date.now(),
    });

    return {
      importId,
      status: "pending" as const,
      postId: null,
      alreadyExists: false,
    };
  },
});

/**
 * Marks a post import as started, so a redelivered job does not run it twice.
 */
export const startPostImport = mutation({
  args: { importId: v.id("postImports") },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    await ctx.db.patch(args.importId, { status: "processing" });
  },
});

/**
 * Records a resolved post import and registers the post so it shows up in the
 * halaqa list. Called by the bot once it has located the post's message in the
 * discussion group.
 */
export const completePostImport = mutation({
  args: {
    importId: v.id("postImports"),
    postId: v.number(),
    createdAt: v.number(),
    channelId: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    const importRecord = await ctx.db.get(args.importId);
    if (!importRecord) {
      throw new ConvexError("Post import not found");
    }

    await upsertPost(ctx, importRecord.chatId, args.postId, args.createdAt);

    await ctx.db.patch(args.importId, {
      status: "completed",
      postId: args.postId,
      channelId: args.channelId ?? importRecord.channelId,
      error: undefined,
      resolvedAt: Date.now(),
    });

    return { chatId: importRecord.chatId, postId: args.postId };
  },
});

/**
 * Records a post import that could not be resolved, with a reason the admin
 * can act on.
 */
export const failPostImport = mutation({
  args: {
    importId: v.id("postImports"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    await requireBot(ctx);
    await ctx.db.patch(args.importId, {
      status: "failed",
      error: args.error,
      resolvedAt: Date.now(),
    });
  },
});

/**
 * Registers a post the bot has messages for but never recorded, found by
 * getUnregisteredPosts.
 *
 * The post's own text and publish time were never seen — the bot was not yet an
 * admin when it went up — so the earliest message on it stands in for its date.
 * That is the same approximation getAllPosts has always made.
 */
export const registerDiscoveredPost = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
  },
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    const messages = await ctx.db
      .query("messageAuthors")
      .withIndex("by_chat_post", (q) =>
        q.eq("chatId", args.chatId).eq("postId", args.postId)
      )
      .collect();

    if (messages.length === 0) {
      throw new ConvexError("لا توجد رسائل مسجلة لهذه الحلقة.");
    }

    const createdAt = Math.min(...messages.map((message) => message.createdAt));
    await upsertPost(ctx, args.chatId, args.postId, createdAt);

    return { postId: args.postId, createdAt };
  },
});

const manualListEntry = v.object({
  userId: v.number(),
  // Required for a finished turn; optional for one still waiting
  sessionType: v.optional(v.string()),
  done: v.boolean(),
  skipped: v.boolean(),
  notes: v.optional(v.string()),
  compensatingForDates: v.optional(v.array(v.number())),
});

/**
 * Replace a halaqa's list with a pasted manual list (تعديل الحلقة بقائمة
 * يدوية), or add a halaqa held outside Telegram from one (إضافة حلقة بقائمة
 * يدوية). The supervisor has already reviewed and matched every line in the
 * web app; this writes the result.
 *
 * - "replace": every turn of the session is deleted and the list's entries
 *   take their place — the manual list is the halaqa's final record.
 * - "create": a new external session is added to the post. It is numbered
 *   past every session the post has, and never 1, so it can't collide with
 *   the turns a post holds before its first session is started.
 *
 * Finished entries are filed under the post's date, as completeUserTurn does,
 * so they land on the halaqa's day in attendance, whenever the list is pasted.
 */
export const applyManualList = mutation({
  args: {
    chatId: v.number(),
    postId: v.number(),
    channelId: v.optional(v.number()),
    mode: v.union(v.literal("replace"), v.literal("create")),
    // "replace": the session to overwrite
    sessionNumber: v.optional(v.number()),
    // "create": the new halaqa's details
    newSession: v.optional(
      v.object({
        teacherName: v.string(),
        platform: v.string(),
      })
    ),
    appliedBy: v.number(), // Telegram user ID of the admin applying the list
    rawText: v.string(),
    entries: v.array(manualListEntry),
  },
  returns: v.object({ sessionNumber: v.number(), completed: v.number(), queued: v.number(), removed: v.number() }),
  handler: async (ctx, args) => {
    await requireChatAccess(ctx, args.chatId);
    if (args.channelId !== undefined) await requireChannelChatAccess(ctx, args.channelId, args.chatId);
    requireSelf(await getCaller(ctx), args.appliedBy);
    const { chatId, postId } = args;

    if (args.entries.length === 0) {
      throw new ConvexError("القائمة فارغة");
    }

    // Validate every entry before writing anything
    for (const entry of args.entries) {
      await requireAddableStudent(ctx, entry.userId, chatId);
      if (entry.done && !entry.sessionType) {
        throw new ConvexError("يجب تحديد نوع المشاركة لكل دور مكتمل");
      }
      if (entry.sessionType === "تعويض" && !entry.compensatingForDates?.length) {
        throw new ConvexError("يجب تحديد أيام التعويض لكل مشاركة تعويض");
      }
      const user = await ctx.db
        .query("users")
        .withIndex("by_user_id", (q) => q.eq("userId", entry.userId))
        .first();
      if (!user) {
        throw new ConvexError(`الطالبة ${entry.userId} غير موجودة`);
      }
    }

    const now = Date.now();
    const manualListFields = {
      manualListAppliedAt: now,
      manualListAppliedBy: args.appliedBy,
      manualListText: args.rawText,
    };

    const [queueRows, historyRows, sessionRows] = await Promise.all([
      ctx.db
        .query("turnQueue")
        .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
        .collect(),
      ctx.db
        .query("participationHistory")
        .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
        .collect(),
      ctx.db
        .query("sessions")
        .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
        .collect(),
    ]);

    let sessionNumber: number;
    let removed = 0;

    if (args.mode === "replace") {
      if (args.sessionNumber === undefined) {
        throw new ConvexError("لم يتم تحديد الحلقة");
      }
      sessionNumber = args.sessionNumber;
      await checkSessionLock(ctx, chatId, postId, sessionNumber);

      for (const row of queueRows.filter((r) => r.sessionNumber === sessionNumber)) {
        await ctx.db.delete(row._id);
        removed++;
      }
      for (const row of historyRows.filter((r) => r.sessionNumber === sessionNumber)) {
        await ctx.db.delete(row._id);
        removed++;
      }

      const session = sessionRows.find((s) => s.sessionNumber === sessionNumber);
      if (session) {
        await ctx.db.patch(session._id, manualListFields);
      } else {
        // A post's turns can sit in session 1 before any session is started;
        // give it a row so the manual list is recorded against it
        await ctx.db.insert("sessions", {
          chatId,
          postId,
          sessionNumber,
          teacherName: "",
          supervisorUserId: args.appliedBy,
          supervisorUserIds: [args.appliedBy],
          createdAt: now,
          ...manualListFields,
        });
      }
    } else {
      if (!args.newSession || args.newSession.teacherName.trim() === "") {
        throw new ConvexError("يجب إدخال اسم المعلمة");
      }
      const usedNumbers = [
        1,
        ...sessionRows.map((s) => s.sessionNumber),
        ...queueRows.map((r) => r.sessionNumber),
        ...historyRows.map((r) => r.sessionNumber),
      ];
      sessionNumber = Math.max(...usedNumbers) + 1;

      await ctx.db.insert("sessions", {
        chatId,
        postId,
        sessionNumber,
        teacherName: args.newSession.teacherName.trim(),
        supervisorUserId: args.appliedBy,
        supervisorUserIds: [args.appliedBy],
        origin: EXTERNAL_SESSION_ORIGIN,
        platform: args.newSession.platform,
        createdAt: now,
        ...manualListFields,
      });
    }

    // Same date rule as completeUserTurn: the post's first message, else the
    // post's own record
    const firstMessage = await ctx.db
      .query("messageAuthors")
      .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
      .first();
    const post = firstMessage
      ? null
      : await ctx.db
          .query("posts")
          .withIndex("by_chat_post", (q) => q.eq("chatId", chatId).eq("postId", postId))
          .first();
    const completedAt = firstMessage?.createdAt ?? post?.createdAt ?? now;

    let completed = 0;
    let queued = 0;

    // Inserted in list order: completed turns are listed by creation time,
    // waiting turns by position
    for (const [index, entry] of args.entries.entries()) {
      const isCompensation = entry.sessionType === "تعويض";
      const compensatingForDates = isCompensation ? entry.compensatingForDates : undefined;
      const notes = entry.notes?.trim() || undefined;
      await enrollStudent(ctx, chatId, entry.userId, "activity");

      if (entry.done) {
        await ctx.db.insert("participationHistory", {
          chatId,
          postId,
          sessionNumber,
          userId: entry.userId,
          sessionType: entry.sessionType!,
          notes,
          channelId: args.channelId,
          createdAt: now,
          completedAt,
          originalPosition: index + 1,
          carriedOver: false,
          isCompensation,
          compensatingForDates,
          source: "manual_list",
        });
        completed++;
      } else {
        queued++;
        await ctx.db.insert("turnQueue", {
          chatId,
          postId,
          sessionNumber,
          userId: entry.userId,
          position: queued,
          channelId: args.channelId,
          createdAt: now,
          carriedOver: false,
          sessionType: entry.sessionType,
          notes,
          isCompensation: isCompensation || undefined,
          compensatingForDates,
          wasSkipped: entry.skipped || undefined,
          source: "manual_list",
        });
      }
    }

    return { sessionNumber, completed, queued, removed };
  },
});
