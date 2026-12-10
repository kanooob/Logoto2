import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Link2,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { MAX_IMAGE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_MB } from '../../shared/uploadLimits';
import type { EventCategory, WebLocale } from '../types';
import {
  buildEventChannelName,
  COMMON_TIMEZONES,
  EVENT_TYPES,
  getEventTypeLabel,
  getMaxDaysInMonth,
  getMonthLabel,
  isSafeImageUrl,
  isValidDayForMonth,
  isValidServerName,
  normalizeTimeZone,
} from '../utils/logotoConfig';
import { ResilientImage } from './ResilientImage';

interface DashboardViewProps {
  locale: WebLocale;
  onLocaleChange: (locale: WebLocale) => void;
}

interface AuthConfig {
  oauthConfigured: boolean;
  botOnline: boolean;
  clientId: string;
  siteOrigin?: string;
  redirectUri: string;
}

interface DiscordUser {
  id: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
}

interface GuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  owner: boolean;
  botPresent: boolean;
  configured: boolean;
  timezone: string | null;
  locale: WebLocale | null;
  premiumTier: number;
}

interface GuildEventItem {
  id: string;
  channelName: string;
  type: EventCategory;
  day: number;
  month: number;
  value: string;
  imageSource?: 'lixiod' | 'discord' | 'external' | null;
  isLixiodImage?: boolean;
  boostWarning: string | null;
  syncPending?: boolean;
  syncAt?: number | null;
}

interface GuildDetail {
  guild: {
    id: string;
    name: string;
    iconUrl: string | null;
    premiumTier: number;
  };
  configured: boolean;
  config: {
    timezone: string;
    locale: WebLocale;
    logChannelId: string | null;
    logChannelName: string | null;
    restoreRoleEnabled: boolean;
    restoreRoleId: string | null;
    restoreRoleName: string | null;
    topic: string;
    localTime: string;
    syncPending?: boolean;
    syncAt?: number | null;
  };
  botPermissionsOk: boolean;
  botPermissionsError: string | null;
  botCanManageRoles: boolean;
  queue?: {
    pendingCount: number;
    deferredCount: number;
    nextSyncAt: number | null;
  };
  events: GuildEventItem[];
  importSummary?: {
    created: number;
    updated: number;
    unchanged?: number;
    deferred?: number;
    configUpdated: number;
    skipped: number;
    nextSyncAt?: number | null;
  };
  restoreSummary?: {
    action: 'enabled' | 'disabled' | 'synced';
    syncedChannels: number;
    createdRole: boolean;
  };
}

type GuildMutationResponse = GuildDetail & {
  error?: string;
  deferred?: boolean;
  unchanged?: boolean;
  syncAt?: number | null;
};

type ServerWorkspaceTab = 'events' | 'bot';
type GuildFilterMode = 'all' | 'configured' | 'unconfigured';

function getTodayDayMonth(timezone?: string): { day: number; month: number } {
  const now = new Date();
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        day: 'numeric',
        month: 'numeric',
      }).formatToParts(now);
      const dayVal = Number(parts.find((p) => p.type === 'day')?.value);
      const monthVal = Number(parts.find((p) => p.type === 'month')?.value);
      if (Number.isInteger(dayVal) && Number.isInteger(monthVal)) {
        return { day: dayVal, month: monthVal };
      }
    } catch {
      // Fallback to local browser date for fixed UTC offsets or unsupported strings
    }
  }
  return { day: now.getDate(), month: now.getMonth() + 1 };
}

