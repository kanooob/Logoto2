import { createHash, randomBytes } from 'node:crypto';
import { EmbedBuilder, type Client, type Guild } from 'discord.js';
import express, { type Express, type NextFunction, type Response } from 'express';
import { MAX_IMAGE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_MB } from '../shared/uploadLimits.js';
import { followAnnouncementsInLogChannel } from '../bot/commands/setupCommand.js';
import { t } from '../bot/i18n/index.js';
import {
  buildEventChannelName,
  deleteEvent,
  importGuildEntries,
  listEvents,
  parseEventChannelName,
  updateEventChannel,
  upsertEvent,
} from '../bot/services/eventService.js';
import {
  getGuildQueueStatus,
  getPendingChannelMeta,
} from '../bot/services/discordQueueService.js';
import {
  canBotManageRoles,
  disableRestoreRole,
  enableRestoreRole,
  ensureLogChannel,
  findRestoreRole,
  formatConfigTopic,
  getGuildConfig,
  getLocalDateParts,
  isValidTimeZone,
  normalizeTimeZone,
  setGuildConfig,
  syncRestoreRoleOverwrites,
} from '../bot/services/guildConfigService.js';
import { PRIMARY_COLOR, type EventType, type SupportedLocale } from '../bot/types.js';
import {
  checkBotGuildPermissions,
  formatLocalDateTimeDisplay,
  getBoostRequirementWarning,
  isSafeImageUrl,
  isValidDayForMonth,
  isValidServerName,
} from '../bot/utils/validators.js';
import {
  refreshSessionGuildsIfNeeded,
  requireDiscordAuth,
  type AuthenticatedRequest,
} from './auth.js';
import {
  formatModerationRejectionMessage,
  moderateUploadedImage,
} from './imageModeration.js';
import {
  classifyImageSource,
  detectImageMagic,
  evictThirdPartyDedupeByUrl,
  getCachedThirdPartyUpload,
  getLixiodApiKey,
  getSxcuRetryWaitSeconds,
  isUserLixiodUploadOwner,
  pruneImageUploadCaches,
  recordLixiodUploadOwnership,
  resolveGuildLogChannelForUpload,
  setCachedThirdPartyUpload,
  uploadImageToDiscordChannel,
  uploadToThirdPartyHost,
} from './imageUploadService.js';
import { deleteLixiodFile, isLixiodImageUrl } from './lixiodHost.js';

const MAX_IMPORT_ENTRIES = 500;

function sanitizeExportSingleLine(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

function asyncRoute(
  handler: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req, res, next)).catch((err) => {
      console.error(`[Logoto] Unhandled dashboard route error (${req.method} ${req.path}):`, err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Erreur interne du serveur.' });
      }
    });
  };
}

function parseImportEntries(rawText: string): Array<{ name: string; topic: string }> {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsedJson = JSON.parse(trimmed) as unknown;
      const entries: Array<{ name: string; topic: string }> = [];
      const list = Array.isArray(parsedJson)
        ? parsedJson
        : parsedJson && typeof parsedJson === 'object' && 'channels' in parsedJson
          ? (parsedJson as { channels?: unknown }).channels
          : null;

      if (Array.isArray(list)) {
        for (const item of list) {
          if (entries.length >= MAX_IMPORT_ENTRIES) break;
          if (item && typeof item === 'object' && 'name' in item && 'topic' in item) {
            const rawName = (item as { name: unknown }).name;
            const rawTopic = (item as { topic: unknown }).topic;
            if (typeof rawName === 'string' && typeof rawTopic === 'string') {
              const name = rawName.trim();
              const topic = rawTopic.trim();
              if (name && topic) {
                entries.push({ name, topic });
              }
            }
          }
        }
        return entries;
      }
    } catch {
      // Fallback to line-based parsing
    }
  }

  const results: Array<{ name: string; topic: string }> = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    if (results.length >= MAX_IMPORT_ENTRIES) break;
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const name = line.slice(0, colonIdx).trim();
    const topic = line.slice(colonIdx + 1).trim();
    if (name && topic) {
      results.push({ name, topic });
    }
  }
  return results;
}

async function resolveAuthorizedBotGuild(
  req: AuthenticatedRequest,
  res: Response,
  getDiscordClient: () => Client | null
): Promise<Guild | null> {
  const session = req.discordSession;
  if (!session) {
    res.status(401).json({ error: 'Authentification requise.' });
    return null;
  }

  const guildId = String(req.params.guildId ?? '').trim();
  if (!/^\d{15,22}$/.test(guildId)) {
    res.status(400).json({ error: 'Identifiant de serveur Discord invalide.' });
    return null;
  }

  await refreshSessionGuildsIfNeeded(session);
  const allowed = session.guilds.some((g) => g.id === guildId);
  if (!allowed) {
    res.status(403).json({
      error: 'Vous devez disposer des permissions Administrateur ou Gérer le serveur sur ce serveur.',
    });
    return null;
  }

  const client = getDiscordClient();
  if (!client || !client.isReady()) {
    res.status(503).json({ error: 'Le bot Discord est actuellement hors ligne.' });
    return null;
  }

  const guild =
    client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
  if (!guild) {
    res.status(404).json({
      error: "Logoto n'est pas présent sur ce serveur Discord.",
      botMissing: true,
    });
    return null;
  }

  await Promise.all([
    guild.members.fetchMe().catch(() => null),
    guild.channels.fetch().catch(() => null),
    guild.roles.fetch().catch(() => null),
  ]);
  return guild;
}

function getRestoreErrorMessage(
  locale: SupportedLocale,
  reason: 'missing_member' | 'missing_manage_roles' | 'role_hierarchy'
): string {
  if (reason === 'missing_manage_roles') return t(locale, 'restoreMissingManageRoles');
  if (reason === 'role_hierarchy') return t(locale, 'restoreRoleHierarchyError');
  return t(locale, 'restoreMissingMember');
}

