import { BOT_VERSION, BOT_VERSION_TAG } from './version.js';

export type SeoLocale = 'fr' | 'en';
export type SeoPageKey = 'home' | 'docs' | 'dashboard' | 'cgu' | 'privacy' | 'not-found';

export interface ParsedSiteLocation {
  locale: SeoLocale;
  page: SeoPageKey;
  route: 'home' | 'docs' | 'dashboard' | 'legal' | 'not-found';
  hash?: '#tos' | '#privacy';
  canonicalPath: string;
  isRoot: boolean;
  isKnownAlias: boolean;
}

export interface PageSeoMeta {
  locale: SeoLocale;
  page: SeoPageKey;
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImagePath: string;
  ogImageAlt: string;
  canonicalPath: string;
  alternateFrPath: string;
  alternateEnPath: string;
  robots: string;
  statusCode: 200 | 404;
  breadcrumbName?: string;
}

export interface SitemapPair {
  fr: string;
  en: string;
  changefreq: 'weekly' | 'monthly';
  priority: string;
}

export const SITEMAP_ROUTE_PAIRS: SitemapPair[] = [
  { fr: '/fr', en: '/en', changefreq: 'weekly', priority: '1.0' },
  { fr: '/fr/docs', en: '/en/docs', changefreq: 'weekly', priority: '0.8' },
  { fr: '/fr/dashboard', en: '/en/dashboard', changefreq: 'weekly', priority: '0.7' },
  { fr: '/fr/cgu', en: '/en/cgu', changefreq: 'monthly', priority: '0.4' },
  { fr: '/fr/privacy', en: '/en/privacy', changefreq: 'monthly', priority: '0.4' },
];

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const SITE_LOGO_PATH = '/logo-512.png';
export const FAVICON_PATH = '/favicon.png';

const EXTERNAL_SUPPORT_URL = 'https://discord.com/invite/TPXFVYVnXe';
const EXTERNAL_GITHUB_URL = 'https://github.com/kanooob/Logoto2';
const EXTERNAL_STATUS_URL = 'https://logoto.betteruptime.com/';

function normalizePath(pathname: string): string {
  const withoutQuery = pathname.split('?')[0].split('#')[0] || '/';
  const collapsed = withoutQuery.replace(/\/{2,}/g, '/').toLowerCase();
  const trimmed = collapsed.replace(/\/+$/, '');
  return trimmed || '/';
}

export function parseSiteLocation(pathname: string, hash?: string): ParsedSiteLocation {
  const clean = normalizePath(pathname);
  const normalizedHash = hash?.toLowerCase();

  if (clean === '/') {
    return {
      locale: 'fr',
      page: 'home',
      route: 'home',
      canonicalPath: '/fr',
      isRoot: true,
      isKnownAlias: false,
    };
  }

  let locale: SeoLocale = 'fr';
  let subPath = clean;
  let hasLocalePrefix = false;

  if (clean === '/fr' || clean.startsWith('/fr/')) {
    locale = 'fr';
    hasLocalePrefix = true;
    subPath = clean.slice(3) || '/';
  } else if (clean === '/en' || clean.startsWith('/en/')) {
    locale = 'en';
    hasLocalePrefix = true;
    subPath = clean.slice(3) || '/';
  }

  if (subPath === '/') {
    return {
      locale,
      page: 'home',
      route: 'home',
      canonicalPath: `/${locale}`,
      isRoot: false,
      isKnownAlias: !hasLocalePrefix,
    };
  }

  if (subPath === '/docs' || subPath === '/help') {
    return {
      locale,
      page: 'docs',
      route: 'docs',
      canonicalPath: `/${locale}/docs`,
      isRoot: false,
      isKnownAlias: !hasLocalePrefix || subPath !== '/docs',
    };
  }

  if (subPath === '/dashboard' || subPath === '/settings') {
    return {
      locale,
      page: 'dashboard',
      route: 'dashboard',
      canonicalPath: `/${locale}/dashboard`,
      isRoot: false,
      isKnownAlias: !hasLocalePrefix || subPath !== '/dashboard',
    };
  }

  if (subPath === '/cgu' || subPath === '/tos' || subPath === '/terms') {
    return {
      locale,
      page: 'cgu',
      route: 'legal',
      hash: '#tos',
      canonicalPath: `/${locale}/cgu`,
      isRoot: false,
      isKnownAlias: !hasLocalePrefix || subPath !== '/cgu',
    };
  }

  if (subPath === '/privacy' || subPath === '/confidentialite') {
    return {
      locale,
      page: 'privacy',
      route: 'legal',
      hash: '#privacy',
      canonicalPath: `/${locale}/privacy`,
      isRoot: false,
      isKnownAlias: !hasLocalePrefix || subPath !== '/privacy',
    };
  }

  if (subPath === '/legal') {
    const isPrivacyHash = normalizedHash === '#privacy';
    return {
      locale,
      page: isPrivacyHash ? 'privacy' : 'cgu',
      route: 'legal',
      hash: isPrivacyHash ? '#privacy' : '#tos',
      canonicalPath: isPrivacyHash ? `/${locale}/privacy` : `/${locale}/cgu`,
      isRoot: false,
      isKnownAlias: true,
    };
  }

  return {
    locale,
    page: 'not-found',
    route: 'not-found',
    canonicalPath: clean,
    isRoot: false,
    isKnownAlias: false,
  };
}

