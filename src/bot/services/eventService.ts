import { ChannelType, type Guild, type TextChannel } from 'discord.js';
import type { EventChannelParts, EventRecord, EventType, UpsertEventInput, UpsertEventResult } from '../types.js';
import { isSafeImageUrl, isValidDayForMonth, isValidServerName } from '../utils/validators.js';
import {
  cancelQueuedTask,
  clearChannelMetaState,
  enqueueDiscordTask,
  getPendingChannelMeta,
  scheduleChannelMetaEdit,
  type QueuePriority,
} from './discordQueueService.js';
import {
  buildPrivateOverwrites,
  enableRestoreRole,
  ensureLogotoCategory,
  findLogotoCategory,
  getGuildConfig,
  normalizeTimeZone,
  parseConfigFromTopic,
  setGuildConfig,
} from './guildConfigService.js';

const EVENT_CHANNEL_REGEX = /^(l|n|b|i)-([1-9]|[12][0-9]|3[01])-([1-9]|1[0-2])$/;

const TYPE_SORT_ORDER: Record<EventType, number> = {
  l: 0,
  n: 1,
  b: 2,
  i: 3,
};

export function buildEventChannelName(type: EventType, day: number, month: number): string {
  const normalizedDay = Math.trunc(day);
  const normalizedMonth = Math.trunc(month);
  return `${type}-${normalizedDay}-${normalizedMonth}`;
}

export function parseEventChannelName(name: string): EventChannelParts | null {
  if (!name || typeof name !== 'string') return null;
  const match = EVENT_CHANNEL_REGEX.exec(name.trim().toLowerCase());
  if (!match) return null;

  const [, type, rawDay, rawMonth] = match;
  const day = Number(rawDay);
  const month = Number(rawMonth);
  if (!isValidDayForMonth(day, month)) return null;

  return {
    type: type as EventType,
    day,
    month,
  };
}

export function getEffectiveChannelName(channel: TextChannel): string {
  return (getPendingChannelMeta(channel.id)?.name ?? channel.name).trim().toLowerCase();
}

export function getEffectiveChannelTopic(channel: TextChannel): string {
  return (getPendingChannelMeta(channel.id)?.topic ?? channel.topic ?? '').trim();
}

export async function listEvents(guild: Guild): Promise<EventRecord[]> {
  const category = findLogotoCategory(guild);
  if (!category) return [];

  const events: EventRecord[] = [];

  for (const channel of guild.channels.cache.values()) {
    if (channel.type !== ChannelType.GuildText) continue;
    if (channel.parentId !== category.id) continue;

    const pending = getPendingChannelMeta(channel.id);
    const effectiveName = pending?.name ?? channel.name;
    const parsed = parseEventChannelName(effectiveName);
    if (!parsed) continue;

    events.push({
      channel,
      type: parsed.type,
      day: parsed.day,
      month: parsed.month,
      value: (pending?.topic ?? channel.topic ?? '').trim(),
      syncPending: Boolean(pending),
      syncAt: pending?.executeAt ?? null,
    });
  }

  events.sort((a, b) => {
    if (a.month !== b.month) return a.month - b.month;
    if (a.day !== b.day) return a.day - b.day;
    const typeDiff = TYPE_SORT_ORDER[a.type] - TYPE_SORT_ORDER[b.type];
    if (typeDiff !== 0) return typeDiff;
    if (a.channel.rawPosition !== b.channel.rawPosition) {
      return a.channel.rawPosition - b.channel.rawPosition;
    }
    return a.channel.id.localeCompare(b.channel.id);
  });

  return events;
}

