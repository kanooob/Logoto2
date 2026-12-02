import { AsyncLocalStorage } from 'node:async_hooks';
import type { Guild, GuildEditOptions, TextChannel } from 'discord.js';
import type { EventType } from '../types.js';

export type QueuePriority = 'high' | 'normal' | 'low';

const PRIORITY_WEIGHT: Record<QueuePriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

const MAX_GLOBAL_CONCURRENT = 3;
const GLOBAL_MIN_SPACING_MS = 350;
const GUILD_MIN_SPACING_MS = 1_100;
const MAX_TRANSIENT_TASK_RETRIES = 2;

const CHANNEL_META_WINDOW_MS = 10 * 60_000 + 5_000; // Discord limit: 2 channel name/topic edits per 10 min
const MAX_CHANNEL_META_EDITS_PER_WINDOW = 2;
const CHANNEL_META_SYNC_TIMEOUT_MS = 3_000;

const GUILD_VISUAL_WINDOW_MS = 10 * 60_000 + 5_000; // Discord strict guild edit limit (name/icon/banner/splash)
const MAX_GUILD_VISUAL_EDITS_PER_WINDOW = 2;
const GUILD_VISUAL_WAIT_TIMEOUT_MS = 12_000;

export interface EnqueueDiscordTaskOptions<T> {
  guildId?: string;
  priority?: QueuePriority;
  coalesceKey?: string;
  debounceMs?: number;
  maxRetries?: number;
  run: () => Promise<T>;
}

export interface ChannelMetaEditOptions {
  guild: Guild;
  channel: TextChannel;
  name?: string;
  topic?: string;
  reason: string;
  priority?: QueuePriority;
  onSynced?: (applied: { name: string; topic: string }) => void;
}

export interface ChannelMetaEditResult {
  synced: boolean;
  deferred: boolean;
  unchanged: boolean;
  executeAt: number | null;
}

export interface PendingChannelMetaSnapshot {
  channelId: string;
  guildId: string;
  name?: string;
  topic?: string;
  executeAt: number;
}

export interface GuildQueueStatus {
  pendingCount: number;
  deferredCount: number;
  nextSyncAt: number | null;
}

export interface GuildVisualItem {
  type: EventType;
  channelId: string;
  channelName: string;
  value: string;
  reason: string;
}

export interface GuildVisualFailure {
  item: GuildVisualItem;
  error: string;
  retryable: boolean;
}

export interface GuildVisualOutcome {
  applied: GuildVisualItem[];
  failed: GuildVisualFailure[];
  deferred: boolean;
  newlyDeferred?: boolean;
  unchanged: boolean;
  executeAt: number | null;
}

export interface GuildVisualTriggerOptions {
  guild: Guild;
  items: GuildVisualItem[];
  priority?: QueuePriority;
  initialDelayMs?: number;
  waitForCompletionMs?: number;
  resolveAsset?: (item: GuildVisualItem) => Promise<string>;
  onComplete?: (outcome: GuildVisualOutcome) => Promise<void> | void;
}

export interface PendingGuildVisualSnapshot {
  guildId: string;
  types: EventType[];
  executeAt: number;
}

interface QueuedTask<T = unknown> {
  id: number;
  guildId: string;
  priority: QueuePriority;
  coalesceKey?: string;
  readyAt: number;
  maxRetries: number;
  attempts: number;
  createdAt: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  promise: Promise<T>;
}

interface PendingChannelMetaEntry {
  guild: Guild;
  channel: TextChannel;
  name?: string;
  topic?: string;
  reason: string;
  priority: QueuePriority;
  executeAt: number;
  timer?: NodeJS.Timeout;
  onSynced?: (applied: { name: string; topic: string }) => void;
}

interface PendingGuildVisualEntry {
  guild: Guild;
  items: Map<EventType, GuildVisualItem>;
  priority: QueuePriority;
  executeAt: number;
  timer?: NodeJS.Timeout;
  resolveAsset?: (item: GuildVisualItem) => Promise<string>;
  onComplete?: (outcome: GuildVisualOutcome) => Promise<void> | void;
}

const activeGuildLaneStorage = new AsyncLocalStorage<string>();

let nextTaskId = 1;
let queueStopped = false;
let pumpTimer: NodeJS.Timeout | null = null;
let globalInFlight = 0;
let lastGlobalLaunchAt = 0;
let globalBackoffUntil = 0;

const queuedTasks: QueuedTask[] = [];
const activeGuildIds = new Set<string>();
const lastGuildFinishAt = new Map<string, number>();
const guildBackoffUntil = new Map<string, number>();

const channelMetaHistory = new Map<string, number[]>();
const inFlightChannelMeta = new Set<string>();
const pendingChannelMeta = new Map<string, PendingChannelMetaEntry>();

