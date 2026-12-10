import { createHash, randomBytes } from 'node:crypto';
import { AttachmentBuilder, PermissionsBitField, type Guild, type TextChannel } from 'discord.js';
import { getGuildConfig } from '../bot/services/guildConfigService.js';
import { isSafeImageUrl } from '../bot/utils/validators.js';
import { BOT_VERSION } from '../shared/version.js';
import { moderateUploadedImage, type ModerationProviderName } from './imageModeration.js';
import {
  extractLixiodRelativePath,
  isLixiodImageUrl,
  uploadToLixiod,
} from './lixiodHost.js';

export type ImageSourceKind = 'lixiod' | 'discord' | 'external';

const DEDUPE_TTL_MS = 24 * 60 * 60_000;
const DEDUPE_MAX_ENTRIES = 300;
const LIXIOD_OWNER_TTL_MS = 24 * 60 * 60_000;
const LIXIOD_OWNER_MAX_ENTRIES = 1000;
const IMGBB_BACKOFF_MS = 10 * 60_000;
const SXCU_DEFAULT_BACKOFF_MS = 60_000;

let lixiodBackoffUntil = 0;
let imgbbBackoffUntil = 0;
let sxcuBackoffUntil = 0;

const thirdPartyDedupeCache = new Map<
  string,
  { url: string; hostName: string; expiresAt: number }
>();

const lixiodUploadOwners = new Map<
  string,
  { userId: string; guildId?: string; expiresAt: number }
>();

export function normalizeEnvSecret(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

export function getLixiodApiKey(): string {
  return normalizeEnvSecret(process.env.LIXIOD_API_KEY);
}

export function detectImageMagic(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // GIF: GIF87a / GIF89a
  const gifHeader = buf.subarray(0, 6).toString('ascii');
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return { ext: 'gif', mime: 'image/gif' };
  }
  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export function classifyImageSource(rawUrl: string): ImageSourceKind {
  if (isLixiodImageUrl(rawUrl)) return 'lixiod';
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host === 'cdn.discordapp.com' || host === 'media.discordapp.net') {
      return 'discord';
    }
  } catch {
    // Fallback
  }
  return 'external';
}

export function pruneImageUploadCaches(): void {
  const now = Date.now();
  for (const [k, entry] of thirdPartyDedupeCache.entries()) {
    if (entry.expiresAt <= now) {
      thirdPartyDedupeCache.delete(k);
    }
  }
  for (const [k, entry] of lixiodUploadOwners.entries()) {
    if (entry.expiresAt <= now) {
      lixiodUploadOwners.delete(k);
    }
  }
}

export function recordLixiodUploadOwnership(
  url: string,
  userId: string,
  guildId?: string
): void {
  const key = extractLixiodRelativePath(url);
  if (!key) return;
  pruneImageUploadCaches();
  if (lixiodUploadOwners.size >= LIXIOD_OWNER_MAX_ENTRIES) {
    const oldest = lixiodUploadOwners.keys().next().value;
    if (oldest) lixiodUploadOwners.delete(oldest);
  }
  lixiodUploadOwners.set(key, {
    userId,
    guildId,
    expiresAt: Date.now() + LIXIOD_OWNER_TTL_MS,
  });
}

export function isUserLixiodUploadOwner(url: string, userId: string): boolean {
  const key = extractLixiodRelativePath(url);
  if (!key) return false;
  const entry = lixiodUploadOwners.get(key);
  if (!entry) return false;
  if (entry.expiresAt <= Date.now()) {
    lixiodUploadOwners.delete(key);
    return false;
  }
  return entry.userId === userId;
}

export function evictThirdPartyDedupeByUrl(url: string): void {
  const targetPath = extractLixiodRelativePath(url);
  for (const [hash, entry] of thirdPartyDedupeCache.entries()) {
    if (entry.url === url || (targetPath && extractLixiodRelativePath(entry.url) === targetPath)) {
      thirdPartyDedupeCache.delete(hash);
    }
  }
  if (targetPath) {
    lixiodUploadOwners.delete(targetPath);
  }
}

export function getCachedThirdPartyUpload(
  imageHash: string
): { url: string; hostName: string } | null {
  const cached = thirdPartyDedupeCache.get(imageHash);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    thirdPartyDedupeCache.delete(imageHash);
    return null;
  }
  return { url: cached.url, hostName: cached.hostName };
}