export function getPageSeoMeta(locale: SeoLocale, page: SeoPageKey, pathname?: string): PageSeoMeta {
  const ogImagePath = locale === 'en' ? '/og-image-en.png' : '/og-image.png';
  const ogImageAlt =
    locale === 'en'
      ? "Logoto – Scheduled visual identity for your Discord server"
      : "Logoto – Identité visuelle programmée pour votre serveur Discord";

  const table: Record<SeoLocale, Record<SeoPageKey, Omit<PageSeoMeta, 'locale' | 'page' | 'ogImagePath' | 'ogImageAlt'>>> = {
    fr: {
      home: {
        title: "Logoto – Bot Discord d'identité visuelle programmée",
        description:
          "Programmez automatiquement le logo, le nom, la bannière et le fond d'invitation de votre serveur Discord à minuit, sans base de données externe.",
        ogTitle: "Logoto – Bot Discord d'identité visuelle programmée",
        ogDescription:
          "Planifiez le logo, le nom, la bannière et le fond d'invitation de votre serveur Discord. Exécution automatique à minuit dans votre fuseau horaire.",
        canonicalPath: '/fr',
        alternateFrPath: '/fr',
        alternateEnPath: '/en',
        robots: 'index, follow',
        statusCode: 200,
      },
      docs: {
        title: 'Documentation – Commandes et configuration | Logoto',
        description:
          "Guide complet Logoto : commandes /setup et /settings, fuseaux horaires IANA/UTC, formats l/n/b/i et hébergement durable d'images pour Discord.",
        ogTitle: 'Documentation Logoto – Commandes, fuseaux horaires et guides',
        ogDescription:
          'Configurez Logoto en quelques minutes : /setup, /settings, /ping, /help, formats d’événements et liens d’images permanents.',
        canonicalPath: '/fr/docs',
        alternateFrPath: '/fr/docs',
        alternateEnPath: '/en/docs',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Documentation',
      },
      dashboard: {
        title: 'Dashboard web – Gérez vos événements Discord | Logoto',
        description:
          "Connectez-vous avec Discord pour planifier les logos, noms, bannières et fonds d'invitation de vos serveurs, régler le fuseau et exporter en .txt.",
        ogTitle: 'Dashboard web Logoto – Planifiez votre serveur depuis le navigateur',
        ogDescription:
          "Gérez votre catégorie Logoto, vos fuseaux horaires et vos visuels programmés via Discord OAuth2 avec aperçu et export .txt.",
        canonicalPath: '/fr/dashboard',
        alternateFrPath: '/fr/dashboard',
        alternateEnPath: '/en/dashboard',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Dashboard',
      },
      cgu: {
        title: "Conditions générales d'utilisation (CGU) | Logoto",
        description:
          "Consultez les conditions générales d'utilisation du bot Discord Logoto : permissions requises, respect des règles Discord, licence MIT et contact.",
        ogTitle: "CGU – Conditions générales d'utilisation | Logoto",
        ogDescription:
          "Conditions d'utilisation du bot Discord Logoto, licence open source MIT et obligations des administrateurs.",
        canonicalPath: '/fr/cgu',
        alternateFrPath: '/fr/cgu',
        alternateEnPath: '/en/cgu',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'CGU',
      },
      privacy: {
        title: 'Politique de confidentialité et RGPD | Logoto',
        description:
          "Logoto n'utilise aucune base de données externe. Découvrez quelles données sont stockées dans votre serveur Discord et vos droits RGPD.",
        ogTitle: 'Politique de confidentialité – Zéro base de données | Logoto',
        ogDescription:
          'Toutes vos données de configuration restent dans les salons privés de votre serveur Discord. Suppression immédiate et conformité RGPD.',
        canonicalPath: '/fr/privacy',
        alternateFrPath: '/fr/privacy',
        alternateEnPath: '/en/privacy',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Confidentialité',
      },
      'not-found': {
        title: 'Page introuvable (404) | Logoto',
        description:
          "Cette page n'existe pas ou a été déplacée. Retournez à l'accueil, la documentation ou le dashboard Logoto.",
        ogTitle: 'Page introuvable (404) | Logoto',
        ogDescription:
          "La page demandée est introuvable. Revenez sur l'accueil de Logoto.",
        canonicalPath: pathname || '/fr',
        alternateFrPath: '/fr',
        alternateEnPath: '/en',
        robots: 'noindex, follow',
        statusCode: 404,
      },
    },
    en: {
      home: {
        title: 'Logoto – Scheduled Visual Identity for Discord',
        description:
          'Automatically schedule your Discord server icon, name, banner, and invite splash at midnight in your timezone, with zero external database.',
        ogTitle: 'Logoto – Scheduled Visual Identity for Discord',
        ogDescription:
          'Plan your Discord server icon, name, banner, and invite splash ahead of time. Changes apply automatically at midnight in your timezone.',
        canonicalPath: '/en',
        alternateFrPath: '/fr',
        alternateEnPath: '/en',
        robots: 'index, follow',
        statusCode: 200,
      },
      docs: {
        title: 'Documentation – Commands & Setup Guide | Logoto',
        description:
          'Complete Logoto guide: /setup and /settings commands, IANA and UTC timezones, l/n/b/i event formats, and reliable image hosting for Discord.',
        ogTitle: 'Logoto Documentation – Commands, Timezones & Hosting',
        ogDescription:
          'Set up Logoto in minutes: /setup, /settings, /ping, /help, event channel formats, and permanent image links.',
        canonicalPath: '/en/docs',
        alternateFrPath: '/fr/docs',
        alternateEnPath: '/en/docs',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Documentation',
      },
      dashboard: {
        title: 'Web Dashboard – Manage Discord Schedules | Logoto',
        description:
          'Sign in with Discord to schedule server icons, names, banners, and invite splashes, configure your timezone, and export your setup as .txt.',
        ogTitle: 'Logoto Web Dashboard – Schedule from Your Browser',
        ogDescription:
          'Manage your Logoto category, timezones, and scheduled visuals via Discord OAuth2 with live preview and .txt export.',
        canonicalPath: '/en/dashboard',
        alternateFrPath: '/fr/dashboard',
        alternateEnPath: '/en/dashboard',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Dashboard',
      },
      cgu: {
        title: 'Terms of Service (ToS) | Logoto',
        description:
          'Read the Logoto Discord bot Terms of Service covering required permissions, Discord compliance, acceptable content, MIT license, and contact.',
        ogTitle: 'Terms of Service (ToS) | Logoto',
        ogDescription:
          'Terms of Service for the Logoto Discord bot, open-source MIT license, and server administrator responsibilities.',
        canonicalPath: '/en/cgu',
        alternateFrPath: '/fr/cgu',
        alternateEnPath: '/en/cgu',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Terms of Service',
      },
      privacy: {
        title: 'Privacy Policy & GDPR | Logoto',
        description:
          'Logoto uses no external database. Learn what configuration stays inside your private Discord channels and how to contact us for GDPR requests.',
        ogTitle: 'Privacy Policy – Zero External Database | Logoto',
        ogDescription:
          'All scheduling data lives inside your private Discord server channels. Instant deletion and GDPR contact details.',
        canonicalPath: '/en/privacy',
        alternateFrPath: '/fr/privacy',
        alternateEnPath: '/en/privacy',
        robots: 'index, follow',
        statusCode: 200,
        breadcrumbName: 'Privacy Policy',
      },
      'not-found': {
        title: 'Page not found (404) | Logoto',
        description:
          'This page does not exist or has moved. Return to the Logoto home page, documentation, or web dashboard.',
        ogTitle: 'Page not found (404) | Logoto',
        ogDescription:
          'The requested page could not be found. Return to the Logoto home page.',
        canonicalPath: pathname || '/en',
        alternateFrPath: '/fr',
        alternateEnPath: '/en',
        robots: 'noindex, follow',
        statusCode: 404,
      },
    },
  };

  return {
    locale,
    page,
    ogImagePath,
    ogImageAlt,
    ...table[locale][page],
  };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeJsonForScript(json: unknown): string {
  return JSON.stringify(json, null, 2)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export function buildStructuredData(origin: string, meta: PageSeoMeta): Record<string, unknown> {
  const safeOrigin = origin.replace(/\/+$/, '');
  const homeUrl = `${safeOrigin}/${meta.locale}`;
  const canonicalUrl = `${safeOrigin}${meta.canonicalPath}`;
  const logoUrl = `${safeOrigin}${SITE_LOGO_PATH}`;
  const ogImageUrl = `${safeOrigin}${meta.ogImagePath}`;

  const graph: Array<Record<string, unknown>> = [
    {
      '@type': 'WebSite',
      '@id': `${safeOrigin}/#website`,
      url: `${safeOrigin}/fr`,
      name: 'Logoto',
      inLanguage: ['fr', 'en'],
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${safeOrigin}/#software`,
      name: 'Logoto',
      url: homeUrl,
      logo: logoUrl,
      image: {
        '@type': 'ImageObject',
        url: ogImageUrl,
        width: OG_IMAGE_WIDTH,
        height: OG_IMAGE_HEIGHT,
      },
      applicationCategory: 'UtilitiesApplication',
      operatingSystem: 'All',
      softwareVersion: BOT_VERSION,
      inLanguage: ['fr', 'en'],
      isAccessibleForFree: true,
      description:
        meta.locale === 'en'
          ? 'Discord bot that automatically updates a server icon, name, banner, and invite splash on scheduled dates with no external database.'
          : "Bot Discord qui modifie automatiquement le logo, le nom, la bannière et le fond d'invitation d'un serveur à des dates programmées, sans base de données externe.",
      featureList:
        meta.locale === 'en'
          ? [
              'Scheduled server icon changes (l-DD-MM)',
              'Scheduled server name changes (n-DD-MM)',
              'Scheduled server banner changes (b-DD-MM)',
              'Scheduled invite splash changes (i-DD-MM)',
              'IANA timezones and fixed UTC offsets',
              'Web dashboard with Discord OAuth2 and .txt export',
              'Zero external database — stored in private Discord channels',
            ]
          : [
              'Planification du logo du serveur (l-JJ-MM)',
              'Planification du nom du serveur (n-JJ-MM)',
              'Planification de la bannière (b-JJ-MM)',
              "Planification du fond d'invitation (i-JJ-MM)",
              'Fuseaux horaires IANA et décalages fixes UTC±',
              'Dashboard web Discord OAuth2 et export .txt',
              'Sans base de données externe — salons Discord privés',
            ],
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'EUR',
      },
      sameAs: [EXTERNAL_GITHUB_URL, EXTERNAL_SUPPORT_URL],
    },
  ];

  if (meta.statusCode === 200) {
    graph.push({
      '@type': 'WebPage',
      '@id': `${canonicalUrl}#webpage`,
      url: canonicalUrl,
      name: meta.title,
      description: meta.description,
      inLanguage: meta.locale === 'en' ? 'en' : 'fr',
      isPartOf: { '@id': `${safeOrigin}/#website` },
      about: { '@id': `${safeOrigin}/#software` },
    });
  }

  if (meta.breadcrumbName) {
    graph.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: meta.locale === 'en' ? 'Home' : 'Accueil',
          item: homeUrl,
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: meta.breadcrumbName,
          item: canonicalUrl,
        },
      ],
    });
  }

  return {
    '@context': 'https://schema.org',
    '@graph': graph,
  };
}

