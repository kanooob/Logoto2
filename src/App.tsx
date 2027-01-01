import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  buildStructuredData,
  getPageSeoMeta,
  parseSiteLocation,
  type SeoPageKey,
} from './shared/seo';
import { Footer } from './web/components/Footer';
import { Header } from './web/components/Header';
import { HomeView } from './web/components/HomeView';
import { buildInviteUrl } from './web/translations';
import type {
  BotStatsPayload,
  BotStatusPayload,
  DocSectionId,
  PageRoute,
  WebLocale,
} from './web/types';

const DashboardView = lazy(() =>
  import('./web/components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const DocsView = lazy(() =>
  import('./web/components/DocsView').then((m) => ({ default: m.DocsView }))
);
const LegalView = lazy(() =>
  import('./web/components/LegalView').then((m) => ({ default: m.LegalView }))
);
const NotFoundView = lazy(() =>
  import('./web/components/NotFoundView').then((m) => ({ default: m.NotFoundView }))
);

function buildPath(locale: WebLocale, route: PageRoute, hash?: string): string {
  if (route === 'dashboard') {
    return `/${locale}/dashboard`;
  }
  if (route === 'docs') {
    return `/${locale}/docs`;
  }
  if (route === 'legal') {
    if (hash === '#privacy') return `/${locale}/privacy`;
    if (hash === '#tos') return `/${locale}/cgu`;
    return hash ? `/${locale}/legal${hash}` : `/${locale}/cgu`;
  }
  return `/${locale}`;
}

function getSeoPageKey(route: PageRoute, hash?: string): SeoPageKey {
  if (route === 'dashboard') return 'dashboard';
  if (route === 'docs') return 'docs';
  if (route === 'legal') {
    return hash === '#privacy' ? 'privacy' : 'cgu';
  }
  if (route === 'not-found') return 'not-found';
  return 'home';
}

function upsertMetaTag(
  selector: string,
  attrName: 'name' | 'property',
  attrValue: string,
  content: string
): void {
  let tag = document.head.querySelector<HTMLMetaElement>(selector);
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attrName, attrValue);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

function upsertLinkTag(selector: string, rel: string, href: string, hreflang?: string): void {
  let tag = document.head.querySelector<HTMLLinkElement>(selector);
  if (!tag) {
    tag = document.createElement('link');
    tag.setAttribute('rel', rel);
    if (hreflang) tag.setAttribute('hreflang', hreflang);
    document.head.appendChild(tag);
  }
  tag.setAttribute('href', href);
}

function applyClientSeo(locale: WebLocale, route: PageRoute, hash?: string): void {
  const origin = window.location.origin;
  const pageKey = getSeoPageKey(route, hash);
  const meta = getPageSeoMeta(locale, pageKey, window.location.pathname);
  const canonicalUrl = `${origin}${meta.canonicalPath}`;
  const alternateFrUrl = `${origin}${meta.alternateFrPath}`;
  const alternateEnUrl = `${origin}${meta.alternateEnPath}`;
  const ogImageUrl = `${origin}${meta.ogImagePath}`;

  document.documentElement.lang = locale;
  document.title = meta.title;

  upsertMetaTag('meta[name="description"]', 'name', 'description', meta.description);
  upsertMetaTag('meta[name="robots"]', 'name', 'robots', meta.robots);

  upsertLinkTag('link[rel="canonical"]', 'canonical', canonicalUrl);
  upsertLinkTag('link[rel="alternate"][hreflang="fr"]', 'alternate', alternateFrUrl, 'fr');
  upsertLinkTag('link[rel="alternate"][hreflang="en"]', 'alternate', alternateEnUrl, 'en');
  upsertLinkTag('link[rel="alternate"][hreflang="x-default"]', 'alternate', alternateFrUrl, 'x-default');

  upsertMetaTag('meta[property="og:url"]', 'property', 'og:url', canonicalUrl);
  upsertMetaTag('meta[property="og:locale"]', 'property', 'og:locale', locale === 'en' ? 'en_US' : 'fr_FR');
  upsertMetaTag(
    'meta[property="og:locale:alternate"]',
    'property',
    'og:locale:alternate',
    locale === 'en' ? 'fr_FR' : 'en_US'
  );
  upsertMetaTag('meta[property="og:title"]', 'property', 'og:title', meta.ogTitle);
  upsertMetaTag('meta[property="og:description"]', 'property', 'og:description', meta.ogDescription);
  upsertMetaTag('meta[property="og:image"]', 'property', 'og:image', ogImageUrl);
  upsertMetaTag('meta[property="og:image:secure_url"]', 'property', 'og:image:secure_url', ogImageUrl);
  upsertMetaTag('meta[property="og:image:alt"]', 'property', 'og:image:alt', meta.ogImageAlt);

  upsertMetaTag('meta[name="twitter:title"]', 'name', 'twitter:title', meta.ogTitle);
  upsertMetaTag('meta[name="twitter:description"]', 'name', 'twitter:description', meta.ogDescription);
  upsertMetaTag('meta[name="twitter:image"]', 'name', 'twitter:image', ogImageUrl);
  upsertMetaTag('meta[name="twitter:image:alt"]', 'name', 'twitter:image:alt', meta.ogImageAlt);

  let jsonLdScript = document.head.querySelector<HTMLScriptElement>(
    'script[type="application/ld+json"]'
  );
  if (!jsonLdScript) {
    jsonLdScript = document.createElement('script');
    jsonLdScript.setAttribute('type', 'application/ld+json');
    document.head.appendChild(jsonLdScript);
  }
  jsonLdScript.textContent = JSON.stringify(buildStructuredData(origin, meta));
}

function RouteFallback({ locale }: { locale: WebLocale }) {
  return (
    <main
      aria-busy="true"
      className="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-14 sm:py-20"
    >
      <div className="space-y-4 max-w-2xl">
        <div className="h-8 w-56 rounded-lg bg-[#2b2d31] animate-pulse" />
        <div className="h-4 w-full rounded bg-[#2b2d31]/80 animate-pulse" />
        <div className="h-4 w-4/5 rounded bg-[#2b2d31]/70 animate-pulse" />
        <span className="sr-only">{locale === 'fr' ? 'Chargement…' : 'Loading…'}</span>
      </div>
    </main>
  );
}

export default function App() {
  const initial = parseSiteLocation(window.location.pathname, window.location.hash);
  const [locale, setLocale] = useState<WebLocale>(initial.locale);
  const [route, setRoute] = useState<PageRoute>(initial.route);
  const [legalHash, setLegalHash] = useState<string | undefined>(initial.hash);
  const [docSection, setDocSection] = useState<DocSectionId>('setup');
  const [stats, setStats] = useState<BotStatsPayload | null>(null);
  const [status, setStatus] = useState<BotStatusPayload | null>(null);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);

  useEffect(() => {
    applyClientSeo(locale, route, legalHash);
  }, [locale, route, legalHash]);

  useEffect(() => {
    if (initial.isRoot) {
      window.history.replaceState(null, '', `/${initial.locale}${window.location.search}${window.location.hash}`);
    }
    if (initial.hash) {
      window.requestAnimationFrame(() => {
        const el = document.querySelector(initial.hash!);
        el?.scrollIntoView({ behavior: 'smooth' });
      });
    }
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseSiteLocation(window.location.pathname, window.location.hash);
      setLocale(parsed.locale);
      setRoute(parsed.route);
      setLegalHash(parsed.hash);
      if (parsed.hash) {
        window.requestAnimationFrame(() => {
          const el = document.querySelector(parsed.hash!);
          el?.scrollIntoView({ behavior: 'smooth' });
        });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    const loadTelemetry = async () => {
      try {
        const [statsRes, statusRes] = await Promise.all([
          fetch('/api/stats'),
          fetch('/api/status'),
        ]);
        if (!active) return;
        if (statsRes.ok) {
          const statsData = (await statsRes.json()) as BotStatsPayload;
          setStats(statsData);
        }
        if (statusRes.ok) {
          const statusData = (await statusRes.json()) as BotStatusPayload;
          setStatus(statusData);
        }
      } catch {
        // Keep graceful offline fallback
      } finally {
        if (active) setStatsLoading(false);
      }
    };

    void loadTelemetry();

    return () => {
      active = false;
    };
  }, []);

  const navigate = useCallback(
    (nextRoute: PageRoute, hash?: string, nextDocSection?: DocSectionId) => {
      setRoute(nextRoute);
      setLegalHash(hash);
      if (nextDocSection) {
        setDocSection(nextDocSection);
      }
      const nextUrl = buildPath(locale, nextRoute, hash);
      window.history.pushState(null, '', nextUrl);

      if (hash) {
        window.requestAnimationFrame(() => {
          const el = document.querySelector(hash);
          el?.scrollIntoView({ behavior: 'smooth' });
        });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [locale]
  );

  const handleLocaleChange = useCallback(
    (nextLocale: WebLocale) => {
      setLocale(nextLocale);
      const nextRoute: PageRoute = route === 'not-found' ? 'home' : route;
      if (route === 'not-found') {
        setRoute('home');
      }
      const parsed = parseSiteLocation(window.location.pathname, window.location.hash);
      const nextUrl = buildPath(nextLocale, nextRoute, parsed.hash);
      window.history.pushState(null, '', nextUrl);
    },
    [route]
  );

  const inviteUrl = buildInviteUrl(stats?.clientId);

  return (
    <div className="min-h-screen flex flex-col bg-[#23252a] text-[#F2F3F5]">
      <Header
        locale={locale}
        route={route}
        inviteUrl={inviteUrl}
        onLocaleChange={handleLocaleChange}
        onNavigate={(target) => navigate(target)}
      />

      <div className="flex-1 flex flex-col justify-start">
        {route === 'home' && (
          <HomeView
            locale={locale}
            inviteUrl={inviteUrl}
            stats={stats}
            status={status}
            statsLoading={statsLoading}
            onLocaleChange={handleLocaleChange}
            onNavigate={navigate}
          />
        )}
        {route !== 'home' && (
          <Suspense fallback={<RouteFallback locale={locale} />}>
            {route === 'dashboard' && (
              <DashboardView locale={locale} onLocaleChange={handleLocaleChange} />
            )}
            {route === 'docs' && (
              <DocsView
                locale={locale}
                activeSection={docSection}
                onSelectSection={setDocSection}
                onLocaleChange={handleLocaleChange}
              />
            )}
            {route === 'legal' && (
              <LegalView
                locale={locale}
                onLocaleChange={handleLocaleChange}
                onSelectSection={(hash) => navigate('legal', hash)}
              />
            )}
            {route === 'not-found' && (
              <NotFoundView locale={locale} onNavigate={navigate} />
            )}
          </Suspense>
        )}
      </div>

      <Footer
        locale={locale}
        onLocaleChange={handleLocaleChange}
        onNavigate={(target, hash) => navigate(target, hash)}
      />
    </div>
  );
}