const guildVisualHistory = new Map<string, number[]>();
const inFlightGuildVisuals = new Set<string>();
const pendingGuildVisuals = new Map<string, PendingGuildVisualEntry>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as Record<string, unknown>;
  const status = typeof obj.status === 'number' ? obj.status : null;
  const isRateLimitName = obj.name === 'RateLimitError';

  if (typeof obj.timeToReset === 'number' && Number.isFinite(obj.timeToReset) && obj.timeToReset > 0) {
    return Math.min(120_000, Math.max(1_000, Math.ceil(obj.timeToReset) + 500));
  }

  if (typeof obj.retryAfter === 'number' && Number.isFinite(obj.retryAfter) && obj.retryAfter > 0) {
    const ms = obj.retryAfter > 180 ? obj.retryAfter : obj.retryAfter * 1000;
    return Math.min(120_000, Math.max(1_000, Math.ceil(ms) + 500));
  }

  if (obj.rawError && typeof obj.rawError === 'object') {
    const raw = obj.rawError as Record<string, unknown>;
    if (typeof raw.retry_after === 'number' && Number.isFinite(raw.retry_after) && raw.retry_after > 0) {
      return Math.min(120_000, Math.max(1_000, Math.ceil(raw.retry_after * 1000) + 500));
    }
  }

  if (status === 429 || isRateLimitName) {
    return 5_000;
  }

  return null;
}

function isGlobalRateLimit(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as Record<string, unknown>;
  if (obj.global === true) return true;
  if (obj.rawError && typeof obj.rawError === 'object') {
    return (obj.rawError as Record<string, unknown>).global === true;
  }
  return false;
}

function isNonRetryableDiscordError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as Record<string, unknown>;
  const rawCode = obj.code;
  const code = typeof rawCode === 'number' ? rawCode : Number(rawCode);

  if (
    code === 10003 || // Unknown Channel
    code === 10004 || // Unknown Guild
    code === 10011 || // Unknown Role
    code === 50001 || // Missing Access
    code === 50013 || // Missing Permissions
    code === 50035 || // Invalid Form Body
    code === 30005 || // Maximum number of guild roles reached
    code === 30013 // Maximum number of guild channels reached
  ) {
    return true;
  }

  const status = typeof obj.status === 'number' ? obj.status : null;
  if (status !== null && status >= 400 && status < 500 && status !== 429) {
    return true;
  }

  return false;
}

function isRetryableTransientError(err: unknown): boolean {
  if (isNonRetryableDiscordError(err)) return false;
  if (extractRetryAfterMs(err) !== null) return true;
  if (!err || typeof err !== 'object') return false;
  const obj = err as Record<string, unknown>;
  const status = typeof obj.status === 'number' ? obj.status : null;
  if (status !== null && status >= 500) return true;
  const code = typeof obj.code === 'string' ? obj.code : '';
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    obj.name === 'AbortError'
  );
}

function getGuildReadyAt(guildId: string): number {
  const lastFinish = lastGuildFinishAt.get(guildId) ?? 0;
  const spacingReady = lastFinish > 0 ? lastFinish + GUILD_MIN_SPACING_MS : 0;
  const backoffReady = guildBackoffUntil.get(guildId) ?? 0;
  return Math.max(spacingReady, backoffReady);
}

function schedulePump(delayMs = 0): void {
  if (queueStopped) return;
  if (pumpTimer) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
  if (queuedTasks.length === 0) return;

  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    pumpQueue();
  }, Math.max(0, delayMs));
  pumpTimer.unref?.();
}

function pumpQueue(): void {
  if (queueStopped) return;

  while (globalInFlight < MAX_GLOBAL_CONCURRENT && queuedTasks.length > 0) {
    const now = Date.now();
    const globalSpacingReady = lastGlobalLaunchAt > 0 ? lastGlobalLaunchAt + GLOBAL_MIN_SPACING_MS : 0;
    const globalReadyAt = Math.max(globalSpacingReady, globalBackoffUntil);

    if (now < globalReadyAt) {
      schedulePump(globalReadyAt - now);
      return;
    }

    // Pick highest-priority task whose guild lane is idle and ready
    let bestIdx = -1;
    let earliestBlockedAt = Infinity;

    for (let i = 0; i < queuedTasks.length; i++) {
      const task = queuedTasks[i];
      if (task.guildId !== '__global__' && activeGuildIds.has(task.guildId)) {
        continue;
      }

      const guildReady = task.guildId === '__global__' ? 0 : getGuildReadyAt(task.guildId);
      const effectiveReadyAt = Math.max(task.readyAt, guildReady);

      if (effectiveReadyAt <= now) {
        if (bestIdx === -1) {
          bestIdx = i;
        } else {
          const currentBest = queuedTasks[bestIdx];
          const prioDiff = PRIORITY_WEIGHT[task.priority] - PRIORITY_WEIGHT[currentBest.priority];
          if (prioDiff < 0 || (prioDiff === 0 && task.createdAt < currentBest.createdAt)) {
            bestIdx = i;
          }
        }
      } else if (effectiveReadyAt < earliestBlockedAt) {
        earliestBlockedAt = effectiveReadyAt;
      }
    }

    if (bestIdx === -1) {
      if (Number.isFinite(earliestBlockedAt)) {
        schedulePump(Math.max(25, earliestBlockedAt - now));
      }
      return;
    }

    const [task] = queuedTasks.splice(bestIdx, 1);
    launchTask(task);
  }
}