export function buildHeadTagsHtml(origin: string, meta: PageSeoMeta): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  const canonicalUrl = `${safeOrigin}${meta.canonicalPath}`;
  const alternateFrUrl = `${safeOrigin}${meta.alternateFrPath}`;
  const alternateEnUrl = `${safeOrigin}${meta.alternateEnPath}`;
  const ogImageUrl = `${safeOrigin}${meta.ogImagePath}`;
  const ogLocale = meta.locale === 'en' ? 'en_US' : 'fr_FR';
  const ogLocaleAlt = meta.locale === 'en' ? 'fr_FR' : 'en_US';
  const structuredData = buildStructuredData(safeOrigin, meta);

  const lines: string[] = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<meta name="robots" content="${escapeHtml(meta.robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    `<link rel="alternate" hreflang="fr" href="${escapeHtml(alternateFrUrl)}" />`,
    `<link rel="alternate" hreflang="en" href="${escapeHtml(alternateEnUrl)}" />`,
    `<link rel="alternate" hreflang="x-default" href="${escapeHtml(alternateFrUrl)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Logoto" />`,
    `<meta property="og:locale" content="${ogLocale}" />`,
    `<meta property="og:locale:alternate" content="${ogLocaleAlt}" />`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `<meta property="og:title" content="${escapeHtml(meta.ogTitle)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.ogDescription)}" />`,
    `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta property="og:image:secure_url" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="${OG_IMAGE_WIDTH}" />`,
    `<meta property="og:image:height" content="${OG_IMAGE_HEIGHT}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(meta.ogImageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(meta.ogTitle)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(meta.ogDescription)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`,
    `<meta name="twitter:image:alt" content="${escapeHtml(meta.ogImageAlt)}" />`,
    `<script type="application/ld+json">${escapeJsonForScript(structuredData)}</script>`,
  ];

  return lines.join('\n    ');
}

