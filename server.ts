import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Client } from 'discord.js';
import express from 'express';
import { startDiscordBot } from './src/bot/client.js';
import {
  botStartedAtUnix,
  drainScheduler,
  stopScheduler,
} from './src/bot/services/schedulerService.js';
import { registerDiscordAuthRoutes } from './src/server/auth.js';
import { registerDashboardRoutes } from './src/server/dashboardRoutes.js';
import { getSiteOriginFromRequest } from './src/server/siteDomain.js';
import { SITEMAP_ROUTE_PAIRS, injectSeoIntoHtml } from './src/shared/seo.js';
import { BOT_VERSION } from './src/shared/version.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '1mb' }));

const currentFilePath = fileURLToPath(import.meta.url);
const currentFileDir = path.dirname(currentFilePath);
const isBundledServer =
  path.basename(currentFilePath) === 'server.js' &&
  path.basename(currentFileDir) === 'dist';
const isProduction = process.env.NODE_ENV === 'production' || isBundledServer;

const defaultPort = isProduction ? 10000 : 3000;
const parsedPort = Number(process.env.PORT);
const port =
  Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
    ? parsedPort
    : defaultPort;
const host = process.env.HOST?.trim() || '0.0.0.0';
const distDir = isBundledServer
  ? currentFileDir
  : path.resolve(process.cwd(), 'dist');

let discordClient: Client | null = null;
let shuttingDown = false;

const TELEMETRY_ONLINE_CACHE_MS = 60_000;
const TELEMETRY_OFFLINE_CACHE_MS = 5_000;

interface TelemetrySnapshot {
  ready: boolean;
  guildCount: number | null;
  pingMs: number | null;
  clientId: string;
  cachedAtIso: string;
  expiresAt: number;
}

let telemetryCache: TelemetrySnapshot | null = null;

function getCachedTelemetry(): TelemetrySnapshot {
  const now = Date.now();
  const readyNow = Boolean(discordClient?.isReady());

  if (
    telemetryCache &&
    now < telemetryCache.expiresAt &&
    telemetryCache.ready === readyNow
  ) {
    return telemetryCache;
  }

  const guildCount =
    readyNow && discordClient ? discordClient.guilds.cache.size : null;
  const pingMs =
    readyNow && discordClient
      ? Math.max(0, Math.round(discordClient.ws.ping))
      : null;
  const clientId =
    process.env.CLIENT_ID?.trim() ||
    discordClient?.user?.id ||
    '1431383390162124920';

  telemetryCache = {
    ready: readyNow,
    guildCount,
    pingMs,
    clientId,
    cachedAtIso: new Date(now).toISOString(),
    expiresAt: now + (readyNow ? TELEMETRY_ONLINE_CACHE_MS : TELEMETRY_OFFLINE_CACHE_MS),
  };

  return telemetryCache;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

app.get('/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ready = Boolean(discordClient?.isReady());
  res.status(ready ? 200 : 503).json({
    status: ready ? 'online' : 'offline',
    discordReady: ready,
  });
});

app.get('/api/stats', (_req, res) => {
  const snap = getCachedTelemetry();
  res.setHeader(
    'Cache-Control',
    snap.ready ? 'public, max-age=60, stale-while-revalidate=30' : 'public, max-age=5'
  );

  res.status(200).json({
    server: snap.guildCount !== null ? String(snap.guildCount) : 'fallback',
    guildCount: snap.guildCount,
    online: snap.ready,
    clientId: snap.clientId,
    version: BOT_VERSION,
    startedAtUnix: botStartedAtUnix,
    cachedAt: snap.cachedAtIso,
  });
});

app.get('/api/status', (_req, res) => {
  const snap = getCachedTelemetry();
  res.setHeader(
    'Cache-Control',
    snap.ready ? 'public, max-age=60, stale-while-revalidate=30' : 'public, max-age=5'
  );

  res.status(200).json({
    success: true,
    version: BOT_VERSION,
    discordReady: snap.ready,
    services: [
      {
        name: 'Logoto Bot',
        status: snap.ready ? 'operational' : 'offline',
        latencyMs: snap.pingMs,
        startedAtUnix: botStartedAtUnix,
      },
    ],
    cachedAt: snap.cachedAtIso,
  });
});

app.get('/robots.txt', (req, res) => {
  const origin = getSiteOriginFromRequest(req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.status(200).send(
    [
      'User-agent: *',
      'Allow: /',
      'Disallow: /api/',
      'Disallow: /auth/',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n')
  );
});

app.get('/sitemap.xml', (req, res) => {
  const origin = getSiteOriginFromRequest(req);
  const lastmod = new Date().toISOString().slice(0, 10);

  const urlsXml: string[] = [];

  for (const pair of SITEMAP_ROUTE_PAIRS) {
    const frUrl = escapeXml(`${origin}${pair.fr}`);
    const enUrl = escapeXml(`${origin}${pair.en}`);
    const alternates =
      `    <xhtml:link rel="alternate" hreflang="fr" href="${frUrl}" />\n` +
      `    <xhtml:link rel="alternate" hreflang="en" href="${enUrl}" />\n` +
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${frUrl}" />`;

    urlsXml.push(
      `  <url>\n` +
        `    <loc>${frUrl}</loc>\n` +
        `${alternates}\n` +
        `    <lastmod>${lastmod}</lastmod>\n` +
        `    <changefreq>${pair.changefreq}</changefreq>\n` +
        `    <priority>${pair.priority}</priority>\n` +
        `  </url>`,
      `  <url>\n` +
        `    <loc>${enUrl}</loc>\n` +
        `${alternates}\n` +
        `    <lastmod>${lastmod}</lastmod>\n` +
        `    <changefreq>${pair.changefreq}</changefreq>\n` +
        `    <priority>${pair.priority}</priority>\n` +
        `  </url>`
    );
  }

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n` +
    `        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    `${urlsXml.join('\n')}\n` +
    `</urlset>\n`;

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.status(200).send(xml);
});

app.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.redirect(301, '/fr');
});