export function setCachedThirdPartyUpload(
  imageHash: string,
  url: string,
  hostName: string
): void {
  if (thirdPartyDedupeCache.size >= DEDUPE_MAX_ENTRIES) {
    const oldestKey = thirdPartyDedupeCache.keys().next().value;
    if (oldestKey) thirdPartyDedupeCache.delete(oldestKey);
  }
  thirdPartyDedupeCache.set(imageHash, {
    url,
    hostName,
    expiresAt: Date.now() + DEDUPE_TTL_MS,
  });
}

export function getSxcuRetryWaitSeconds(): number | undefined {
  if (sxcuBackoffUntil > Date.now()) {
    return Math.max(1, Math.ceil((sxcuBackoffUntil - Date.now()) / 1000));
  }
  return undefined;
}

export async function uploadToThirdPartyHost(
  buf: Buffer,
  filename: string,
  mime: string
): Promise<{ url: string; hostName: string }> {
  const failures: string[] = [];

  // 1. Lixiod (data.lixiod.fr.eu.org, if LIXIOD_API_KEY is configured)
  const lixiodKey = getLixiodApiKey();
  if (lixiodKey) {
    if (Date.now() >= lixiodBackoffUntil) {
      const lixiodRes = await uploadToLixiod(buf, filename, mime, lixiodKey);
      if (lixiodRes.ok) {
        return { url: lixiodRes.url, hostName: 'Lixiod' };
      }
      failures.push(lixiodRes.reason);
      if (lixiodRes.backoffMs) {
        lixiodBackoffUntil = Date.now() + lixiodRes.backoffMs;
      }
      console.warn(`[Logoto] Lixiod upload failed (${lixiodRes.reason}).`);
    } else {
      failures.push('Lixiod:backoff');
    }
  }

  // 2. ImgBB (if IMGBB_API_KEY is configured)
  const imgbbKey = normalizeEnvSecret(process.env.IMGBB_API_KEY);
  if (imgbbKey && Date.now() >= imgbbBackoffUntil) {
    try {
      const form = new FormData();
      form.append('image', new Blob([new Uint8Array(buf)], { type: mime }), filename);
      form.append('name', filename.replace(/\.[^.]+$/, ''));

      const resp = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(imgbbKey)}`,
        {
          method: 'POST',
          body: form,
          signal: AbortSignal.timeout(30_000),
        }
      );

      if (resp.status === 429) {
        imgbbBackoffUntil = Date.now() + IMGBB_BACKOFF_MS;
        failures.push('ImgBB:429');
        console.warn('[Logoto] ImgBB rate-limited (429); backing off 10m.');
      } else if (resp.ok) {
        const json = (await resp.json()) as {
          success?: boolean;
          data?: { image?: { url?: string }; url?: string; display_url?: string };
        };
        const url = (
          json.data?.image?.url ||
          json.data?.url ||
          json.data?.display_url ||
          ''
        ).trim();
        if (json.success && isSafeImageUrl(url)) {
          return { url, hostName: 'ImgBB' };
        }
        failures.push('ImgBB:invalid-response');
        console.warn('[Logoto] ImgBB returned unexpected payload.');
      } else {
        const errText = (await resp.text().catch(() => '')).toLowerCase();
        failures.push(`ImgBB:${resp.status}`);
        if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
          if (
            errText.includes('rate') ||
            errText.includes('limit') ||
            errText.includes('flood') ||
            errText.includes('spam') ||
            errText.includes('invalid api') ||
            errText.includes('expired')
          ) {
            imgbbBackoffUntil = Date.now() + IMGBB_BACKOFF_MS;
          }
        }
        console.warn(`[Logoto] ImgBB upload failed (${resp.status}).`);
      }
    } catch (err) {
      failures.push('ImgBB:network');
      console.warn('[Logoto] ImgBB upload error:', err instanceof Error ? err.message : err);
    }
  }

  // 3. Freeimage.host (if FREEIMAGE_API_KEY is configured)
  const freeimageKey = normalizeEnvSecret(process.env.FREEIMAGE_API_KEY);
  if (freeimageKey) {
    try {
      const freeForm = new FormData();
      freeForm.append('key', freeimageKey);
      freeForm.append('action', 'upload');
      freeForm.append('source', new Blob([new Uint8Array(buf)], { type: mime }), filename);
      freeForm.append('format', 'json');

      const freeResp = await fetch('https://freeimage.host/api/1/upload', {
        method: 'POST',
        body: freeForm,
        signal: AbortSignal.timeout(25_000),
      });
      if (freeResp.ok) {
        const freeJson = (await freeResp.json()) as {
          status_code?: number;
          image?: { url?: string; display_url?: string };
        };
        const url = (freeJson.image?.url || freeJson.image?.display_url || '').trim();
        if (freeJson.status_code === 200 && isSafeImageUrl(url)) {
          return { url, hostName: 'Freeimage.host' };
        }
      }
      failures.push(`Freeimage:${freeResp.status}`);
    } catch {
      failures.push('Freeimage:network');
    }
  }

  // 4. Imgur (if IMGUR_CLIENT_ID is configured)
  const imgurClientId = normalizeEnvSecret(process.env.IMGUR_CLIENT_ID);
  if (imgurClientId) {
    try {
      const imgurForm = new FormData();
      imgurForm.append('image', new Blob([new Uint8Array(buf)], { type: mime }), filename);
      imgurForm.append('type', 'file');
      const imgurResp = await fetch('https://api.imgur.com/3/image', {
        method: 'POST',
        headers: { Authorization: `Client-ID ${imgurClientId}` },
        body: imgurForm,
        signal: AbortSignal.timeout(25_000),
      });
      if (imgurResp.ok) {
        const imgurJson = (await imgurResp.json()) as {
          success?: boolean;
          data?: { link?: string };
        };
        const url = (imgurJson.data?.link || '').trim();
        if (imgurJson.success && isSafeImageUrl(url)) {
          return { url, hostName: 'Imgur' };
        }
      }
      failures.push(`Imgur:${imgurResp.status}`);
    } catch {
      failures.push('Imgur:network');
    }
  }

  // 5. sxcu.net (free, permanent, no API key required; respects 4/min rate limit)
  if (Date.now() >= sxcuBackoffUntil) {
    try {
      const sxcuForm = new FormData();
      sxcuForm.append('file', new Blob([new Uint8Array(buf)], { type: mime }), filename);
      sxcuForm.append('noembed', '1');

      const sxcuResp = await fetch('https://sxcu.net/api/files/create', {
        method: 'POST',
        headers: { 'User-Agent': `LogotoBot/${BOT_VERSION}` },
        body: sxcuForm,
        signal: AbortSignal.timeout(25_000),
      });

      const remaining = sxcuResp.headers.get('x-ratelimit-remaining');
      const resetAfterSec = Number(
        sxcuResp.headers.get('x-ratelimit-reset-after') ||
          sxcuResp.headers.get('retry-after') ||
          '0'
      );
      if (sxcuResp.status === 429 || remaining === '0') {
        const waitMs =
          Number.isFinite(resetAfterSec) && resetAfterSec > 0
            ? Math.min(5 * 60_000, Math.ceil(resetAfterSec * 1000))
            : SXCU_DEFAULT_BACKOFF_MS;
        sxcuBackoffUntil = Date.now() + waitMs;
      }

      if (sxcuResp.ok) {
        const sxcuJson = (await sxcuResp.json()) as { url?: string };
        const url = typeof sxcuJson.url === 'string' ? sxcuJson.url.trim() : '';
        if (isSafeImageUrl(url)) {
          return { url, hostName: 'sxcu.net' };
        }
        failures.push('sxcu:invalid-response');
      } else {
        failures.push(`sxcu:${sxcuResp.status}`);
      }
    } catch {
      failures.push('sxcu:network');
    }
  } else {
    failures.push('sxcu:backoff');
  }

  // 6. Catbox.moe fallback
  try {
    const form = new FormData();
    form.append('reqtype', 'fileupload');
    form.append('fileToUpload', new Blob([new Uint8Array(buf)], { type: mime }), filename);

    const resp = await fetch('https://catbox.moe/user/api.php', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
    if (resp.ok) {
      const text = (await resp.text()).trim();
      if (isSafeImageUrl(text)) {
        return { url: text, hostName: 'Catbox' };
      }
    }
    failures.push(`Catbox:${resp.status}`);
  } catch {
    failures.push('Catbox:network');
  }

  throw new Error(`Third-party image hosts unavailable (${failures.join(', ') || 'none'}).`);
}

export async function resolveGuildLogChannelForUpload(
  guild: Guild
): Promise<{ ok: true; channel: TextChannel } | { ok: false; reason: 'no_log_channel' | 'missing_perms' }> {
  await guild.channels.fetch().catch(() => null);
  const cfg = await getGuildConfig(guild);
  if (!cfg.logChannel) {
    return { ok: false, reason: 'no_log_channel' };
  }
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const perms = me ? cfg.logChannel.permissionsFor(me) : null;
  if (
    !perms?.has(PermissionsBitField.Flags.ViewChannel) ||
    !perms?.has(PermissionsBitField.Flags.SendMessages) ||
    !perms?.has(PermissionsBitField.Flags.AttachFiles)
  ) {
    return { ok: false, reason: 'missing_perms' };
  }
  return { ok: true, channel: cfg.logChannel };
}

export async function uploadImageToDiscordChannel(
  channel: TextChannel,
  buf: Buffer,
  filename: string,
  contentText: string
): Promise<{ ok: true; url: string; hostName: string } | { ok: false; error: string }> {
  try {
    const attachment = new AttachmentBuilder(buf, { name: filename });
    const sent = await channel.send({
      content: contentText,
      files: [attachment],
      allowedMentions: { parse: [] },
    });
    const uploadedUrl = sent.attachments.first()?.url ?? '';
    if (!isSafeImageUrl(uploadedUrl)) {
      return { ok: false, error: 'Discord did not return a valid URL.' };
    }
    return {
      ok: true,
      url: uploadedUrl,
      hostName: `#${channel.name}`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Discord upload failed',
    };
  }
}