function renderShell(locale: SeoLocale, mainHtml: string): string {
  const isFr = locale === 'fr';
  const year = new Date().getFullYear();

  return `<div class="min-h-screen flex flex-col bg-[#23252a] text-[#F2F3F5]">
  <header class="w-full bg-[#23252a] border-b border-white/[0.08]">
    <div class="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
      <a href="/${locale}" class="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0">
        <img src="${FAVICON_PATH}" alt="Logoto" width="32" height="32" class="w-8 h-8 object-contain shrink-0" />
        <span class="font-display text-xl font-extrabold tracking-tight text-[#F2F3F5]">Logoto</span>
      </a>
      <nav aria-label="${isFr ? 'Navigation principale' : 'Primary navigation'}" class="flex items-center gap-6 text-sm font-semibold text-[#b9bbbe]">
        <a href="/${locale}" class="hover:text-[#F2F3F5]">${isFr ? 'Accueil' : 'Home'}</a>
        <a href="/${locale}/docs" class="hover:text-[#F2F3F5]">${isFr ? 'Documentation' : 'Documentation'}</a>
        <a href="/${locale}/dashboard" class="hover:text-[#F2F3F5]">Dashboard</a>
        <a href="${isFr ? '/en' : '/fr'}" class="text-[#a3ab72] hover:text-[#F2F3F5]">${isFr ? 'EN' : 'FR'}</a>
      </nav>
    </div>
  </header>
  <main class="flex-1 w-full max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-12 sm:py-16 space-y-8">
    ${mainHtml}
  </main>
  <footer class="bg-[#1e1f22] border-t border-white/[0.08] mt-auto">
    <div class="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-10 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-[#b9bbbe]">
      <p>&copy; ${year} ${isFr ? 'Logoto. Tous droits réservés.' : 'Logoto. All rights reserved.'} · <span class="text-[#a3ab72] font-medium">${BOT_VERSION_TAG}</span></p>
      <div class="flex flex-wrap items-center gap-6">
        <a href="${EXTERNAL_STATUS_URL}" rel="noopener noreferrer">${isFr ? 'Statut' : 'Status'}</a>
        <a href="${EXTERNAL_GITHUB_URL}" rel="noopener noreferrer">GitHub</a>
        <a href="/${locale}/docs">${isFr ? 'Documentation' : 'Documentation'}</a>
        <a href="/${locale}/cgu">${isFr ? 'CGU' : 'Terms'}</a>
        <a href="/${locale}/privacy">${isFr ? 'Confidentialité' : 'Privacy'}</a>
      </div>
    </div>
  </footer>
</div>`;
}