registerDiscordAuthRoutes(app, () => discordClient);
registerDashboardRoutes(app, () => discordClient);

app.all(['/api/*', '/auth/*'], (_req, res) => {
  res.status(404).json({ error: 'Route introuvable.' });
});

function isStaticAssetPath(pathname: string): boolean {
  if (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/@') ||
    pathname.startsWith('/node_modules/')
  ) {
    return true;
  }
  return /\.(?:js|mjs|cjs|css|map|png|jpg|jpeg|webp|gif|svg|ico|woff2?|ttf|eot|json|xml|txt)$/i.test(
    pathname
  );
}

async function setupFrontend(): Promise<void> {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      if (isStaticAssetPath(req.path)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const rawTemplate = fs.readFileSync(indexPath, 'utf8');
        const origin = getSiteOriginFromRequest(req);
        const { html: seoHtml, meta } = injectSeoIntoHtml(rawTemplate, req.path, origin);
        const transformed = await vite.transformIndexHtml(req.originalUrl, seoHtml);

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        if (meta.statusCode === 404) {
          res.setHeader('X-Robots-Tag', 'noindex, follow');
        }
        res.status(meta.statusCode).send(transformed);
      } catch (err) {
        next(err);
      }
    });
    return;
  }

  const indexHtmlPath = path.join(distDir, 'index.html');
  let cachedTemplate = '';
  let cachedMtimeMs = -1;

  const getProductionTemplate = (): string | null => {
    if (!fs.existsSync(indexHtmlPath)) return null;
    const stats = fs.statSync(indexHtmlPath);
    if (!cachedTemplate || stats.mtimeMs !== cachedMtimeMs) {
      cachedTemplate = fs.readFileSync(indexHtmlPath, 'utf8');
      cachedMtimeMs = stats.mtimeMs;
    }
    return cachedTemplate;
  };

  if (!fs.existsSync(indexHtmlPath)) {
    console.warn(`[Logoto] Static frontend file not found at ${indexHtmlPath} — serving fallback response on GET /`);
  }

  app.use(
    express.static(distDir, {
      index: false,
      setHeaders: (res, filePath) => {
        const normalized = filePath.replaceAll('\\', '/');
        if (normalized.includes('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/\.(?:png|jpg|jpeg|webp|gif|svg|ico|woff2?|ttf)$/i.test(normalized)) {
          res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    })
  );

  app.get('*', (req, res) => {
    if (isStaticAssetPath(req.path)) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }

    const template = getProductionTemplate();
    if (!template) {
      res.status(200).send(discordClient?.isReady() ? 'Bot en ligne' : 'Serveur HTTP en ligne');
      return;
    }

    const origin = getSiteOriginFromRequest(req);
    const { html, meta } = injectSeoIntoHtml(template, req.path, origin);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    if (meta.statusCode === 404) {
      res.setHeader('X-Robots-Tag', 'noindex, follow');
    }
    res.status(meta.statusCode).send(html);
  });
}

async function bootstrap(): Promise<void> {
  console.log(
    `[Logoto] Starting server (mode=${isProduction ? 'production' : 'development'}, bind=${host}:${port}, dist=${distDir})`
  );
  await setupFrontend();

  const server = app.listen(port, host, () => {
    console.log(`[Logoto] Web & keep-alive HTTP server listening on ${host}:${port}`);
    console.log('[Logoto] Initializing Discord bot in background...');
    void startDiscordBot()
      .then((client) => {
        discordClient = client;
        if (client) {
          console.log('[Logoto] Discord bot initialization handed off to gateway.');
        } else {
          console.warn('[Logoto] Discord bot disabled or failed to connect; HTTP server remains online.');
        }
      })
      .catch((err) => {
        console.error('[Logoto] Failed to start Discord bot:', err);
      });
  });

  server.on('error', (err) => {
    console.error(`[Logoto] HTTP server error on ${host}:${port}:`, err);
    process.exit(1);
  });

  async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Logoto] Received ${signal}, shutting down gracefully...`);

    stopScheduler();

    const forceExitTimer = setTimeout(() => {
      process.exit(exitCode);
    }, 5000);
    forceExitTimer.unref();

    try {
      await drainScheduler(3000);
    } catch {
      // Ignore scheduler drain timeout during shutdown
    }

    try {
      await discordClient?.destroy();
    } catch {
      // Ignore destroy errors during shutdown
    }

    server.close(() => {
      clearTimeout(forceExitTimer);
      process.exit(exitCode);
    });
  }

  process.on('SIGTERM', () => {
    void gracefulShutdown('SIGTERM', 0);
  });
  process.on('SIGINT', () => {
    void gracefulShutdown('SIGINT', 0);
  });

  process.on('unhandledRejection', (reason) => {
    console.error('[Logoto] Unhandled promise rejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[Logoto] Uncaught exception:', err);
    void gracefulShutdown('uncaughtException', 1);
  });
}

bootstrap().catch((err) => {
  console.error('[Logoto] Fatal error during server bootstrap:', err);
  process.exit(1);
});