function formatSyncAtHint(syncAt: number | null | undefined, isFr: boolean): string | null {
  if (!syncAt || !Number.isFinite(syncAt)) return null;
  const diffMs = Math.max(0, syncAt - Date.now());
  const diffMin = Math.max(1, Math.ceil(diffMs / 60_000));
  const timeStr = new Date(syncAt).toLocaleTimeString(isFr ? 'fr-FR' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return isFr ? `~${diffMin} min (${timeStr})` : `~${diffMin} min (${timeStr})`;
}

export function DashboardView({ locale }: DashboardViewProps) {
  const isFr = locale === 'fr';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageUploadInputRef = useRef<HTMLInputElement | null>(null);
  const eventFormRef = useRef<HTMLFormElement | null>(null);
  const latestDetailReqRef = useRef(0);

  // Auth state (Bearer token stored strictly in React memory, never localStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [user, setUser] = useState<DiscordUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  // Guilds & Selected Guild state (starts null so server selection is shown alone first)
  const [guildsLoading, setGuildsLoading] = useState(false);
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [guildSearch, setGuildSearch] = useState('');
  const [guildFilter, setGuildFilter] = useState<GuildFilterMode>('all');
  const [botOnline, setBotOnline] = useState(false);
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ServerWorkspaceTab>('events');

  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<GuildDetail | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<
    'locale' | 'timezone' | 'restore_enable' | 'restore_disable' | 'restore_sync' | null
  >(null);
  const [pendingTimezone, setPendingTimezone] = useState<string | null>(null);
  const [botConfigFeedback, setBotConfigFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Setup wizard form (for unconfigured servers)
  const [setupLocale, setSetupLocale] = useState<WebLocale>(locale);
  const [setupTz, setSetupTz] = useState<string>('Europe/Paris');
  const [setupRestoreRole, setSetupRestoreRole] = useState<boolean>(false);

  // Config editors (/settings)
  const [customTzInput, setCustomTzInput] = useState<string>('UTC');
  const [copiedTopic, setCopiedTopic] = useState(false);

  // Event filters & CRUD form (defaulting to today's date)
  const initialToday = useMemo(() => getTodayDayMonth(), []);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | EventCategory>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
  const [draftType, setDraftType] = useState<EventCategory>('l');
  const [draftMonth, setDraftMonth] = useState<number>(initialToday.month);
  const [draftDay, setDraftDay] = useState<string>(String(initialToday.day));
  const [draftValue, setDraftValue] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Direct image upload state inside Create/Edit Event form
  const [imageSourceMode, setImageSourceMode] = useState<'thirdparty' | 'discord' | 'direct'>('thirdparty');
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [directUrlInput, setDirectUrlInput] = useState('');
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const localPreviewUrlRef = useRef<string | null>(null);
  const [currentImageIsLixiod, setCurrentImageIsLixiod] = useState(false);
  const [currentImageHostLabel, setCurrentImageHostLabel] = useState<string | null>(null);
  const [deletingLixiodImage, setDeletingLixiodImage] = useState(false);
  const [deleteAlsoLixiod, setDeleteAlsoLixiod] = useState(true);
  const [imageUploading, setImageUploading] = useState(false);
  const [uploadCooldownSec, setUploadCooldownSec] = useState(0);
  const [uploadStatusMsg, setUploadStatusMsg] = useState<{
    kind: 'ok' | 'err';
    text: string;
    code?: string;
  } | null>(null);

  const updateLocalPreviewUrl = useCallback((nextUrl: string | null) => {
    if (localPreviewUrlRef.current && localPreviewUrlRef.current !== nextUrl) {
      URL.revokeObjectURL(localPreviewUrlRef.current);
    }
    localPreviewUrlRef.current = nextUrl;
    setLocalPreviewUrl(nextUrl);
  }, []);

  useEffect(() => {
    return () => {
      if (localPreviewUrlRef.current) {
        URL.revokeObjectURL(localPreviewUrlRef.current);
        localPreviewUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!sourceMenuOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(ev.target as Node)) {
        setSourceMenuOpen(false);
      }
    };
    const handleEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [sourceMenuOpen]);

  useEffect(() => {
    if (uploadCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setUploadCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [uploadCooldownSec]);

  const apiFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers ?? {});
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      if (init.method && init.method !== 'GET') {
        headers.set('X-Requested-With', 'LogotoDashboard');
        if (init.body && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
      }
      return fetch(url, { ...init, headers, credentials: 'include' });
    },
    [authToken]
  );

  const loadGuilds = useCallback(
    async (tokenOverride?: string | null) => {
      setGuildsLoading(true);
      try {
        const headers = new Headers();
        const effectiveToken = tokenOverride !== undefined ? tokenOverride : authToken;
        if (effectiveToken) {
          headers.set('Authorization', `Bearer ${effectiveToken}`);
        }
        const res = await fetch('/api/dashboard/guilds', { headers, credentials: 'include' });
        if (res.status === 401) {
          setUser(null);
          setAuthToken(null);
          return;
        }
        if (!res.ok) throw new Error('Failed to load guilds');
        const data = (await res.json()) as { botOnline: boolean; guilds: GuildSummary[] };
        setBotOnline(data.botOnline);
        setGuilds(data.guilds);
        setSelectedGuildId((prev) => {
          if (prev && data.guilds.some((g) => g.id === prev)) return prev;
          return null;
        });
      } catch {
        setBannerMsg({
          kind: 'err',
          text: isFr
            ? 'Impossible de récupérer la liste de vos serveurs Discord.'
            : 'Unable to load your Discord servers.',
        });
      } finally {
        setGuildsLoading(false);
      }
    },
    [authToken, isFr]
  );

  const loadGuildsRef = useRef(loadGuilds);
  useEffect(() => {
    loadGuildsRef.current = loadGuilds;
  }, [loadGuilds]);

  const loadGuildDetail = useCallback(
    async (guildId: string) => {
      const reqSeq = ++latestDetailReqRef.current;
      setDetailLoading(true);
      setDetail((prev) => (prev?.guild.id === guildId ? prev : null));
      setFormOpen(false);
      setConfirmDeleteId(null);
      setBotConfigFeedback(null);
      setPendingTimezone(null);
      try {
        const res = await apiFetch(`/api/dashboard/guilds/${encodeURIComponent(guildId)}`);
        if (latestDetailReqRef.current !== reqSeq) return;
        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string; botMissing?: boolean };
          if (latestDetailReqRef.current !== reqSeq) return;
          if (!errData.botMissing) {
            setBannerMsg({
              kind: 'err',
              text: errData.error || (isFr ? 'Erreur lors du chargement du serveur.' : 'Failed to load server.'),
            });
          }
          return;
        }
        const data = (await res.json()) as GuildDetail;
        if (latestDetailReqRef.current !== reqSeq) return;
        setDetail(data);
        setCustomTzInput(data.config.timezone);
        setGuilds((prev) => {
          let changed = false;
          const next = prev.map((g) => {
            if (g.id !== guildId) return g;
            if (
              g.configured === data.configured &&
              g.timezone === data.config.timezone &&
              g.locale === data.config.locale
            ) {
              return g;
            }
            changed = true;
            return {
              ...g,
              configured: data.configured,
              timezone: data.config.timezone,
              locale: data.config.locale,
            };
          });
          return changed ? next : prev;
        });
      } catch {
        if (latestDetailReqRef.current !== reqSeq) return;
        setBannerMsg({
          kind: 'err',
          text: isFr ? 'Erreur réseau lors du chargement du serveur.' : 'Network error loading server.',
        });
      } finally {
        if (latestDetailReqRef.current === reqSeq) {
          setDetailLoading(false);
        }
      }
    },
    [apiFetch, isFr]
  );

  // Initial auth status check
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const originParam = encodeURIComponent(window.location.origin);
        const [cfgRes, meRes] = await Promise.all([
          fetch(`/api/auth/config?locale=${encodeURIComponent(locale)}&origin=${originParam}`, {
            credentials: 'include',
          }),
          fetch('/api/auth/me', { credentials: 'include' }),
        ]);
        if (!active) return;
        if (cfgRes.ok) {
          setAuthConfig((await cfgRes.json()) as AuthConfig);
        }
        if (meRes.ok) {
          const meData = (await meRes.json()) as { authenticated: boolean; user: DiscordUser | null };
          if (meData.authenticated && meData.user) {
            setUser(meData.user);
            await loadGuildsRef.current(null);
          }
        }
      } catch {
        // Ignore
      } finally {
        if (active) setAuthLoading(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [locale]);

  // Listen for OAuth popup completion
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      const origin = event.origin;
      const configuredOrigin = authConfig?.siteOrigin || '';
      const isAllowedOrigin =
        origin === window.location.origin ||
        Boolean(configuredOrigin && origin === configuredOrigin);
      if (!isAllowedOrigin) return;

      if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        setAuthError(isFr ? 'Connexion Discord annulée.' : 'Discord login cancelled.');
        return;
      }

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        const exchangeCode =
          typeof event.data?.exchangeCode === 'string' ? event.data.exchangeCode : '';
        try {
          if (exchangeCode) {
            const exRes = await fetch('/api/auth/exchange', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'LogotoDashboard',
              },
              credentials: 'include',
              body: JSON.stringify({ exchangeCode }),
            });
            if (exRes.ok) {
              const exData = (await exRes.json()) as { token: string; user: DiscordUser };
              setAuthToken(exData.token);
              setUser(exData.user);
              setAuthError(null);
              setSelectedGuildId(null);
              await loadGuilds(exData.token);
              return;
            }
          }

          const meRes = await fetch('/api/auth/me', { credentials: 'include' });
          if (meRes.ok) {
            const meData = (await meRes.json()) as { authenticated: boolean; user: DiscordUser | null };
            if (meData.authenticated && meData.user) {
              setUser(meData.user);
              setAuthError(null);
              setSelectedGuildId(null);
              await loadGuilds(null);
            }
          }
        } catch {
          setAuthError(isFr ? 'Échec de validation de la session Discord.' : 'Failed to verify Discord session.');
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [authConfig?.siteOrigin, isFr, loadGuilds]);

  const selectedGuildSummary = useMemo(
    () => guilds.find((g) => g.id === selectedGuildId) ?? null,
    [guilds, selectedGuildId]
  );

  const selectedGuildIdToLoad = selectedGuildSummary?.id ?? null;
  const selectedGuildBotPresent = Boolean(selectedGuildSummary?.botPresent);
  const userId = user?.id ?? null;

  useEffect(() => {
    if (userId && selectedGuildIdToLoad && selectedGuildBotPresent && botOnline) {
      void loadGuildDetail(selectedGuildIdToLoad);
    } else {
      setDetail(null);
    }
  }, [userId, selectedGuildIdToLoad, selectedGuildBotPresent, botOnline, loadGuildDetail]);

  const handleSelectGuild = (guildId: string) => {
    setSelectedGuildId(guildId);
    setActiveTab('events');
    setBannerMsg(null);
    setSearchQuery('');
    setTypeFilter('all');
    setFormOpen(false);
    setConfirmDeleteId(null);
    setSetupRestoreRole(false);
  };

  const handleBackToServers = () => {
    setSelectedGuildId(null);
    setDetail(null);
    setBannerMsg(null);
    setFormOpen(false);
    setConfirmDeleteId(null);
  };

  const handleDiscordLogin = async () => {
    setAuthError(null);
    try {
      const originParam = encodeURIComponent(window.location.origin);
      const res = await fetch(
        `/api/auth/discord/url?locale=${encodeURIComponent(locale)}&origin=${originParam}`,
        {
          credentials: 'include',
        }
      );
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setAuthError(data.error || (isFr ? 'OAuth Discord indisponible.' : 'Discord OAuth unavailable.'));
        return;
      }

      const popup = window.open(data.url, 'discord_oauth', 'width=540,height=740');
      if (!popup) {
        setAuthError(
          isFr
            ? 'Popup bloquée par le navigateur. Autorisez les popups pour vous connecter avec Discord.'
            : 'Popup blocked by browser. Please allow popups to sign in with Discord.'
        );
      }
    } catch {
      setAuthError(isFr ? 'Impossible de démarrer la connexion Discord.' : 'Unable to start Discord login.');
    }
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthToken(null);
    setUser(null);
    setGuilds([]);
    setSelectedGuildId(null);
    setDetail(null);
    setBannerMsg(null);
  };

  const handleSetupGuild = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedGuildSummary) return;
    if (!normalizeTimeZone(setupTz)) {
      setBannerMsg({
        kind: 'err',
        text: isFr ? 'Fuseau horaire invalide.' : 'Invalid timezone.',
      });
      return;
    }

    setActionBusy(true);
    setBannerMsg(null);
    try {
      const res = await apiFetch(
        `/api/dashboard/guilds/${encodeURIComponent(selectedGuildSummary.id)}/setup`,
        {
          method: 'POST',
          body: JSON.stringify({
            locale: setupLocale,
            timezone: setupTz,
            restoreRole: setupRestoreRole,
          }),
        }
      );
      const data = (await res.json().catch(() => null)) as (GuildDetail & { error?: string }) | null;
      if (!res.ok || !data) {
        setBannerMsg({ kind: 'err', text: data?.error || 'Setup failed' });
        return;
      }
      setDetail(data);
      setCustomTzInput(data.config.timezone);
      setGuilds((prev) =>
        prev.map((g) =>
          g.id === selectedGuildSummary.id
            ? { ...g, configured: true, timezone: data.config.timezone, locale: data.config.locale }
            : g
        )
      );
      setBannerMsg({
        kind: 'ok',
        text: isFr
          ? 'Logoto initialisé sur Discord (#log-logoto créé).'
          : 'Logoto initialized on Discord (#log-logoto created).',
      });
    } catch {
      setBannerMsg({
        kind: 'err',
        text: isFr
          ? 'Erreur réseau ou délai dépassé lors de l’initialisation sur Discord. Réessayez.'
          : 'Network error or timeout while initializing on Discord. Please try again.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleUpdateConfig = async (updates: {
    timezone?: string;
    locale?: WebLocale;
    restoreRole?: boolean;
    syncRestoreRole?: boolean;
  }) => {
    if (!detail) return;
    const isRestoreUpdate =
      updates.restoreRole !== undefined || Boolean(updates.syncRestoreRole);
    const nextPendingAction =
      updates.restoreRole === true
        ? 'restore_enable'
        : updates.restoreRole === false
          ? 'restore_disable'
          : updates.syncRestoreRole
            ? 'restore_sync'
            : updates.timezone !== undefined
              ? 'timezone'
              : updates.locale !== undefined
                ? 'locale'
                : null;

    if (isRestoreUpdate) {
      setActionBusy(true);
    }
    setPendingAction(nextPendingAction);
    setBannerMsg(null);
    setBotConfigFeedback(null);
    try {
      const res = await apiFetch(
        `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/config`,
        {
          method: 'PATCH',
          body: JSON.stringify(updates),
        }
      );
      const data = (await res.json().catch(() => null)) as GuildMutationResponse | null;
      if (!res.ok || !data) {
        const errText =
          data?.error ||
          (isFr ? 'Échec de la mise à jour sur Discord.' : 'Discord configuration update failed.');
        setBannerMsg({ kind: 'err', text: errText });
        setBotConfigFeedback({ kind: 'err', text: errText });
        return;
      }
      setDetail(data);
      setCustomTzInput(data.config.timezone);
      setGuilds((prev) =>
        prev.map((g) =>
          g.id === detail.guild.id
            ? {
                ...g,
                configured: data.configured,
                timezone: data.config.timezone,
                locale: data.config.locale,
              }
            : g
        )
      );
      const syncedCount = data.restoreSummary?.syncedChannels ?? 0;

      if (updates.restoreRole === true) {
        if (!data.botPermissionsOk) {
          setBannerMsg({
            kind: 'err',
            text: isFr
              ? 'Rôle Logoto Restore attribué au bot, mais il manque encore des permissions sur Discord. Si Logoto Restore n’était pas activé avant de retirer le bot, ses anciens salons privés ne lui donnent pas encore accès : accordez-les manuellement dans Discord puis cliquez sur Actualiser.'
              : 'Logoto Restore role was assigned to the bot, but permissions are still missing on Discord. If Logoto Restore was not enabled before removing the bot, old private channels will not grant access yet—grant them in Discord then click Refresh.',
          });
          return;
        }
        if (!data.configured) {
          setBannerMsg({
            kind: 'err',
            text: isFr
              ? 'Rôle Logoto Restore attribué au bot, mais aucun salon #log-logoto existant n’a été trouvé. Si ce rôle n’avait pas été activé avant le retrait du bot, donnez au bot l’accès à votre ancienne catégorie Logoto dans Discord puis actualisez, ou lancez une initialisation ci-dessous.'
              : 'Logoto Restore role was assigned to the bot, but no existing #log-logoto channel was found. If this role was not enabled before removing the bot, grant the bot access to your old Logoto category in Discord then refresh, or initialize below.',
          });
          return;
        }
        const okText = isFr
          ? `Rôle Logoto Restore activé et synchronisé sur ${syncedCount} salon(s) Logoto.`
          : `Logoto Restore role enabled and synced across ${syncedCount} Logoto channel(s).`;
        setBannerMsg({ kind: 'ok', text: okText });
        setBotConfigFeedback({ kind: 'ok', text: okText });
        return;
      }

      if (updates.restoreRole === false) {
        const okText = isFr
          ? 'Rôle Logoto Restore désactivé et supprimé du serveur.'
          : 'Logoto Restore role disabled and removed from the server.';
        setBannerMsg({ kind: 'ok', text: okText });
        setBotConfigFeedback({ kind: 'ok', text: okText });
        return;
      }

      if (updates.syncRestoreRole) {
        const okText = isFr
          ? `Permissions de Logoto Restore synchronisées sur ${syncedCount} salon(s) Logoto.`
          : `Logoto Restore permissions synced across ${syncedCount} Logoto channel(s).`;
        setBannerMsg({ kind: 'ok', text: okText });
        setBotConfigFeedback({ kind: 'ok', text: okText });
        return;
      }

      if (updates.timezone !== undefined) {
        const syncHint = formatSyncAtHint(data.syncAt ?? data.config.syncAt, isFr);
        const okText = data.deferred
          ? isFr
            ? `Fuseau horaire enregistré : ${data.config.timezone} (${data.config.localTime}). File d'attente intelligente : synchronisation Discord prévue ${syncHint ? `dans ${syncHint}` : 'sous peu'} pour éviter le spam.`
            : `Timezone saved: ${data.config.timezone} (${data.config.localTime}). Smart queue: Discord sync scheduled ${syncHint ? `in ${syncHint}` : 'shortly'} to avoid rate limits.`
          : isFr
            ? `Fuseau horaire enregistré : ${data.config.timezone} (heure locale : ${data.config.localTime}).`
            : `Timezone saved: ${data.config.timezone} (local time: ${data.config.localTime}).`;
        setBannerMsg({ kind: 'ok', text: okText });
        setBotConfigFeedback({ kind: 'ok', text: okText });
        return;
      }

      if (updates.locale !== undefined) {
        const langName = data.config.locale === 'fr' ? 'Français' : 'English';
        const syncHint = formatSyncAtHint(data.syncAt ?? data.config.syncAt, isFr);
        const okText = data.deferred
          ? isFr
            ? `Langue du bot enregistrée : ${langName}. File d'attente intelligente : synchronisation Discord prévue ${syncHint ? `dans ${syncHint}` : 'sous peu'} pour éviter le spam.`
            : `Bot language saved: ${langName}. Smart queue: Discord sync scheduled ${syncHint ? `in ${syncHint}` : 'shortly'} to avoid rate limits.`
          : isFr
            ? `Langue du bot mise à jour : ${langName}.`
            : `Bot language updated: ${langName}.`;
        setBannerMsg({ kind: 'ok', text: okText });
        setBotConfigFeedback({ kind: 'ok', text: okText });
        return;
      }

      const fallbackOk = isFr ? 'Configuration du bot mise à jour.' : 'Bot configuration updated.';
      setBannerMsg({ kind: 'ok', text: fallbackOk });
      setBotConfigFeedback({ kind: 'ok', text: fallbackOk });
    } catch {
      const netErr = isFr
        ? 'Erreur réseau ou délai dépassé lors de la communication avec Discord. Réessayez.'
        : 'Network error or timeout while communicating with Discord. Please try again.';
      setBannerMsg({ kind: 'err', text: netErr });
      setBotConfigFeedback({ kind: 'err', text: netErr });
    } finally {
      setPendingTimezone(null);
      if (isRestoreUpdate) {
        setActionBusy(false);
      }
      setPendingAction(null);
    }
  };

  const handleCustomTzSubmit = (e: FormEvent) => {
    e.preventDefault();
    const norm = normalizeTimeZone(customTzInput);
    if (!norm) {
      const errText = isFr
        ? 'Fuseau invalide. Exemple : Europe/Paris, Asia/Pyongyang, UTC+1.'
        : 'Invalid timezone. Example: Europe/Paris, Asia/Pyongyang, UTC+1.';
      setBannerMsg({ kind: 'err', text: errText });
      setBotConfigFeedback({ kind: 'err', text: errText });
      return;
    }
    setPendingTimezone(norm);
    void handleUpdateConfig({ timezone: norm });
  };

  const scrollToEventForm = useCallback(() => {
    window.requestAnimationFrame(() => {
      eventFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  const openCreateForm = (prefillUrl?: string) => {
    const today = getTodayDayMonth(detail?.config.timezone);
    const hasPrefill = typeof prefillUrl === 'string' && prefillUrl.trim().length > 0;
    setEditingChannelId(null);
    setDraftType('l');
    setDraftMonth(today.month);
    setDraftDay(String(today.day));
    setDraftValue(hasPrefill ? prefillUrl.trim() : '');
    setDirectUrlInput(hasPrefill ? prefillUrl.trim() : '');
    setImageSourceMode(hasPrefill ? 'direct' : 'thirdparty');
    setSourceMenuOpen(false);
    setIsDragOver(false);
    updateLocalPreviewUrl(null);
    setCurrentImageIsLixiod(false);
    setCurrentImageHostLabel(null);
    setFormError(null);
    setUploadStatusMsg(null);
    setFormOpen(true);
    scrollToEventForm();
  };

  const openEditForm = (ev: GuildEventItem) => {
    setEditingChannelId(ev.id);
    setDraftType(ev.type);
    setDraftMonth(ev.month);
    setDraftDay(String(ev.day));
    setDraftValue(ev.value);
    updateLocalPreviewUrl(null);
    setSourceMenuOpen(false);
    setIsDragOver(false);
    if (ev.type === 'n') {
      setDirectUrlInput('');
      setImageSourceMode('thirdparty');
      setCurrentImageIsLixiod(false);
      setCurrentImageHostLabel(null);
    } else if (ev.imageSource === 'external') {
      setDirectUrlInput(ev.value);
      setImageSourceMode('direct');
      setCurrentImageIsLixiod(false);
      setCurrentImageHostLabel(null);
    } else if (ev.imageSource === 'discord') {
      setDirectUrlInput('');
      setImageSourceMode('discord');
      setCurrentImageIsLixiod(false);
      setCurrentImageHostLabel('Discord');
    } else {
      setDirectUrlInput('');
      setImageSourceMode('thirdparty');
      setCurrentImageIsLixiod(Boolean(ev.isLixiodImage || ev.imageSource === 'lixiod'));
      setCurrentImageHostLabel(ev.isLixiodImage || ev.imageSource === 'lixiod' ? 'Lixiod' : null);
    }
    setFormError(null);
    setUploadStatusMsg(null);
    setFormOpen(true);
    scrollToEventForm();
  };

  const parsedDraftDay = /^\d{1,2}$/.test(draftDay.trim()) ? Number(draftDay.trim()) : NaN;
  const isDraftDateValid =
    Number.isInteger(parsedDraftDay) && isValidDayForMonth(parsedDraftDay, draftMonth);
  const previewChannelName = isDraftDateValid
    ? buildEventChannelName(draftType, parsedDraftDay, draftMonth)
    : `${draftType}-?-${draftMonth}`;

  const handleEventSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setFormError(null);

    if (!Number.isInteger(parsedDraftDay) || !isValidDayForMonth(parsedDraftDay, draftMonth)) {
      setFormError(
        isFr
          ? `Jour invalide pour ${getMonthLabel('fr', draftMonth)} (max ${getMaxDaysInMonth(draftMonth)}).`
          : `Invalid day for ${getMonthLabel('en', draftMonth)} (max ${getMaxDaysInMonth(draftMonth)}).`
      );
      return;
    }

    const cleanVal = draftValue.trim();
    if (draftType === 'n') {
      if (!isValidServerName(cleanVal)) {
        setFormError(
          isFr
            ? 'Le nom du serveur doit contenir entre 2 et 100 caractères.'
            : 'Server name must be between 2 and 100 characters.'
        );
        return;
      }
    } else if (!isSafeImageUrl(cleanVal)) {
      setFormError(
        isFr
          ? "L'URL doit commencer par https:// et pointer vers un domaine public valide."
          : 'URL must start with https:// and point to a valid public host.'
      );
      return;
    }

    setActionBusy(true);
    try {
      const endpoint = editingChannelId
        ? `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/events/${encodeURIComponent(editingChannelId)}`
        : `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/events`;
      const res = await apiFetch(endpoint, {
        method: editingChannelId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          type: draftType,
          month: draftMonth,
          day: parsedDraftDay,
          value: cleanVal,
        }),
      });
      const data = (await res.json().catch(() => null)) as GuildMutationResponse | null;
      if (!res.ok || !data) {
        setFormError(data?.error || 'Failed to save event');
        return;
      }
      setDetail(data);
      setFormOpen(false);
      const syncHint = formatSyncAtHint(data.syncAt, isFr);
      setBannerMsg({
        kind: 'ok',
        text: data.unchanged
          ? isFr
            ? `Salon #${previewChannelName} déjà à jour (aucun appel Discord nécessaire).`
            : `Channel #${previewChannelName} is already up to date (no Discord call needed).`
          : data.deferred
            ? isFr
              ? `Salon #${previewChannelName} enregistré dans la file d'attente intelligente. Synchronisation Discord prévue ${syncHint ? `dans ${syncHint}` : 'sous peu'} pour éviter le spam.`
              : `Channel #${previewChannelName} saved in the smart queue. Discord sync scheduled ${syncHint ? `in ${syncHint}` : 'shortly'} to avoid rate limits.`
            : isFr
              ? `Salon #${previewChannelName} enregistré sur Discord.`
              : `Channel #${previewChannelName} saved on Discord.`,
      });
    } catch {
      setFormError(
        isFr ? 'Erreur réseau lors de l’enregistrement.' : 'Network error while saving event.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteEvent = async (channelId: string, deleteLixiod = false) => {
    if (!detail) return;
    setActionBusy(true);
    try {
      const qs = deleteLixiod ? '?deleteLixiodImage=1' : '';
      const res = await apiFetch(
        `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/events/${encodeURIComponent(channelId)}${qs}`,
        { method: 'DELETE' }
      );
      const data = (await res.json().catch(() => null)) as
        | (GuildDetail & { error?: string; lixiodImageDeleted?: boolean })
        | null;
      if (!res.ok || !data) {
        setBannerMsg({ kind: 'err', text: data?.error || 'Delete failed' });
        return;
      }
      setDetail(data);
      setConfirmDeleteId(null);
      setBannerMsg({
        kind: 'ok',
        text: data.lixiodImageDeleted
          ? isFr
            ? 'Salon événement supprimé de Discord et image supprimée de Lixiod.'
            : 'Event channel deleted from Discord and image deleted from Lixiod.'
          : isFr
            ? 'Salon événement supprimé de Discord.'
            : 'Event channel deleted from Discord.',
      });
    } catch {
      setBannerMsg({
        kind: 'err',
        text: isFr ? 'Erreur réseau lors de la suppression.' : 'Network error while deleting event.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleExportTxt = async () => {
    if (!detail) return;
    try {
      const res = await apiFetch(`/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/export`);
      if (!res.ok) {
        setBannerMsg({ kind: 'err', text: isFr ? 'Échec de l’export.' : 'Export failed.' });
        return;
      }
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `logoto-export-${new Date().toISOString().slice(0, 10)}.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setBannerMsg({ kind: 'err', text: isFr ? 'Erreur réseau lors de l’export.' : 'Export network error.' });
    }
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !detail) return;

    if (file.size > 512 * 1024) {
      setBannerMsg({
        kind: 'err',
        text: isFr ? 'Fichier trop volumineux (max 512 Ko).' : 'File too large (max 512 KB).',
      });
      return;
    }

    setActionBusy(true);
    try {
      const content = await file.text();
      const res = await apiFetch(
        `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/import`,
        {
          method: 'POST',
          body: JSON.stringify({ content }),
        }
      );
      const data = (await res.json().catch(() => null)) as (GuildDetail & { error?: string }) | null;
      if (!res.ok || !data) {
        setBannerMsg({ kind: 'err', text: data?.error || 'Import failed' });
        return;
      }
      setDetail(data);
      setCustomTzInput(data.config.timezone);
      setGuilds((prev) =>
        prev.map((g) =>
          g.id === data.guild.id
            ? {
                ...g,
                configured: data.configured,
                timezone: data.config.timezone,
                locale: data.config.locale,
              }
            : g
        )
      );
      if (data.importSummary) {
        const s = data.importSummary;
        const unchangedCount = s.unchanged ?? 0;
        const deferredCount = s.deferred ?? 0;
        const syncHint = formatSyncAtHint(s.nextSyncAt, isFr);
        const partsFr = [
          `${s.created} créé(s)`,
          `${s.updated} mis à jour`,
          `${s.configUpdated} config`,
          ...(unchangedCount > 0 ? [`${unchangedCount} inchangé(s)`] : []),
          ...(deferredCount > 0
            ? [
                `${deferredCount} en file d'attente intelligente${syncHint ? ` (${syncHint})` : ''}`,
              ]
            : []),
          `${s.skipped} ignoré(s)`,
        ];
        const partsEn = [
          `${s.created} created`,
          `${s.updated} updated`,
          `${s.configUpdated} config`,
          ...(unchangedCount > 0 ? [`${unchangedCount} unchanged`] : []),
          ...(deferredCount > 0
            ? [`${deferredCount} in smart queue${syncHint ? ` (${syncHint})` : ''}`]
            : []),
          `${s.skipped} skipped`,
        ];
        setBannerMsg({
          kind: 'ok',
          text: isFr
            ? `Importation Discord terminée : ${partsFr.join(', ')}.`
            : `Discord import complete: ${partsEn.join(', ')}.`,
        });
      }
    } catch {
      setBannerMsg({
        kind: 'err',
        text: isFr ? 'Erreur réseau lors de l’importation.' : 'Network error during import.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCopyTopic = async () => {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.config.topic);
      setCopiedTopic(true);
      window.setTimeout(() => setCopiedTopic(false), 1800);
    } catch {
      // Ignore
    }
  };

  const processImageFile = async (file: File, forcedProvider?: 'thirdparty' | 'discord') => {
    if (imageUploading || uploadCooldownSec > 0) return;

    const targetProvider: 'thirdparty' | 'discord' =
      forcedProvider ?? (imageSourceMode === 'discord' ? 'discord' : 'thirdparty');

    const allowedMimes = new Set([
      'image/png',
      'image/x-png',
      'image/jpeg',
      'image/jpg',
      'image/pjpeg',
      'image/gif',
      'image/webp',
    ]);
    const hasImageExt = /\.(png|jpe?g|gif|webp)$/i.test(file.name);
    if ((file.type && !allowedMimes.has(file.type.toLowerCase()) && !hasImageExt) || (!file.type && !hasImageExt)) {
      setUploadStatusMsg({
        kind: 'err',
        text: isFr
          ? 'Format non supporté. Utilisez une image PNG, JPG, GIF ou WEBP.'
          : 'Unsupported format. Use a PNG, JPG, GIF, or WEBP image.',
      });
      return;
    }

    if (file.size === 0) {
      setUploadStatusMsg({
        kind: 'err',
        code: 'EMPTY_FILE',
        text: isFr ? 'Le fichier image est vide.' : 'The image file is empty.',
      });
      return;
    }

    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setUploadStatusMsg({
        kind: 'err',
        code: 'FILE_TOO_LARGE',
        text: isFr
          ? `Image trop volumineuse (max ${MAX_IMAGE_UPLOAD_MB} Mo).`
          : `Image too large (max ${MAX_IMAGE_UPLOAD_MB} MB).`,
      });
      return;
    }

    if (targetProvider === 'discord' && !detail) {
      setUploadStatusMsg({
        kind: 'err',
        text: isFr
          ? 'Sélectionnez un serveur configuré pour envoyer sur Discord.'
          : 'Select a configured server to upload to Discord.',
      });
      return;
    }

    setImageUploading(true);
    setUploadStatusMsg(null);
    setFormError(null);

    try {
      const params = new URLSearchParams({
        provider: targetProvider,
        locale,
      });
      if (targetProvider === 'discord' && detail) {
        params.set('guildId', detail.guild.id);
      }

      const headers = new Headers();
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      headers.set('X-Requested-With', 'LogotoDashboard');
      headers.set('Content-Type', file.type || 'application/octet-stream');

      const res = await fetch(`/api/dashboard/upload-image?${params.toString()}`, {
        method: 'POST',
        headers,
        body: file,
        credentials: 'include',
      });

      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        hostName?: string;
        isLixiod?: boolean;
        error?: string;
        code?: string;
        retryAfterSeconds?: number;
        deduplicated?: boolean;
      };

      if (!res.ok || !data.url) {
        if (res.status === 429 && typeof data.retryAfterSeconds === 'number' && data.retryAfterSeconds > 0) {
          setUploadCooldownSec(Math.ceil(data.retryAfterSeconds));
        }
        setUploadStatusMsg({
          kind: 'err',
          code: data.code,
          text:
            data.error ||
            (isFr ? "Échec de l'envoi de l'image." : 'Image upload failed.'),
        });
        return;
      }

      const hostLabel = data.hostName || (targetProvider === 'discord' ? 'Discord' : 'Web');
      const objectUrl = URL.createObjectURL(file);
      updateLocalPreviewUrl(objectUrl);

      if (!data.deduplicated) {
        setUploadCooldownSec(targetProvider === 'thirdparty' ? 12 : 5);
      }

      setDraftValue(data.url);
      setDirectUrlInput('');
      setCurrentImageIsLixiod(Boolean(data.isLixiod));
      setCurrentImageHostLabel(hostLabel);
      setUploadStatusMsg({
        kind: 'ok',
        text: isFr
          ? `Image vérifiée et prête (${hostLabel}).`
          : `Image verified and ready (${hostLabel}).`,
      });
    } catch {
      setUploadStatusMsg({
        kind: 'err',
        text: isFr
          ? "Erreur réseau lors de l'envoi de l'image."
          : 'Network error while uploading image.',
      });
    } finally {
      setImageUploading(false);
    }
  };

  const handleImageFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await processImageFile(file);
  };

  const handleImageDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    await processImageFile(file);
  };

  const handleDeleteLixiodImage = async () => {
    if (!detail || !currentImageIsLixiod || !isSafeImageUrl(draftValue) || deletingLixiodImage) {
      return;
    }

    setDeletingLixiodImage(true);
    setUploadStatusMsg(null);
    setFormError(null);

    try {
      const res = await apiFetch(
        `/api/dashboard/guilds/${encodeURIComponent(detail.guild.id)}/lixiod-image?locale=${encodeURIComponent(locale)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({
            imageUrl: draftValue.trim(),
            channelId: editingChannelId ?? undefined,
          }),
        }
      );

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        setUploadStatusMsg({
          kind: 'err',
          text:
            data.error ||
            (isFr
              ? "Impossible de supprimer l'image sur Lixiod."
              : 'Failed to delete image from Lixiod.'),
        });
        return;
      }

      updateLocalPreviewUrl(null);
      setDraftValue('');
      setDirectUrlInput('');
      setCurrentImageIsLixiod(false);
      setCurrentImageHostLabel(null);
      setUploadCooldownSec(0);
      setUploadStatusMsg({
        kind: 'ok',
        text: isFr
          ? 'Image supprimée de Lixiod. Importez une nouvelle image avant d’enregistrer.'
          : 'Image deleted from Lixiod. Upload a new image before saving.',
      });
    } catch {
      setUploadStatusMsg({
        kind: 'err',
        text: isFr
          ? "Erreur réseau lors de la suppression de l'image."
          : 'Network error while deleting image.',
      });
    } finally {
      setDeletingLixiodImage(false);
    }
  };

  const filteredGuilds = useMemo(() => {
    const q = guildSearch.trim().toLowerCase();
    return guilds.filter((g) => {
      if (guildFilter === 'configured' && !(g.botPresent && g.configured)) return false;
      if (guildFilter === 'unconfigured' && g.botPresent && g.configured) return false;
      if (!q) return true;
      return g.name.toLowerCase().includes(q);
    });
  }, [guilds, guildSearch, guildFilter]);

  const filteredEvents = useMemo(() => {
    if (!detail) return [];
    const q = searchQuery.trim().toLowerCase();
    return detail.events.filter((ev) => {
      if (typeFilter !== 'all' && ev.type !== typeFilter) return false;
      if (!q) return true;
      return (
        ev.channelName.includes(q) ||
        (ev.type === 'n' && ev.value.toLowerCase().includes(q))
      );
    });
  }, [detail, searchQuery, typeFilter]);

  const botInviteForGuild = (guildId: string) => {
    const cid = authConfig?.clientId || '1431383390162124920';
    return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(cid)}&guild_id=${encodeURIComponent(guildId)}&permissions=805325880&scope=bot%20applications.commands`;
  };

  // Loading state
  if (authLoading) {
    return (
      <div className="max-w-[1280px] w-full mx-auto px-4 sm:px-6 py-20 text-center text-[#b9bbbe] text-sm">
        {isFr ? 'Vérification de la session Discord…' : 'Checking Discord session…'}
      </div>
    );
  }

  // Unauthenticated Discord OAuth2 Screen (Clean, zero dev clutter)
  if (!user) {
    return (
      <div className="max-w-[600px] w-full mx-auto px-4 sm:px-6 py-12 sm:py-20 animate-fade-in-up">
        <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 sm:p-10 space-y-6 text-center">
          <div className="space-y-2.5">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#F2F3F5] tracking-tight text-balance">
              {isFr ? 'Dashboard Discord Logoto' : 'Logoto Discord Dashboard'}
            </h1>
            <p className="text-sm sm:text-base text-[#b9bbbe] leading-relaxed">
              {isFr
                ? 'Connectez-vous avec votre compte Discord pour initialiser Logoto et gérer vos événements en direct sur vos serveurs.'
                : 'Sign in with your Discord account to initialize Logoto and manage scheduled events live on your servers.'}
            </p>
          </div>

          {authError && (
            <div className="rounded-lg bg-[#f04747]/10 border border-[#f04747]/40 px-4 py-3 text-sm text-[#F2F3F5]">
              {authError}
            </div>
          )}

          {authConfig && !authConfig.oauthConfigured ? (
            <div className="rounded-lg bg-[#1e1f22] border border-white/10 px-4 py-3.5 text-sm text-[#b9bbbe]">
              {isFr
                ? 'La connexion Discord est momentanément indisponible. Réessayez plus tard.'
                : 'Discord sign-in is temporarily unavailable. Please try again later.'}
            </div>
          ) : (
            <div className="pt-2">
              <button
                type="button"
                onClick={handleDiscordLogin}
                className="w-full sm:w-auto inline-flex items-center justify-center h-12 px-7 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] text-white font-bold text-base transition-colors cursor-pointer whitespace-nowrap"
              >
                <span>{isFr ? 'Se connecter avec Discord' : 'Sign in with Discord'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Reusable User & Account Bar (Uniform h-10 button sizing)
  const renderAccountBar = () => (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-white/[0.08]">
      <div className="flex items-center gap-3.5 min-w-0">
        {user.avatarUrl ? (
          <ResilientImage
            src={user.avatarUrl}
            alt={user.username}
            fallbackLabel={user.username.slice(0, 2).toUpperCase()}
            className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
          />
        ) : (
          <div className="w-10 h-10 rounded-full bg-[#8c935d]/25 border border-[#8c935d]/40 flex items-center justify-center font-bold text-sm text-[#a3ab72] shrink-0">
            {user.username.slice(0, 2).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <h1 className="font-display text-lg sm:text-xl font-bold text-[#F2F3F5] truncate">
            {user.globalName || user.username}
          </h1>
          <p className="text-xs text-[#b9bbbe] font-mono truncate">@{user.username}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5">
        <button
          type="button"
          onClick={() => void loadGuilds()}
          disabled={guildsLoading}
          className="inline-flex items-center justify-center gap-2 h-10 px-4 sm:min-w-[132px] rounded-lg bg-[#2b2d31] hover:bg-[#313338] border border-white/10 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${guildsLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{isFr ? 'Actualiser' : 'Refresh'}</span>
        </button>

        <button
          type="button"
          onClick={handleLogout}
          className="inline-flex items-center justify-center gap-2 h-10 px-4 sm:min-w-[132px] rounded-lg bg-[#2b2d31] hover:bg-[#f04747]/15 border border-white/10 hover:border-[#f04747]/40 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{isFr ? 'Déconnexion' : 'Logout'}</span>
        </button>
      </div>
    </div>
  );

  // =========================================================================
  // STEP 1: STANDALONE SERVER SELECTION SCREEN
  // =========================================================================
  if (!selectedGuildSummary) {
    return (
      <div className="max-w-[1280px] w-full mx-auto px-4 sm:px-6 lg:px-10 py-8 space-y-6 animate-fade-in-up">
        {renderAccountBar()}

        {bannerMsg && (
          <div
            role="status"
            className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-sm ${
              bannerMsg.kind === 'ok'
                ? 'bg-[#2b2d31] border-[#8c935d]/50 text-[#F2F3F5]'
                : 'bg-[#f04747]/10 border-[#f04747]/50 text-[#F2F3F5]'
            }`}
          >
            <span>{bannerMsg.text}</span>
            <button
              type="button"
              onClick={() => setBannerMsg(null)}
              aria-label={isFr ? 'Fermer' : 'Dismiss'}
              className="w-8 h-8 inline-flex items-center justify-center rounded text-[#b9bbbe] hover:text-[#F2F3F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {!botOnline && (
          <div className="rounded-xl bg-[#2b2d31] border border-[#f04747]/40 px-4 py-3 text-sm text-[#F2F3F5] flex items-center gap-3">
            <AlertTriangle className="w-4 h-4 text-[#f04747] shrink-0" aria-hidden="true" />
            <span>
              {isFr
                ? 'Le bot Discord est hors ligne côté serveur. Connectez le bot pour lire et modifier les salons en direct.'
                : 'The Discord bot is currently offline on the server. Connect the bot to read and edit Discord channels live.'}
            </span>
          </div>
        )}

        <section className="space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-extrabold text-[#F2F3F5] tracking-tight">
                {isFr ? 'Sélectionnez un serveur Discord' : 'Select a Discord Server'}
              </h2>
              <p className="text-sm text-[#b9bbbe] mt-1">
                {isFr
                  ? 'Choisissez le serveur que vous souhaitez initialiser ou configurer.'
                  : 'Choose the server you want to initialize or configure.'}
              </p>
            </div>

            {guilds.length > 0 && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div
                  role="tablist"
                  aria-label={isFr ? 'Filtrer les serveurs' : 'Filter servers'}
                  className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-lg bg-[#2b2d31] border border-white/10"
                >
                  {(
                    [
                      { id: 'all', label: isFr ? 'Tous' : 'All' },
                      { id: 'configured', label: isFr ? 'Configurés' : 'Configured' },
                      { id: 'unconfigured', label: isFr ? 'À préparer' : 'Setup' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={guildFilter === item.id}
                      onClick={() => setGuildFilter(item.id)}
                      className={`h-9 px-3.5 inline-flex items-center justify-center text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        guildFilter === item.id
                          ? 'bg-[#8c935d] text-[#F2F3F5]'
                          : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search
                    className="w-4 h-4 text-[#b9bbbe] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={guildSearch}
                    onChange={(e) => setGuildSearch(e.target.value)}
                    placeholder={isFr ? 'Rechercher un serveur…' : 'Search servers…'}
                    className="w-full h-11 pl-9 pr-3 rounded-lg bg-[#2b2d31] border border-white/10 text-sm text-[#F2F3F5] focus:border-[#a3ab72] focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {guildsLoading && guilds.length === 0 ? (
            <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-12 text-center text-sm text-[#b9bbbe]">
              {isFr ? 'Chargement de vos serveurs Discord…' : 'Loading your Discord servers…'}
            </div>
          ) : guilds.length === 0 ? (
            <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-12 text-center text-sm text-[#b9bbbe]">
              {isFr
                ? 'Aucun serveur trouvé avec les permissions Administrateur ou Gérer le serveur.'
                : 'No servers found with Administrator or Manage Server permission.'}
            </div>
          ) : filteredGuilds.length === 0 ? (
            <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-12 text-center text-sm text-[#b9bbbe]">
              {isFr ? 'Aucun serveur ne correspond à votre recherche.' : 'No servers match your search.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredGuilds.map((g) => {
                const statusSummary = g.botPresent
                  ? g.configured
                    ? `${g.timezone ?? 'UTC'} · ${(g.locale ?? 'en').toUpperCase()}`
                    : isFr
                      ? 'À initialiser (/setup)'
                      : 'Needs /setup'
                  : isFr
                    ? 'Bot non ajouté'
                    : 'Bot not added';

                const actionLabel = g.botPresent
                  ? g.configured
                    ? isFr
                      ? 'Gérer'
                      : 'Manage'
                    : isFr
                      ? 'Initialiser'
                      : 'Setup'
                  : isFr
                    ? 'Inviter'
                    : 'Invite';

                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => handleSelectGuild(g.id)}
                    className="group text-left rounded-xl bg-[#2b2d31] border border-white/[0.08] hover:border-[#8c935d] p-4 sm:p-5 min-h-[84px] flex items-center justify-between gap-4 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {g.iconUrl ? (
                        <ResilientImage
                          src={g.iconUrl}
                          alt={g.name}
                          fallbackLabel={g.name.slice(0, 2).toUpperCase()}
                          className="w-12 h-12 rounded-xl object-cover shrink-0 border border-white/10"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-[#1e1f22] border border-white/10 flex items-center justify-center text-sm font-bold text-[#a3ab72] shrink-0">
                          {g.name.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-display text-base font-bold text-[#F2F3F5] truncate group-hover:text-[#a3ab72] transition-colors">
                          {g.name}
                        </p>
                        <p className="text-xs text-[#b9bbbe] truncate mt-0.5 tabular-nums">
                          {statusSummary}
                        </p>
                      </div>
                    </div>

                    <div className="inline-flex items-center gap-1 text-xs font-bold text-[#a3ab72] shrink-0">
                      <span>{actionLabel}</span>
                      <ChevronRight
                        className="w-4 h-4 transition-transform group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    );
  }

  // =========================================================================
  // STEP 2: DEDICATED SELECTED SERVER WORKSPACE
  // =========================================================================
  return (
    <div className="max-w-[1280px] w-full mx-auto px-4 sm:px-6 lg:px-10 py-8 space-y-6 animate-fade-in-up">
      {renderAccountBar()}

      {/* Server Contextual Header + Back to Server Selection */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 rounded-xl bg-[#2b2d31] border border-white/[0.08] p-4 sm:p-5">
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={handleBackToServers}
            className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/10 text-xs font-bold text-[#F2F3F5] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#a3ab72]" aria-hidden="true" />
            <span>{isFr ? 'Serveurs' : 'Servers'}</span>
          </button>

          <div className="flex items-center gap-3 min-w-0">
            {selectedGuildSummary.iconUrl ? (
              <ResilientImage
                src={selectedGuildSummary.iconUrl}
                alt={selectedGuildSummary.name}
                fallbackLabel={selectedGuildSummary.name.slice(0, 2).toUpperCase()}
                className="w-10 h-10 rounded-xl object-cover shrink-0 border border-white/10"
              />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-[#1e1f22] border border-white/10 flex items-center justify-center text-xs font-bold text-[#a3ab72] shrink-0">
                {selectedGuildSummary.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-extrabold text-[#F2F3F5] truncate">
                {selectedGuildSummary.name}
              </h2>
              {detail?.configured && (
                <p className="text-xs text-[#b9bbbe] tabular-nums truncate">
                  <span className="text-[#F2F3F5] font-medium">{detail.config.localTime}</span>
                  <span aria-hidden="true" className="mx-1.5">
                    ·
                  </span>
                  <span>{detail.config.timezone}</span>
                  <span aria-hidden="true" className="mx-1.5 hidden sm:inline">
                    ·
                  </span>
                  <span className="hidden sm:inline">
                    {isFr ? `Boost Niveau ${detail.guild.premiumTier}` : `Boost Level ${detail.guild.premiumTier}`}
                  </span>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Separated Bot Config vs Events Config Switcher (Uniform h-10 buttons) */}
        {detail?.configured && detail.botPermissionsOk && (
          <div
            role="tablist"
            aria-label={isFr ? 'Sections du serveur' : 'Server sections'}
            className="grid grid-cols-2 lg:inline-flex items-center gap-1 p-1 rounded-lg bg-[#1e1f22] border border-white/10 shrink-0 w-full lg:w-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'events'}
              onClick={() => setActiveTab('events')}
              className={`inline-flex items-center justify-center gap-2 h-10 px-4 lg:min-w-[155px] rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'events'
                  ? 'bg-[#8c935d] text-[#F2F3F5]'
                  : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {isFr ? 'Événements' : 'Events'}{' '}
                <span className="font-mono tabular-nums opacity-85">({detail.events.length})</span>
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'bot'}
              onClick={() => {
                setActiveTab('bot');
                setFormOpen(false);
              }}
              className={`inline-flex items-center justify-center gap-2 h-10 px-4 lg:min-w-[155px] rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'bot'
                  ? 'bg-[#8c935d] text-[#F2F3F5]'
                  : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
              }`}
            >
              <Settings className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isFr ? 'Paramètres bot' : 'Bot Settings'}</span>
            </button>
          </div>
        )}
      </div>

      {bannerMsg && (
        <div
          role="status"
          className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-sm ${
            bannerMsg.kind === 'ok'
              ? 'bg-[#2b2d31] border-[#8c935d]/50 text-[#F2F3F5]'
              : 'bg-[#f04747]/10 border-[#f04747]/50 text-[#F2F3F5]'
          }`}
        >
          <span>{bannerMsg.text}</span>
          <button
            type="button"
            onClick={() => setBannerMsg(null)}
            aria-label={isFr ? 'Fermer' : 'Dismiss'}
            className="w-8 h-8 inline-flex items-center justify-center rounded text-[#b9bbbe] hover:text-[#F2F3F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!botOnline && (
        <div className="rounded-xl bg-[#2b2d31] border border-[#f04747]/40 px-4 py-3 text-sm text-[#F2F3F5] flex items-center gap-3">
          <AlertTriangle className="w-4 h-4 text-[#f04747] shrink-0" aria-hidden="true" />
          <span>
            {isFr
              ? 'Le bot Discord est hors ligne côté serveur. Connectez le bot pour lire et modifier les salons en direct.'
              : 'The Discord bot is currently offline on the server. Connect the bot to read and edit Discord channels live.'}
          </span>
        </div>
      )}

      {!selectedGuildSummary.botPresent ? (
        <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-8 sm:p-12 text-center space-y-5">
          <Server className="w-10 h-10 text-[#a3ab72] mx-auto" aria-hidden="true" />
          <div className="space-y-2">
            <h3 className="font-display text-xl font-bold text-[#F2F3F5]">
              {selectedGuildSummary.name}
            </h3>
            <p className="text-sm text-[#b9bbbe] max-w-md mx-auto">
              {isFr
                ? "Logoto n'est pas encore présent sur ce serveur. Ajoutez-le puis cliquez sur Actualiser."
                : 'Logoto is not in this server yet. Invite the bot, then click Refresh.'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <a
              href={botInviteForGuild(selectedGuildSummary.id)}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full sm:w-auto sm:min-w-[200px] inline-flex items-center justify-center gap-2 h-11 px-5 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-sm font-bold text-[#F2F3F5] transition-colors whitespace-nowrap"
            >
              <span>{isFr ? 'Ajouter Logoto à ce serveur' : 'Add Logoto to this server'}</span>
              <ExternalLink className="w-4 h-4" aria-hidden="true" />
            </a>
            <button
              type="button"
              onClick={() => void loadGuilds()}
              className="w-full sm:w-auto sm:min-w-[140px] inline-flex items-center justify-center h-11 px-5 rounded-lg bg-[#1e1f22] border border-white/15 text-sm font-semibold text-[#F2F3F5] cursor-pointer whitespace-nowrap"
            >
              {isFr ? 'Actualiser' : 'Refresh'}
            </button>
          </div>
        </div>
      ) : detailLoading || !detail ? (
        <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-12 text-center text-sm text-[#b9bbbe]">
          {isFr ? 'Chargement des salons Discord…' : 'Loading Discord channels…'}
        </div>
      ) : !detail.botPermissionsOk ? (
        <div className="rounded-xl bg-[#2b2d31] border border-[#f04747]/50 p-6 space-y-4 max-w-2xl">
          <div className="space-y-2">
            <h3 className="font-display text-lg font-bold text-[#f04747]">
              {isFr ? 'Permissions du bot manquantes' : 'Missing Bot Permissions'}
            </h3>
            <p className="text-sm text-[#F2F3F5]/85 whitespace-pre-line">{detail.botPermissionsError}</p>
          </div>

          {detail.config.restoreRoleId && !detail.config.restoreRoleEnabled && (
            <div className="rounded-lg bg-[#1e1f22] border border-[#a3ab72]/35 p-4 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Shield className="w-4 h-4 text-[#a3ab72] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="text-xs font-bold text-[#F2F3F5]">
                    {isFr
                      ? `Rôle ${detail.config.restoreRoleName || 'Logoto Restore'} détecté sur ce serveur`
                      : `${detail.config.restoreRoleName || 'Logoto Restore'} role detected on this server`}
                  </p>
                  <p className="text-xs text-[#b9bbbe] leading-relaxed">
                    {detail.botCanManageRoles
                      ? isFr
                        ? 'Le bot ne possède plus ce rôle. Réattribuez-lui le rôle Logoto Restore pour lui redonner accès aux salons de configuration.'
                        : 'The bot no longer has this role. Re-assign the Logoto Restore role to restore access to your configuration channels.'
                      : isFr
                        ? 'Le bot n’a pas la permission Gérer les rôles (ManageRoles). Attribuez-lui le rôle Logoto Restore manuellement dans Discord puis cliquez sur Actualiser.'
                        : 'The bot lacks Manage Roles (ManageRoles) permission. Assign the Logoto Restore role manually in Discord, then click Refresh.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {detail.config.restoreRoleId && !detail.config.restoreRoleEnabled && detail.botCanManageRoles && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void handleUpdateConfig({ restoreRole: true })}
                className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-xs font-bold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {pendingAction === 'restore_enable' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>
                  {pendingAction === 'restore_enable'
                    ? isFr
                      ? 'Attribution en cours…'
                      : 'Assigning…'
                    : isFr
                      ? 'Attribuer le rôle Logoto Restore au bot'
                      : 'Assign Logoto Restore role to bot'}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={actionBusy || detailLoading}
              onClick={() => void loadGuildDetail(detail.guild.id)}
              className="inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/15 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#a3ab72] ${detailLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{isFr ? 'Actualiser' : 'Refresh'}</span>
            </button>
          </div>
        </div>
      ) : !detail.configured ? (
        /* Live /setup Flow */
        <form
          onSubmit={handleSetupGuild}
          className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-6 sm:p-8 space-y-6 max-w-2xl"
        >
          <div>
            <h3 className="font-display text-xl font-bold text-[#F2F3F5]">
              {isFr
                ? `Initialiser Logoto sur ${detail.guild.name} (/setup)`
                : `Initialize Logoto on ${detail.guild.name} (/setup)`}
            </h3>
            <p className="text-sm text-[#b9bbbe] mt-1">
              {isFr
                ? 'Crée la catégorie privée Logoto et le salon #log-logoto avec votre langue et votre fuseau horaire.'
                : 'Creates the private Logoto category and #log-logoto channel with your language and timezone.'}
            </p>
          </div>

          <div className="rounded-lg bg-[#1e1f22] border border-[#a3ab72]/35 p-4 space-y-3">
            <div className="flex items-start gap-3">
              <Shield className="w-4 h-4 text-[#a3ab72] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-[#F2F3F5]">
                  {isFr
                    ? 'Vous aviez déjà une configuration Logoto sur ce serveur ?'
                    : 'Already had a Logoto configuration on this server?'}
                </p>
                <p className="text-xs text-[#b9bbbe] leading-relaxed">
                  {detail.config.restoreRoleId && !detail.config.restoreRoleEnabled
                    ? detail.botCanManageRoles
                      ? isFr
                        ? 'Le rôle Logoto Restore est présent sur ce serveur. Cliquez sur « Récupérer avec Logoto Restore » pour l’attribuer au bot et retrouver vos anciens salons (fonctionne si Logoto Restore avait été activé avant de retirer le bot).'
                        : 'The Logoto Restore role exists on this server. Click "Recover with Logoto Restore" to assign it to the bot and regain access to your old channels (works if Logoto Restore was enabled before removing the bot).'
                      : isFr
                        ? 'Le rôle Logoto Restore existe sur ce serveur, mais le bot n’a pas la permission Gérer les rôles. Attribuez-lui Logoto Restore manuellement dans Discord puis cliquez sur Actualiser.'
                        : 'The Logoto Restore role exists on this server, but the bot lacks Manage Roles. Assign Logoto Restore to the bot manually in Discord, then click Refresh.'
                    : detail.config.restoreRoleEnabled
                      ? isFr
                        ? 'Le rôle Logoto Restore est déjà attribué au bot, mais aucun salon #log-logoto n’est visible. Si Logoto Restore n’avait pas été activé avant de retirer le bot, autorisez manuellement le rôle du bot sur votre ancienne catégorie Logoto dans Discord puis cliquez sur Actualiser.'
                        : 'The Logoto Restore role is already assigned to the bot, but no #log-logoto channel is visible. If Logoto Restore was not enabled before removing the bot, manually grant the bot role access to your old Logoto category in Discord, then click Refresh.'
                      : isFr
                        ? 'Si vous aviez déjà configuré Logoto et retiré le bot : ajoutez le rôle Logoto Restore au bot dans Discord (si vous l’aviez activé avant), ou autorisez le rôle du bot sur votre ancienne catégorie Logoto puis cliquez sur Actualiser. Sinon, initialisez Logoto ci-dessous.'
                        : 'If you previously configured Logoto and removed the bot: assign the Logoto Restore role to the bot in Discord (if enabled beforehand), or grant the bot role access to your old Logoto category then click Refresh. Otherwise, initialize below.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pl-7">
              <button
                type="button"
                disabled={actionBusy || detailLoading}
                onClick={() => void loadGuildDetail(detail.guild.id)}
                className="inline-flex items-center justify-center gap-2 h-9 px-3.5 rounded-lg bg-[#2b2d31] hover:bg-[#313338] border border-white/15 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[#a3ab72] ${detailLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{isFr ? 'Actualiser' : 'Refresh'}</span>
              </button>

              {detail.config.restoreRoleId && !detail.config.restoreRoleEnabled && detail.botCanManageRoles && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleUpdateConfig({ restoreRole: true })}
                  className="inline-flex items-center justify-center gap-2 h-9 px-3.5 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-xs font-bold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {pendingAction === 'restore_enable' ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {pendingAction === 'restore_enable'
                      ? isFr
                        ? 'Récupération…'
                        : 'Recovering…'
                      : isFr
                        ? 'Récupérer avec Logoto Restore'
                        : 'Recover with Logoto Restore'}
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="setup-lang" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                {isFr ? 'Langue du serveur' : 'Server language'}
              </label>
              <select
                id="setup-lang"
                value={setupLocale}
                onChange={(e) => setSetupLocale(e.target.value as WebLocale)}
                className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5]"
              >
                <option value="fr">Français (fr)</option>
                <option value="en">English (en)</option>
              </select>
            </div>

            <div>
              <label htmlFor="setup-tz" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                {isFr ? 'Fuseau horaire (IANA ou UTC±)' : 'Timezone (IANA or UTC±)'}
              </label>
              <input
                id="setup-tz"
                type="text"
                value={setupTz}
                onChange={(e) => setSetupTz(e.target.value)}
                placeholder="Europe/Paris, Asia/Pyongyang, UTC+1"
                list="common-tz-list"
                className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm font-mono text-[#F2F3F5]"
              />
              <datalist id="common-tz-list">
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </div>
          </div>

          <label className="flex items-start gap-3 rounded-lg bg-[#1e1f22] border border-white/10 p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={setupRestoreRole}
              disabled={!detail.botCanManageRoles || actionBusy}
              onChange={(e) => setSetupRestoreRole(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#8c935d] cursor-pointer disabled:opacity-50"
            />
            <div className="space-y-0.5">
              <span className="block text-sm font-semibold text-[#F2F3F5]">
                {isFr ? 'Activer le rôle Logoto Restore' : 'Enable Logoto Restore role'}
              </span>
              <span className="block text-xs text-[#b9bbbe]">
                {detail.botCanManageRoles
                  ? isFr
                    ? 'Crée un rôle sans permission serveur, l’ajoute au bot et copie ses accès salons pour retrouver la config après réinvitation.'
                    : 'Creates a role with no server-wide permissions, assigns it to the bot, and mirrors channel permissions for easy recovery.'
                  : isFr
                    ? 'Nécessite la permission Gérer les rôles (ManageRoles) sur ce serveur.'
                    : 'Requires the Manage Roles (ManageRoles) permission on this server.'}
              </span>
            </div>
          </label>

          <button
            type="submit"
            disabled={actionBusy}
            className="w-full sm:w-auto sm:min-w-[180px] h-11 px-6 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-sm font-bold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50"
          >
            {actionBusy
              ? isFr
                ? 'Configuration en cours…'
                : 'Configuring…'
              : isFr
                ? 'Initialiser (/setup)'
                : 'Initialize (/setup)'}
          </button>
        </form>
      ) : activeTab === 'bot' ? (
        /* =====================================================================
           TAB 2: BOT CONFIGURATION
           ===================================================================== */
        <div className="space-y-6">
          <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-5 sm:p-6 space-y-6">
            <div className="pb-4 border-b border-white/[0.08]">
              <h3 className="font-display text-lg font-bold text-[#F2F3F5]">
                {isFr ? 'Paramètres du bot sur ce serveur' : 'Bot Settings for this Server'}
              </h3>
              <p className="text-sm text-[#b9bbbe] mt-1">
                {isFr
                  ? 'Ces réglages sont stockés directement dans le sujet de #log-logoto sur Discord.'
                  : 'These settings are stored directly inside your #log-logoto channel topic on Discord.'}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
              <div className="md:col-span-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-[#b9bbbe]">
                    {isFr ? 'Langue du bot' : 'Bot language'}
                  </label>
                  {pendingAction === 'locale' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#a3ab72]">
                      <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
                      <span>{isFr ? 'Enregistrement…' : 'Saving…'}</span>
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#1e1f22] border border-white/10">
                  <button
                    type="button"
                    disabled={pendingAction === 'locale'}
                    onClick={() => void handleUpdateConfig({ locale: 'fr' })}
                    className={`h-9 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                      detail.config.locale === 'fr'
                        ? 'bg-[#8c935d] text-[#F2F3F5]'
                        : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
                    }`}
                  >
                    Français
                  </button>
                  <button
                    type="button"
                    disabled={pendingAction === 'locale'}
                    onClick={() => void handleUpdateConfig({ locale: 'en' })}
                    className={`h-9 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                      detail.config.locale === 'en'
                        ? 'bg-[#8c935d] text-[#F2F3F5]'
                        : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
                    }`}
                  >
                    English
                  </button>
                </div>
              </div>

              <div className="md:col-span-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="live-tz-select" className="block text-xs font-semibold text-[#b9bbbe]">
                    {isFr ? 'Fuseau rapide (IANA)' : 'Quick Timezone'}
                  </label>
                  {pendingAction === 'timezone' && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#a3ab72]">
                      <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
                      <span>{isFr ? 'Enregistrement…' : 'Saving…'}</span>
                    </span>
                  )}
                </div>
                {(() => {
                  const displayedSelectTz = pendingTimezone ?? detail.config.timezone;
                  const isCommonTz = COMMON_TIMEZONES.includes(displayedSelectTz);
                  return (
                    <select
                      id="live-tz-select"
                      disabled={pendingAction === 'timezone'}
                      value={isCommonTz ? displayedSelectTz : '__custom__'}
                      onChange={(e) => {
                        const nextTz = e.target.value;
                        if (!nextTz || nextTz === '__custom__' || nextTz === detail.config.timezone) {
                          return;
                        }
                        setPendingTimezone(nextTz);
                        void handleUpdateConfig({ timezone: nextTz });
                      }}
                      className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5] disabled:opacity-60"
                    >
                      {!isCommonTz && (
                        <option value="__custom__">{displayedSelectTz}</option>
                      )}
                      {COMMON_TIMEZONES.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </div>

              <form onSubmit={handleCustomTzSubmit} className="md:col-span-4 space-y-2">
                <label htmlFor="live-tz-custom" className="block text-xs font-semibold text-[#b9bbbe]">
                  {isFr ? 'Fuseau personnalisé (IANA / UTC±)' : 'Custom timezone (IANA / UTC±)'}
                </label>
                <div className="flex gap-2">
                  <input
                    id="live-tz-custom"
                    type="text"
                    value={customTzInput}
                    disabled={pendingAction === 'timezone'}
                    onChange={(e) => setCustomTzInput(e.target.value)}
                    placeholder="Asia/Pyongyang, Europe/Paris, UTC+1"
                    list="live-tz-list"
                    className="flex-1 min-w-0 h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm font-mono text-[#F2F3F5] disabled:opacity-60"
                  />
                  <datalist id="live-tz-list">
                    {COMMON_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz} />
                    ))}
                  </datalist>
                  <button
                    type="submit"
                    disabled={pendingAction === 'timezone'}
                    className="inline-flex items-center justify-center gap-1.5 h-11 px-4 rounded-lg bg-[#313338] hover:bg-[#8c935d] border border-white/15 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer shrink-0 disabled:opacity-60"
                  >
                    {pendingAction === 'timezone' && (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {pendingAction === 'timezone'
                        ? isFr
                          ? 'Enregistrement…'
                          : 'Saving…'
                        : isFr
                          ? 'Appliquer'
                          : 'Apply'}
                    </span>
                  </button>
                </div>
              </form>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#1e1f22]/70 border border-white/[0.06] px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#b9bbbe]">
                <span>
                  {isFr ? 'Fuseau actif :' : 'Active timezone:'}{' '}
                  <strong className="font-mono text-[#F2F3F5]">{detail.config.timezone}</strong>
                </span>
                <span>
                  {isFr ? 'Heure locale :' : 'Local time:'}{' '}
                  <strong className="font-mono text-[#a3ab72]">{detail.config.localTime}</strong>
                </span>
              </div>
              {botConfigFeedback && (
                <div
                  role="status"
                  className={`inline-flex items-center gap-1.5 font-medium ${
                    botConfigFeedback.kind === 'ok' ? 'text-[#43b581]' : 'text-[#f04747]'
                  }`}
                >
                  {botConfigFeedback.kind === 'ok' ? (
                    <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{botConfigFeedback.text}</span>
                </div>
              )}
            </div>

            <div className="pt-5 border-t border-white/[0.08] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Shield className="w-4 h-4 text-[#a3ab72] shrink-0" aria-hidden="true" />
                    <span className="text-sm font-semibold text-[#F2F3F5]">
                      {isFr ? 'Rôle Logoto Restore' : 'Logoto Restore Role'}
                    </span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                        detail.config.restoreRoleEnabled
                          ? 'bg-[#8c935d]/25 text-[#c7cf8f]'
                          : 'bg-[#1e1f22] text-[#b9bbbe]'
                      }`}
                    >
                      {detail.config.restoreRoleEnabled
                        ? isFr
                          ? `Actif (${detail.config.restoreRoleName || 'Logoto Restore'})`
                          : `Active (${detail.config.restoreRoleName || 'Logoto Restore'})`
                        : isFr
                          ? 'Inactif'
                          : 'Inactive'}
                    </span>
                  </div>
                  <p className="text-xs text-[#b9bbbe] leading-relaxed max-w-xl">
                    {isFr
                      ? 'Crée un rôle sans permission serveur globale, l’ajoute au bot et copie ses permissions sur les salons Logoto. Si vous retirez puis réinvitez le bot, ce rôle permet de retrouver automatiquement la configuration.'
                      : 'Creates a role with no server-wide permissions, assigns it to the bot, and mirrors Logoto’s channel permissions. If you remove and re-invite the bot, this role lets it recover your configuration.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <div
                    role="group"
                    aria-label={isFr ? 'Activer ou désactiver Logoto Restore' : 'Toggle Logoto Restore'}
                    className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#1e1f22] border border-white/10 min-w-[215px]"
                  >
                    <button
                      type="button"
                      disabled={actionBusy || !detail.botCanManageRoles || detail.config.restoreRoleEnabled}
                      onClick={() => void handleUpdateConfig({ restoreRole: true })}
                      className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:cursor-default ${
                        detail.config.restoreRoleEnabled
                          ? 'bg-[#8c935d] text-[#F2F3F5]'
                          : 'text-[#b9bbbe] hover:text-[#F2F3F5] disabled:opacity-50'
                      }`}
                    >
                      {pendingAction === 'restore_enable' && (
                        <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
                      )}
                      <span>
                        {pendingAction === 'restore_enable'
                          ? isFr
                            ? 'Activation…'
                            : 'Enabling…'
                          : isFr
                            ? 'Activé'
                            : 'Enabled'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || !detail.botCanManageRoles || !detail.config.restoreRoleEnabled}
                      onClick={() => void handleUpdateConfig({ restoreRole: false })}
                      className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:cursor-default ${
                        !detail.config.restoreRoleEnabled
                          ? 'bg-[#313338] text-[#F2F3F5]'
                          : 'text-[#b9bbbe] hover:text-[#f04747] disabled:opacity-50'
                      }`}
                    >
                      {pendingAction === 'restore_disable' && (
                        <RefreshCw className="w-3 h-3 animate-spin" aria-hidden="true" />
                      )}
                      <span>
                        {pendingAction === 'restore_disable'
                          ? isFr
                            ? 'Suppression…'
                            : 'Removing…'
                          : isFr
                            ? 'Désactivé'
                            : 'Disabled'}
                      </span>
                    </button>
                  </div>

                  {detail.config.restoreRoleEnabled && (
                    <button
                      type="button"
                      disabled={actionBusy || !detail.botCanManageRoles}
                      onClick={() => void handleUpdateConfig({ syncRestoreRole: true })}
                      className="inline-flex items-center justify-center gap-2 h-11 px-4 rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/15 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-[#a3ab72] ${pendingAction === 'restore_sync' ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>
                        {pendingAction === 'restore_sync'
                          ? isFr
                            ? 'Synchronisation…'
                            : 'Syncing…'
                          : isFr
                            ? 'Synchroniser'
                            : 'Sync'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {!detail.botCanManageRoles && (
                <div className="rounded-lg bg-[#f0b232]/10 border border-[#f0b232]/30 px-3.5 py-2.5 text-xs text-[#f0b232] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isFr
                      ? 'Permission manquante : accordez Gérer les rôles (ManageRoles) à Logoto pour activer ou gérer ce rôle.'
                      : 'Missing permission: grant Manage Roles (ManageRoles) to Logoto to enable or manage this role.'}
                  </span>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-white/[0.08] flex items-center justify-between gap-3">
              <div className="min-w-0 flex items-center flex-wrap gap-2 text-xs text-[#b9bbbe]">
                <span className="shrink-0">#log-logoto :</span>
                <code className="truncate max-w-full font-mono text-[#a3ab72] bg-[#1e1f22] px-2.5 py-1 rounded">
                  {detail.config.topic}
                </code>
                {detail.config.syncPending && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#f0b232]/15 text-[#f0b232] text-[11px] font-medium whitespace-nowrap">
                    <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>
                      {isFr ? "File d'attente" : 'Queued'}
                      {formatSyncAtHint(detail.config.syncAt, isFr)
                        ? ` · ${formatSyncAtHint(detail.config.syncAt, isFr)}`
                        : ''}
                    </span>
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleCopyTopic}
                aria-label={isFr ? 'Copier le sujet' : 'Copy topic'}
                className="w-10 h-10 inline-flex items-center justify-center rounded-lg bg-[#1e1f22] border border-white/10 text-[#b9bbbe] hover:text-[#F2F3F5] cursor-pointer shrink-0"
              >
                {copiedTopic ? <Check className="w-4 h-4 text-[#43b581]" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Backup & Restore (.txt) - Uniform button sizes */}
          <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="font-display text-base font-bold text-[#F2F3F5]">
                {isFr ? 'Sauvegarde & Importation (.txt)' : 'Backup & Restore (.txt)'}
              </h3>
              <p className="text-xs text-[#b9bbbe] mt-1">
                {isFr
                  ? 'Exportez ou restaurez la configuration complète (fuseau, langue et salons événements).'
                  : 'Export or restore your full server configuration (timezone, language, and event channels).'}
              </p>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.json,text/plain"
                onChange={handleImportFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={actionBusy}
                className="inline-flex items-center justify-center gap-2 h-10 px-4 sm:min-w-[130px] rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/15 text-xs font-semibold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5 text-[#a3ab72]" aria-hidden="true" />
                <span>{isFr ? 'Importer' : 'Import'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportTxt()}
                disabled={actionBusy}
                className="inline-flex items-center justify-center gap-2 h-10 px-4 sm:min-w-[130px] rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-xs font-bold text-[#F2F3F5] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isFr ? 'Exporter' : 'Export'}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* =====================================================================
           TAB 1: SCHEDULED EVENTS CONFIGURATION (RESPONSIVE TABLE + MOBILE CARDS)
           ===================================================================== */
        <div className="space-y-6">
          {/* Events Toolbar */}
          <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="font-display text-lg font-bold text-[#F2F3F5]">
                {isFr ? 'Événements programmés' : 'Scheduled Events'}{' '}
                <span className="font-mono text-sm text-[#a3ab72] tabular-nums">
                  ({detail.events.length})
                </span>
              </h3>
              <button
                type="button"
                onClick={() => openCreateForm()}
                disabled={actionBusy}
                className="w-full sm:w-auto sm:min-w-[180px] inline-flex items-center justify-center gap-2 h-10 px-4 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-xs sm:text-sm font-bold text-[#F2F3F5] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>{isFr ? 'Créer un événement' : 'Create event'}</span>
              </button>
            </div>

            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-white/[0.08]">
              <div className="relative flex-1 md:max-w-sm">
                <Search
                  className="w-4 h-4 text-[#b9bbbe] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={isFr ? 'Rechercher un salon…' : 'Search channel…'}
                  className="w-full h-11 pl-9 pr-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5]"
                />
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#1e1f22] border border-white/10 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setTypeFilter('all')}
                  className={`h-9 px-3.5 inline-flex items-center justify-center text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                    typeFilter === 'all' ? 'bg-[#8c935d] text-[#F2F3F5]' : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
                  }`}
                >
                  {isFr ? 'Tous' : 'All'}
                </button>
                {EVENT_TYPES.map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => setTypeFilter(tp)}
                    className={`h-9 px-3.5 inline-flex items-center justify-center text-xs font-semibold rounded-md cursor-pointer whitespace-nowrap shrink-0 ${
                      typeFilter === tp ? 'bg-[#8c935d] text-[#F2F3F5]' : 'text-[#b9bbbe] hover:text-[#F2F3F5]'
                    }`}
                  >
                    {tp === 'l'
                      ? 'Logo'
                      : tp === 'n'
                        ? isFr
                          ? 'Nom'
                          : 'Name'
                        : tp === 'b'
                          ? isFr
                            ? 'Bannière'
                            : 'Banner'
                          : 'Splash'}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Create / Edit Event Form */}
          {formOpen && (
            <form
              ref={eventFormRef}
              onSubmit={handleEventSubmit}
              className="scroll-mt-24 rounded-xl bg-[#2b2d31] border border-[#a3ab72]/60 p-5 sm:p-6 space-y-5"
            >
              <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
                <div>
                  <h4 className="font-display text-base font-bold text-[#F2F3F5]">
                    {editingChannelId
                      ? isFr
                        ? "Modifier l'événement Discord"
                        : 'Edit Discord Event'
                      : isFr
                        ? 'Créer un salon événement Discord'
                        : 'Create Discord Event Channel'}
                  </h4>
                  <p className="text-xs text-[#b9bbbe] mt-0.5">
                    {isFr ? 'Salon cible :' : 'Target channel:'}{' '}
                    <code className="font-mono text-[#a3ab72]">#{previewChannelName}</code>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  aria-label={isFr ? 'Fermer le formulaire' : 'Close form'}
                  className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-[#b9bbbe] hover:text-[#F2F3F5] hover:bg-white/5 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="live-ev-type" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                    1. Type
                  </label>
                  <select
                    id="live-ev-type"
                    value={draftType}
                    onChange={(e) => setDraftType(e.target.value as EventCategory)}
                    className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5]"
                  >
                    {EVENT_TYPES.map((tp) => (
                      <option key={tp} value={tp}>
                        {tp} — {getEventTypeLabel(locale, tp)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="live-ev-month" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                    {isFr ? '2. Mois' : '2. Month'}
                  </label>
                  <select
                    id="live-ev-month"
                    value={draftMonth}
                    onChange={(e) => setDraftMonth(Number(e.target.value))}
                    className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5]"
                  >
                    {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                      <option key={m} value={m}>
                        {m} — {getMonthLabel(locale, m)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="live-ev-day" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                    {isFr ? '3. Jour (1-31)' : '3. Day (1-31)'}
                  </label>
                  <input
                    id="live-ev-day"
                    type="number"
                    min={1}
                    max={31}
                    value={draftDay}
                    onChange={(e) => setDraftDay(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm font-mono text-[#F2F3F5] tabular-nums"
                  />
                </div>
              </div>

              {draftType === 'b' && detail.guild.premiumTier < 2 && (
                <p className="text-xs text-[#f0b232] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isFr
                      ? `Boost Niveau 2 requis pour les bannières (serveur actuellement au niveau ${detail.guild.premiumTier}).`
                      : `Boost Level 2 required for banners (server is currently Level ${detail.guild.premiumTier}).`}
                  </span>
                </p>
              )}
              {draftType === 'i' && detail.guild.premiumTier < 1 && (
                <p className="text-xs text-[#f0b232] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {isFr
                      ? `Boost Niveau 1 requis pour les images d'invitation (serveur actuellement au niveau ${detail.guild.premiumTier}).`
                      : `Boost Level 1 required for invite splashes (server is currently Level ${detail.guild.premiumTier}).`}
                  </span>
                </p>
              )}

              <div className="space-y-4">
                {draftType === 'n' ? (
                  <div>
                    <label htmlFor="live-ev-val" className="block text-xs font-semibold text-[#b9bbbe] mb-1.5">
                      {isFr
                        ? '4. Nouveau nom du serveur (2 à 100 caractères)'
                        : '4. New server name (2 to 100 characters)'}
                    </label>
                    <input
                      id="live-ev-val"
                      type="text"
                      value={draftValue}
                      onChange={(e) => setDraftValue(e.target.value)}
                      placeholder="Mon Serveur"
                      className="w-full h-11 px-3 rounded-lg bg-[#1e1f22] border border-white/10 text-sm text-[#F2F3F5]"
                    />
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#b9bbbe]">
                        {isFr ? '4. Image de l’événement' : '4. Event image'}
                      </span>

                      <div ref={sourceMenuRef} className="relative">
                        <button
                          type="button"
                          aria-expanded={sourceMenuOpen}
                          aria-haspopup="menu"
                          disabled={imageUploading || deletingLixiodImage}
                          onClick={() => setSourceMenuOpen((prev) => !prev)}
                          className="inline-flex items-center gap-2 h-9 px-3 rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/12 text-xs font-semibold text-[#F2F3F5] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <span className="text-[#b9bbbe] font-normal">
                            {isFr ? 'Méthode :' : 'Source:'}
                          </span>
                          <span className="text-[#a3ab72]">
                            {imageSourceMode === 'thirdparty'
                              ? isFr
                                ? 'Service tiers'
                                : 'Third-party'
                              : imageSourceMode === 'discord'
                                ? 'Discord'
                                : isFr
                                  ? 'Lien direct'
                                  : 'Direct link'}
                          </span>
                          <ChevronDown
                            className={`w-3.5 h-3.5 text-[#b9bbbe] transition-transform ${
                              sourceMenuOpen ? 'rotate-180' : ''
                            }`}
                            aria-hidden="true"
                          />
                        </button>

                        {sourceMenuOpen && (
                          <div
                            role="menu"
                            aria-label={isFr ? "Choix de la source d'image" : 'Image source options'}
                            className="absolute right-0 top-full mt-1.5 w-64 rounded-lg bg-[#1e1f22] border border-white/15 shadow-xl py-1 z-30"
                          >
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={imageSourceMode === 'thirdparty'}
                              onClick={() => {
                                setImageSourceMode('thirdparty');
                                setSourceMenuOpen(false);
                                setUploadCooldownSec(0);
                                setUploadStatusMsg(null);
                              }}
                              className="w-full px-3 py-2 text-left flex items-start justify-between gap-2.5 hover:bg-white/[0.06] transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[#F2F3F5]">
                                  {isFr ? 'Service tiers (par défaut)' : 'Third-party host (default)'}
                                </p>
                                <p className="text-[11px] text-[#b9bbbe] mt-0.5">
                                  {isFr
                                    ? 'Envoi sécurisé sans afficher de lien'
                                    : 'Secure upload without showing the URL'}
                                </p>
                              </div>
                              {imageSourceMode === 'thirdparty' && (
                                <Check className="w-4 h-4 text-[#a3ab72] shrink-0 mt-0.5" aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={imageSourceMode === 'discord'}
                              onClick={() => {
                                setImageSourceMode('discord');
                                setSourceMenuOpen(false);
                                setUploadCooldownSec(0);
                                setUploadStatusMsg(null);
                              }}
                              className="w-full px-3 py-2 text-left flex items-start justify-between gap-2.5 hover:bg-white/[0.06] transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[#F2F3F5]">
                                  Discord (#log-logoto)
                                </p>
                                <p className="text-[11px] text-[#b9bbbe] mt-0.5">
                                  {isFr
                                    ? 'Stockée dans le salon privé du bot'
                                    : 'Stored inside the bot private channel'}
                                </p>
                              </div>
                              {imageSourceMode === 'discord' && (
                                <Check className="w-4 h-4 text-[#a3ab72] shrink-0 mt-0.5" aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={imageSourceMode === 'direct'}
                              onClick={() => {
                                setImageSourceMode('direct');
                                setSourceMenuOpen(false);
                                setUploadStatusMsg(null);
                              }}
                              className="w-full px-3 py-2 text-left flex items-start justify-between gap-2.5 hover:bg-white/[0.06] transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-[#F2F3F5]">
                                  {isFr ? 'Lien direct (HTTPS)' : 'Direct link (HTTPS)'}
                                </p>
                                <p className="text-[11px] text-[#b9bbbe] mt-0.5">
                                  {isFr
                                    ? 'Coller une URL HTTPS manuellement'
                                    : 'Paste an HTTPS URL manually'}
                                </p>
                              </div>
                              {imageSourceMode === 'direct' && (
                                <Check className="w-4 h-4 text-[#a3ab72] shrink-0 mt-0.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {imageSourceMode === 'direct' ? (
                      <div className="rounded-lg bg-[#1e1f22] border border-white/[0.08] p-3.5 sm:p-4 space-y-2">
                        <label
                          htmlFor="live-ev-val"
                          className="flex items-center gap-1.5 text-xs font-semibold text-[#F2F3F5]"
                        >
                          <Link2 className="w-3.5 h-3.5 text-[#a3ab72]" aria-hidden="true" />
                          <span>
                            {isFr ? "URL HTTPS directe de l'image" : 'Direct HTTPS image URL'}
                          </span>
                        </label>
                        <input
                          id="live-ev-val"
                          type="url"
                          value={directUrlInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDirectUrlInput(val);
                            setDraftValue(val);
                            updateLocalPreviewUrl(null);
                            setCurrentImageIsLixiod(false);
                            setCurrentImageHostLabel(null);
                            setUploadStatusMsg(null);
                          }}
                          placeholder="https://example.com/image.png"
                          className="w-full h-11 px-3 rounded-lg bg-[#2b2d31] border border-white/10 text-sm text-[#F2F3F5]"
                        />
                      </div>
                    ) : (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!imageUploading && uploadCooldownSec === 0) {
                            setIsDragOver(true);
                          }
                        }}
                        onDragLeave={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDragOver(false);
                        }}
                        onDrop={(e) => void handleImageDrop(e)}
                        className={`rounded-lg bg-[#1e1f22] border border-dashed transition-colors p-5 sm:p-6 text-center space-y-3 ${
                          isDragOver
                            ? 'border-[#a3ab72] bg-[#8c935d]/10'
                            : 'border-white/20 hover:border-white/35'
                        }`}
                      >
                        <input
                          ref={imageUploadInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/gif,image/webp"
                          onChange={(ev) => void handleImageFileUpload(ev)}
                          className="hidden"
                        />

                        <div className="flex flex-col items-center gap-2">
                          <div className="w-10 h-10 rounded-lg bg-[#2b2d31] border border-white/10 flex items-center justify-center">
                            {imageUploading ? (
                              <RefreshCw className="w-5 h-5 text-[#a3ab72] animate-spin" aria-hidden="true" />
                            ) : (
                              <Upload className="w-5 h-5 text-[#a3ab72]" aria-hidden="true" />
                            )}
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm font-semibold text-[#F2F3F5]">
                              {imageUploading
                                ? isFr
                                  ? 'Vérification et envoi de l’image…'
                                  : 'Checking & uploading image…'
                                : uploadCooldownSec > 0
                                  ? isFr
                                    ? `Patientez ${uploadCooldownSec} s avant un nouvel envoi…`
                                    : `Wait ${uploadCooldownSec}s before uploading again…`
                                  : isFr
                                    ? 'Déposez votre image ici ou importez un fichier'
                                    : 'Drop your image here or choose a file'}
                            </p>
                            <p className="text-xs text-[#b9bbbe]">
                              {imageSourceMode === 'discord'
                                ? isFr
                                  ? `Envoi dans #log-logoto (PNG, JPG, GIF, WEBP — max ${MAX_IMAGE_UPLOAD_MB} Mo)`
                                  : `Uploads to #log-logoto (PNG, JPG, GIF, WEBP — max ${MAX_IMAGE_UPLOAD_MB} MB)`
                                : isFr
                                  ? `Hébergement via service tiers (PNG, JPG, GIF, WEBP — max ${MAX_IMAGE_UPLOAD_MB} Mo)`
                                  : `Third-party upload (PNG, JPG, GIF, WEBP — max ${MAX_IMAGE_UPLOAD_MB} MB)`}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-center gap-2.5">
                          <button
                            type="button"
                            disabled={imageUploading || actionBusy || deletingLixiodImage || uploadCooldownSec > 0}
                            onClick={() => imageUploadInputRef.current?.click()}
                            className="inline-flex items-center justify-center gap-2 h-10 px-5 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-xs font-bold text-[#F2F3F5] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {imageUploading
                                ? isFr
                                  ? 'Envoi en cours…'
                                  : 'Uploading…'
                                : uploadCooldownSec > 0
                                  ? isFr
                                    ? `Patientez ${uploadCooldownSec} s`
                                    : `Wait ${uploadCooldownSec}s`
                                  : isFr
                                    ? 'Choisir une image'
                                    : 'Choose image'}
                            </span>
                          </button>
                        </div>

                        {uploadStatusMsg && (
                          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                            <p
                              className={`text-xs font-medium ${
                                uploadStatusMsg.kind === 'ok' ? 'text-[#43b581]' : 'text-[#f04747]'
                              }`}
                            >
                              {uploadStatusMsg.text}
                            </p>
                            {uploadStatusMsg.kind === 'err' &&
                              uploadStatusMsg.code === 'THIRDPARTY_UNAVAILABLE' &&
                              imageSourceMode === 'thirdparty' &&
                              detail.configured && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setImageSourceMode('discord');
                                    setUploadCooldownSec(0);
                                    setUploadStatusMsg(null);
                                  }}
                                  className="inline-flex items-center h-7 px-2.5 rounded bg-[#2b2d31] hover:bg-[#313338] border border-white/15 text-[11px] font-semibold text-[#F2F3F5] cursor-pointer whitespace-nowrap"
                                >
                                  {isFr ? 'Passer à Discord (#log-logoto)' : 'Switch to Discord (#log-logoto)'}
                                </button>
                              )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Adapted Preview Container */}
                {draftType === 'n' ? (
                  <div className="rounded-lg bg-[#1e1f22] border border-white/[0.08] p-4 flex items-center gap-3.5">
                    {detail.guild.iconUrl ? (
                      <ResilientImage
                        src={detail.guild.iconUrl}
                        alt={detail.guild.name}
                        fallbackLabel={detail.guild.name.slice(0, 2).toUpperCase()}
                        className="w-11 h-11 rounded-xl object-cover shrink-0 border border-white/10"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-xl bg-[#2b2d31] border border-white/10 flex items-center justify-center text-xs font-bold text-[#a3ab72] shrink-0">
                        {detail.guild.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-xs text-[#b9bbbe]">
                        {isFr ? 'Aperçu du nom Discord' : 'Discord Name Preview'}
                      </p>
                      <p className="font-display text-base font-bold text-[#F2F3F5] truncate">
                        {draftValue.trim() || detail.guild.name}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg bg-[#1e1f22] border border-white/[0.08] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#b9bbbe]">
                      <div className="flex items-center gap-2.5">
                        <span className="font-semibold text-[#F2F3F5]">
                          {draftType === 'l'
                            ? isFr
                              ? 'Aperçu du logo (Carré 1:1)'
                              : 'Logo Preview (1:1 Square)'
                            : draftType === 'b'
                              ? isFr
                                ? 'Aperçu de la bannière (Rectangle 16:9)'
                                : 'Banner Preview (16:9 Rectangle)'
                              : isFr
                                ? "Aperçu de l'image d'invitation (Rectangle 16:9)"
                                : 'Invite Splash Preview (16:9 Rectangle)'}
                        </span>
                        {currentImageHostLabel && isSafeImageUrl(draftValue) && (
                          <span className="text-[11px] text-[#b9bbbe]">
                            ({currentImageHostLabel})
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="font-mono text-[#a3ab72] tabular-nums">
                          {draftType === 'l'
                            ? '512 × 512 px'
                            : draftType === 'b'
                              ? '960 × 540 px'
                              : '1920 × 1080 px'}
                        </span>
                        {currentImageIsLixiod && isSafeImageUrl(draftValue) && (
                          <button
                            type="button"
                            disabled={deletingLixiodImage || imageUploading || actionBusy}
                            onClick={() => void handleDeleteLixiodImage()}
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#f04747]/15 hover:bg-[#f04747]/25 border border-[#f04747]/40 text-xs font-semibold text-[#f04747] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {deletingLixiodImage
                                ? isFr
                                  ? 'Suppression…'
                                  : 'Deleting…'
                                : isFr
                                  ? "Supprimer l'image"
                                  : 'Delete image'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {(() => {
                      const previewSrc =
                        localPreviewUrl || (isSafeImageUrl(draftValue) ? draftValue.trim() : '');
                      return draftType === 'l' ? (
                        <div className="w-28 h-28 sm:w-32 sm:h-32 aspect-square rounded-2xl overflow-hidden border border-white/15 bg-[#23252a] flex items-center justify-center">
                          {previewSrc ? (
                            <ResilientImage
                              src={previewSrc}
                              alt={previewChannelName}
                              fallbackLabel="1:1"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 text-[#b9bbbe]">
                              <ImageIcon className="w-6 h-6 text-[#a3ab72]/70" aria-hidden="true" />
                              <span className="font-mono text-[11px]">1:1</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="w-full max-w-[360px] aspect-video rounded-xl overflow-hidden border border-white/15 bg-[#23252a] flex items-center justify-center">
                          {previewSrc ? (
                            <ResilientImage
                              src={previewSrc}
                              alt={previewChannelName}
                              fallbackLabel="16:9"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 text-[#b9bbbe]">
                              <ImageIcon className="w-7 h-7 text-[#a3ab72]/70" aria-hidden="true" />
                              <span className="font-mono text-xs">16:9</span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              {formError && <p className="text-sm text-[#f04747]">{formError}</p>}

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="w-full sm:w-auto sm:min-w-[160px] h-11 px-5 rounded-lg bg-[#1e1f22] border border-white/15 text-sm font-semibold text-[#F2F3F5] cursor-pointer whitespace-nowrap"
                >
                  {isFr ? 'Annuler' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="w-full sm:w-auto sm:min-w-[200px] h-11 px-5 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-sm font-bold text-[#F2F3F5] cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  {actionBusy
                    ? isFr
                      ? 'Enregistrement…'
                      : 'Saving…'
                    : isFr
                      ? 'Enregistrer sur Discord'
                      : 'Save to Discord'}
                </button>
              </div>
            </form>
          )}

          {/* Events List: Empty State / Desktop Table / Mobile Cards */}
          <div className="rounded-xl bg-[#2b2d31] border border-white/[0.08] overflow-hidden">
            {filteredEvents.length === 0 ? (
              <div className="p-10 text-center space-y-4">
                <p className="text-sm text-[#b9bbbe]">
                  {detail.events.length === 0
                    ? isFr
                      ? 'Aucun événement programmé sur ce serveur. Cliquez sur « Créer un événement » pour commencer.'
                      : 'No scheduled events on this server yet. Click "Create event" to get started.'
                    : isFr
                      ? 'Aucun événement ne correspond à votre filtre.'
                      : 'No events match your current filter.'}
                </p>
                {detail.events.length === 0 && (
                  <button
                    type="button"
                    onClick={() => openCreateForm()}
                    className="h-11 px-5 rounded-lg bg-[#8c935d] hover:bg-[#767d4f] text-sm font-bold text-[#F2F3F5] cursor-pointer"
                  >
                    {isFr ? 'Créer un événement' : 'Create event'}
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Mobile Card Layout (< md) - Uniform h-10 equal-width buttons */}
                <div className="md:hidden divide-y divide-white/[0.08]">
                  {filteredEvents.map((ev) => {
                    const isConfirming = confirmDeleteId === ev.id;
                    return (
                      <div key={ev.id} className="p-4 space-y-3">
                        <div className="flex items-start gap-3.5">
                          {ev.type === 'n' ? (
                            <div className="w-12 h-12 rounded-lg bg-[#1e1f22] border border-white/10 flex items-center justify-center text-xs font-bold text-[#a3ab72] shrink-0">
                              Aa
                            </div>
                          ) : ev.type === 'l' ? (
                            <div className="w-12 h-12 aspect-square rounded-lg overflow-hidden border border-white/10 bg-[#1e1f22] shrink-0">
                              <ResilientImage
                                src={ev.value}
                                alt={ev.channelName}
                                fallbackLabel="1:1"
                                className="w-full h-full object-cover"
                              />
                            </div>
                          ) : (
                            <div className="w-20 h-12 aspect-video rounded-md overflow-hidden border border-white/10 bg-[#1e1f22] shrink-0">
                              <ResilientImage
                                src={ev.value}
                                alt={ev.channelName}
                                fallbackLabel="16:9"
                                className="w-full h-full object-cover"
                              />
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-xs font-semibold text-[#a3ab72]">
                                #{ev.channelName}
                              </span>
                              <span className="text-xs text-[#b9bbbe] tabular-nums">
                                {ev.day} {getMonthLabel(locale, ev.month)}
                              </span>
                            </div>
                            {ev.syncPending && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#f0b232]/15 text-[#f0b232] text-[11px] font-medium">
                                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                                <span>
                                  {isFr ? 'En attente Discord' : 'Queued for Discord'}
                                  {formatSyncAtHint(ev.syncAt, isFr)
                                    ? ` · ${formatSyncAtHint(ev.syncAt, isFr)}`
                                    : ''}
                                </span>
                              </span>
                            )}
                            <p className="text-xs font-medium text-[#F2F3F5]">
                              {getEventTypeLabel(locale, ev.type)}
                            </p>
                            {ev.type === 'n' ? (
                              <p
                                title={ev.value}
                                className="font-mono text-xs text-[#b9bbbe] truncate"
                              >
                                {ev.value}
                              </p>
                            ) : (
                              <p className="text-xs text-[#b9bbbe] truncate">
                                {ev.imageSource === 'lixiod'
                                  ? isFr
                                    ? 'Image hébergée (Lixiod)'
                                    : 'Hosted image (Lixiod)'
                                  : ev.imageSource === 'discord'
                                    ? isFr
                                      ? 'Image hébergée (Discord)'
                                      : 'Hosted image (Discord)'
                                    : isFr
                                      ? 'Lien HTTPS configuré'
                                      : 'HTTPS link configured'}
                              </p>
                            )}
                          </div>
                        </div>

                        {isConfirming ? (
                          <div className="space-y-2.5 pt-1">
                            {ev.isLixiodImage && (
                              <label className="flex items-center gap-2 text-xs text-[#b9bbbe] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={deleteAlsoLixiod}
                                  onChange={(e) => setDeleteAlsoLixiod(e.target.checked)}
                                  className="w-4 h-4 accent-[#f04747] cursor-pointer"
                                />
                                <span>
                                  {isFr ? 'Supprimer aussi l’image sur Lixiod' : 'Also delete image from Lixiod'}
                                </span>
                              </label>
                            )}
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void handleDeleteEvent(ev.id, Boolean(ev.isLixiodImage && deleteAlsoLixiod))}
                                className="h-10 px-3 rounded-lg bg-[#f04747] text-xs font-semibold text-white cursor-pointer"
                              >
                                {isFr ? 'Confirmer' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="h-10 px-3 rounded-lg bg-[#1e1f22] border border-white/15 text-xs font-semibold text-[#F2F3F5] cursor-pointer"
                              >
                                {isFr ? 'Annuler' : 'Cancel'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => openEditForm(ev)}
                              className="inline-flex items-center justify-center gap-1.5 h-10 px-3 rounded-lg bg-[#1e1f22] hover:bg-[#313338] border border-white/10 text-xs font-semibold text-[#F2F3F5] cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5 text-[#a3ab72]" aria-hidden="true" />
                              <span>{isFr ? 'Modifier' : 'Edit'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteAlsoLixiod(true);
                                setConfirmDeleteId(ev.id);
                              }}
                              className="inline-flex items-center justify-center gap-1.5 h-10 px-3 rounded-lg bg-[#1e1f22] hover:bg-[#f04747]/15 border border-white/10 text-xs font-semibold text-[#F2F3F5] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 text-[#f04747]" aria-hidden="true" />
                              <span>{isFr ? 'Supprimer' : 'Delete'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Desktop High-Density Table (>= md) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/[0.08] bg-[#1e1f22]/70 text-xs font-semibold text-[#b9bbbe]">
                        <th className="py-3 px-4">{isFr ? 'Aperçu' : 'Preview'}</th>
                        <th className="py-3 px-4">{isFr ? 'Salon' : 'Channel'}</th>
                        <th className="py-3 px-4">Type</th>
                        <th className="py-3 px-4">Date</th>
                        <th className="py-3 px-4">{isFr ? 'Valeur' : 'Value'}</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06] text-sm">
                      {filteredEvents.map((ev) => {
                        const isConfirming = confirmDeleteId === ev.id;
                        return (
                          <tr key={ev.id} className="hover:bg-white/[0.03] transition-colors">
                            <td className="py-2.5 px-4">
                              {ev.type === 'n' ? (
                                <div className="w-10 h-10 rounded-lg bg-[#1e1f22] border border-white/10 flex items-center justify-center text-xs font-bold text-[#a3ab72]">
                                  Aa
                                </div>
                              ) : ev.type === 'l' ? (
                                <div className="w-10 h-10 aspect-square rounded-lg overflow-hidden border border-white/10 bg-[#1e1f22]">
                                  <ResilientImage
                                    src={ev.value}
                                    alt={ev.channelName}
                                    fallbackLabel="1:1"
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                              ) : (
                                <div className="w-[72px] h-10 aspect-video rounded-md overflow-hidden border border-white/10 bg-[#1e1f22]">
                                  <ResilientImage
                                    src={ev.value}
                                    alt={ev.channelName}
                                    fallbackLabel="16:9"
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono text-xs font-semibold text-[#a3ab72] whitespace-nowrap">
                              <div className="flex flex-col items-start gap-1">
                                <span>#{ev.channelName}</span>
                                {ev.syncPending && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#f0b232]/15 text-[#f0b232] font-sans text-[11px] font-medium">
                                    <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                                    <span>
                                      {isFr ? 'En file' : 'Queued'}
                                      {formatSyncAtHint(ev.syncAt, isFr)
                                        ? ` · ${formatSyncAtHint(ev.syncAt, isFr)}`
                                        : ''}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-[#F2F3F5]/90 whitespace-nowrap">
                              {getEventTypeLabel(locale, ev.type)}
                            </td>
                            <td className="py-3 px-4 text-[#b9bbbe] tabular-nums whitespace-nowrap">
                              {ev.day} {getMonthLabel(locale, ev.month)}
                            </td>
                            <td className="py-3 px-4 max-w-[260px]">
                              {ev.type === 'n' ? (
                                <span
                                  title={ev.value}
                                  className="block truncate font-mono text-xs text-[#F2F3F5]/85"
                                >
                                  {ev.value}
                                </span>
                              ) : (
                                <span className="block truncate text-xs text-[#b9bbbe]">
                                  {ev.imageSource === 'lixiod'
                                    ? isFr
                                      ? 'Image hébergée (Lixiod)'
                                      : 'Hosted image (Lixiod)'
                                    : ev.imageSource === 'discord'
                                      ? isFr
                                        ? 'Image hébergée (Discord)'
                                        : 'Hosted image (Discord)'
                                      : isFr
                                        ? 'Lien HTTPS configuré'
                                        : 'HTTPS link configured'}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {isConfirming ? (
                                <div className="inline-flex flex-col items-end gap-1.5">
                                  <div className="inline-flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={actionBusy}
                                      onClick={() =>
                                        void handleDeleteEvent(ev.id, Boolean(ev.isLixiodImage && deleteAlsoLixiod))
                                      }
                                      className="h-9 min-w-[84px] px-3 rounded bg-[#f04747] text-xs font-semibold text-white cursor-pointer"
                                    >
                                      {isFr ? 'Confirmer' : 'Confirm'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="h-9 min-w-[84px] px-3 rounded bg-[#1e1f22] border border-white/15 text-xs font-semibold text-[#F2F3F5] cursor-pointer"
                                    >
                                      {isFr ? 'Annuler' : 'Cancel'}
                                    </button>
                                  </div>
                                  {ev.isLixiodImage && (
                                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#b9bbbe] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={deleteAlsoLixiod}
                                        onChange={(e) => setDeleteAlsoLixiod(e.target.checked)}
                                        className="w-3.5 h-3.5 accent-[#f04747] cursor-pointer"
                                      />
                                      <span>
                                        {isFr ? 'Supprimer sur Lixiod' : 'Delete from Lixiod'}
                                      </span>
                                    </label>
                                  )}
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditForm(ev)}
                                    aria-label={isFr ? `Modifier ${ev.channelName}` : `Edit ${ev.channelName}`}
                                    className="w-9 h-9 inline-flex items-center justify-center rounded-md text-[#b9bbbe] hover:text-[#F2F3F5] hover:bg-white/10 cursor-pointer"
                                  >
                                    <Pencil className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDeleteAlsoLixiod(true);
                                      setConfirmDeleteId(ev.id);
                                    }}
                                    aria-label={isFr ? `Supprimer ${ev.channelName}` : `Delete ${ev.channelName}`}
                                    className="w-9 h-9 inline-flex items-center justify-center rounded-md text-[#b9bbbe] hover:text-[#f04747] hover:bg-[#f04747]/10 cursor-pointer"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
