import { ActivityType, EmbedBuilder, type Client, type Guild } from 'discord.js';
import { getEventTypeLabel, t } from '../i18n/index.js';
import { PRIMARY_COLOR, type EventRecord, type EventType, type GuildConfig, type SupportedLocale } from '../types.js';
import { formatLocalDateDisplay, isSafeImageUrl, isValidServerName } from '../utils/validators.js';
import { buildEventChannelName, listEvents } from './eventService.js';
import {
  drainDiscordQueue,
  hasPendingGuildVisual,
  scheduleGuildVisualTrigger,
  stopDiscordQueue,
  type GuildVisualItem,
  type GuildVisualOutcome,
} from './discordQueueService.js';
import { getGuildConfig, getLocalDateParts, markGuildLastRunDate, sendLogEmbed } from './guildConfigService.js';

export const SCHEDULER_INTERVAL_MS = 60_000;
const HEALTH_REPORT_INTERVAL_MS = 180_000;
const MAX_TRANSIENT_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 5 * 60_000;
const ATTACHMENT_REFRESH_CACHE_TTL_MS = 10 * 60_000;

const APPLIED_DISPLAY_ORDER: Record<EventType, number> = {
  n: 0,
  l: 1,
  b: 2,
  i: 3,
};

export const lastTriggeredByGuild = new Map<string, string>();
export const botStartedAtUnix = Math.floor(Date.now() / 1000);

const inFlightGuilds = new Set<string>();
const retryStateByGuild = new Map<string, { dateKey: string; attempts: number; nextRetryAt: number }>();
const pendingAutoDateKeyByGuild = new Map<string, string>();
const refreshedAttachmentCache = new Map<string, { url: string; expiresAt: number }>();
const inFlightAttachmentRefreshes = new Map<string, Promise<string>>();

export function clearGuildSchedulerState(guildId: string): void {
  lastTriggeredByGuild.delete(guildId);
  retryStateByGuild.delete(guildId);
  pendingAutoDateKeyByGuild.delete(guildId);
  inFlightGuilds.delete(guildId);
}

let intervalHandle: NodeJS.Timeout | null = null;
let cycleInProgress = false;
let lastHealthReportAt = 0;
let lastPresenceText = '';

function getAppliedLineLabel(locale: SupportedLocale, type: EventType): string {
  switch (type) {
    case 'n':
      return t(locale, 'logAppliedTypeName');
    case 'l':
      return t(locale, 'logAppliedTypeLogo');
    case 'b':
      return t(locale, 'logAppliedTypeBanner');
    case 'i':
      return t(locale, 'logAppliedTypeSplash');
  }
}

export function updateBotPresence(client: Client): void {
  if (!client.user) return;
  try {
    const guildCount = client.guilds.cache.size;
    let memberCount = 0;
    for (const guild of client.guilds.cache.values()) {
      memberCount += guild.memberCount ?? 0;
    }

    const presenceText = `${memberCount} members, ${guildCount} servers`;
    if (presenceText === lastPresenceText) return;
    lastPresenceText = presenceText;

    client.user.setPresence({
      activities: [
        {
          name: presenceText,
          type: ActivityType.Watching,
        },
      ],
      status: 'online',
    });
  } catch (err) {
    console.warn('[Logoto] Failed to update presence:', err);
  }
}

export async function reportAdminHealth(client: Client): Promise<void> {
  const pingChannelId = process.env.PING_CHANNEL_ID?.trim();
  if (!pingChannelId) return;

  try {
    const channel = await client.channels.fetch(pingChannelId);
    if (!channel || !channel.isTextBased() || !('send' in channel)) return;

    const ping = Math.max(0, Math.round(client.ws.ping));
    const guildCount = client.guilds.cache.size;

    await channel.send(
      `🏓 Ping : ${ping} ms | Serveurs : ${guildCount} | Démarré : <t:${botStartedAtUnix}:R>`
    );
  } catch (err) {
    console.warn('[Logoto] Could not send ping message to PING_CHANNEL_ID:', err);
  }
}