async function buildGuildDetailResponse(guild: Guild) {
  const config = await getGuildConfig(guild);
  const locale = config.locale;
  const botPerms = await checkBotGuildPermissions(guild, locale);
  const events = await listEvents(guild);
  const queue = getGuildQueueStatus(guild.id);

  return {
    guild: {
      id: guild.id,
      name: guild.name,
      iconUrl: guild.iconURL({ size: 128 }),
      premiumTier: guild.premiumTier,
    },
    configured: Boolean(config.logChannel),
    config: {
      timezone: config.timezone,
      locale: config.locale,
      logChannelId: config.logChannel?.id ?? null,
      logChannelName: config.logChannel?.name ?? null,
      restoreRoleEnabled: config.restoreRoleEnabled,
      restoreRoleId: config.restoreRoleId ?? null,
      restoreRoleName: config.restoreRoleName ?? null,
      topic: formatConfigTopic(config.timezone, config.locale, {
        restoreRole: config.restoreRoleEnabled,
      }),
      localTime: formatLocalDateTimeDisplay(config.timezone, config.locale),
      syncPending: Boolean(config.syncPending),
      syncAt: config.syncAt ?? null,
    },
    botPermissionsOk: botPerms.ok,
    botPermissionsError: botPerms.ok ? null : botPerms.embed.data.description ?? null,
    botCanManageRoles: canBotManageRoles(guild),
    queue,
    events: events.map((ev) => ({
      id: ev.channel.id,
      channelName: buildEventChannelName(ev.type, ev.day, ev.month),
      type: ev.type,
      day: ev.day,
      month: ev.month,
      value: ev.value,
      imageSource: ev.type === 'n' ? null : classifyImageSource(ev.value),
      isLixiodImage: ev.type !== 'n' && isLixiodImageUrl(ev.value),
      boostWarning: getBoostRequirementWarning(guild, ev.type, locale),
      syncPending: Boolean(ev.syncPending),
      syncAt: ev.syncAt ?? null,
    })),
  };
}

