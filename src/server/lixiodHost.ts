import path from 'node:path';
import { isSafeImageUrl } from '../bot/utils/validators.js';

export const LIXIOD_BASE_URL = 'https://data.lixiod.fr.eu.org';
const LIXIOD_HOST = new URL(LIXIOD_BASE_URL).hostname.toLowerCase();

export interface LixiodFileEntry {
  path: string;
  name?: string;
  size?: number;
  url?: string;
}

export type LixiodUploadResult =
  | { ok: true; url: string; path: string }
  | {
      ok: false;
      status?: number;
      reason: string;
      backoffMs?: number;
    };

export interface LixiodDeleteResult {
  ok: boolean;
  status: number;
  deletedPath: string;
}

function sanitizeImageFilename(filename: string): string {
  const base = path.posix.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') {
    return `logoto-${Date.now()}.png`;
  }
  return base;
}

export function sanitizeLixiodRelativePath(relativePath: string): string | null {
  const cleaned = relativePath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\\')) return null;
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    return null;
  }
  return segments.map((s) => encodeURIComponent(s)).join('/');
}

function resolveLixiodUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed, LIXIOD_BASE_URL).toString();
  } catch {
    return '';
  }
}

export function isLixiodImageUrl(rawUrl: string): boolean {
  if (!isSafeImageUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === LIXIOD_HOST;
  } catch {
    return false;
  }
}

export function extractLixiodRelativePath(rawUrlOrPath: string): string | null {
  const trimmed = rawUrlOrPath.trim();
  if (!trimmed) return null;

  let candidatePath = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    if (!isLixiodImageUrl(trimmed)) return null;
    try {
      const parsed = new URL(trimmed);
      candidatePath = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  }

  candidatePath = candidatePath.replace(/^\/+/, '');
  for (const prefix of ['api/v1/files/', 'files/', 'cdn/']) {
    if (candidatePath.startsWith(prefix)) {
      candidatePath = candidatePath.slice(prefix.length);
      break;
    }
  }

  return sanitizeLixiodRelativePath(candidatePath);
}

async function isPublicImageReachable(url: string): Promise<boolean> {
  if (!isSafeImageUrl(url)) return false;
  try {
    const headResp = await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(5_000),
    });
    if (headResp.ok) {
      const ct = (headResp.headers.get('content-type') || '').toLowerCase();
      return !ct || ct.startsWith('image/') || ct === 'application/octet-stream';
    }
    if (headResp.status === 405) {
      const getResp = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
      if (getResp.ok || getResp.status === 206) {
        const ct = (getResp.headers.get('content-type') || '').toLowerCase();
        await getResp.body?.cancel().catch(() => undefined);
        return !ct || ct.startsWith('image/') || ct === 'application/octet-stream';
      }
      await getResp.body?.cancel().catch(() => undefined);
    }
    return false;
  } catch {
    return false;
  }
}

function extractUrlFromPayload(rawBody: string): { explicitUrl: string; relPath: string } {
  const trimmed = rawBody.trim();
  if (!trimmed) return { explicitUrl: '', relPath: '' };

  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return { explicitUrl: resolveLixiodUrl(trimmed), relPath: '' };
  }

  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return { explicitUrl: '', relPath: '' };
    }

    const nestedData =
      parsed.data && typeof parsed.data === 'object'
        ? (parsed.data as Record<string, unknown>)
        : null;
    const nestedFile =
      parsed.file && typeof parsed.file === 'object'
        ? (parsed.file as Record<string, unknown>)
        : null;

    const urlCandidates = [
      parsed.url,
      parsed.publicUrl,
      parsed.public_url,
      parsed.downloadUrl,
      parsed.download_url,
      parsed.link,
      nestedData?.url,
      nestedData?.publicUrl,
      nestedData?.public_url,
      nestedFile?.url,
      nestedFile?.publicUrl,
      nestedFile?.public_url,
    ];

    for (const candidate of urlCandidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveLixiodUrl(candidate);
        if (resolved) {
          return { explicitUrl: resolved, relPath: '' };
        }
      }
    }

    const pathCandidates = [
      parsed.path,
      parsed.key,
      parsed.filePath,
      parsed.file_path,
      nestedData?.path,
      nestedData?.key,
      nestedFile?.path,
      nestedFile?.key,
    ];

    for (const candidate of pathCandidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return { explicitUrl: '', relPath: candidate.trim().replace(/^\/+/, '') };
      }
    }
  } catch {
    // Non-JSON response
  }

  return { explicitUrl: '', relPath: '' };
}