export type DiscordSettingsImageUploadResult =
  | {
      ok: true;
      url: string;
      hostName: string;
      provider: 'thirdparty' | 'discord';
      moderationProvider?: ModerationProviderName;
    }
  | {
      ok: false;
      reason: 'invalid_format' | 'moderation_rejected' | 'moderation_unavailable' | 'upload_failed';
      categories?: string[];
    };

export async function uploadImageFromDiscordSettings(params: {
  guild: Guild;
  userId: string;
  uploaderTag: string;
  buf: Buffer;
}): Promise<DiscordSettingsImageUploadResult> {
  const detected = detectImageMagic(params.buf);
  if (!detected) {
    return { ok: false, reason: 'invalid_format' };
  }

  const imageHash = createHash('sha256').update(params.buf).digest('hex');
  const moderation = await moderateUploadedImage(params.buf, detected.mime, imageHash);
  if (moderation.status === 'rejected') {
    return {
      ok: false,
      reason: 'moderation_rejected',
      categories: moderation.categories,
    };
  }

  const safeFilename = `logoto-${Date.now()}-${randomBytes(3).toString('hex')}.${detected.ext}`;

  if (moderation.status === 'approved') {
    const cached = getCachedThirdPartyUpload(imageHash);
    if (cached) {
      if (isLixiodImageUrl(cached.url)) {
        recordLixiodUploadOwnership(cached.url, params.userId, params.guild.id);
      }
      return {
        ok: true,
        url: cached.url,
        hostName: cached.hostName,
        provider: 'thirdparty',
        moderationProvider: moderation.provider,
      };
    }

    try {
      const thirdParty = await uploadToThirdPartyHost(params.buf, safeFilename, detected.mime);
      setCachedThirdPartyUpload(imageHash, thirdParty.url, thirdParty.hostName);
      if (thirdParty.hostName === 'Lixiod' || isLixiodImageUrl(thirdParty.url)) {
        recordLixiodUploadOwnership(thirdParty.url, params.userId, params.guild.id);
      }
      return {
        ok: true,
        url: thirdParty.url,
        hostName: thirdParty.hostName,
        provider: 'thirdparty',
        moderationProvider: moderation.provider,
      };
    } catch (err) {
      console.warn('[Logoto] Discord /settings third-party upload failed, falling back to #log-logoto:', err);
    }
  }

  // Fallback to #log-logoto on the user's own Discord server
  const channelRes = await resolveGuildLogChannelForUpload(params.guild);
  if (!channelRes.ok) {
    return {
      ok: false,
      reason: moderation.status === 'unavailable' ? 'moderation_unavailable' : 'upload_failed',
    };
  }

  const discordRes = await uploadImageToDiscordChannel(
    channelRes.channel,
    params.buf,
    safeFilename,
    `Image upload par ${params.uploaderTag} depuis /settings`
  );
  if (!discordRes.ok) {
    return { ok: false, reason: 'upload_failed' };
  }

  return {
    ok: true,
    url: discordRes.url,
    hostName: discordRes.hostName,
    provider: 'discord',
  };
}