export function buildFallbackBodyHtml(meta: PageSeoMeta): string {
  const isFr = meta.locale === 'fr';

  if (meta.page === 'home') {
    const main = isFr
      ? `<section class="space-y-6 max-w-3xl">
      <h1 class="font-display font-extrabold text-3xl sm:text-5xl text-[#F2F3F5] leading-tight">Planifiez l'identité visuelle <span class="text-[#a3ab72]">de votre serveur Discord</span></h1>
      <p class="text-base sm:text-lg text-[#b9bbbe] leading-relaxed">Programmez à l'avance le logo, le nom, la bannière et le fond d'invitation de votre serveur Discord. Les changements s'appliquent chaque jour à minuit, dans votre fuseau horaire, sans base de données externe.</p>
      <div class="flex flex-wrap gap-4 pt-2">
        <a href="/fr/dashboard" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#8c935d] text-[#F2F3F5] font-bold">Ouvrir le Dashboard</a>
        <a href="/fr/docs" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#2b2d31] border border-white/10 text-[#F2F3F5] font-semibold">Lire la documentation</a>
      </div>
    </section>
    <section class="grid grid-cols-1 md:grid-cols-2 gap-6 pt-6 border-t border-white/[0.08]">
      <article class="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 space-y-2">
        <h2 class="font-display text-xl font-bold text-[#F2F3F5]">Configuration stockée dans Discord</h2>
        <p class="text-[#b9bbbe] text-sm leading-relaxed">La commande /setup crée une catégorie privée Logoto et le salon #log-logoto. Chaque événement est un salon nommé {type}-{jour}-{mois} : l-JJ-MM (logo), n-JJ-MM (nom), b-JJ-MM (bannière) et i-JJ-MM (fond d'invitation).</p>
      </article>
      <article class="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 space-y-2">
        <h2 class="font-display text-xl font-bold text-[#F2F3F5]">Fuseaux horaires et Dashboard web</h2>
        <p class="text-[#b9bbbe] text-sm leading-relaxed">Exécution quotidienne à 00h00 heure locale avec prise en charge des fuseaux IANA (ex. Europe/Paris, America/Toronto) et UTC±. Gérez votre calendrier depuis /settings ou via le dashboard web avec export .txt.</p>
      </article>
    </section>
    <section class="space-y-4 pt-6 border-t border-white/[0.08]">
      <h2 class="font-display text-2xl font-bold text-[#F2F3F5]">Mise en place en trois étapes</h2>
      <ol class="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm text-[#b9bbbe]">
        <li><strong class="block text-[#F2F3F5] mb-1">01. Configurer le serveur</strong>Invitez Logoto puis lancez /setup pour créer la catégorie privée et choisir la langue et le fuseau horaire.</li>
        <li><strong class="block text-[#F2F3F5] mb-1">02. Planifier les dates</strong>Ajoutez vos logos, bannières, fonds d'invitation ou noms depuis /settings ou le Dashboard.</li>
        <li><strong class="block text-[#F2F3F5] mb-1">03. Application automatique</strong>Chaque jour à minuit, Logoto applique les changements prévus et publie un résumé dans #log-logoto.</li>
      </ol>
    </section>`
      : `<section class="space-y-6 max-w-3xl">
      <h1 class="font-display font-extrabold text-3xl sm:text-5xl text-[#F2F3F5] leading-tight">Schedule your Discord server's <span class="text-[#a3ab72]">visual identity</span></h1>
      <p class="text-base sm:text-lg text-[#b9bbbe] leading-relaxed">Schedule your server icon, name, banner, and invite splash in advance. Changes are applied every day at midnight in your local timezone, with no external database.</p>
      <div class="flex flex-wrap gap-4 pt-2">
        <a href="/en/dashboard" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#8c935d] text-[#F2F3F5] font-bold">Open Dashboard</a>
        <a href="/en/docs" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#2b2d31] border border-white/10 text-[#F2F3F5] font-semibold">Read the documentation</a>
      </div>
    </section>
    <section class="grid grid-cols-1 md:grid-cols-2 gap-6 pt-6 border-t border-white/[0.08]">
      <article class="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 space-y-2">
        <h2 class="font-display text-xl font-bold text-[#F2F3F5]">Configuration stored in Discord</h2>
        <p class="text-[#b9bbbe] text-sm leading-relaxed">The /setup command creates a private Logoto category and the #log-logoto channel. Each event is a channel named {type}-{day}-{month}: l-DD-MM (icon), n-DD-MM (name), b-DD-MM (banner), and i-DD-MM (invite splash).</p>
      </article>
      <article class="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 space-y-2">
        <h2 class="font-display text-xl font-bold text-[#F2F3F5]">Timezones and web dashboard</h2>
        <p class="text-[#b9bbbe] text-sm leading-relaxed">Runs daily at 00:00 local time with IANA timezones (such as Europe/Paris or America/Toronto) and fixed UTC± offsets. Manage your schedule with /settings or the web dashboard with .txt export.</p>
      </article>
    </section>
    <section class="space-y-4 pt-6 border-t border-white/[0.08]">
      <h2 class="font-display text-2xl font-bold text-[#F2F3F5]">Set up in three steps</h2>
      <ol class="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm text-[#b9bbbe]">
        <li><strong class="block text-[#F2F3F5] mb-1">01. Configure your server</strong>Invite Logoto then run /setup to create the private category and pick your language and timezone.</li>
        <li><strong class="block text-[#F2F3F5] mb-1">02. Schedule your dates</strong>Add icons, banners, invite splashes, or names from /settings or the Dashboard.</li>
        <li><strong class="block text-[#F2F3F5] mb-1">03. Automatic updates</strong>Every day at midnight, Logoto applies scheduled changes and posts a summary in #log-logoto.</li>
      </ol>
    </section>`;
    return renderShell(meta.locale, main);
  }

  if (meta.page === 'docs') {
    const main = isFr
      ? `<article class="max-w-4xl space-y-6">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Documentation Logoto</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto modifie automatiquement le logo, le nom, la bannière et le fond d'invitation de votre serveur Discord chaque jour à minuit, sans base de données externe.</p>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Commandes slash</h2>
      <ul class="space-y-2 text-[#b9bbbe] text-sm list-disc pl-5">
        <li><strong class="text-[#F2F3F5]">/setup</strong> : crée la catégorie privée Logoto et le salon #log-logoto (langue et fuseau horaire).</li>
        <li><strong class="text-[#F2F3F5]">/settings</strong> : gère le fuseau horaire, la langue, les événements et l'import/export .txt.</li>
        <li><strong class="text-[#F2F3F5]">/ping</strong> : affiche la latence WebSocket et l'état du bot.</li>
        <li><strong class="text-[#F2F3F5]">/help</strong> et <strong class="text-[#F2F3F5]">/about</strong> : aide intégrée, version et liens utiles.</li>
      </ul>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Types d'événements</h2>
      <ul class="space-y-2 text-[#b9bbbe] text-sm list-disc pl-5">
        <li><strong class="text-[#F2F3F5]">l-JJ-MM</strong> : logo du serveur (512 × 512 px, tous serveurs).</li>
        <li><strong class="text-[#F2F3F5]">n-JJ-MM</strong> : nom du serveur (2 à 100 caractères, tous serveurs).</li>
        <li><strong class="text-[#F2F3F5]">b-JJ-MM</strong> : bannière (960 × 540 px, Boost niveau 2+).</li>
        <li><strong class="text-[#F2F3F5]">i-JJ-MM</strong> : fond d'invitation (1920 × 1080 px, Boost niveau 1+).</li>
      </ul>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Fuseaux horaires et hébergeurs d'images</h2>
      <p class="text-[#b9bbbe] text-sm leading-relaxed">Utilisez un fuseau IANA (Europe/Paris, America/Toronto) ou un décalage fixe UTC±. Pour les images, préférez des liens HTTPS permanents (GitHub Raw, ImgBB ou Imgur) car les liens CDN Discord expirent.</p>
      <p class="text-sm pt-2"><a href="/fr" class="text-[#a3ab72] underline">Retour à l'accueil</a> · <a href="/fr/dashboard" class="text-[#a3ab72] underline">Ouvrir le Dashboard</a></p>
    </article>`
      : `<article class="max-w-4xl space-y-6">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Logoto Documentation</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto automatically changes your Discord server icon, name, banner, and invite splash every day at midnight with no external database.</p>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Slash commands</h2>
      <ul class="space-y-2 text-[#b9bbbe] text-sm list-disc pl-5">
        <li><strong class="text-[#F2F3F5]">/setup</strong>: creates the private Logoto category and #log-logoto channel (language and timezone).</li>
        <li><strong class="text-[#F2F3F5]">/settings</strong>: manages timezone, language, events, and .txt import/export.</li>
        <li><strong class="text-[#F2F3F5]">/ping</strong>: displays WebSocket latency and bot status.</li>
        <li><strong class="text-[#F2F3F5]">/help</strong> and <strong class="text-[#F2F3F5]">/about</strong>: built-in help, version, and useful links.</li>
      </ul>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Event types</h2>
      <ul class="space-y-2 text-[#b9bbbe] text-sm list-disc pl-5">
        <li><strong class="text-[#F2F3F5]">l-DD-MM</strong>: server icon (512 × 512 px, all servers).</li>
        <li><strong class="text-[#F2F3F5]">n-DD-MM</strong>: server name (2 to 100 characters, all servers).</li>
        <li><strong class="text-[#F2F3F5]">b-DD-MM</strong>: server banner (960 × 540 px, Boost level 2+).</li>
        <li><strong class="text-[#F2F3F5]">i-DD-MM</strong>: invite splash (1920 × 1080 px, Boost level 1+).</li>
      </ul>
      <h2 class="font-display text-2xl font-bold text-[#a3ab72]">Timezones and image hosting</h2>
      <p class="text-[#b9bbbe] text-sm leading-relaxed">Use an IANA timezone (Europe/Paris, America/Toronto) or fixed UTC± offset. Use permanent HTTPS image links (GitHub Raw, ImgBB, or Imgur) since Discord CDN links expire.</p>
      <p class="text-sm pt-2"><a href="/en" class="text-[#a3ab72] underline">Back to Home</a> · <a href="/en/dashboard" class="text-[#a3ab72] underline">Open Dashboard</a></p>
    </article>`;
    return renderShell(meta.locale, main);
  }

  if (meta.page === 'dashboard') {
    const main = isFr
      ? `<section class="max-w-3xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Dashboard web Logoto</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Connectez-vous avec votre compte Discord (permission Gérer le serveur requise) pour configurer vos serveurs depuis votre navigateur : fuseau horaire IANA ou UTC±, langue, ajout/modification de logos, bannières, fonds d'invitation et noms programmés, aperçu instantané et export .txt.</p>
      <p class="text-sm text-[#b9bbbe]">Le dashboard nécessite JavaScript pour l'authentification Discord OAuth2 et la gestion interactive de vos salons.</p>
      <p class="text-sm pt-2"><a href="/fr" class="text-[#a3ab72] underline">Retour à l'accueil</a> · <a href="/fr/docs" class="text-[#a3ab72] underline">Consulter la documentation</a></p>
    </section>`
      : `<section class="max-w-3xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Logoto Web Dashboard</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Sign in with your Discord account (Manage Server permission required) to configure your servers in the browser: IANA or UTC± timezone, language, scheduled icons, banners, invite splashes, and names, live previews, and .txt backup export.</p>
      <p class="text-sm text-[#b9bbbe]">The dashboard requires JavaScript for Discord OAuth2 sign-in and interactive channel management.</p>
      <p class="text-sm pt-2"><a href="/en" class="text-[#a3ab72] underline">Back to Home</a> · <a href="/en/docs" class="text-[#a3ab72] underline">Read the documentation</a></p>
    </section>`;
    return renderShell(meta.locale, main);
  }

  if (meta.page === 'cgu') {
    const main = isFr
      ? `<article class="max-w-4xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Conditions générales d'utilisation (CGU)</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto est un bot Discord développé par Galaxie_S9 et distribué sous licence MIT. En ajoutant Logoto à votre serveur, vous acceptez de respecter les Conditions d'utilisation et les Règles de la communauté Discord, de disposer de la permission Gérer le serveur et de ne programmer aucun contenu illégal, haineux ou portant atteinte aux droits d'auteur.</p>
      <p class="text-sm text-[#b9bbbe]">Contact : <a href="mailto:galaxies9@duck.com" class="text-[#a3ab72] underline">galaxies9@duck.com</a></p>
      <p class="text-sm pt-2"><a href="/fr" class="text-[#a3ab72] underline">Accueil</a> · <a href="/fr/privacy" class="text-[#a3ab72] underline">Politique de confidentialité</a></p>
    </article>`
      : `<article class="max-w-4xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Terms of Service (ToS)</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto is a Discord bot maintained by Galaxie_S9 and released under the MIT license. By adding Logoto to your server, you agree to comply with Discord's Terms of Service and Community Guidelines, hold the Manage Server permission, and avoid scheduling illegal, hateful, or copyright-infringing content.</p>
      <p class="text-sm text-[#b9bbbe]">Contact: <a href="mailto:galaxies9@duck.com" class="text-[#a3ab72] underline">galaxies9@duck.com</a></p>
      <p class="text-sm pt-2"><a href="/en" class="text-[#a3ab72] underline">Home</a> · <a href="/en/privacy" class="text-[#a3ab72] underline">Privacy Policy</a></p>
    </article>`;
    return renderShell(meta.locale, main);
  }

  if (meta.page === 'privacy') {
    const main = isFr
      ? `<article class="max-w-4xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Politique de confidentialité</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto n'utilise aucune base de données externe. La configuration (fuseau horaire, langue, événements programmés) est enregistrée exclusivement dans les salons privés de la catégorie Logoto de votre serveur Discord. Aucun message privé, contenu de discussion ou adresse IP n'est conservé.</p>
      <p class="text-sm text-[#b9bbbe]">Retirer le bot ou supprimer la catégorie supprime immédiatement la configuration associée. Contact RGPD : <a href="mailto:galaxies9@duck.com" class="text-[#a3ab72] underline">galaxies9@duck.com</a></p>
      <p class="text-sm pt-2"><a href="/fr" class="text-[#a3ab72] underline">Accueil</a> · <a href="/fr/cgu" class="text-[#a3ab72] underline">CGU</a></p>
    </article>`
      : `<article class="max-w-4xl space-y-5">
      <h1 class="font-display text-3xl sm:text-4xl font-extrabold text-[#F2F3F5]">Privacy Policy</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">Logoto uses no external database. All configuration (timezone, language, scheduled events) is stored solely inside the private Logoto category channels on your Discord server. Direct messages, chat content, and IP addresses are never stored.</p>
      <p class="text-sm text-[#b9bbbe]">Removing the bot or deleting the category immediately deletes its configuration. GDPR contact: <a href="mailto:galaxies9@duck.com" class="text-[#a3ab72] underline">galaxies9@duck.com</a></p>
      <p class="text-sm pt-2"><a href="/en" class="text-[#a3ab72] underline">Home</a> · <a href="/en/cgu" class="text-[#a3ab72] underline">Terms of Service</a></p>
    </article>`;
    return renderShell(meta.locale, main);
  }

  const main404 = isFr
    ? `<section class="max-w-2xl space-y-5 py-10">
      <p class="font-mono text-sm font-semibold text-[#a3ab72]">Erreur 404</p>
      <h1 class="font-display text-3xl sm:text-5xl font-extrabold text-[#F2F3F5]">Page introuvable</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">L'adresse demandée n'existe pas ou a été déplacée. Retournez à l'accueil pour continuer.</p>
      <div class="flex flex-wrap gap-3 pt-2">
        <a href="/fr" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#8c935d] text-[#F2F3F5] font-bold">Retour à l'accueil</a>
        <a href="/fr/docs" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#2b2d31] border border-white/10 text-[#F2F3F5] font-semibold">Documentation</a>
      </div>
    </section>`
    : `<section class="max-w-2xl space-y-5 py-10">
      <p class="font-mono text-sm font-semibold text-[#a3ab72]">Error 404</p>
      <h1 class="font-display text-3xl sm:text-5xl font-extrabold text-[#F2F3F5]">Page not found</h1>
      <p class="text-[#b9bbbe] text-base leading-relaxed">The address you requested does not exist or has moved. Return to the home page to continue.</p>
      <div class="flex flex-wrap gap-3 pt-2">
        <a href="/en" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#8c935d] text-[#F2F3F5] font-bold">Back to Home</a>
        <a href="/en/docs" class="inline-flex items-center px-6 py-3 rounded-lg bg-[#2b2d31] border border-white/10 text-[#F2F3F5] font-semibold">Documentation</a>
      </div>
    </section>`;
  return renderShell(meta.locale, main404);
}