export async function upsertEvent(
  guild: Guild,
  { type, day, month, value }: UpsertEventInput,
  options?: { priority?: QueuePriority }
): Promise<UpsertEventResult> {
  const priority = options?.priority ?? 'high';
  const category = await ensureLogotoCategory(guild);
  const channelName = buildEventChannelName(type, day, month);
  const cleanValue = value.trim();

  const findMatching = () =>
    Array.from(
      guild.channels.cache.filter(
        (ch): ch is TextChannel =>
          ch.type === ChannelType.GuildText &&
          ch.parentId === category.id &&
          getEffectiveChannelName(ch) === channelName
      ).values()
    ).sort((a, b) => {
      if (a.rawPosition !== b.rawPosition) return a.rawPosition - b.rawPosition;
      return a.id.localeCompare(b.id);
    });

  const matching = findMatching();

  if (matching.length > 0) {
    const [primary, ...duplicates] = matching;
    const currentEffectiveValue = getEffectiveChannelTopic(primary);

    let deferred = false;
    let unchanged = false;
    let syncAt: number | null = null;

    if (currentEffectiveValue === cleanValue && duplicates.length === 0) {
      const pending = getPendingChannelMeta(primary.id);
      return {
        channel: primary,
        created: false,
        deferred: Boolean(pending),
        unchanged: true,
        syncAt: pending?.executeAt ?? null,
      };
    }

    if (currentEffectiveValue !== cleanValue) {
      const metaResult = await scheduleChannelMetaEdit({
        guild,
        channel: primary,
        topic: cleanValue,
        reason: 'Logoto event value update',
        priority,
      });
      deferred = metaResult.deferred;
      unchanged = metaResult.unchanged;
      syncAt = metaResult.executeAt;
    } else {
      unchanged = true;
    }

    for (const dup of duplicates) {
      clearChannelMetaState(dup.id);
      await enqueueDiscordTask({
        guildId: guild.id,
        priority: 'low',
        coalesceKey: `event-delete:${dup.id}`,
        run: async () => {
          await dup.delete('Logoto combine duplicate event channel').catch(() => {});
        },
      });
    }

    return { channel: primary, created: false, deferred, unchanged, syncAt };
  }

  return enqueueDiscordTask<UpsertEventResult>({
    guildId: guild.id,
    priority,
    coalesceKey: `event-upsert:${guild.id}:${channelName}`,
    debounceMs: priority === 'high' ? 150 : 0,
    run: async () => {
      // Re-check cache right before creating in case a concurrent operation just created it
      const existingNow = findMatching();
      if (existingNow.length > 0) {
        const primary = existingNow[0];
        if (getEffectiveChannelTopic(primary) === cleanValue) {
          return { channel: primary, created: false, deferred: false, unchanged: true, syncAt: null };
        }
        const metaResult = await scheduleChannelMetaEdit({
          guild,
          channel: primary,
          topic: cleanValue,
          reason: 'Logoto event value update',
          priority,
        });
        return {
          channel: primary,
          created: false,
          deferred: metaResult.deferred,
          unchanged: metaResult.unchanged,
          syncAt: metaResult.executeAt,
        };
      }

      const createdChannel = await guild.channels.create({
        name: channelName,
        type: ChannelType.GuildText,
        parent: category.id,
        topic: cleanValue,
        permissionOverwrites: buildPrivateOverwrites(guild),
        reason: `Logoto scheduled event ${channelName}`,
      });

      return {
        channel: createdChannel,
        created: true,
        deferred: false,
        unchanged: false,
        syncAt: null,
      };
    },
  });
}

export async function updateEventChannel(
  guild: Guild,
  channelId: string,
  updates: { type?: EventType; day?: number; month?: number; value?: string },
  options?: { priority?: QueuePriority }
): Promise<{
  record: EventRecord;
  conflict?: boolean;
  deferred?: boolean;
  unchanged?: boolean;
  syncAt?: number | null;
} | null> {
  const category = findLogotoCategory(guild);
  if (!category) return null;

  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.type !== ChannelType.GuildText || channel.parentId !== category.id) {
    return null;
  }

  const parsed = parseEventChannelName(getEffectiveChannelName(channel));
  if (!parsed) return null;

  const nextType = updates.type ?? parsed.type;
  const nextDay = updates.day ?? parsed.day;
  const nextMonth = updates.month ?? parsed.month;
  const nextName = buildEventChannelName(nextType, nextDay, nextMonth);
  const effectiveCurrentName = getEffectiveChannelName(channel);

  if (nextName !== effectiveCurrentName) {
    const duplicate = guild.channels.cache.find(
      (ch) =>
        ch.id !== channel.id &&
        ch.type === ChannelType.GuildText &&
        ch.parentId === category.id &&
        getEffectiveChannelName(ch) === nextName
    );
    if (duplicate) {
      return {
        record: {
          channel,
          type: parsed.type,
          day: parsed.day,
          month: parsed.month,
          value: getEffectiveChannelTopic(channel),
        },
        conflict: true,
      };
    }
  }

  const nextValue =
    updates.value !== undefined ? updates.value.trim() : getEffectiveChannelTopic(channel);

  const metaResult = await scheduleChannelMetaEdit({
    guild,
    channel,
    name: nextName !== channel.name.toLowerCase() ? nextName : undefined,
    topic: updates.value !== undefined ? nextValue : undefined,
    reason:
      nextName !== effectiveCurrentName
        ? 'Logoto event schedule & value update'
        : 'Logoto event value update',
    priority: options?.priority ?? 'high',
  });

  return {
    record: {
      channel,
      type: nextType,
      day: nextDay,
      month: nextMonth,
      value: nextValue,
      syncPending: metaResult.deferred,
      syncAt: metaResult.executeAt,
    },
    deferred: metaResult.deferred,
    unchanged: metaResult.unchanged,
    syncAt: metaResult.executeAt,
  };
}

