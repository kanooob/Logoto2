export type ModerationProviderName = 'omni-moderation' | 'sightengine' | 'huggingface';

export type ImageModerationResult =
  | {
      status: 'approved';
      provider: ModerationProviderName;
      cached?: boolean;
    }
  | {
      status: 'rejected';
      provider: ModerationProviderName;
      categories: string[];
      reason?: string;
      cached?: boolean;
    }
  | {
      status: 'unavailable';
      reason: 'not_configured' | 'upstream_error';
    };

interface CachedModerationEntry {
  status: 'approved' | 'rejected';
  provider: ModerationProviderName;
  categories: string[];
  reason?: string;
  expiresAt: number;
}

const MODERATION_CACHE_TTL_MS = 24 * 60 * 60_000;
const MODERATION_CACHE_MAX_ENTRIES = 500;
const DEFAULT_BACKOFF_MS = 5 * 60_000;
const HF_LOADING_BACKOFF_MS = 15_000;

const moderationCache = new Map<string, CachedModerationEntry>();
let openaiBackoffUntil = 0;
let sightengineBackoffUntil = 0;
let huggingfaceBackoffUntil = 0;
let missingConfigWarned = false;

function normalizeEnvSecret(raw?: string): string {
  if (!raw) return '';
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

function pruneModerationCache(now: number): void {
  for (const [hash, entry] of moderationCache.entries()) {
    if (entry.expiresAt <= now) {
      moderationCache.delete(hash);
    }
  }
}

function setModerationCache(
  imageHash: string,
  entry: Omit<CachedModerationEntry, 'expiresAt'>
): void {
  const now = Date.now();
  pruneModerationCache(now);
  if (moderationCache.size >= MODERATION_CACHE_MAX_ENTRIES) {
    const oldest = moderationCache.keys().next().value;
    if (oldest) moderationCache.delete(oldest);
  }
  moderationCache.set(imageHash, {
    ...entry,
    expiresAt: now + MODERATION_CACHE_TTL_MS,
  });
}

function extFromMime(mime: string): string {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    default:
      return 'png';
  }
}

/**
 * 1. OpenAI omni-moderation-latest (dedicated multimodal moderation endpoint, $0 / free)
 */