export function registerDashboardRoutes(
  app: Express,
  getDiscordClient: () => Client | null
): void {
  // List all Discord guilds managed by the authenticated user
  app.get('/api/dashboard/guilds', requireDiscordAuth, asyncRoute(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = req.discordSession!;
    await refreshSessionGuildsIfNeeded(session);
    const client = getDiscordClient();
    const botReady = Boolean(client?.isReady());

    const items = await Promise.all(
      session.guilds.map(async (g) => {
        const botGuild = botReady && client ? client.guilds.cache.get(g.id) ?? null : null;
        let configured = false;
        let timezone: string | null = null;
        let locale: SupportedLocale | null = null;

        if (botGuild) {
          await botGuild.channels.fetch().catch(() => null);
          const cfg = await getGuildConfig(botGuild);
          configured = Boolean(cfg.logChannel);
          timezone = cfg.timezone;
          locale = cfg.locale;
        }

        const iconUrl = g.icon
          ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128`
          : null;

        return {
          id: g.id,
          name: g.name,
          iconUrl,
          owner: g.owner,
          botPresent: Boolean(botGuild),
          configured,
          timezone,
          locale,
          premiumTier: botGuild?.premiumTier ?? 0,
        };
      })
    );

    items.sort((a, b) => {
      if (a.botPresent !== b.botPresent) return a.botPresent ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    res.json({
      botOnline: botReady,
      guilds: items,
    });
  }));

  // Get full /settings state for one guild
  app.get('/api/dashboard/guilds/:guildId', requireDiscordAuth, asyncRoute(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
    if (!guild) return;

    res.json(await buildGuildDetailResponse(guild));
  }));

  // Run /setup from the web dashboard
  app.post('/api/dashboard/guilds/:guildId/setup', requireDiscordAuth, asyncRoute(async (req, res) => {
    const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
    if (!guild) return;

    const rawLocale = req.body?.locale === 'en' ? 'en' : 'fr';
    if (req.body?.timezone !== undefined && typeof req.body.timezone !== 'string') {
      res.status(400).json({ error: t(rawLocale, 'invalidTimezone', { tz: String(req.body.timezone) }) });
      return;
    }
    const rawTz = typeof req.body?.timezone === 'string' ? req.body.timezone.trim() : 'UTC';
    const wantRestoreRole = req.body?.restoreRole === true;
    if (!isValidTimeZone(rawTz)) {
      res.status(400).json({ error: t(rawLocale, 'invalidTimezone', { tz: rawTz }) });
      return;
    }

    const perms = await checkBotGuildPermissions(guild, rawLocale);
    if (!perms.ok) {
      res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
      return;
    }

    try {
      const normalizedTz = normalizeTimeZone(rawTz) ?? 'UTC';
      const existing = await getGuildConfig(guild);
      const todayKey = getLocalDateParts(normalizedTz).dateKey;
      const initialLastRunDate = existing.lastRunDate ?? todayKey;
      const { logChannel, created } = await ensureLogChannel(guild, {
        timezone: normalizedTz,
        locale: rawLocale,
        lastRunDate: initialLastRunDate,
      });

      const updated = await setGuildConfig(guild, {
        timezone: normalizedTz,
        locale: rawLocale,
        lastRunDate: initialLastRunDate,
      });

      if (wantRestoreRole) {
        const roleRes = await enableRestoreRole(guild, { skipFetch: true });
        if (!roleRes.ok) {
          res.status(403).json({ error: getRestoreErrorMessage(rawLocale, roleRes.reason) });
          return;
        }
      }

      if (created) {
        const topic = formatConfigTopic(updated.timezone, updated.locale, {
          restoreRole: wantRestoreRole || updated.restoreRoleEnabled,
        });
        const summaryEmbed = new EmbedBuilder()
          .setColor(PRIMARY_COLOR)
          .setTitle(t(updated.locale, 'pinnedSummaryTitle'))
          .setDescription(t(updated.locale, 'pinnedSummaryDesc'))
          .setFooter({ text: t(updated.locale, 'pinnedSummaryFooter', { topic }) })
          .setTimestamp();

        try {
          const sent = await logChannel.send({ embeds: [summaryEmbed] });
          await sent.pin().catch(() => {});
        } catch {
          // Ignore pin failures
        }
        await followAnnouncementsInLogChannel(guild, logChannel);
      }

      res.json(await buildGuildDetailResponse(guild));
    } catch (err) {
      console.error('[Logoto] Dashboard setup failed:', err);
      res.status(500).json({
        error:
          rawLocale === 'en'
            ? 'Failed to initialize Logoto on Discord. Please verify bot permissions and try again.'
            : 'Impossible d’initialiser Logoto sur Discord. Vérifiez les permissions du bot et réessayez.',
      });
    }
  }));

  // Update timezone, language, and/or Logoto Restore role (/settings)
  app.patch('/api/dashboard/guilds/:guildId/config', requireDiscordAuth, asyncRoute(async (req, res) => {
    const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
    if (!guild) return;

    const current = await getGuildConfig(guild);
    if (req.body?.locale !== undefined && req.body.locale !== 'fr' && req.body.locale !== 'en') {
      res.status(400).json({ error: 'Langue invalide (fr ou en).' });
      return;
    }
    const nextLocale: SupportedLocale =
      req.body?.locale === 'fr' || req.body?.locale === 'en' ? req.body.locale : current.locale;

    let nextTz: string | undefined;
    if (req.body?.timezone !== undefined) {
      if (typeof req.body.timezone !== 'string') {
        res.status(400).json({ error: t(nextLocale, 'invalidTimezone', { tz: String(req.body.timezone) }) });
        return;
      }
      const candidate = req.body.timezone.trim();
      if (!isValidTimeZone(candidate)) {
        res.status(400).json({ error: t(nextLocale, 'invalidTimezone', { tz: candidate }) });
        return;
      }
      nextTz = candidate;
    }

    const needsChannelPermsCheck =
      nextTz !== undefined ||
      Boolean(req.body?.locale) ||
      req.body?.restoreRole === false ||
      req.body?.syncRestoreRole === true;

    if (needsChannelPermsCheck) {
      const perms = await checkBotGuildPermissions(guild, nextLocale);
      if (!perms.ok) {
        res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
        return;
      }
    }

    try {
      let restoreSummary:
        | { action: 'enabled' | 'disabled' | 'synced'; syncedChannels: number; createdRole: boolean }
        | undefined;

      if (req.body?.restoreRole === true) {
        const roleRes = await enableRestoreRole(guild, { skipFetch: true });
        if (!roleRes.ok) {
          res.status(403).json({ error: getRestoreErrorMessage(nextLocale, roleRes.reason) });
          return;
        }
        restoreSummary = {
          action: 'enabled',
          syncedChannels: roleRes.syncedChannels,
          createdRole: roleRes.createdRole,
        };
      }

      let configDeferred = false;
      let configSyncAt: number | null = null;
      if (nextTz !== undefined || req.body?.locale) {
        const updatedCfg = await setGuildConfig(guild, {
          timezone: nextTz,
          locale: req.body?.locale ? nextLocale : undefined,
        });
        configDeferred = Boolean(updatedCfg.syncPending);
        configSyncAt = updatedCfg.syncAt ?? null;
      }

      if (req.body?.restoreRole === false) {
        const roleRes = await disableRestoreRole(guild, { skipFetch: true });
        if (!roleRes.ok) {
          res.status(403).json({ error: getRestoreErrorMessage(nextLocale, roleRes.reason) });
          return;
        }
        restoreSummary = {
          action: 'disabled',
          syncedChannels: 0,
          createdRole: false,
        };
      } else if (req.body?.restoreRole !== true && req.body?.syncRestoreRole === true) {
        const existingRole = findRestoreRole(guild);
        const botHasRole = Boolean(
          existingRole && guild.members.me?.roles.cache.has(existingRole.id)
        );
        if (existingRole && botHasRole) {
          const syncedChannels = await syncRestoreRoleOverwrites(guild, existingRole);
          restoreSummary = {
            action: 'synced',
            syncedChannels,
            createdRole: false,
          };
        } else {
          const roleRes = await enableRestoreRole(guild, { skipFetch: true });
          if (!roleRes.ok) {
            res.status(403).json({ error: getRestoreErrorMessage(nextLocale, roleRes.reason) });
            return;
          }
          restoreSummary = {
            action: 'synced',
            syncedChannels: roleRes.syncedChannels,
            createdRole: roleRes.createdRole,
          };
        }
      }

      const detail = await buildGuildDetailResponse(guild);
      res.json({
        ...detail,
        ...(restoreSummary ? { restoreSummary } : {}),
        deferred: configDeferred || Boolean(detail.config.syncPending),
        syncAt: configSyncAt ?? detail.config.syncAt ?? null,
      });
    } catch (err) {
      console.error('[Logoto] Dashboard config update failed:', err);
      res.status(500).json({
        error:
          nextLocale === 'en'
            ? 'Failed to update Discord configuration. Please check bot role hierarchy and permissions.'
            : 'Échec de la mise à jour sur Discord. Vérifiez la hiérarchie des rôles et les permissions du bot.',
      });
    }
  }));

  // Create or overwrite scheduled event (/settings -> Créer un événement)
  app.post('/api/dashboard/guilds/:guildId/events', requireDiscordAuth, asyncRoute(async (req, res) => {
    const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
    if (!guild) return;

    const cfg = await getGuildConfig(guild);
    const perms = await checkBotGuildPermissions(guild, cfg.locale);
    if (!perms.ok) {
      res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
      return;
    }

    const type = req.body?.type as EventType;
    const month = Number(req.body?.month);
    const day = Number(req.body?.day);
    const value = typeof req.body?.value === 'string' ? req.body.value.trim() : '';

    if (type !== 'l' && type !== 'n' && type !== 'b' && type !== 'i') {
      res.status(400).json({ error: 'Type invalide (l, n, b ou i).' });
      return;
    }
    if (!isValidDayForMonth(day, month)) {
      res.status(400).json({ error: `Date invalide (${day}/${month}).` });
      return;
    }

    if (type === 'n') {
      if (!isValidServerName(value)) {
        res.status(400).json({ error: t(cfg.locale, 'invalidServerName') });
        return;
      }
    } else if (!isSafeImageUrl(value)) {
      res.status(400).json({ error: t(cfg.locale, 'invalidImageUrl') });
      return;
    }

    const upsertResult = await upsertEvent(guild, { type, day, month, value });
    await guild.channels.fetch().catch(() => null);
    const detail = await buildGuildDetailResponse(guild);
    res.json({
      ...detail,
      deferred: Boolean(upsertResult.deferred),
      unchanged: Boolean(upsertResult.unchanged),
      syncAt: upsertResult.syncAt ?? null,
    });
  }));

  // Edit event value or date/type (/settings -> Modifier / Supprimer)
  app.patch(
    '/api/dashboard/guilds/:guildId/events/:channelId',
    requireDiscordAuth,
    asyncRoute(async (req, res) => {
      const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
      if (!guild) return;

      const cfg = await getGuildConfig(guild);
      const perms = await checkBotGuildPermissions(guild, cfg.locale);
      if (!perms.ok) {
        res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
        return;
      }

      const channelId = String(req.params.channelId ?? '').trim();
      if (!/^\d{15,22}$/.test(channelId)) {
        res.status(400).json({ error: 'Identifiant de salon invalide.' });
        return;
      }
      const ch = guild.channels.cache.get(channelId);
      const effectiveChannelName = ch ? getPendingChannelMeta(ch.id)?.name ?? ch.name : '';
      const existingParsed = effectiveChannelName ? parseEventChannelName(effectiveChannelName) : null;
      if (!ch || !existingParsed) {
        res.status(404).json({ error: 'Salon événement introuvable.' });
        return;
      }

      const nextType = (req.body?.type ?? existingParsed.type) as EventType;
      const nextMonth = req.body?.month !== undefined ? Number(req.body.month) : existingParsed.month;
      const nextDay = req.body?.day !== undefined ? Number(req.body.day) : existingParsed.day;
      const nextValue =
        typeof req.body?.value === 'string' ? req.body.value.trim() : undefined;

      if (nextType !== 'l' && nextType !== 'n' && nextType !== 'b' && nextType !== 'i') {
        res.status(400).json({ error: 'Type invalide.' });
        return;
      }
      if (!isValidDayForMonth(nextDay, nextMonth)) {
        res.status(400).json({ error: `Date invalide (${nextDay}/${nextMonth}).` });
        return;
      }

      if (nextValue !== undefined) {
        if (nextType === 'n') {
          if (!isValidServerName(nextValue)) {
            res.status(400).json({ error: t(cfg.locale, 'invalidServerName') });
            return;
          }
        } else if (!isSafeImageUrl(nextValue)) {
          res.status(400).json({ error: t(cfg.locale, 'invalidImageUrl') });
          return;
        }
      }

      const updated = await updateEventChannel(guild, channelId, {
        type: nextType,
        day: nextDay,
        month: nextMonth,
        value: nextValue,
      });

      if (!updated) {
        res.status(404).json({ error: 'Impossible de mettre à jour cet événement.' });
        return;
      }

      if (updated.conflict) {
        const conflictName = buildEventChannelName(nextType, nextDay, nextMonth);
        res.status(409).json({
          error: t(cfg.locale, 'editDateTypeConflict', { newName: conflictName }),
        });
        return;
      }

      await guild.channels.fetch().catch(() => null);
      const detail = await buildGuildDetailResponse(guild);
      res.json({
        ...detail,
        deferred: Boolean(updated.deferred),
        unchanged: Boolean(updated.unchanged),
        syncAt: updated.syncAt ?? null,
      });
    })
  );

  // Delete event channel (/settings -> Supprimer), optionally deleting hosted Lixiod image
  app.delete(
    '/api/dashboard/guilds/:guildId/events/:channelId',
    requireDiscordAuth,
    asyncRoute(async (req, res) => {
      const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
      if (!guild) return;

      const cfg = await getGuildConfig(guild);
      const perms = await checkBotGuildPermissions(guild, cfg.locale);
      if (!perms.ok) {
        res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
        return;
      }

      const channelId = String(req.params.channelId ?? '').trim();
      if (!/^\d{15,22}$/.test(channelId)) {
        res.status(400).json({ error: 'Identifiant de salon invalide.' });
        return;
      }

      const eventsBefore = await listEvents(guild);
      const targetEvent = eventsBefore.find((ev) => ev.channel.id === channelId);
      const wantDeleteLixiod =
        req.query.deleteLixiodImage === '1' || req.body?.deleteLixiodImage === true;

      const deleted = await deleteEvent(guild, channelId);
      if (!deleted) {
        res.status(404).json({ error: 'Événement introuvable ou déjà supprimé.' });
        return;
      }

      let lixiodImageDeleted = false;
      if (
        wantDeleteLixiod &&
        targetEvent &&
        targetEvent.type !== 'n' &&
        isLixiodImageUrl(targetEvent.value)
      ) {
        const lixiodKey = getLixiodApiKey();
        if (lixiodKey) {
          try {
            const delRes = await deleteLixiodFile(targetEvent.value, lixiodKey);
            evictThirdPartyDedupeByUrl(targetEvent.value);
            lixiodImageDeleted = delRes.ok;
          } catch (err) {
            console.warn('[Logoto] Failed to delete Lixiod image along with event:', err);
          }
        }
      }

      await guild.channels.fetch().catch(() => null);
      const detail = await buildGuildDetailResponse(guild);
      res.json({
        ...detail,
        lixiodImageDeleted,
      });
    })
  );

  // Delete a Lixiod-hosted image only (via DELETE https://data.lixiod.fr.eu.org/api/v1/files/...)
  app.delete(
    '/api/dashboard/guilds/:guildId/lixiod-image',
    requireDiscordAuth,
    asyncRoute(async (req, res) => {
      const session = req.discordSession!;
      const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
      if (!guild) return;

      const reqLocale = req.query.locale === 'en' ? 'en' : 'fr';
      const channelId =
        typeof req.body?.channelId === 'string' ? req.body.channelId.trim() : '';
      const rawImageUrl =
        typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';

      const events = await listEvents(guild);
      let targetUrl = '';

      if (channelId) {
        if (!/^\d{15,22}$/.test(channelId)) {
          res.status(400).json({ error: 'Identifiant de salon invalide.' });
          return;
        }
        const matchedEvent = events.find((ev) => ev.channel.id === channelId);
        if (!matchedEvent || matchedEvent.type === 'n') {
          res.status(404).json({
            error:
              reqLocale === 'en'
                ? 'Image event not found.'
                : 'Événement image introuvable.',
          });
          return;
        }
        if (rawImageUrl && rawImageUrl !== matchedEvent.value) {
          if (isLixiodImageUrl(rawImageUrl) && isUserLixiodUploadOwner(rawImageUrl, session.user.id)) {
            targetUrl = rawImageUrl;
          } else {
            res.status(403).json({
              error:
                reqLocale === 'en'
                  ? 'You are not allowed to delete this image.'
                  : "Vous n'êtes pas autorisé à supprimer cette image.",
            });
            return;
          }
        } else {
          targetUrl = matchedEvent.value;
        }
      } else if (rawImageUrl) {
        const belongsToGuild = events.some(
          (ev) => ev.type !== 'n' && ev.value === rawImageUrl
        );
        const ownedByUser = isUserLixiodUploadOwner(rawImageUrl, session.user.id);
        if (!belongsToGuild && !ownedByUser) {
          res.status(403).json({
            error:
              reqLocale === 'en'
                ? 'You are not allowed to delete this image.'
                : "Vous n'êtes pas autorisé à supprimer cette image.",
          });
          return;
        }
        targetUrl = rawImageUrl;
      } else {
        res.status(400).json({
          error:
            reqLocale === 'en'
              ? 'Missing Lixiod image reference.'
              : 'Référence de l’image Lixiod manquante.',
        });
        return;
      }

      if (!isLixiodImageUrl(targetUrl)) {
        res.status(400).json({
          error:
            reqLocale === 'en'
              ? 'Only images hosted on Lixiod can be deleted.'
              : 'Seules les images hébergées sur Lixiod peuvent être supprimées.',
        });
        return;
      }

      const lixiodKey = getLixiodApiKey();
      if (!lixiodKey) {
        res.status(503).json({
          error:
            reqLocale === 'en'
              ? 'Lixiod deletion is not configured on the server.'
              : "La suppression Lixiod n'est pas configurée sur le serveur.",
        });
        return;
      }

      try {
        const result = await deleteLixiodFile(targetUrl, lixiodKey);
        evictThirdPartyDedupeByUrl(targetUrl);

        if (!result.ok && result.status !== 404) {
          res.status(502).json({
            error:
              reqLocale === 'en'
                ? `Lixiod returned an error (${result.status}) while deleting the file.`
                : `Lixiod a renvoyé une erreur (${result.status}) lors de la suppression.`,
          });
          return;
        }

        res.json({
          ok: true,
          deleted: result.ok,
          alreadyMissing: result.status === 404,
        });
      } catch (err) {
        console.warn('[Logoto] Lixiod image delete error:', err);
        res.status(502).json({
          error:
            reqLocale === 'en'
              ? 'Failed to delete image from Lixiod.'
              : "Impossible de supprimer l'image sur Lixiod.",
        });
      }
    })
  );

  // Export .txt (/settings -> Exporter)
  app.get(
    '/api/dashboard/guilds/:guildId/export',
    requireDiscordAuth,
    asyncRoute(async (req, res) => {
      const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
      if (!guild) return;

      const config = await getGuildConfig(guild);
      const events = await listEvents(guild);
      const createdAtIso = new Date().toISOString();

      const lines: string[] = [
        '# Logoto Export',
        `# Created-At: ${createdAtIso}`,
        `# Guild: ${sanitizeExportSingleLine(guild.name)} (${guild.id})`,
        '# Format: nom_du_salon:sujet_du_salon',
      ];

      if (config.logChannel) {
        const topic = formatConfigTopic(config.timezone, config.locale, {
          restoreRole: config.restoreRoleEnabled,
        });
        lines.push(`# Channel ${config.logChannel.name} | Created-At: ${config.logChannel.createdAt.toISOString()}`);
        lines.push(`${config.logChannel.name}:${topic}`);
      }

      for (const ev of events) {
        const chName = buildEventChannelName(ev.type, ev.day, ev.month);
        lines.push(`# Channel ${chName} | Created-At: ${ev.channel.createdAt.toISOString()}`);
        lines.push(`${chName}:${sanitizeExportSingleLine(ev.value)}`);
      }

      const fileDate = createdAtIso.slice(0, 10);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="logoto-export-${fileDate}.txt"`
      );
      res.send(lines.join('\n') + '\n');
    })
  );

  // Import .txt (/settings -> Importer)
  app.post(
    '/api/dashboard/guilds/:guildId/import',
    requireDiscordAuth,
    asyncRoute(async (req, res) => {
      const guild = await resolveAuthorizedBotGuild(req, res, getDiscordClient);
      if (!guild) return;

      const cfg = await getGuildConfig(guild);
      const perms = await checkBotGuildPermissions(guild, cfg.locale);
      if (!perms.ok) {
        res.status(403).json({ error: perms.embed.data.description ?? 'Permissions du bot manquantes.' });
        return;
      }

      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      if (!content.trim() || Buffer.byteLength(content, 'utf8') > 512 * 1024) {
        res.status(400).json({ error: t(cfg.locale, 'importInvalidFile') });
        return;
      }

      const entries = parseImportEntries(content);
      if (entries.length === 0) {
        res.status(400).json({ error: t(cfg.locale, 'importInvalidFile') });
        return;
      }

      const importSummary = await importGuildEntries(guild, entries);

      await guild.channels.fetch().catch(() => null);
      const detail = await buildGuildDetailResponse(guild);
      res.json({
        ...detail,
        importSummary,
        deferred: importSummary.deferred > 0,
        syncAt: importSummary.nextSyncAt,
      });
    })
  );

  // Direct image upload (to Discord #log-logoto or free third-party host)
  const MAX_UPLOAD_BYTES = MAX_IMAGE_UPLOAD_BYTES;
  const rawImageParser = express.raw({
    type: '*/*',
    limit: MAX_UPLOAD_BYTES,
  });

  // Anti-spam protection for third-party hosts (Lixiod / ImgBB / Freeimage / Imgur / sxcu.net / Catbox) and Discord uploads
  type UploadProvider = 'thirdparty' | 'discord';
  const UPLOAD_LIMITS: Record<
    UploadProvider,
    { cooldownMs: number; burstWindowMs: number; burstMax: number; dailyWindowMs: number; dailyMax: number }
  > = {
    thirdparty: {
      cooldownMs: 12_000,
      burstWindowMs: 10 * 60_000,
      burstMax: 5,
      dailyWindowMs: 24 * 60 * 60_000,
      dailyMax: 25,
    },
    discord: {
      cooldownMs: 5_000,
      burstWindowMs: 10 * 60_000,
      burstMax: 12,
      dailyWindowMs: 24 * 60 * 60_000,
      dailyMax: 60,
    },
  };
  const GLOBAL_THIRDPARTY_HOURLY_MAX = 60;
  const GLOBAL_THIRDPARTY_DAILY_MAX = 250;
  const DEDUPE_TTL_MS = 24 * 60 * 60_000;
  const DEDUPE_MAX_ENTRIES = 300;
  const IMGBB_BACKOFF_MS = 10 * 60_000;
  const SXCU_DEFAULT_BACKOFF_MS = 60_000;

  const activeUploadsByUser = new Set<string>();
  const userUploadTimestamps = new Map<string, number[]>();
  let globalThirdPartyTimestamps: number[] = [];

  function pruneOldTimestamps(list: number[], maxAgeMs: number, now: number): number[] {
    const cutoff = now - maxAgeMs;
    return list.filter((ts) => ts > cutoff);
  }

  function checkUploadRateLimit(
    userId: string,
    provider: UploadProvider
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number; reason: 'inflight' | 'cooldown' | 'burst' | 'daily' | 'global' } {
    const now = Date.now();
    const userKey = `${userId}:${provider}`;

    if (activeUploadsByUser.has(userKey)) {
      return { allowed: false, retryAfterSeconds: 3, reason: 'inflight' };
    }

    const limits = UPLOAD_LIMITS[provider];
    const recent = pruneOldTimestamps(
      userUploadTimestamps.get(userKey) ?? [],
      limits.dailyWindowMs,
      now
    );
    if (recent.length > 0) {
      userUploadTimestamps.set(userKey, recent);
    } else {
      userUploadTimestamps.delete(userKey);
    }

    const lastUploadAt = recent[recent.length - 1];
    if (lastUploadAt && now - lastUploadAt < limits.cooldownMs) {
      const waitMs = limits.cooldownMs - (now - lastUploadAt);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
        reason: 'cooldown',
      };
    }

    const inBurstWindow = recent.filter((ts) => ts > now - limits.burstWindowMs);
    if (inBurstWindow.length >= limits.burstMax) {
      const waitMs = limits.burstWindowMs - (now - inBurstWindow[0]);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
        reason: 'burst',
      };
    }

    if (recent.length >= limits.dailyMax) {
      const waitMs = limits.dailyWindowMs - (now - recent[0]);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
        reason: 'daily',
      };
    }

    if (provider === 'thirdparty') {
      globalThirdPartyTimestamps = pruneOldTimestamps(
        globalThirdPartyTimestamps,
        24 * 60 * 60_000,
        now
      );
      const inHour = globalThirdPartyTimestamps.filter((ts) => ts > now - 60 * 60_000);
      if (inHour.length >= GLOBAL_THIRDPARTY_HOURLY_MAX) {
        const waitMs = 60 * 60_000 - (now - inHour[0]);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
          reason: 'global',
        };
      }
      if (globalThirdPartyTimestamps.length >= GLOBAL_THIRDPARTY_DAILY_MAX) {
        const waitMs = 24 * 60 * 60_000 - (now - globalThirdPartyTimestamps[0]);
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
          reason: 'global',
        };
      }
    }

    return { allowed: true };
  }

  function recordUploadAttempt(userId: string, provider: UploadProvider): void {
    const now = Date.now();
    const userKey = `${userId}:${provider}`;
    const limits = UPLOAD_LIMITS[provider];
    const recent = pruneOldTimestamps(
      userUploadTimestamps.get(userKey) ?? [],
      limits.dailyWindowMs,
      now
    );
    recent.push(now);
    userUploadTimestamps.set(userKey, recent);

    if (provider === 'thirdparty') {
      globalThirdPartyTimestamps = pruneOldTimestamps(
        globalThirdPartyTimestamps,
        24 * 60 * 60_000,
        now
      );
      globalThirdPartyTimestamps.push(now);
    }
  }

  function cleanupUploadCaches(): void {
    const now = Date.now();
    pruneImageUploadCaches();
    const maxWindow = 24 * 60 * 60_000;
    for (const [k, list] of userUploadTimestamps.entries()) {
      const kept = pruneOldTimestamps(list, maxWindow, now);
      if (kept.length === 0) {
        userUploadTimestamps.delete(k);
      } else {
        userUploadTimestamps.set(k, kept);
      }
    }
    globalThirdPartyTimestamps = pruneOldTimestamps(globalThirdPartyTimestamps, maxWindow, now);
  }
  setInterval(cleanupUploadCaches, 5 * 60_000).unref();

  function formatRateLimitMessage(
    locale: 'fr' | 'en',
    reason: 'inflight' | 'cooldown' | 'burst' | 'daily' | 'global',
    retryAfterSeconds: number
  ): string {
    if (locale === 'en') {
      if (reason === 'inflight') return 'Another upload is already in progress.';
      if (reason === 'global') {
        return `Free host upload quota temporarily reached. Please wait ${retryAfterSeconds}s or upload to Discord.`;
      }
      return `Upload limit reached to prevent spam. Please wait ${retryAfterSeconds}s before trying again.`;
    }
    if (reason === 'inflight') return 'Un envoi est déjà en cours. Patientez un instant.';
    if (reason === 'global') {
      return `Quota temporaire de l'hébergeur externe atteint. Patientez ${retryAfterSeconds} s ou utilisez Discord (#log-logoto).`;
    }
    return `Limite anti-spam atteinte. Veuillez patienter ${retryAfterSeconds} s avant d'envoyer une autre image.`;
  }

  // Upload helpers (detectImageMagic, uploadToThirdPartyHost, dedupe cache) live in ./imageUploadService.ts

  function uploadRateLimitMiddleware(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): void {
    const userId = req.discordSession?.user.id;
    if (!userId) {
      res.status(401).json({ error: 'Authentification requise.' });
      return;
    }
    const provider: UploadProvider = req.query.provider === 'discord' ? 'discord' : 'thirdparty';
    const reqLocale = req.query.locale === 'en' ? 'en' : 'fr';
    const check = checkUploadRateLimit(userId, provider);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSeconds));
      res.status(429).json({
        error: formatRateLimitMessage(reqLocale, check.reason, check.retryAfterSeconds),
        retryAfterSeconds: check.retryAfterSeconds,
      });
      return;
    }
    next();
  }

  app.post(
    '/api/dashboard/upload-image',
    requireDiscordAuth,
    uploadRateLimitMiddleware,
    (req, res, next) => {
      const reqLocale = req.query.locale === 'en' ? 'en' : 'fr';
      const contentLengthRaw = req.headers['content-length'];
      if (typeof contentLengthRaw === 'string') {
        const contentLength = Number(contentLengthRaw);
        if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES) {
          res.status(413).json({
            code: 'FILE_TOO_LARGE',
            error:
              reqLocale === 'en'
                ? `Image too large (max ${MAX_IMAGE_UPLOAD_MB} MB).`
                : `Image trop volumineuse (max ${MAX_IMAGE_UPLOAD_MB} Mo).`,
          });
          return;
        }
      }

      rawImageParser(req, res, (err) => {
        if (err) {
          const typedErr = err as { type?: string; status?: number };
          const isTooLarge = typedErr.type === 'entity.too.large' || typedErr.status === 413;
          if (isTooLarge) {
            res.status(413).json({
              code: 'FILE_TOO_LARGE',
              error:
                reqLocale === 'en'
                  ? `Image too large (max ${MAX_IMAGE_UPLOAD_MB} MB).`
                  : `Image trop volumineuse (max ${MAX_IMAGE_UPLOAD_MB} Mo).`,
            });
            return;
          }
          res.status(400).json({
            error:
              reqLocale === 'en'
                ? `Invalid or oversized file (max ${MAX_IMAGE_UPLOAD_MB} MB, PNG/JPG/GIF/WEBP).`
                : `Fichier invalide ou trop volumineux (max ${MAX_IMAGE_UPLOAD_MB} Mo, PNG/JPG/GIF/WEBP).`,
          });
          return;
        }
        next();
      });
    },
    async (req: AuthenticatedRequest, res) => {
      const session = req.discordSession!;
      const provider: UploadProvider = req.query.provider === 'discord' ? 'discord' : 'thirdparty';
      const reqLocale = req.query.locale === 'en' ? 'en' : 'fr';
      const userKey = `${session.user.id}:${provider}`;

      // Re-check just before acquiring in-flight lock to block parallel race requests
      const recheck = checkUploadRateLimit(session.user.id, provider);
      if (!recheck.allowed) {
        res.setHeader('Retry-After', String(recheck.retryAfterSeconds));
        res.status(429).json({
          error: formatRateLimitMessage(reqLocale, recheck.reason, recheck.retryAfterSeconds),
          retryAfterSeconds: recheck.retryAfterSeconds,
        });
        return;
      }

      activeUploadsByUser.add(userKey);
      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buf || buf.length === 0) {
          res.status(400).json({
            error: reqLocale === 'en' ? 'No image data received.' : 'Aucune donnée image reçue.',
          });
          return;
        }
        if (buf.length > MAX_UPLOAD_BYTES) {
          res.status(413).json({
            code: 'FILE_TOO_LARGE',
            error:
              reqLocale === 'en'
                ? `Image too large (max ${MAX_IMAGE_UPLOAD_MB} MB).`
                : `Image trop volumineuse (max ${MAX_IMAGE_UPLOAD_MB} Mo).`,
          });
          return;
        }

        const detected = detectImageMagic(buf);
        if (!detected) {
          res.status(400).json({
            error:
              reqLocale === 'en'
                ? 'Unsupported format. Use a PNG, JPG, GIF, or WEBP file.'
                : 'Format non supporté. Utilisez un fichier PNG, JPG, GIF ou WEBP.',
          });
          return;
        }

        // Pre-validate Discord target & permissions before invoking image moderation API
        let resolvedLogChannel: Awaited<ReturnType<typeof getGuildConfig>>['logChannel'] = null;
        if (provider === 'discord') {
          const guildId = typeof req.query.guildId === 'string' ? req.query.guildId.trim() : '';
          if (!/^\d{15,22}$/.test(guildId)) {
            res.status(400).json({ error: 'Identifiant de serveur Discord manquant ou invalide.' });
            return;
          }

          await refreshSessionGuildsIfNeeded(session);
          if (!session.guilds.some((g) => g.id === guildId)) {
            res.status(403).json({
              error: 'Permissions insuffisantes sur ce serveur Discord.',
            });
            return;
          }

          const client = getDiscordClient();
          if (!client || !client.isReady()) {
            res.status(503).json({ error: 'Le bot Discord est actuellement hors ligne.' });
            return;
          }

          const guild =
            client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
          if (!guild) {
            res.status(404).json({ error: "Logoto n'est pas présent sur ce serveur." });
            return;
          }

          const channelRes = await resolveGuildLogChannelForUpload(guild);
          if (!channelRes.ok) {
            if (channelRes.reason === 'no_log_channel') {
              res.status(400).json({
                error:
                  "Initialisez d'abord Logoto sur ce serveur (/setup) pour disposer du salon #log-logoto.",
              });
            } else {
              res.status(403).json({
                error: 'Le bot n’a pas la permission Joindre des fichiers dans #log-logoto.',
              });
            }
            return;
          }

          resolvedLogChannel = channelRes.channel;
        }

        const imageHash = createHash('sha256').update(buf).digest('hex');

        // Automated free image moderation (OpenAI omni-moderation-latest / Sightengine / Hugging Face)
        const moderation = await moderateUploadedImage(buf, detected.mime, imageHash);
        if (moderation.status === 'rejected') {
          if (!moderation.cached) {
            recordUploadAttempt(session.user.id, provider);
          }
          res.status(422).json({
            code: 'IMAGE_MODERATION_REJECTED',
            categories: moderation.categories,
            error: formatModerationRejectionMessage(reqLocale, moderation.categories),
          });
          return;
        }

        if (moderation.status === 'unavailable') {
          res.status(503).json({
            code: 'IMAGE_MODERATION_UNAVAILABLE',
            error:
              reqLocale === 'en'
                ? 'Automated image moderation is temporarily unavailable. Please try again later or paste an HTTPS link.'
                : "La modération automatique des images est momentanément indisponible. Réessayez plus tard ou collez un lien HTTPS.",
          });
          return;
        }

        const safeFilename = `logoto-${Date.now()}-${randomBytes(3).toString('hex')}.${detected.ext}`;

        if (provider === 'discord' && resolvedLogChannel) {
          recordUploadAttempt(session.user.id, 'discord');
          const uploaderLabel = session.user.globalName
            ? `${session.user.globalName} (@${session.user.username})`
            : `@${session.user.username}`;
          const discordRes = await uploadImageToDiscordChannel(
            resolvedLogChannel,
            buf,
            safeFilename,
            `Image upload par ${uploaderLabel} depuis le dashboard`
          );
          if (!discordRes.ok) {
            console.error('[Logoto] Discord image upload error:', discordRes.error);
            res.status(502).json({
              error: "Impossible d'envoyer l'image sur Discord.",
            });
            return;
          }

          res.json({
            url: discordRes.url,
            provider: 'discord',
            hostName: discordRes.hostName,
            isLixiod: false,
            moderationProvider: moderation.provider,
          });
          return;
        }

        // SHA-256 deduplication avoids re-uploading identical files to Lixiod/ImgBB/sxcu.net
        const cached = getCachedThirdPartyUpload(imageHash);
        if (cached) {
          const isLixiod = cached.hostName === 'Lixiod' || isLixiodImageUrl(cached.url);
          if (isLixiod) {
            recordLixiodUploadOwnership(
              cached.url,
              session.user.id,
              typeof req.query.guildId === 'string' ? req.query.guildId.trim() : undefined
            );
          }
          res.json({
            url: cached.url,
            provider: 'thirdparty',
            hostName: cached.hostName,
            isLixiod,
            deduplicated: true,
            moderationProvider: moderation.provider,
          });
          return;
        }

        try {
          recordUploadAttempt(session.user.id, 'thirdparty');
          const result = await uploadToThirdPartyHost(buf, safeFilename, detected.mime);
          setCachedThirdPartyUpload(imageHash, result.url, result.hostName);
          const isLixiod = result.hostName === 'Lixiod' || isLixiodImageUrl(result.url);
          if (isLixiod) {
            recordLixiodUploadOwnership(
              result.url,
              session.user.id,
              typeof req.query.guildId === 'string' ? req.query.guildId.trim() : undefined
            );
          }
          res.json({
            url: result.url,
            provider: 'thirdparty',
            hostName: result.hostName,
            isLixiod,
            moderationProvider: moderation.provider,
          });
        } catch (err) {
          console.warn('[Logoto] Third-party image upload error:', err);
          const retryWaitSec = getSxcuRetryWaitSeconds();
          res.status(502).json({
            code: 'THIRDPARTY_UNAVAILABLE',
            retryAfterSeconds: retryWaitSec,
            error:
              reqLocale === 'en'
                ? 'Third-party image host is temporarily unavailable. You can use Discord (#log-logoto) instead.'
                : "L'hébergeur tiers est momentanément indisponible. Vous pouvez utiliser l'envoi vers Discord (#log-logoto).",
          });
        }
      } finally {
        activeUploadsByUser.delete(userKey);
      }
    }
  );
}