async function refreshDiscordAttachmentUrlIfNeeded(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const host = parsed.hostname.toLowerCase();
  const isDiscordCdn =
    (host === 'cdn.discordapp.com' || host === 'media.discordapp.net') &&
    parsed.pathname.startsWith('/attachments/');
  if (!isDiscordCdn) {
    return rawUrl;
  }

  // Skip API refresh if Discord attachment signature still has >15 minutes before expiry
  const exHex = parsed.searchParams.get('ex');
  if (exHex && /^[0-9a-f]+$/i.test(exHex)) {
    const exMs = parseInt(exHex, 16) * 1000;
    if (Number.isFinite(exMs) && exMs > Date.now() + 15 * 60_000) {
      return rawUrl;
    }
  }

  const cached = refreshedAttachmentCache.get(rawUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.url;
  }

  const token = process.env.TOKEN?.trim();
  if (!token) {
    return rawUrl;
  }

  const inFlight = inFlightAttachmentRefreshes.get(rawUrl);
  if (inFlight) {
    return inFlight;
  }

  const refreshPromise = (async () => {
    try {
      const res = await fetch('https://discord.com/api/v10/attachments/refresh-urls', {
        method: 'POST',
        headers: {
          Authorization: `Bot ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attachment_urls: [rawUrl] }),
      });
      if (!res.ok) return rawUrl;
      const data = (await res.json()) as {
        refreshed_urls?: Array<{ original?: string; refreshed?: string }>;
      };
      const refreshed = data.refreshed_urls?.[0]?.refreshed;
      if (typeof refreshed === 'string' && isSafeImageUrl(refreshed)) {
        refreshedAttachmentCache.set(rawUrl, {
          url: refreshed,
          expiresAt: Date.now() + ATTACHMENT_REFRESH_CACHE_TTL_MS,
        });
        if (refreshedAttachmentCache.size > 500) {
          const now = Date.now();
          for (const [k, v] of refreshedAttachmentCache.entries()) {
            if (v.expiresAt <= now) refreshedAttachmentCache.delete(k);
          }
        }
        return refreshed;
      }
      return rawUrl;
    } catch {
      return rawUrl;
    } finally {
      inFlightAttachmentRefreshes.delete(rawUrl);
    }
  })();

  inFlightAttachmentRefreshes.set(rawUrl, refreshPromise);
  return refreshPromise;
}

async function sendItemErrorEmbed(
  guild: Guild,
  config: GuildConfig,
  item: { type: EventType; channelName: string; value: string },
  errorMessage: string
): Promise<void> {
  const typeLabel = getEventTypeLabel(config.locale, item.type);
  const errorEmbed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle(t(config.locale, 'logErrorTitle', { channelName: item.channelName }))
    .setDescription(
      `${t(config.locale, 'logErrorDesc', {
        type: typeLabel,
        value: item.value || '—',
        error: errorMessage.slice(0, 500),
      })}\n\n${t(config.locale, 'logErrorBoostHint')}`
    )
    .setTimestamp();

  await sendLogEmbed(guild, errorEmbed);
}

async function finalizeScheduledGuildState(
  guild: Guild,
  config: GuildConfig,
  dateKey: string,
  appliedCount: number,
  retryableErrors: number
): Promise<void> {
  if (appliedCount > 0 || retryableErrors === 0) {
    lastTriggeredByGuild.set(guild.id, dateKey);
    retryStateByGuild.delete(guild.id);
    await markGuildLastRunDate(guild, config, dateKey);
    return;
  }

  const prev = retryStateByGuild.get(guild.id);
  const attempts = prev && prev.dateKey === dateKey ? prev.attempts + 1 : 1;
  if (attempts >= MAX_TRANSIENT_RETRIES) {
    lastTriggeredByGuild.set(guild.id, dateKey);
    retryStateByGuild.delete(guild.id);
    await markGuildLastRunDate(guild, config, dateKey);
  } else {
    retryStateByGuild.set(guild.id, {
      dateKey,
      attempts,
      nextRetryAt: Date.now() + RETRY_BASE_DELAY_MS * attempts,
    });
  }
}

async function applyGuildDailyEvents(
  guild: Guild,
  config: GuildConfig,
  matching: EventRecord[],
  options: { force: boolean; dateKey: string; initialDelayMs?: number }
): Promise<{
  appliedCount: number;
  retryableErrors: number;
  deferred: boolean;
  executeAt: number | null;
}> {
  const validItems: GuildVisualItem[] = [];

  for (const event of matching) {
    const channelName = buildEventChannelName(event.type, event.day, event.month);
    const value = event.value.trim();

    if (!value) {
      await sendItemErrorEmbed(guild, config, { type: event.type, channelName, value }, 'Empty channel topic value');
      continue;
    }

    if (event.type === 'n') {
      if (!isValidServerName(value)) {
        await sendItemErrorEmbed(
          guild,
          config,
          { type: event.type, channelName, value },
          'Server name must be between 2 and 100 characters'
        );
        continue;
      }
    } else if (!isSafeImageUrl(value)) {
      await sendItemErrorEmbed(
        guild,
        config,
        { type: event.type, channelName, value },
        'Invalid or unsafe HTTPS image URL'
      );
      continue;
    }

    validItems.push({
      type: event.type,
      channelId: event.channel.id,
      channelName,
      value,
      reason: `Logoto scheduled event (${channelName} @ ${config.timezone})`,
    });
  }

  if (validItems.length === 0) {
    if (!options.force) {
      await finalizeScheduledGuildState(guild, config, options.dateKey, 0, 0);
    }
    return { appliedCount: 0, retryableErrors: 0, deferred: false, executeAt: null };
  }

  let outcomeHandled = false;

  const handleOutcome = async (outcome: GuildVisualOutcome): Promise<void> => {
    if (outcomeHandled) return;
    outcomeHandled = true;

    for (const failure of outcome.failed) {
      await sendItemErrorEmbed(guild, config, failure.item, failure.error);
    }

    if (outcome.applied.length > 0) {
      const sortedApplied = [...outcome.applied].sort(
        (a, b) => APPLIED_DISPLAY_ORDER[a.type] - APPLIED_DISPLAY_ORDER[b.type]
      );
      const lines = sortedApplied.map(
        (ev) => `• ${getAppliedLineLabel(config.locale, ev.type)} - <#${ev.channelId}>`
      );
      const dateFooter = formatLocalDateDisplay(config.timezone, config.locale);

      const summaryEmbed = new EmbedBuilder()
        .setColor(PRIMARY_COLOR)
        .setTitle(t(config.locale, 'logAppliedTitle'))
        .setDescription(lines.join('\n'))
        .setFooter({ text: `${dateFooter} • ${config.timezone}` });

      await sendLogEmbed(guild, summaryEmbed);
    }

    const targetAutoDateKey = !options.force
      ? options.dateKey
      : pendingAutoDateKeyByGuild.get(guild.id);
    if (targetAutoDateKey) {
      pendingAutoDateKeyByGuild.delete(guild.id);
      const retryableErrors = outcome.failed.filter((f) => f.retryable).length;
      await finalizeScheduledGuildState(
        guild,
        config,
        targetAutoDateKey,
        outcome.applied.length,
        retryableErrors
      );
    }
  };

  const triggerOutcome = await scheduleGuildVisualTrigger({
    guild,
    items: validItems,
    priority: options.force ? 'high' : 'normal',
    initialDelayMs: options.initialDelayMs,
    resolveAsset: (item) => refreshDiscordAttachmentUrlIfNeeded(item.value),
    onComplete: handleOutcome,
  });

  if (triggerOutcome.deferred) {
    if (!options.force) {
      pendingAutoDateKeyByGuild.set(guild.id, options.dateKey);
    }
    if (triggerOutcome.newlyDeferred && triggerOutcome.executeAt) {
      const sortedQueued = [...validItems].sort(
        (a, b) => APPLIED_DISPLAY_ORDER[a.type] - APPLIED_DISPLAY_ORDER[b.type]
      );
      const itemsText = sortedQueued
        .map((ev) => `• ${getAppliedLineLabel(config.locale, ev.type)} - <#${ev.channelId}>`)
        .join('\n');
      const unix = Math.floor(triggerOutcome.executeAt / 1000);
      const queuedEmbed = new EmbedBuilder()
        .setColor(0xf0b232)
        .setTitle(t(config.locale, 'logQueuedTitle'))
        .setDescription(
          t(config.locale, 'logQueuedDesc', {
            when: `<t:${unix}:R>`,
            items: itemsText,
          })
        )
        .setTimestamp();

      await sendLogEmbed(guild, queuedEmbed);
    }

    return {
      appliedCount: 0,
      retryableErrors: 0,
      deferred: true,
      executeAt: triggerOutcome.executeAt,
    };
  }

  return {
    appliedCount: triggerOutcome.applied.length,
    retryableErrors: triggerOutcome.failed.filter((f) => f.retryable).length,
    deferred: false,
    executeAt: null,
  };
}

export async function processDailyEvents(
  client: Client,
  options: { force?: boolean; guildId?: string } = {}
): Promise<{
  checkedGuilds: number;
  queuedEvents: number;
  appliedEvents: number;
  deferredGuilds: number;
  nextSyncAt: number | null;
}> {
  let checkedGuilds = 0;
  let queuedEvents = 0;
  let appliedEvents = 0;
  let deferredGuilds = 0;
  let nextSyncAt: number | null = null;

  const guilds = options.guildId
    ? ([client.guilds.cache.get(options.guildId)].filter(Boolean) as Guild[])
    : Array.from(client.guilds.cache.values());

  const tasks: Promise<void>[] = [];
  let dueGuildWaveIndex = 0;

  for (const guild of guilds) {
    try {
      const config = await getGuildConfig(guild);
      if (!config.logChannel) continue;

      checkedGuilds += 1;
      const { day, month, hour, dateKey } = getLocalDateParts(config.timezone);
      const lastRunDate = lastTriggeredByGuild.get(guild.id) ?? config.lastRunDate;

      if (!options.force) {
        if (lastRunDate === dateKey) {
          lastTriggeredByGuild.set(guild.id, dateKey);
          continue;
        }

        // Skip re-queuing while an automatic trigger for this server is already waiting in the smart queue
        if (hasPendingGuildVisual(guild.id)) {
          continue;
        }

        // Trigger at midnight hour, or catch up any time after midnight if a previous day's checkpoint exists
        const isDue = lastRunDate ? dateKey > lastRunDate : hour === 0;
        if (!isDue) {
          continue;
        }

        const retry = retryStateByGuild.get(guild.id);
        if (retry && retry.dateKey === dateKey && Date.now() < retry.nextRetryAt) {
          continue;
        }
      }

      if (inFlightGuilds.has(guild.id)) {
        continue;
      }

      const events = await listEvents(guild);
      const matching = events.filter((e) => e.day === day && e.month === month);

      if (matching.length === 0) {
        if (!options.force) {
          lastTriggeredByGuild.set(guild.id, dateKey);
          retryStateByGuild.delete(guild.id);
          await markGuildLastRunDate(guild, config, dateKey);
        }
        continue;
      }

      const waveDelayMs = Math.min(300_000, dueGuildWaveIndex * 350);
      dueGuildWaveIndex += 1;
      queuedEvents += matching.length;
      inFlightGuilds.add(guild.id);

      tasks.push(
        (async () => {
          try {
            const outcome = await applyGuildDailyEvents(guild, config, matching, {
              force: Boolean(options.force),
              dateKey,
              initialDelayMs: waveDelayMs,
            });
            appliedEvents += outcome.appliedCount;
            if (outcome.deferred) {
              deferredGuilds += 1;
              if (
                outcome.executeAt !== null &&
                (nextSyncAt === null || outcome.executeAt < nextSyncAt)
              ) {
                nextSyncAt = outcome.executeAt;
              }
            }
          } finally {
            inFlightGuilds.delete(guild.id);
          }
        })()
      );
    } catch (err) {
      console.error(`[Logoto] Error evaluating daily events for guild ${guild.id}:`, err);
    }
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  return { checkedGuilds, queuedEvents, appliedEvents, deferredGuilds, nextSyncAt };
}

export async function runScheduledCycle(client: Client): Promise<void> {
  if (cycleInProgress) return;
  cycleInProgress = true;
  try {
    updateBotPresence(client);
    const now = Date.now();
    if (now - lastHealthReportAt >= HEALTH_REPORT_INTERVAL_MS) {
      lastHealthReportAt = now;
      await reportAdminHealth(client);
    }
    await processDailyEvents(client);
  } catch (err) {
    console.error('[Logoto] Scheduled cycle error:', err);
  } finally {
    cycleInProgress = false;
  }
}

export function startScheduler(client: Client): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
  }

  updateBotPresence(client);
  lastHealthReportAt = Date.now();
  void runScheduledCycle(client);

  intervalHandle = setInterval(() => {
    void runScheduledCycle(client);
  }, SCHEDULER_INTERVAL_MS);
  intervalHandle.unref?.();
}

export function stopScheduler(): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  stopDiscordQueue();
}

export async function drainScheduler(timeoutMs = 3000): Promise<void> {
  await drainDiscordQueue(timeoutMs);
}