function launchTask(task: QueuedTask): void {
  globalInFlight += 1;
  lastGlobalLaunchAt = Date.now();
  if (task.guildId !== '__global__') {
    activeGuildIds.add(task.guildId);
  }

  void activeGuildLaneStorage.run(task.guildId, async () => {
    try {
      const result = await task.run();
      task.resolve(result);
    } catch (err) {
      const retryAfterMs = extractRetryAfterMs(err);
      const canRetry = task.attempts < task.maxRetries && isRetryableTransientError(err);

      if (retryAfterMs !== null) {
        if (isGlobalRateLimit(err)) {
          globalBackoffUntil = Math.max(globalBackoffUntil, Date.now() + retryAfterMs);
        } else if (task.guildId !== '__global__') {
          guildBackoffUntil.set(
            task.guildId,
            Math.max(guildBackoffUntil.get(task.guildId) ?? 0, Date.now() + retryAfterMs)
          );
        }
      }

      if (canRetry) {
        task.attempts += 1;
        const waitMs = retryAfterMs ?? 1_500 * task.attempts;
        task.readyAt = Date.now() + waitMs;
        queuedTasks.push(task);
      } else {
        task.reject(err);
      }
    } finally {
      globalInFlight = Math.max(0, globalInFlight - 1);
      if (task.guildId !== '__global__') {
        activeGuildIds.delete(task.guildId);
        lastGuildFinishAt.set(task.guildId, Date.now());
      }
      pumpQueue();
    }
  });
}

/**
 * Enqueues a Discord API mutation with per-guild spacing, global concurrency caps,
 * priority lanes, adaptive 429 backoff, and optional key-based coalescing.
 */