export function injectSeoIntoHtml(template: string, pathname: string, origin: string): {
  html: string;
  meta: PageSeoMeta;
} {
  const parsed = parseSiteLocation(pathname);
  const meta = getPageSeoMeta(parsed.locale, parsed.page, parsed.canonicalPath);
  const headTags = buildHeadTagsHtml(origin, meta);
  const fallbackBody = buildFallbackBodyHtml(meta);

  let html = template;

  // Update <html lang="...">
  html = html.replace(/<html\s+lang="[^"]*"/i, `<html lang="${meta.locale}"`);

  // Replace the SEO marker block if present, otherwise insert before </head>
  const seoBlockRegex = /<!--\s*SEO_META_START\s*-->[\s\S]*?<!--\s*SEO_META_END\s*-->/i;
  if (seoBlockRegex.test(html)) {
    html = html.replace(
      seoBlockRegex,
      `<!-- SEO_META_START -->\n    ${headTags}\n    <!-- SEO_META_END -->`
    );
  } else {
    html = html.replace('</head>', `    ${headTags}\n  </head>`);
  }

  // Inject semantic fallback content inside <div id="root">...</div>
  const rootDivRegex = /<div\s+id="root"\s*>[\s\S]*?<\/div>/i;
  if (rootDivRegex.test(html)) {
    html = html.replace(rootDivRegex, `<div id="root">${fallbackBody}</div>`);
  }

  return { html, meta };
}
