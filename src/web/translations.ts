import type { DocSectionId, WebLocale } from './types';

export const ASSETS = {
  emblem: '/src/assets/images/logoto_icon.png',
  autumnBanner: '/src/assets/images/real_autumn_banner.jpg',
  winterBanner: '/src/assets/images/real_winter_banner.jpg',
  eventBanner: '/src/assets/images/real_event_banner.jpg',
} as const;

export const EXTERNAL_LINKS = {
  supportInvite: 'https://discord.com/invite/TPXFVYVnXe',
  githubRepo: 'https://github.com/kanooob/Logoto2',
  betterUptime: 'https://logoto.betteruptime.com/',
  discordTerms: 'https://discord.com/terms',
  discordGuidelines: 'https://discord.com/guidelines',
  contactEmail: 'mailto:galaxies9@duck.com',
} as const;

export function buildInviteUrl(clientId = '1431383390162124920'): string {
  const safeId = clientId.trim() || '1431383390162124920';
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(safeId)}&permissions=2251800619043888&scope=bot%20applications.commands`;
}

export const UI_COPY = {
  fr: {
    nav: {
      home: 'Accueil',
      dashboard: 'Dashboard',
      docs: 'Documentation',
      support: 'Support',
      legal: 'Légal',
      addBot: 'Ajouter le bot',
    },
    hero: {
      kicker: 'Bot Discord',
      titleLine1: "Planifiez l'identité visuelle",
      titleLine2: 'de votre serveur Discord',
      subtitle:
        "Programmez à l'avance le logo, le nom, la bannière et le fond d'invitation de votre serveur. Les changements s'appliquent chaque jour à minuit, dans votre fuseau horaire.",
      primaryCta: 'Ajouter à Discord',
      secondaryCta: 'Ouvrir le Dashboard',
      docsLink: 'Lire la documentation',
      serversFallback: 'Actif sur Discord',
      serversPrefix: '',
      serversSuffix: 'serveurs',
      statusOnline: 'En ligne',
      statusOffline: 'Hors ligne',
      statusLabel: 'Bot',
      midnightLabel: 'Exécution à 00:00',
      zeroDbLabel: 'Sans base de données',
    },
    preview: {
      heading: 'Aperçu',
      subheading: 'Exemple de changement à une date programmée',
      logChannel: '#log-logoto',
      presets: [
        {
          id: 'autumn',
          tab: '01 Oct',
          season: 'Automne',
          channel: '#b-1-10',
          serverName: 'Studio Horizon · Automne',
          actionSummary: 'Bannière et nom mis à jour à 00:00 (Europe/Paris)',
        },
        {
          id: 'winter',
          tab: '25 Déc',
          season: 'Hiver',
          channel: '#l-25-12',
          serverName: 'Studio Horizon · Hiver',
          actionSummary: 'Icône du serveur (512×512) mise à jour à 00:00 (Europe/Paris)',
        },
        {
          id: 'event',
          tab: '14 Juil',
          season: 'Événement',
          channel: '#i-14-7',
          serverName: 'Studio Horizon · Édition spéciale',
          actionSummary: "Fond d'invitation (16:9) appliqué à 00:00 (Europe/Paris)",
        },
      ],
    },
    bento: {
      sectionTitle: 'Une configuration stockée dans Discord',
      sectionSubtitle:
        "Toute la configuration est conservée dans des salons privés de votre serveur. Logoto n'utilise aucune base de données externe.",
      cards: {
        nativeTitle: '01. Stockage dans Discord',
        nativeDesc:
          'La commande /setup crée une catégorie privée Logoto et le salon #log-logoto. Chaque événement est un salon nommé {type}-{jour}-{mois}.',
        assetsTitle: '02. Quatre éléments modifiables',
        assetsDesc:
          'Chaque élément peut être planifié séparément ou en même temps que les autres, à la date de votre choix.',
        assetsList: [
          { code: 'l-JJ-MM', label: 'Logo du serveur', spec: '512 × 512 px · Tous serveurs' },
          { code: 'n-JJ-MM', label: 'Nom du serveur', spec: '2 à 100 caractères · Tous serveurs' },
          { code: 'b-JJ-MM', label: 'Bannière', spec: '960 × 540 px · Boost niveau 2+' },
          { code: 'i-JJ-MM', label: "Fond d'invitation", spec: '1920 × 1080 px · Boost niveau 1+' },
        ],
        tzTitle: '03. Fuseaux horaires',
        tzDesc:
          "Le changement a lieu à 00h00, heure locale, avec prise en charge des fuseaux IANA, des décalages UTC± et du passage à l'heure d'été.",
        portableTitle: '04. Dashboard web et export .txt',
        portableDesc:
          'Gérez vos événements depuis votre navigateur avec la connexion Discord, ou sauvegardez votre calendrier dans un fichier .txt.',
        portableCta: 'Accéder au Dashboard',
      },
    },
    workflow: {
      title: 'Mise en place en trois étapes',
      steps: [
        {
          num: '01',
          title: 'Configurer le serveur',
          desc: 'Invitez Logoto, puis lancez /setup (ou utilisez le Dashboard) pour créer la catégorie privée et choisir la langue et le fuseau horaire.',
        },
        {
          num: '02',
          title: 'Planifier les dates',
          desc: "Ajoutez vos logos, bannières, fonds d'invitation ou noms depuis /settings ou le Dashboard, avec un aperçu avant validation.",
        },
        {
          num: '03',
          title: 'Application automatique',
          desc: "Chaque jour à 00h00, heure locale, Logoto applique les changements prévus. Un compte rendu est publié dans #log-logoto les jours où un changement a lieu.",
        },
      ],
    },
    cta: {
      title: 'Prêt à planifier vos changements ?',
      subtitle:
        "Ajoutez Logoto à votre serveur ou consultez la documentation des commandes et des hébergeurs d'images.",
      primary: 'Ajouter à Discord',
      secondary: 'Documentation',
    },
    features: [
      {
        num: '01',
        title: 'Planification',
        desc: "Programmez la mise à jour de l'identité visuelle de votre serveur pour une fête, une saison ou un événement, ou déclenchez-la immédiatement.",
      },
      {
        num: '02',
        title: 'Gestion centralisée',
        desc: "Gérez le nom, l'icône, la bannière et le fond d'invitation au même endroit. Logoto applique chaque modification à la date prévue.",
      },
      {
        num: '03',
        title: 'Moins de manipulations',
        desc: "Plus besoin de modifier le serveur à la main le jour J. Les changements se font sans intervention de l'équipe de modération.",
      },
    ],
    footer: {
      rights: 'Logoto. Tous droits réservés.',
      status: 'Statut',
      github: 'GitHub',
      tos: 'CGU',
      privacy: 'Confidentialité',
    },
    docs: {
      sidebar: [
        { id: 'setup', label: 'Configuration' },
        { id: 'how-it-works', label: 'Fonctionnement' },
        { id: 'timezone', label: 'Fuseau horaire' },
        { id: 'commands', label: 'Commandes' },
        { id: 'events', label: 'Ajouter un événement' },
        { id: 'links', label: "Liens d'images" },
      ] as Array<{ id: DocSectionId; label: string }>,
    },
    legal: {
      tosLink: "Conditions d'utilisation",
      privacyLink: 'Confidentialité',
    },
  },
  en: {
    nav: {
      home: 'Home',
      dashboard: 'Dashboard',
      docs: 'Documentation',
      support: 'Support',
      legal: 'Legal',
      addBot: 'Add bot',
    },
    hero: {
      kicker: 'Discord bot',
      titleLine1: "Schedule your Discord server's",
      titleLine2: 'visual identity',
      subtitle:
        'Schedule your server icon, name, banner and invite splash in advance. Changes are applied every day at midnight in your local timezone.',
      primaryCta: 'Add to Discord',
      secondaryCta: 'Open Dashboard',
      docsLink: 'Read the documentation',
      serversFallback: 'Active on Discord',
      serversPrefix: '',
      serversSuffix: 'servers',
      statusOnline: 'Online',
      statusOffline: 'Offline',
      statusLabel: 'Bot',
      midnightLabel: 'Runs at 00:00',
      zeroDbLabel: 'No external database',
    },
    preview: {
      heading: 'Preview',
      subheading: 'Example of a change applied on a scheduled date',
      logChannel: '#log-logoto',
      presets: [
        {
          id: 'autumn',
          tab: 'Oct 01',
          season: 'Autumn',
          channel: '#b-1-10',
          serverName: 'Studio Horizon · Autumn',
          actionSummary: 'Banner and name updated at 00:00 (Europe/Paris)',
        },
        {
          id: 'winter',
          tab: 'Dec 25',
          season: 'Winter',
          channel: '#l-25-12',
          serverName: 'Studio Horizon · Winter',
          actionSummary: 'Server icon (512×512) updated at 00:00 (Europe/Paris)',
        },
        {
          id: 'event',
          tab: 'Jul 14',
          season: 'Special event',
          channel: '#i-14-7',
          serverName: 'Studio Horizon · Special Edition',
          actionSummary: 'Invite splash (16:9) applied at 00:00 (Europe/Paris)',
        },
      ],
    },
    bento: {
      sectionTitle: 'Configuration stored in Discord',
      sectionSubtitle:
        'All configuration is kept in private channels on your server. Logoto does not use an external database.',
      cards: {
        nativeTitle: '01. Storage in Discord',
        nativeDesc:
          'The /setup command creates a private Logoto category and the #log-logoto channel. Each event is a channel named {type}-{day}-{month}.',
        assetsTitle: '02. Four editable elements',
        assetsDesc:
          'Each element can be scheduled on its own or together with the others, on any date you choose.',
        assetsList: [
          { code: 'l-DD-MM', label: 'Server icon', spec: '512 × 512 px · All servers' },
          { code: 'n-DD-MM', label: 'Server name', spec: '2 to 100 characters · All servers' },
          { code: 'b-DD-MM', label: 'Server banner', spec: '960 × 540 px · Boost level 2+' },
          { code: 'i-DD-MM', label: 'Invite splash', spec: '1920 × 1080 px · Boost level 1+' },
        ],
        tzTitle: '03. Timezones',
        tzDesc:
          'Changes run at 00:00 local time. IANA timezones, UTC± offsets and daylight saving time are supported.',
        portableTitle: '04. Web dashboard and .txt export',
        portableDesc:
          'Manage your events from your browser with Discord login, or back up your schedule to a .txt file.',
        portableCta: 'Open Dashboard',
      },
    },
    workflow: {
      title: 'Set up in three steps',
      steps: [
        {
          num: '01',
          title: 'Configure your server',
          desc: 'Invite Logoto, then run /setup (or use the Dashboard) to create the private category and choose the language and timezone.',
        },
        {
          num: '02',
          title: 'Schedule your dates',
          desc: 'Add icons, banners, invite splashes or names from /settings or the Dashboard, with a preview before you confirm.',
        },
        {
          num: '03',
          title: 'Automatic updates',
          desc: 'Every day at 00:00 local time, Logoto applies the scheduled changes. A summary is posted in #log-logoto on days when something changes.',
        },
      ],
    },
    cta: {
      title: 'Ready to schedule your changes?',
      subtitle:
        'Add Logoto to your server, or read the documentation for commands and image hosts.',
      primary: 'Add to Discord',
      secondary: 'Documentation',
    },
    features: [
      {
        num: '01',
        title: 'Scheduling',
        desc: "Schedule your server's visual identity for a holiday, a season or an event, or apply a change immediately.",
      },
      {
        num: '02',
        title: 'Central management',
        desc: 'Manage the name, icon, banner and invite splash in one place. Logoto applies each change on the scheduled date.',
      },
      {
        num: '03',
        title: 'Less manual work',
        desc: 'No need to edit the server by hand on the day. Changes are applied without involving your moderation team.',
      },
    ],
    footer: {
      rights: 'Logoto. All rights reserved.',
      status: 'Status',
      github: 'GitHub',
      tos: 'Terms',
      privacy: 'Privacy',
    },
    docs: {
      sidebar: [
        { id: 'setup', label: 'Setup' },
        { id: 'how-it-works', label: 'How it works' },
        { id: 'timezone', label: 'Timezone' },
        { id: 'commands', label: 'Commands' },
        { id: 'events', label: 'Add an event' },
        { id: 'links', label: 'Image links' },
      ] as Array<{ id: DocSectionId; label: string }>,
    },
    legal: {
      tosLink: 'Terms of Service',
      privacyLink: 'Privacy Policy',
    },
  },
} as const satisfies Record<WebLocale, unknown>;
