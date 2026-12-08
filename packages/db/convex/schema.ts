import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  messageAuthors: defineTable({
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    userId: v.number(),
    firstName: v.string(),
    lastName: v.optional(v.string()),
    username: v.optional(v.string()),
    messageText: v.optional(v.string()),
    channelId: v.optional(v.number()),
    createdAt: v.number(), // timestamp in ms
  })
    .index("by_chat_post_message", ["chatId", "postId", "messageId"])
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_post", ["postId"])
    .index("by_channel_post", ["channelId", "postId"])
    .index("by_chat_message", ["chatId", "messageId"])
    .index("by_user_chat", ["userId", "chatId"]),

  // DEPRECATED: Use turnQueue and participationHistory instead
  // Kept for backward compatibility during migration
  userLists: defineTable({
    chatId: v.number(),
    postId: v.number(),
    userId: v.number(),
    position: v.number(),
    channelId: v.optional(v.number()),
    createdAt: v.number(), // timestamp in ms
    completedAt: v.optional(v.number()), // timestamp in ms when turn was completed
    sessionType: v.optional(v.string()), // "تلاوة" (reading from Quran) or "تسميع" (recitation from memory)
    carriedOver: v.optional(v.boolean()), // true if user was carried over from previous post
    sessionNumber: v.optional(v.number()), // session number within this post (defaults to 1 for existing records)
    notes: v.optional(v.string()), // optional notes for this participant
  })
    .index("by_chat_post_user", ["chatId", "postId", "userId"])
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_chat_post_position", ["chatId", "postId", "position"])
    .index("by_channel_post", ["channelId", "postId"])
    .index("by_chat_post_session", ["chatId", "postId", "sessionNumber"]),

  // Active turn queue - users waiting for their turn
  turnQueue: defineTable({
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    userId: v.number(),
    position: v.number(),
    channelId: v.optional(v.number()),
    createdAt: v.number(), // timestamp in ms
    carriedOver: v.optional(v.boolean()), // true if user was carried over from previous session
    sessionType: v.optional(v.string()), // "تلاوة", "تسميع", "تطبيق", "اختبار", "تعويض"
    notes: v.optional(v.string()), // optional notes for this participant
    score: v.optional(v.number()), // score for "اختبار" participations
    isCompensation: v.optional(v.boolean()), // true if this turn is for compensation
    compensatingForDates: v.optional(v.array(v.number())), // array of timestamps for dates being compensated
    wasSkipped: v.optional(v.boolean()), // true if this participant has been skipped
    source: v.optional(v.string()), // "manual_list" when created from a pasted manual list
  })
    .index("by_chat_post_session", ["chatId", "postId", "sessionNumber"])
    .index("by_chat_post_position", ["chatId", "postId", "position"])
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_channel_post", ["channelId", "postId"])
    .index("by_user", ["userId"])
    .index("by_user_chat", ["userId", "chatId"]),

  // Historical record of all completed participations
  participationHistory: defineTable({
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    userId: v.number(),
    sessionType: v.string(), // "تلاوة", "تسميع", "تطبيق", "اختبار", "تعويض"
    notes: v.optional(v.string()),
    score: v.optional(v.number()), // score for "اختبار" participations
    channelId: v.optional(v.number()),
    createdAt: v.number(), // timestamp in ms when user joined the queue
    completedAt: v.number(), // timestamp in ms when turn was completed
    originalPosition: v.optional(v.number()), // position in queue when they joined
    carriedOver: v.optional(v.boolean()), // true if user was carried over from previous session
    isCompensation: v.optional(v.boolean()), // true if this participation is for compensation
    compensatingForDates: v.optional(v.array(v.number())), // array of timestamps for dates being compensated
    source: v.optional(v.string()), // "manual_list" when created from a pasted manual list
  })
    .index("by_chat_post_session", ["chatId", "postId", "sessionNumber"])
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_user", ["userId"])
    .index("by_user_chat", ["userId", "chatId"])
    // One session type in a time range, e.g. a month's اختبار rows for نسبة الغياب
    .index("by_chat_type_completed", ["chatId", "sessionType", "completedAt"])
    .index("by_channel_post", ["channelId", "postId"]),

  lastListMessages: defineTable({
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    sessionNumber: v.optional(v.number()), // session number to track which halaqa this message is for
    channelId: v.optional(v.number()),
    registrationClosedImageMessageId: v.optional(v.number()), // message ID of the closed-registration image sent right after the list, if any
    updatedAt: v.number(), // timestamp in ms
  })
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_channel_post", ["channelId", "postId"]),

  messageClassifications: defineTable({
    chatId: v.number(),
    postId: v.number(),
    messageId: v.number(),
    messageText: v.optional(v.string()),
    containsName: v.boolean(),
    detectedNames: v.array(v.string()),
    activityType: v.optional(v.string()), // "تسميع" (recitation from memory) or "تلاوة" (reading from Quran)
    channelId: v.optional(v.number()),
    classifiedAt: v.number(), // timestamp in ms
  })
    .index("by_chat_post_message", ["chatId", "postId", "messageId"])
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_channel_post", ["channelId", "postId"]),

  users: defineTable({
    userId: v.number(),
    username: v.optional(v.string()), // Telegram username (@username)
    telegramName: v.string(), // Concatenation of firstName + lastName from Telegram
    realName: v.optional(v.string()), // AI-detected name from messages
    realNameVerified: v.optional(v.boolean()), // Whether the real name has been verified
    sourceMessageText: v.optional(v.string()), // The message text from which realName was detected
    // Discussion group a manually registered user belongs to. Channel
    // membership is otherwise inferred from turns taken, which a hand-created
    // user has none of — this is what keeps her findable before her first turn.
    homeChatId: v.optional(v.number()),
    updatedAt: v.number(), // timestamp in ms
  })
    .index("by_user_id", ["userId"])
    .index("by_home_chat", ["homeChatId"]),

  // Which students belong to which course. A channel's roster is its active
  // rows here; users stays the one record of the person, so a student in two
  // courses has two rows here and one in users. Telegram students are enrolled
  // by their first turn; others are added by an admin.
  channelStudents: defineTable({
    chatId: v.number(), // Discussion group of the course, like turnQueue.chatId
    userId: v.number(), // users.userId
    source: v.string(), // "activity" (enrolled by taking a turn) | "manual" (added by an admin)
    addedBy: v.optional(v.number()), // Telegram user ID of the admin who added her
    addedAt: v.number(), // timestamp in ms
    // Removed from the roster by an admin. Hidden from the roster and search,
    // and admins can't add her to a halaqa; her halaqa data is untouched.
    // Cleared when an admin adds her back or she signs up herself via the bot.
    removedAt: v.optional(v.number()),
    // Follow-up on absences (سجل الحضور → متابعة الغياب). Set when an admin
    // records that she was contacted (تم التواصل); cleared when she replied
    // (تم الرد), which sets followUpResolvedAt. Absences up to that day no
    // longer put her on the list. See docs/follow-up.md.
    followUpSince: v.optional(v.number()),
    followUpResolvedAt: v.optional(v.number()),
    // مسؤولة الشؤون: the admin (Telegram user ID) who follows up with her
    // in this course. A filter, not a lock: any admin may still see and act on
    // her. Unset, or an admin no longer active, counts as غير موزعة. See
    // docs/responsible-admin.md.
    assignedAdminId: v.optional(v.number()),
    assignedAt: v.optional(v.number()),
    assignedBy: v.optional(v.number()),
  })
    .index("by_chat", ["chatId"])
    .index("by_user", ["userId"])
    .index("by_chat_user", ["chatId", "userId"]),

  // Admins' notes on a student in one course, shown on her page. Follow-up
  // marks add a note too (kind "followup" / "reply"). Only the author may
  // delete a note.
  studentNotes: defineTable({
    chatId: v.number(), // Discussion group of the course
    userId: v.number(), // users.userId of the student
    text: v.string(),
    kind: v.string(), // "note" | "followup" (تم التواصل) | "reply" (تم الرد)
    authorId: v.optional(v.number()), // Telegram user ID of the admin; unset for the bot
    createdAt: v.number(),
  }).index("by_chat_user", ["chatId", "userId"]),

  // Days an admin excused a student's absence (غياب بعذر). An excused day is
  // left out of نسبة الغياب and the follow-up list. Exams can't be excused,
  // and attending on the day wins over the excuse. Future days may be excused
  // ahead of time. See docs/absence-rate.md.
  excusedAbsences: defineTable({
    chatId: v.number(),
    userId: v.number(),
    day: v.string(), // "YYYY-MM-DD", the halaqa day (Egypt time)
    reason: v.optional(v.string()),
    createdBy: v.optional(v.number()), // Telegram user ID of the admin
    createdAt: v.number(),
  })
    .index("by_chat_user_day", ["chatId", "userId", "day"])
    .index("by_chat_day", ["chatId", "day"]),

  // An exam that admins marked as one exam held over one or more days.
  // A student only needs to sit it (اختبار) on one of its days. Exam days
  // nobody marked count as one-day exams. See docs/absence-rate.md.
  exams: defineTable({
    chatId: v.number(), // Discussion group of the course, like participationHistory.chatId
    name: v.string(),
    days: v.array(v.string()), // "YYYY-MM-DD" calendar days, sorted ascending
    createdBy: v.optional(v.number()), // Telegram user ID of the admin
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_chat", ["chatId"]),

  sessions: defineTable({
    chatId: v.number(),
    postId: v.number(),
    sessionNumber: v.number(),
    teacherName: v.string(), // Name of the teacher for this session
    supervisorName: v.optional(v.string()), // DEPRECATED: Use supervisorUserId instead
    supervisorUserId: v.optional(v.number()), // DEPRECATED: Use supervisorUserIds instead
    supervisorUserIds: v.optional(v.array(v.number())), // Telegram user IDs of all admins supervising this session
    isLocked: v.optional(v.boolean()), // Whether this session is locked from editing
    lockedAt: v.optional(v.number()), // Timestamp when session was locked
    lockedBy: v.optional(v.string()), // Identifier of admin who locked the session
    registrationClosed: v.optional(v.boolean()), // Whether new turn registrations are closed
    // "external" for a halaqa held outside Telegram (Zoom, Meet, …) and added
    // from a pasted manual list; unset for Telegram halaqas. See src/sessionOrigin.ts
    origin: v.optional(v.string()),
    platform: v.optional(v.string()), // "zoom" | "telegram" (older rows: "meet" | "other"), for external sessions
    // Last time this session's list was replaced by a pasted manual list, by
    // whom, and the text as pasted — kept so a bad import can be traced
    manualListAppliedAt: v.optional(v.number()),
    manualListAppliedBy: v.optional(v.number()),
    manualListText: v.optional(v.string()),
    createdAt: v.number(), // timestamp in ms
  })
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_chat_post_session", ["chatId", "postId", "sessionNumber"]),

  // Legacy: the queue the web app used to hand work to a long-polling bot. The
  // bot now runs on Cloudflare Workers and the web app calls it directly, so
  // nothing reads or writes this table. Kept so existing rows still validate;
  // drop it once they are cleared.
  botTasks: defineTable({
    type: v.string(), // "send_participant_list" | "react_to_message" | "delete_message"
    chatId: v.number(),
    postId: v.number(),
    messageId: v.optional(v.number()), // target message ID for react_to_message tasks
    sessionNumber: v.optional(v.number()),
    flower: v.optional(v.string()), // flower emoji to use in formatting
    importId: v.optional(v.id("postImports")), // target import for "import_post" tasks
    status: v.string(), // "pending", "processing", "completed", "failed"
    resultMessageId: v.optional(v.number()), // message ID after sending
    error: v.optional(v.string()), // error message if failed
    createdAt: v.number(), // timestamp in ms
    processedAt: v.optional(v.number()), // timestamp when processed
  })
    .index("by_status", ["status"])
    .index("by_chat_post", ["chatId", "postId"]),

  // Unique posts (chatId + postId pairs) for efficient pagination
  posts: defineTable({
    chatId: v.number(),
    postId: v.number(),
    createdAt: v.number(), // earliest known timestamp for this post
  })
    .index("by_chat_post", ["chatId", "postId"])
    .index("by_created_at", ["createdAt"])
    .index("by_chat_created", ["chatId", "createdAt"]),

  // Requests to import a halaqa post the bot never saw live — posts published
  // before the bot was made an admin never reach it as an automatic forward, so
  // they have no posts row. An admin pastes the post's link and the bot resolves
  // it to the discussion-group message id that postId is keyed by.
  postImports: defineTable({
    chatId: v.number(), // Discussion group the post should be imported into
    channelId: v.optional(v.number()), // Channel the admin was browsing
    link: v.string(), // Raw link as pasted, kept for troubleshooting
    linkChatId: v.optional(v.number()), // Chat id from a t.me/c/… link
    linkUsername: v.optional(v.string()), // Username from a public t.me/… link
    linkMessageId: v.number(), // Message id the link points at
    status: v.string(), // "pending", "processing", "completed", "failed"
    postId: v.optional(v.number()), // Resolved discussion-group post id, once found
    error: v.optional(v.string()), // Human-readable failure reason
    requestedBy: v.optional(v.number()), // Telegram user ID of the requesting admin
    createdAt: v.number(), // timestamp in ms
    resolvedAt: v.optional(v.number()), // timestamp in ms when it succeeded or failed
  })
    .index("by_status", ["status"])
    .index("by_chat_created", ["chatId", "createdAt"]),

  // Channel administrators cache for authorization
  channelAdmins: defineTable({
    channelId: v.number(), // Telegram channel ID
    userId: v.number(), // Admin user ID
    status: v.string(), // "creator" or "administrator"
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    username: v.optional(v.string()),
    preferredName: v.optional(v.string()), // Custom name set by admin via "تعديل اسم المشرفة"
    // A bot that administers the channel (Telegram lists the bot itself).
    // Kept like any admin, but not offered as مسؤولة الشؤون. Set by the sync.
    isBot: v.optional(v.boolean()),
    // Set when the admin is no longer an admin in Telegram. The row is kept so
    // her name still shows on the halaqas she supervised; a removed row grants
    // no access and is not offered as a supervisor. Cleared if she returns.
    removedAt: v.optional(v.number()),
    updatedAt: v.number(), // Last sync timestamp
  })
    .index("by_channel", ["channelId"])
    .index("by_channel_user", ["channelId", "userId"])
    .index("by_user", ["userId"]),

  // Registry of channels the bot serves. Maps a Telegram channel to its linked
  // discussion group (chatId), where posts/turns/history actually live. Rows are
  // auto-discovered from traffic (see upsertChannel), so no manual setup needed.
  channels: defineTable({
    channelId: v.number(), // Telegram channel ID (admin source of truth)
    chatId: v.number(), // Linked discussion group where posts live
    title: v.optional(v.string()), // Display name for the channel picker
    forwardChatId: v.optional(v.string()), // Per-channel forward target
    autoReactionEmoji: v.optional(v.string()), // Per-channel auto-reaction emoji
    webAppUrl: v.optional(v.string()), // Per-channel web app URL override
    isActive: v.boolean(), // Whether the bot should serve this channel
    createdAt: v.number(), // timestamp in ms when first discovered
    updatedAt: v.number(), // timestamp in ms of last update
  })
    .index("by_channel", ["channelId"])
    .index("by_chat", ["chatId"])
    .index("by_active", ["isActive"]),
});