export function enqueueDiscordTask<T>(options: EnqueueDiscordTaskOptions<T>): Promise<T> {
  const guildId = options.guildId?.trim() || '__global__';
  const priority = options.priority ?? 'normal';
  const maxRetries = options.maxRetries ?? MAX_TRANSIENT_TASK_RETRIES;

  // Prevent re-entrant deadlock if called from inside an active task on the exact same guild lane
  if (activeGuildLaneStorage.getStore() === guildId) {
    return options.run();
  }

  if (options.coalesceKey) {
    const existing = queuedTasks.find((t) => t.coalesceKey === options.coalesceKey);
    if (existing) {
      existing.run = options.run as () => Promise<unknown>;
      if (PRIORITY_WEIGHT[priority] < PRIORITY_WEIGHT[existing.priority]) {
        existing.priority = priority;
      }
      if (options.debounceMs && options.debounceMs > 0) {
        existing.readyAt = Math.max(existing.readyAt, Date.now() + options.debounceMs);
        schedulePump(Math.max(0, existing.readyAt - Date.now()));
      }
      return existing.promise as Promise<T>;
    }
  }

  let resolveFn!: (value: T) => void;
  let rejectFn!: (err: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const now = Date.now();
  const readyAt = options.debounceMs && options.debounceMs > 0 ? now + options.debounceMs : now;

  const task: QueuedTask<T> = {
    id: nextTaskId++,
    guildId,
    priority,
    coalesceKey: options.coalesceKey,
    readyAt,
    maxRetries,
    attempts: 0,
    createdAt: now,
    run: options.run,
    resolve: resolveFn,
    reject: rejectFn,
    promise,
  };

  queuedTasks.push(task as QueuedTask);
  pumpQueue();

  return promise;
}

export function cancelQueuedTask(coalesceKey: string): boolean {
  let removed = false;
  for (let i = queuedTasks.length - 1; i >= 0; i--) {
    if (queuedTasks[i].coalesceKey === coalesceKey) {
      const [cancelled] = queuedTasks.splice(i, 1);
      cancelled.promise.catch(() => {});
      cancelled.reject(new Error('QUEUE_TASK_CANCELLED'));
      removed = true;
    }
  }
  return removed;
}

function pruneChannelMetaHistory(channelId: string, now: number): number[] {
  const cutoff = now - CHANNEL_META_WINDOW_MS;
  const kept = (channelMetaHistory.get(channelId) ?? []).filter((ts) => ts > cutoff);
  if (kept.length > 0) {
    channelMetaHistory.set(channelId, kept);
  } else {
    channelMetaHistory.delete(channelId);
  }
  return kept;
}

function schedulePendingChannelMetaFlush(channelId: string, delayMs: number): void {
  if (queueStopped) return;
  const entry = pendingChannelMeta.get(channelId);
  if (!entry) return;

  if (entry.timer) {
    clearTimeout(entry.timer);
  }

  const boundedDelay = Math.max(250, delayMs);
  entry.executeAt = Date.now() + boundedDelay;

  entry.timer = setTimeout(() => {
    const latest = pendingChannelMeta.get(channelId);
    if (!latest || queueStopped) return;
    latest.timer = undefined;

    // Skip if channel was deleted while waiting in the queue
    if (!latest.guild.channels.cache.has(channelId)) {
      pendingChannelMeta.delete(channelId);
      return;
    }

    void scheduleChannelMetaEdit({
      guild: latest.guild,
      channel: latest.channel,
      name: latest.name,
      topic: latest.topic,
      reason: latest.reason,
      priority: latest.priority,
      onSynced: latest.onSynced,
    }).catch((err) => {
      console.warn(
        `[Logoto] Deferred channel metadata sync failed on ${latest.guild.id}/${channelId}:`,
        err
      );
    });
  }, boundedDelay);
  entry.timer.unref?.();
}

/**
 * Smart scheduler for channel `name` and `topic` edits (Discord enforces max 2 edits per 10 minutes
 * per channel). Coalesces rapid changes, combines simultaneous name+topic updates into a single
 * PATCH request, and defers overflow edits automatically without spamming Discord.
 */
export async function scheduleChannelMetaEdit(
  options: ChannelMetaEditOptions
): Promise<ChannelMetaEditResult> {
  const { guild, channel, reason } = options;
  const priority = options.priority ?? 'high';
  const existingPending = pendingChannelMeta.get(channel.id);

  const targetName = options.name !== undefined ? options.name : (existingPending?.name ?? channel.name);
  const currentTopic = channel.topic ?? '';
  const targetTopic =
    options.topic !== undefined ? options.topic : (existingPending?.topic ?? currentTopic);
  const mergedOnSynced = options.onSynced ?? existingPending?.onSynced;

  if (
    targetName === channel.name &&
    targetTopic === currentTopic &&
    !inFlightChannelMeta.has(channel.id)
  ) {
    if (existingPending?.timer) {
      clearTimeout(existingPending.timer);
    }
    pendingChannelMeta.delete(channel.id);
    mergedOnSynced?.({ name: channel.name, topic: currentTopic });
    return { synced: true, deferred: false, unchanged: true, executeAt: null };
  }

  const now = Date.now();
  const recent = pruneChannelMetaHistory(channel.id, now);

  if (inFlightChannelMeta.has(channel.id) || recent.length >= MAX_CHANNEL_META_EDITS_PER_WINDOW) {
    const oldest = recent[0] ?? now;
    const waitMs =
      recent.length >= MAX_CHANNEL_META_EDITS_PER_WINDOW
        ? Math.max(5_000, oldest + CHANNEL_META_WINDOW_MS - now)
        : 1_500;
    const executeAt = existingPending?.timer
      ? existingPending.executeAt
      : now + waitMs;

    pendingChannelMeta.set(channel.id, {
      guild,
      channel,
      name: targetName,
      topic: targetTopic,
      reason,
      priority,
      executeAt,
      timer: existingPending?.timer,
      onSynced: mergedOnSynced,
    });

    if (!inFlightChannelMeta.has(channel.id) && !existingPending?.timer) {
      schedulePendingChannelMetaFlush(channel.id, waitMs);
    }

    return {
      synced: false,
      deferred: true,
      unchanged: false,
      executeAt: pendingChannelMeta.get(channel.id)?.executeAt ?? executeAt,
    };
  }

  if (existingPending?.timer) {
    clearTimeout(existingPending.timer);
  }
  pendingChannelMeta.delete(channel.id);

  recent.push(now);
  channelMetaHistory.set(channel.id, recent);
  inFlightChannelMeta.add(channel.id);

  let timedOut = false;
  let execCompleted = false;

  const execPromise = enqueueDiscordTask({
    guildId: guild.id,
    priority,
    coalesceKey: `channel-meta-exec:${channel.id}`,
    debounceMs: priority === 'high' ? 150 : 0,
    run: async () => {
      const latestPending = pendingChannelMeta.get(channel.id);
      if (latestPending) {
        if (latestPending.timer) {
          clearTimeout(latestPending.timer);
        }
        pendingChannelMeta.delete(channel.id);
      }

      const finalName = latestPending?.name ?? targetName;
      const finalTopic = latestPending?.topic ?? targetTopic;
      const finalOnSynced = latestPending?.onSynced ?? mergedOnSynced;

      const patch: { name?: string; topic?: string; reason: string } = { reason };
      if (finalName !== channel.name) patch.name = finalName;
      if (finalTopic !== (channel.topic ?? '')) patch.topic = finalTopic;

      if (patch.name !== undefined || patch.topic !== undefined) {
        await channel.edit(patch);
      }

      return { name: finalName, topic: finalTopic, onSynced: finalOnSynced };
    },
  });

  const completion = execPromise
    .then((applied) => {
      execCompleted = true;
      const maybePlaceholder = pendingChannelMeta.get(channel.id);
      if (
        maybePlaceholder &&
        !maybePlaceholder.timer &&
        maybePlaceholder.name === applied.name &&
        maybePlaceholder.topic === applied.topic
      ) {
        pendingChannelMeta.delete(channel.id);
      }
      applied.onSynced?.({ name: applied.name, topic: applied.topic });
    })
    .catch((err) => {
      execCompleted = true;
      const retryMs = extractRetryAfterMs(err);
      if (retryMs !== null && !queueStopped && guild.channels.cache.has(channel.id)) {
        // Discord pushed back with 429 on this channel: defer cleanly instead of dropping
        const currentPending = pendingChannelMeta.get(channel.id);
        if (!currentPending) {
          pendingChannelMeta.set(channel.id, {
            guild,
            channel,
            name: targetName,
            topic: targetTopic,
            reason,
            priority,
            executeAt: Date.now() + retryMs,
            onSynced: mergedOnSynced,
          });
          schedulePendingChannelMetaFlush(channel.id, retryMs);
        }
        if (timedOut) return;
      }

      if (timedOut) {
        console.warn(
          `[Logoto] Background channel meta update failed on ${guild.id}/${channel.id}:`,
          err
        );
        return;
      }
      throw err;
    })
    .finally(() => {
      inFlightChannelMeta.delete(channel.id);
      const queued = pendingChannelMeta.get(channel.id);
      if (queued) {
        const latestNow = Date.now();
        const latestRecent = pruneChannelMetaHistory(channel.id, latestNow);
        if (latestRecent.length >= MAX_CHANNEL_META_EDITS_PER_WINDOW) {
          const oldest = latestRecent[0] ?? latestNow;
          schedulePendingChannelMetaFlush(
            channel.id,
            Math.max(5_000, oldest + CHANNEL_META_WINDOW_MS - latestNow)
          );
        } else {
          schedulePendingChannelMetaFlush(channel.id, 350);
        }
      }
    });

  const raceResult = await Promise.race([
    completion.then(() => 'done' as const),
    sleep(CHANNEL_META_SYNC_TIMEOUT_MS).then(() => 'timeout' as const),
  ]);

  if (raceResult === 'timeout') {
    timedOut = true;
    const executeAt = Date.now() + 30_000;
    if (!execCompleted && !pendingChannelMeta.has(channel.id)) {
      pendingChannelMeta.set(channel.id, {
        guild,
        channel,
        name: targetName,
        topic: targetTopic,
        reason,
        priority,
        executeAt,
        onSynced: mergedOnSynced,
      });
    }
    return {
      synced: false,
      deferred: true,
      unchanged: false,
      executeAt: pendingChannelMeta.get(channel.id)?.executeAt ?? executeAt,
    };
  }

  return { synced: true, deferred: false, unchanged: false, executeAt: null };
}

export function getPendingChannelMeta(channelId: string): PendingChannelMetaSnapshot | null {
  const entry = pendingChannelMeta.get(channelId);
  if (!entry) return null;
  return {
    channelId,
    guildId: entry.guild.id,
    name: entry.name,
    topic: entry.topic,
    executeAt: entry.executeAt,
  };
}

export function clearChannelMetaState(channelId: string): void {
  cancelQueuedTask(`channel-meta-exec:${channelId}`);
  const entry = pendingChannelMeta.get(channelId);
  if (entry?.timer) {
    clearTimeout(entry.timer);
  }
  pendingChannelMeta.delete(channelId);
  channelMetaHistory.delete(channelId);
}

export function getGuildQueueStatus(guildId: string): GuildQueueStatus {
  let pendingCount = 0;
  let deferredCount = 0;
  let nextSyncAt: number | null = null;

  for (const task of queuedTasks) {
    if (task.guildId === guildId) {
      pendingCount += 1;
      if (nextSyncAt === null || task.readyAt < nextSyncAt) {
        nextSyncAt = task.readyAt;
      }
    }
  }

  for (const entry of pendingChannelMeta.values()) {
    if (entry.guild.id === guildId) {
      deferredCount += 1;
      pendingCount += 1;
      if (nextSyncAt === null || entry.executeAt < nextSyncAt) {
        nextSyncAt = entry.executeAt;
      }
    }
  }

  for (const entry of pendingGuildVisuals.values()) {
    if (entry.guild.id === guildId) {
      deferredCount += 1;
      pendingCount += 1;
      if (nextSyncAt === null || entry.executeAt < nextSyncAt) {
        nextSyncAt = entry.executeAt;
      }
    }
  }

  return { pendingCount, deferredCount, nextSyncAt };
}

function pruneGuildVisualHistory(guildId: string, now: number): number[] {
  const cutoff = now - GUILD_VISUAL_WINDOW_MS;
  const kept = (guildVisualHistory.get(guildId) ?? []).filter((ts) => ts > cutoff);
  if (kept.length > 0) {
    guildVisualHistory.set(guildId, kept);
  } else {
    guildVisualHistory.delete(guildId);
  }
  return kept;
}

function schedulePendingGuildVisualFlush(guildId: string, delayMs: number): void {
  if (queueStopped) return;
  const entry = pendingGuildVisuals.get(guildId);
  if (!entry) return;

  if (entry.timer) {
    clearTimeout(entry.timer);
  }

  const boundedDelay = Math.max(500, delayMs);
  entry.executeAt = Date.now() + boundedDelay;

  entry.timer = setTimeout(() => {
    const latest = pendingGuildVisuals.get(guildId);
    if (!latest || queueStopped) return;
    latest.timer = undefined;

    if (!latest.guild.client.guilds.cache.has(guildId)) {
      pendingGuildVisuals.delete(guildId);
      return;
    }

    const itemsToRun = Array.from(latest.items.values());
    if (itemsToRun.length === 0) {
      pendingGuildVisuals.delete(guildId);
      return;
    }

    void scheduleGuildVisualTrigger({
      guild: latest.guild,
      items: itemsToRun,
      priority: latest.priority,
      waitForCompletionMs: 30_000,
      resolveAsset: latest.resolveAsset,
      onComplete: latest.onComplete,
    }).catch((err) => {
      console.warn(`[Logoto] Deferred guild visual trigger failed on ${guildId}:`, err);
    });
  }, boundedDelay);
  entry.timer.unref?.();
}

async function applySingleGuildVisualItem(
  guild: Guild,
  item: GuildVisualItem,
  resolvedValue: string
): Promise<void> {
  switch (item.type) {
    case 'n':
      if (guild.name !== resolvedValue) {
        await guild.setName(resolvedValue, item.reason);
      }
      return;
    case 'l':
      await guild.setIcon(resolvedValue, item.reason);
      return;
    case 'b':
      await guild.setBanner(resolvedValue, item.reason);
      return;
    case 'i':
      await guild.setSplash(resolvedValue, item.reason);
      return;
  }
}

async function executeGuildVisualBatch(
  guild: Guild,
  items: GuildVisualItem[],
  resolveAsset?: (item: GuildVisualItem) => Promise<string>
): Promise<{ applied: GuildVisualItem[]; failed: GuildVisualFailure[] }> {
  const applied: GuildVisualItem[] = [];
  const failed: GuildVisualFailure[] = [];

  const resolvedEntries: Array<{ item: GuildVisualItem; resolved: string }> = [];

  for (const item of items) {
    if (item.type === 'n' && guild.name === item.value) {
      // Server already has the target name: zero Discord API call needed
      applied.push(item);
      continue;
    }
    try {
      const resolved =
        item.type === 'n' || !resolveAsset ? item.value : await resolveAsset(item);
      resolvedEntries.push({ item, resolved });
    } catch (err) {
      failed.push({
        item,
        error: err instanceof Error ? err.message : String(err),
        retryable: isRetryableTransientError(err),
      });
    }
  }

  if (resolvedEntries.length === 0) {
    return { applied, failed };
  }

  const patch: GuildEditOptions = {
    reason: resolvedEntries
      .map((entry) => entry.item.channelName)
      .join(', ')
      .slice(0, 512),
  };

  for (const { item, resolved } of resolvedEntries) {
    if (item.type === 'n') patch.name = resolved;
    else if (item.type === 'l') patch.icon = resolved;
    else if (item.type === 'b') patch.banner = resolved;
    else if (item.type === 'i') patch.splash = resolved;
  }

  try {
    await guild.edit(patch);
    for (const { item } of resolvedEntries) {
      applied.push(item);
    }
    return { applied, failed };
  } catch (batchErr) {
    // Propagate rate-limit or transient server errors so the queue can retry/defer cleanly
    if (
      resolvedEntries.length === 1 ||
      extractRetryAfterMs(batchErr) !== null ||
      isRetryableTransientError(batchErr)
    ) {
      if (resolvedEntries.length === 1) {
        if (!isRetryableTransientError(batchErr)) {
          failed.push({
            item: resolvedEntries[0].item,
            error: batchErr instanceof Error ? batchErr.message : String(batchErr),
            retryable: false,
          });
          return { applied, failed };
        }
      }
      throw batchErr;
    }

    // Multiple events on the same guild failed in one combined PATCH (e.g. one invalid banner/boost):
    // apply each visual field individually so valid changes still succeed.
    for (const { item, resolved } of resolvedEntries) {
      try {
        await applySingleGuildVisualItem(guild, item, resolved);
        applied.push(item);
      } catch (singleErr) {
        if (extractRetryAfterMs(singleErr) !== null || isRetryableTransientError(singleErr)) {
          throw singleErr;
        }
        failed.push({
          item,
          error: singleErr instanceof Error ? singleErr.message : String(singleErr),
          retryable: !isNonRetryableDiscordError(singleErr),
        });
      }
    }

    return { applied, failed };
  }
}

/**
 * Smart anti-spam queue for guild-level event triggers (`logo`, `name`, `banner`, `splash`).
 * - Batches simultaneous visual changes for the same server into ONE `PATCH /guilds/:id` call.
 * - Coalesces rapid triggers and enforces a per-guild rate-limit window (2 edits / 10 min).
 * - Automatically falls back per-asset if one asset fails in a multi-event batch.
 */
export async function scheduleGuildVisualTrigger(
  options: GuildVisualTriggerOptions
): Promise<GuildVisualOutcome> {
  const { guild } = options;
  const priority = options.priority ?? 'normal';
  const waitMsTimeout = options.waitForCompletionMs ?? GUILD_VISUAL_WAIT_TIMEOUT_MS;

  const dedupedMap = new Map<EventType, GuildVisualItem>();
  for (const item of options.items) {
    if (!dedupedMap.has(item.type)) {
      dedupedMap.set(item.type, item);
    }
  }
  const uniqueItems = Array.from(dedupedMap.values());

  if (uniqueItems.length === 0) {
    const emptyOutcome: GuildVisualOutcome = {
      applied: [],
      failed: [],
      deferred: false,
      unchanged: true,
      executeAt: null,
    };
    await options.onComplete?.(emptyOutcome);
    return emptyOutcome;
  }

  // Fast-path no-op check when only server name is requested and it already matches
  if (
    uniqueItems.length === 1 &&
    uniqueItems[0].type === 'n' &&
    guild.name === uniqueItems[0].value &&
    !inFlightGuildVisuals.has(guild.id) &&
    !pendingGuildVisuals.has(guild.id)
  ) {
    const noopOutcome: GuildVisualOutcome = {
      applied: uniqueItems,
      failed: [],
      deferred: false,
      unchanged: true,
      executeAt: null,
    };
    await options.onComplete?.(noopOutcome);
    return noopOutcome;
  }

  const now = Date.now();
  const recent = pruneGuildVisualHistory(guild.id, now);
  const existingPending = pendingGuildVisuals.get(guild.id);
  const backoffUntil = guildBackoffUntil.get(guild.id) ?? 0;

  if (
    inFlightGuildVisuals.has(guild.id) ||
    recent.length >= MAX_GUILD_VISUAL_EDITS_PER_WINDOW ||
    backoffUntil > now
  ) {
    const mergedMap = new Map<EventType, GuildVisualItem>(existingPending?.items ?? []);
    for (const item of uniqueItems) {
      mergedMap.set(item.type, item);
    }

    const oldest = recent[0] ?? now;
    const windowWaitMs =
      recent.length >= MAX_GUILD_VISUAL_EDITS_PER_WINDOW
        ? Math.max(5_000, oldest + GUILD_VISUAL_WINDOW_MS - now)
        : 0;
    const backoffWaitMs = backoffUntil > now ? backoffUntil - now : 0;
    const waitMs = Math.max(1_500, windowWaitMs, backoffWaitMs);
    const executeAt = existingPending?.timer ? existingPending.executeAt : now + waitMs;
    const newlyDeferred = !existingPending;

    pendingGuildVisuals.set(guild.id, {
      guild,
      items: mergedMap,
      priority,
      executeAt,
      timer: existingPending?.timer,
      resolveAsset: options.resolveAsset ?? existingPending?.resolveAsset,
      onComplete: options.onComplete ?? existingPending?.onComplete,
    });

    if (!inFlightGuildVisuals.has(guild.id) && !existingPending?.timer) {
      schedulePendingGuildVisualFlush(guild.id, waitMs);
    }

    return {
      applied: [],
      failed: [],
      deferred: true,
      newlyDeferred,
      unchanged: false,
      executeAt: pendingGuildVisuals.get(guild.id)?.executeAt ?? executeAt,
    };
  }

  if (existingPending?.timer) {
    clearTimeout(existingPending.timer);
  }
  const mergedOnComplete = options.onComplete ?? existingPending?.onComplete;
  const mergedResolveAsset = options.resolveAsset ?? existingPending?.resolveAsset;

  const combinedMap = new Map<EventType, GuildVisualItem>(existingPending?.items ?? []);
  for (const item of uniqueItems) {
    combinedMap.set(item.type, item);
  }
  pendingGuildVisuals.delete(guild.id);

  // Only consume a guild edit window slot when at least one Discord PATCH is actually needed
  const initialItems = Array.from(combinedMap.values());
  const needsApiCall = initialItems.some(
    (item) => !(item.type === 'n' && guild.name === item.value)
  );
  if (needsApiCall) {
    recent.push(now);
    guildVisualHistory.set(guild.id, recent);
  }

  inFlightGuildVisuals.add(guild.id);

  let timedOut = false;
  let finalOutcome: GuildVisualOutcome | null = null;

  const execPromise = enqueueDiscordTask({
    guildId: guild.id,
    priority,
    coalesceKey: `guild-visual-exec:${guild.id}`,
    debounceMs: Math.max(250, options.initialDelayMs ?? 0),
    run: async () => {
      const latestPending = pendingGuildVisuals.get(guild.id);
      if (latestPending) {
        if (latestPending.timer) {
          clearTimeout(latestPending.timer);
        }
        pendingGuildVisuals.delete(guild.id);
      }

      const finalMap = new Map<EventType, GuildVisualItem>(combinedMap);
      if (latestPending) {
        for (const [tp, item] of latestPending.items.entries()) {
          finalMap.set(tp, item);
        }
      }

      const finalItems = Array.from(finalMap.values());
      const finalResolve = latestPending?.resolveAsset ?? mergedResolveAsset;
      const finalCallback = latestPending?.onComplete ?? mergedOnComplete;

      const result = await executeGuildVisualBatch(guild, finalItems, finalResolve);
      return {
        items: finalItems,
        applied: result.applied,
        failed: result.failed,
        onComplete: finalCallback,
      };
    },
  });

  const completion = execPromise
    .then(async (res) => {
      finalOutcome = {
        applied: res.applied,
        failed: res.failed,
        deferred: false,
        unchanged: res.applied.length === 0 && res.failed.length === 0,
        executeAt: null,
      };
      await res.onComplete?.(finalOutcome);
    })
    .catch(async (err) => {
      const retryMs = extractRetryAfterMs(err);
      if (retryMs !== null && !queueStopped && guild.client.guilds.cache.has(guild.id)) {
        const currentPending = pendingGuildVisuals.get(guild.id);
        const deferMap = new Map<EventType, GuildVisualItem>(combinedMap);
        if (currentPending) {
          for (const [tp, item] of currentPending.items.entries()) {
            deferMap.set(tp, item);
          }
        }
        const executeAt = Date.now() + retryMs;
        pendingGuildVisuals.set(guild.id, {
          guild,
          items: deferMap,
          priority,
          executeAt,
          timer: currentPending?.timer,
          resolveAsset: currentPending?.resolveAsset ?? mergedResolveAsset,
          onComplete: currentPending?.onComplete ?? mergedOnComplete,
        });
        if (!currentPending?.timer) {
          schedulePendingGuildVisualFlush(guild.id, retryMs);
        }
        finalOutcome = {
          applied: [],
          failed: [],
          deferred: true,
          newlyDeferred: !currentPending,
          unchanged: false,
          executeAt,
        };
        if (timedOut) return;
        return;
      }

      const errMsg = err instanceof Error ? err.message : String(err);
      const retryable = isRetryableTransientError(err);
      finalOutcome = {
        applied: [],
        failed: initialItems.map((item) => ({ item, error: errMsg, retryable })),
        deferred: false,
        unchanged: false,
        executeAt: null,
      };
      await mergedOnComplete?.(finalOutcome);
    })
    .finally(() => {
      inFlightGuildVisuals.delete(guild.id);
      const queued = pendingGuildVisuals.get(guild.id);
      if (queued) {
        const latestNow = Date.now();
        const latestRecent = pruneGuildVisualHistory(guild.id, latestNow);
        const latestBackoff = guildBackoffUntil.get(guild.id) ?? 0;
        if (latestRecent.length >= MAX_GUILD_VISUAL_EDITS_PER_WINDOW || latestBackoff > latestNow) {
          const oldest = latestRecent[0] ?? latestNow;
          const wait = Math.max(
            5_000,
            oldest + GUILD_VISUAL_WINDOW_MS - latestNow,
            latestBackoff - latestNow
          );
          schedulePendingGuildVisualFlush(guild.id, wait);
        } else {
          schedulePendingGuildVisualFlush(guild.id, 500);
        }
      }
    });

  const raceResult = await Promise.race([
    completion.then(() => 'done' as const),
    sleep(waitMsTimeout).then(() => 'timeout' as const),
  ]);

  if (raceResult === 'timeout') {
    timedOut = true;
    return {
      applied: [],
      failed: [],
      deferred: true,
      newlyDeferred: false,
      unchanged: false,
      executeAt: Date.now() + 15_000,
    };
  }

  return (
    finalOutcome ?? {
      applied: [],
      failed: [],
      deferred: false,
      unchanged: true,
      executeAt: null,
    }
  );
}

export function hasPendingGuildVisual(guildId: string): boolean {
  return inFlightGuildVisuals.has(guildId) || pendingGuildVisuals.has(guildId);
}

export function getPendingGuildVisual(guildId: string): PendingGuildVisualSnapshot | null {
  const entry = pendingGuildVisuals.get(guildId);
  if (!entry) return null;
  return {
    guildId,
    types: Array.from(entry.items.keys()),
    executeAt: entry.executeAt,
  };
}

export function clearGuildQueueState(guildId: string): void {
  for (let i = queuedTasks.length - 1; i >= 0; i--) {
    if (queuedTasks[i].guildId === guildId) {
      const [cancelled] = queuedTasks.splice(i, 1);
      cancelled.promise.catch(() => {});
      cancelled.reject(new Error('QUEUE_TASK_CANCELLED'));
    }
  }

  for (const [channelId, entry] of pendingChannelMeta.entries()) {
    if (entry.guild.id === guildId) {
      if (entry.timer) clearTimeout(entry.timer);
      pendingChannelMeta.delete(channelId);
    }
  }

  const pendingVisual = pendingGuildVisuals.get(guildId);
  if (pendingVisual?.timer) {
    clearTimeout(pendingVisual.timer);
  }
  pendingGuildVisuals.delete(guildId);
  guildVisualHistory.delete(guildId);
  lastGuildFinishAt.delete(guildId);
  guildBackoffUntil.delete(guildId);
}

function cleanupOldHistories(): void {
  const now = Date.now();
  for (const channelId of channelMetaHistory.keys()) {
    pruneChannelMetaHistory(channelId, now);
  }
  for (const guildId of guildVisualHistory.keys()) {
    pruneGuildVisualHistory(guildId, now);
  }
  for (const [guildId, ts] of lastGuildFinishAt.entries()) {
    if (now - ts > 15 * 60_000 && !activeGuildIds.has(guildId)) {
      lastGuildFinishAt.delete(guildId);
    }
  }
  for (const [guildId, until] of guildBackoffUntil.entries()) {
    if (until <= now) {
      guildBackoffUntil.delete(guildId);
    }
  }
}

const cleanupInterval = setInterval(cleanupOldHistories, 5 * 60_000);
cleanupInterval.unref?.();

export function stopDiscordQueue(): void {
  queueStopped = true;
  if (pumpTimer) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
  for (const entry of pendingChannelMeta.values()) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  }
  for (const entry of pendingGuildVisuals.values()) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  }
}

export async function drainDiscordQueue(timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while ((globalInFlight > 0 || queuedTasks.length > 0) && Date.now() < deadline) {
    await sleep(100);
  }
}