async function moderateWithOmniModeration(
  buf: Buffer,
  mime: string,
  apiKey: string
): Promise<ImageModerationResult> {
  try {
    const base64 = buf.toString('base64');
    const resp = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'omni-moderation-latest',
        input: [
          {
            type: 'image_url',
            image_url: {
              url: `data:${mime};base64,${base64}`,
            },
          },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (resp.status === 429) {
      const retryAfterSec = Number(resp.headers.get('retry-after') || '0');
      const backoffMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(10 * 60_000, Math.ceil(retryAfterSec * 1000))
          : DEFAULT_BACKOFF_MS;
      openaiBackoffUntil = Date.now() + backoffMs;
      console.warn('[Logoto] OpenAI omni-moderation rate-limited (429).');
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    if (resp.status === 401 || resp.status === 403) {
      openaiBackoffUntil = Date.now() + DEFAULT_BACKOFF_MS;
      console.warn(`[Logoto] OpenAI omni-moderation auth error (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    if (!resp.ok) {
      console.warn(`[Logoto] OpenAI omni-moderation failed (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const json = (await resp.json()) as {
      results?: Array<{
        flagged?: boolean;
        categories?: Record<string, boolean>;
      }>;
    };

    const first = json.results?.[0];
    if (!first || typeof first.flagged !== 'boolean') {
      console.warn('[Logoto] OpenAI omni-moderation returned unexpected payload.');
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const flaggedCategories = Object.entries(first.categories ?? {})
      .filter(([, isFlagged]) => isFlagged === true)
      .map(([cat]) => cat);

    if (first.flagged || flaggedCategories.length > 0) {
      return {
        status: 'rejected',
        provider: 'omni-moderation',
        categories: flaggedCategories.length > 0 ? flaggedCategories : ['inappropriate'],
      };
    }

    return {
      status: 'approved',
      provider: 'omni-moderation',
    };
  } catch (err) {
    console.warn(
      '[Logoto] OpenAI omni-moderation error:',
      err instanceof Error ? err.message : err
    );
    return { status: 'unavailable', reason: 'upstream_error' };
  }
}

/**
 * 2. Sightengine dedicated image moderation API (free tier: 2,000 ops/month)
 */
async function moderateWithSightengine(
  buf: Buffer,
  mime: string,
  apiUser: string,
  apiSecret: string
): Promise<ImageModerationResult> {
  try {
    const form = new FormData();
    form.append('media', new Blob([new Uint8Array(buf)], { type: mime }), `upload.${extFromMime(mime)}`);
    form.append('models', 'nudity-2.1,gore-2.0,self-harm,violence,offensive-2.0');
    form.append('api_user', apiUser);
    form.append('api_secret', apiSecret);

    const resp = await fetch('https://api.sightengine.com/1.0/check.json', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(20_000),
    });

    if (resp.status === 429 || resp.status === 401 || resp.status === 403) {
      sightengineBackoffUntil = Date.now() + DEFAULT_BACKOFF_MS;
      console.warn(`[Logoto] Sightengine error (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    if (!resp.ok) {
      console.warn(`[Logoto] Sightengine failed (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const json = (await resp.json()) as {
      status?: string;
      nudity?: {
        sexual_activity?: number;
        sexual_display?: number;
        erotica?: number;
        very_suggestive?: number;
      };
      gore?: { prob?: number };
      violence?: { prob?: number };
      'self-harm'?: { prob?: number };
      offensive?: {
        nazi?: number;
        supremacist?: number;
        terrorist?: number;
      };
    };

    if (json.status !== 'success') {
      console.warn('[Logoto] Sightengine returned non-success status.');
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const categories: string[] = [];
    const nudity = json.nudity;
    if (
      (nudity?.sexual_activity ?? 0) >= 0.5 ||
      (nudity?.sexual_display ?? 0) >= 0.5 ||
      (nudity?.erotica ?? 0) >= 0.65 ||
      (nudity?.very_suggestive ?? 0) >= 0.85
    ) {
      categories.push('sexual');
    }
    if ((json.gore?.prob ?? 0) >= 0.5) {
      categories.push('violence/graphic');
    }
    if ((json.violence?.prob ?? 0) >= 0.65) {
      categories.push('violence');
    }
    if ((json['self-harm']?.prob ?? 0) >= 0.5) {
      categories.push('self-harm');
    }
    const off = json.offensive;
    if (
      (off?.nazi ?? 0) >= 0.6 ||
      (off?.supremacist ?? 0) >= 0.6 ||
      (off?.terrorist ?? 0) >= 0.6
    ) {
      categories.push('hate');
    }

    if (categories.length > 0) {
      return {
        status: 'rejected',
        provider: 'sightengine',
        categories,
      };
    }

    return {
      status: 'approved',
      provider: 'sightengine',
    };
  } catch (err) {
    console.warn('[Logoto] Sightengine error:', err instanceof Error ? err.message : err);
    return { status: 'unavailable', reason: 'upstream_error' };
  }
}

/**
 * 3. Hugging Face free Inference API using dedicated Falconsai/nsfw_image_detection model
 */
async function moderateWithHuggingFace(
  buf: Buffer,
  mime: string,
  hfToken: string
): Promise<ImageModerationResult> {
  try {
    const resp = await fetch(
      'https://router.huggingface.co/hf-inference/models/Falconsai/nsfw_image_detection',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': mime,
        },
        body: new Uint8Array(buf),
        signal: AbortSignal.timeout(20_000),
      }
    );

    if (resp.status === 503) {
      huggingfaceBackoffUntil = Date.now() + HF_LOADING_BACKOFF_MS;
      console.warn('[Logoto] Hugging Face NSFW model loading (503).');
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    if (resp.status === 429 || resp.status === 401 || resp.status === 403) {
      huggingfaceBackoffUntil = Date.now() + DEFAULT_BACKOFF_MS;
      console.warn(`[Logoto] Hugging Face moderation error (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    if (!resp.ok) {
      console.warn(`[Logoto] Hugging Face moderation failed (${resp.status}).`);
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const predictions = (await resp.json()) as Array<{ label?: string; score?: number }>;
    if (!Array.isArray(predictions) || predictions.length === 0) {
      console.warn('[Logoto] Hugging Face moderation returned unexpected payload.');
      return { status: 'unavailable', reason: 'upstream_error' };
    }

    const nsfwEntry = predictions.find(
      (p) => typeof p.label === 'string' && p.label.toLowerCase() === 'nsfw'
    );
    if (nsfwEntry && typeof nsfwEntry.score === 'number' && nsfwEntry.score >= 0.7) {
      return {
        status: 'rejected',
        provider: 'huggingface',
        categories: ['sexual'],
      };
    }

    return {
      status: 'approved',
      provider: 'huggingface',
    };
  } catch (err) {
    console.warn('[Logoto] Hugging Face moderation error:', err instanceof Error ? err.message : err);
    return { status: 'unavailable', reason: 'upstream_error' };
  }
}

export async function moderateUploadedImage(
  buf: Buffer,
  mime: string,
  imageHash: string
): Promise<ImageModerationResult> {
  const now = Date.now();
  const cached = moderationCache.get(imageHash);
  if (cached && cached.expiresAt > now) {
    if (cached.status === 'approved') {
      return {
        status: 'approved',
        provider: cached.provider,
        cached: true,
      };
    }
    return {
      status: 'rejected',
      provider: cached.provider,
      categories: cached.categories,
      reason: cached.reason,
      cached: true,
    };
  }

  const openaiKey = normalizeEnvSecret(process.env.OPENAI_API_KEY);
  const sightengineUser = normalizeEnvSecret(process.env.SIGHTENGINE_API_USER);
  const sightengineSecret = normalizeEnvSecret(process.env.SIGHTENGINE_API_SECRET);
  const hfToken = normalizeEnvSecret(process.env.HF_TOKEN || process.env.HUGGINGFACE_API_KEY);

  const hasSightengine = Boolean(sightengineUser && sightengineSecret);

  if (!openaiKey && !hasSightengine && !hfToken) {
    if (!missingConfigWarned) {
      missingConfigWarned = true;
      console.warn(
        '[Logoto] Image moderation is not configured. Set OPENAI_API_KEY (free omni-moderation-latest), SIGHTENGINE_API_USER + SIGHTENGINE_API_SECRET, or HF_TOKEN.'
      );
    }
    return { status: 'unavailable', reason: 'not_configured' };
  }

  // 1. OpenAI omni-moderation-latest (dedicated free moderation endpoint)
  if (openaiKey && Date.now() >= openaiBackoffUntil) {
    const omniRes = await moderateWithOmniModeration(buf, mime, openaiKey);
    if (omniRes.status === 'approved' || omniRes.status === 'rejected') {
      setModerationCache(imageHash, {
        status: omniRes.status,
        provider: omniRes.provider,
        categories: omniRes.status === 'rejected' ? omniRes.categories : [],
        reason: omniRes.status === 'rejected' ? omniRes.reason : undefined,
      });
      return omniRes;
    }
  }

  // 2. Sightengine dedicated moderation API (free tier)
  if (hasSightengine && Date.now() >= sightengineBackoffUntil) {
    const seRes = await moderateWithSightengine(buf, mime, sightengineUser, sightengineSecret);
    if (seRes.status === 'approved' || seRes.status === 'rejected') {
      setModerationCache(imageHash, {
        status: seRes.status,
        provider: seRes.provider,
        categories: seRes.status === 'rejected' ? seRes.categories : [],
        reason: seRes.status === 'rejected' ? seRes.reason : undefined,
      });
      return seRes;
    }
  }

  // 3. Hugging Face Inference API (Falconsai/nsfw_image_detection, free tier)
  if (hfToken && Date.now() >= huggingfaceBackoffUntil) {
    const hfRes = await moderateWithHuggingFace(buf, mime, hfToken);
    if (hfRes.status === 'approved' || hfRes.status === 'rejected') {
      setModerationCache(imageHash, {
        status: hfRes.status,
        provider: hfRes.provider,
        categories: hfRes.status === 'rejected' ? hfRes.categories : [],
        reason: hfRes.status === 'rejected' ? hfRes.reason : undefined,
      });
      return hfRes;
    }
  }

  return { status: 'unavailable', reason: 'upstream_error' };
}

export function formatModerationRejectionMessage(
  locale: 'fr' | 'en',
  categories: string[]
): string {
  const normalized = categories.map((c) => c.toLowerCase());
  const frTags = new Set<string>();
  const enTags = new Set<string>();

  for (const cat of normalized) {
    if (cat.includes('minor')) {
      frTags.add('exploitation/sexualisation de mineurs');
      enTags.add('minor safety');
    } else if (cat.includes('sexual') || cat.includes('nsfw')) {
      frTags.add('contenu sexuel ou nudité');
      enTags.add('sexual content or nudity');
    } else if (cat.includes('violence') || cat.includes('gore')) {
      frTags.add('violence ou contenu choquant');
      enTags.add('graphic violence');
    } else if (cat.includes('self-harm') || cat.includes('self_harm')) {
      frTags.add('automutilation');
      enTags.add('self-harm');
    } else if (cat.includes('hate') || cat.includes('harassment')) {
      frTags.add('haine ou harcèlement');
      enTags.add('hate or harassment');
    } else if (cat.includes('illicit')) {
      frTags.add('contenu illicite');
      enTags.add('illicit content');
    }
  }

  if (locale === 'en') {
    const detail = enTags.size > 0 ? `: ${Array.from(enTags).join(', ')}` : '';
    return `Image rejected by automated moderation (inappropriate content detected${detail}).`;
  }

  const detail = frTags.size > 0 ? ` : ${Array.from(frTags).join(', ')}` : '';
  return `Image refusée par la modération automatique (contenu inapproprié détecté${detail}).`;
}
