import type { Api } from "grammy";
import type { ConvexHttpClient } from "@halakabot/db";
import { api } from "@halakabot/db";

export interface ChannelAdmin {
  userId: number;
  status: "creator" | "administrator";
  firstName?: string;
  lastName?: string;
  username?: string;
}

export class AdminSyncService {
  constructor(
    private convex: ConvexHttpClient,
    private telegramApi: Api,
  ) {}

  /**
   * Fetch channel administrators from Telegram API
   */
  async fetchChannelAdmins(channelId: number): Promise<ChannelAdmin[]> {
    try {
      console.log(`🔄 Fetching admins for channel ${channelId}...`);

      const chatAdmins = await this.telegramApi.getChatAdministrators(channelId);

      const admins: ChannelAdmin[] = chatAdmins
        .filter(
          (member) =>
            member.status === "creator" || member.status === "administrator"
        )
        // Bots (this one included) administer the channel too, but aren't
        // people: never offered as a supervisor or a responsible admin, and
        // can't sign in to the web app. A bot synced before this is marked
        // removed at the next sync.
        .filter((member) => !member.user.is_bot)
        .map((member) => ({
          userId: member.user.id,
          status: member.status as "creator" | "administrator",
          firstName: member.user.first_name,
          lastName: member.user.last_name,
          username: member.user.username,
        }));

      console.log(`✅ Fetched ${admins.length} admins for channel ${channelId}`);
      return admins;
    } catch (error) {
      console.error(`❌ Error fetching admins for channel ${channelId}:`, error);
      throw error;
    }
  }

  /**
   * Sync channel administrators to database
   */
  async syncToDatabase(
    channelId: number,
    admins: ChannelAdmin[],
  ): Promise<void> {
    try {
      console.log(`💾 Syncing ${admins.length} admins to database...`);

      await this.convex.mutation(api.mutations.syncChannelAdmins, {
        channelId,
        admins,
      });

      console.log(`✅ Successfully synced admins to database`);
    } catch (error) {
      console.error(`❌ Error syncing admins to database:`, error);
      throw error;
    }
  }

  /**
   * Fetch and sync admins in one operation
   */
  async fetchAndSync(channelId: number): Promise<void> {
    try {
      const admins = await this.fetchChannelAdmins(channelId);
      await this.syncToDatabase(channelId, admins);
    } catch (error) {
      console.error(`❌ Error in fetchAndSync for channel ${channelId}:`, error);
      // Don't throw - we want to continue even if sync fails
      // The next interval will retry
    }
  }

  /**
   * Sync admins for every active channel in the registry. Re-reads the registry
   * on each run so newly auto-discovered channels join the loop automatically.
   * Falls back to the provided seed channel(s) if the registry is still empty.
   */
  async fetchAndSyncAll(fallbackChannelIds: number[] = []): Promise<void> {
    let channelIds: number[] = [];
    try {
      const channels = await this.convex.query(api.queries.getActiveChannels, {});
      channelIds = channels.map((c) => c.channelId);
    } catch (error) {
      console.error("❌ Error reading channel registry for admin sync:", error);
    }

    // Ensure fallback (seed) channels are always synced, even before discovery.
    for (const id of fallbackChannelIds) {
      if (!channelIds.includes(id)) channelIds.push(id);
    }

    if (channelIds.length === 0) {
      console.log("ℹ️  No channels to sync admins for yet");
      return;
    }

    for (const channelId of channelIds) {
      await this.fetchAndSync(channelId);
    }
  }
}