export async function deleteEvent(guild: Guild, channelId: string): Promise<boolean> {
  try {
    const category = findLogotoCategory(guild);
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== ChannelType.GuildText) return false;
    if (category && channel.parentId !== category.id) return false;

    const effectiveName = getEffectiveChannelName(channel);
    if (!parseEventChannelName(effectiveName) && !parseEventChannelName(channel.name)) {
      return false;
    }

    clearChannelMetaState(channelId);
    cancelQueuedTask(`event-upsert:${guild.id}:${effectiveName}`);

    await enqueueDiscordTask({
      guildId: guild.id,
      priority: 'high',
      coalesceKey: `event-delete:${channelId}`,
      run: async () => {
        if (!guild.channels.cache.has(channelId)) return;
        await channel.delete('Logoto event deleted');
      },
    });
    return true;
  } catch (err) {
    console.error(`[Logoto] Failed to delete event channel ${channelId} in guild ${guild.id}:`, err);
    return false;
  }
}

export interface ImportSummary {
  created: number;
  updated: number;
  unchanged: number;
  deferred: number;
  configUpdated: number;
  skipped: number;
  nextSyncAt: number | null;
}

/**
 * Deduplicates imported entries, skips unchanged channels to minimize Discord API calls,
 * and paces all remaining creates/updates through the smart Discord queue.
 */
export async function importGuildEntries(
  guild: Guild,
  entries: Array<{ name: string; topic: string }>
): Promise<ImportSummary> {
  let latestLogConfigTopic: string | null = null;
  const dedupedEvents = new Map<string, { type: EventType; day: number; month: number; value: string }>();
  let skipped = 0;

  for (const entry of entries) {
    const nameLower = entry.name.trim().toLowerCase();
    const cleanTopic = entry.topic.trim();

    if (nameLower === 'log-logoto') {
      latestLogConfigTopic = cleanTopic;
      continue;
    }

    const parsedEv = parseEventChannelName(nameLower);
    if (!parsedEv) {
      skipped += 1;
      continue;
    }

    if (parsedEv.type === 'n') {
      if (!isValidServerName(cleanTopic)) {
        skipped += 1;
        continue;
      }
    } else if (!isSafeImageUrl(cleanTopic)) {
      skipped += 1;
      continue;
    }

    const canonicalName = buildEventChannelName(parsedEv.type, parsedEv.day, parsedEv.month);
    dedupedEvents.set(canonicalName, {
      type: parsedEv.type,
      day: parsedEv.day,
      month: parsedEv.month,
      value: cleanTopic,
    });
  }

  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let deferred = 0;
  let configUpdated = 0;
  let nextSyncAt: number | null = null;

  const trackSyncAt = (ts?: number | null) => {
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      nextSyncAt = nextSyncAt === null ? ts : Math.min(nextSyncAt, ts);
    }
  };

  if (latestLogConfigTopic !== null) {
    const currentCfg = await getGuildConfig(guild);
    const parsedCfg = parseConfigFromTopic(latestLogConfigTopic);
    const normalizedCurrentTz = normalizeTimeZone(currentCfg.timezone) ?? currentCfg.timezone;
    const normalizedNextTz = normalizeTimeZone(parsedCfg.timezone) ?? parsedCfg.timezone;

    const configChanged =
      !currentCfg.logChannel ||
      normalizedCurrentTz !== normalizedNextTz ||
      currentCfg.locale !== parsedCfg.locale ||
      currentCfg.restoreRoleEnabled !== parsedCfg.restoreRole;

    if (configChanged) {
      const updatedCfg = await setGuildConfig(
        guild,
        {
          timezone: parsedCfg.timezone,
          locale: parsedCfg.locale,
          restoreRole: parsedCfg.restoreRole,
        },
        { priority: 'low' }
      );
      if (parsedCfg.restoreRole && !updatedCfg.restoreRoleEnabled) {
        await enableRestoreRole(guild, { skipFetch: true }).catch(() => {});
      }
      if (updatedCfg.syncPending) {
        deferred += 1;
        trackSyncAt(updatedCfg.syncAt);
      }
      configUpdated += 1;
    }
  }

  for (const ev of dedupedEvents.values()) {
    const result = await upsertEvent(guild, ev, { priority: 'low' });
    if (result.created) {
      created += 1;
    } else if (result.unchanged) {
      unchanged += 1;
    } else {
      updated += 1;
    }
    if (result.deferred) {
      deferred += 1;
      trackSyncAt(result.syncAt);
    }
  }

  return {
    created,
    updated,
    unchanged,
    deferred,
    configUpdated,
    skipped,
    nextSyncAt,
  };
}