export async function uploadToLixiod(
  buf: Buffer,
  filename: string,
  mime: string,
  apiKey: string
): Promise<LixiodUploadResult> {
  const cleanName = sanitizeImageFilename(filename);
  const encodedName = encodeURIComponent(cleanName);
  const uploadRelPath = `images/${encodedName}`;
  const endpoint = `${LIXIOD_BASE_URL}/api/v1/files/${uploadRelPath}`;

  try {
    const resp = await fetch(endpoint, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': mime,
      },
      body: new Uint8Array(buf),
      signal: AbortSignal.timeout(30_000),
    });

    if (resp.status === 429) {
      const retryAfterSec = Number(resp.headers.get('retry-after') || '0');
      const backoffMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(10 * 60_000, Math.ceil(retryAfterSec * 1000))
          : 5 * 60_000;
      return { ok: false, status: 429, reason: 'Lixiod:429', backoffMs };
    }

    if (resp.status === 401 || resp.status === 403) {
      return {
        ok: false,
        status: resp.status,
        reason: `Lixiod:${resp.status}`,
        backoffMs: 5 * 60_000,
      };
    }

    if (!resp.ok) {
      return { ok: false, status: resp.status, reason: `Lixiod:${resp.status}` };
    }

    const locationHeader = resp.headers.get('location');
    if (locationHeader) {
      const resolvedLoc = resolveLixiodUrl(locationHeader);
      if (isSafeImageUrl(resolvedLoc)) {
        return { ok: true, url: resolvedLoc, path: uploadRelPath };
      }
    }

    const rawBody = await resp.text().catch(() => '');
    const { explicitUrl, relPath } = extractUrlFromPayload(rawBody);

    if (explicitUrl && isSafeImageUrl(explicitUrl)) {
      return { ok: true, url: explicitUrl, path: uploadRelPath };
    }

    const fallbackCandidates: string[] = [];
    if (relPath) {
      const safeRel = sanitizeLixiodRelativePath(relPath);
      if (safeRel) {
        fallbackCandidates.push(`${LIXIOD_BASE_URL}/${safeRel}`);
        if (!safeRel.startsWith('files/')) {
          fallbackCandidates.push(`${LIXIOD_BASE_URL}/files/${safeRel}`);
        }
      }
    }
    fallbackCandidates.push(
      `${LIXIOD_BASE_URL}/images/${encodedName}`,
      `${LIXIOD_BASE_URL}/files/images/${encodedName}`,
      `${LIXIOD_BASE_URL}/cdn/images/${encodedName}`
    );

    const uniqueCandidates = [...new Set(fallbackCandidates)];
    for (const candidate of uniqueCandidates) {
      if (await isPublicImageReachable(candidate)) {
        return { ok: true, url: candidate, path: uploadRelPath };
      }
    }

    return { ok: false, reason: 'Lixiod:invalid-response' };
  } catch {
    return { ok: false, reason: 'Lixiod:network' };
  }
}

export async function listLixiodFiles(apiKey: string): Promise<LixiodFileEntry[]> {
  const resp = await fetch(`${LIXIOD_BASE_URL}/api/v1/files`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    throw new Error(`Lixiod list failed (${resp.status})`);
  }

  const json = (await resp.json().catch(() => null)) as unknown;
  const list = Array.isArray(json)
    ? json
    : json && typeof json === 'object' && Array.isArray((json as { files?: unknown }).files)
      ? (json as { files: unknown[] }).files
      : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      path: typeof item.path === 'string' ? item.path : String(item.name ?? ''),
      name: typeof item.name === 'string' ? item.name : undefined,
      size: typeof item.size === 'number' ? item.size : undefined,
      url: typeof item.url === 'string' ? resolveLixiodUrl(item.url) : undefined,
    }))
    .filter((entry) => Boolean(entry.path));
}

export async function deleteLixiodFile(
  relativePathOrUrl: string,
  apiKey: string
): Promise<LixiodDeleteResult> {
  const safePath = extractLixiodRelativePath(relativePathOrUrl);
  if (!safePath) {
    throw new Error('Invalid Lixiod file path.');
  }

  const candidates = [safePath];
  if (!safePath.startsWith('images/')) {
    candidates.push(`images/${safePath}`);
  }

  let lastStatus = 500;
  for (const candidate of candidates) {
    const resp = await fetch(`${LIXIOD_BASE_URL}/api/v1/files/${candidate}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(15_000),
    });
    lastStatus = resp.status;
    if (resp.ok) {
      return { ok: true, status: resp.status, deletedPath: candidate };
    }
    if (resp.status !== 404) {
      return { ok: false, status: resp.status, deletedPath: candidate };
    }
  }

  return { ok: false, status: lastStatus, deletedPath: candidates[0] };
}
