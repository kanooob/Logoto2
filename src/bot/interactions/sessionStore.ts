import type { EventType, SupportedLocale } from '../types.js';

export interface SetupSession {
  locale: SupportedLocale;
  timezone?: string;
  updatedAt: number;
}

export interface SettingsDraftSession {
  mode: 'create' | 'editDateType';
  type?: EventType;
  month?: number;
  day?: number;
  targetChannelId?: string;
  page?: number;
  updatedAt: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INTERACTION_SESSIONS = 2_000;

const setupSessions = new Map<string, SetupSession>();
const settingsSessions = new Map<string, SettingsDraftSession>();

function keyFor(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

function evictOldestIfFull<V>(map: Map<string, V>): void {
  while (map.size >= MAX_INTERACTION_SESSIONS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function pruneExpired(): void {
  const now = Date.now();
  for (const [k, v] of setupSessions.entries()) {
    if (now - v.updatedAt > SESSION_TTL_MS) setupSessions.delete(k);
  }
  for (const [k, v] of settingsSessions.entries()) {
    if (now - v.updatedAt > SESSION_TTL_MS) settingsSessions.delete(k);
  }
}

export function getSetupSession(guildId: string, userId: string): SetupSession | null {
  pruneExpired();
  return setupSessions.get(keyFor(guildId, userId)) ?? null;
}

export function setSetupSession(guildId: string, userId: string, session: Omit<SetupSession, 'updatedAt'>): SetupSession {
  pruneExpired();
  const key = keyFor(guildId, userId);
  if (!setupSessions.has(key)) evictOldestIfFull(setupSessions);
  const next: SetupSession = { ...session, updatedAt: Date.now() };
  setupSessions.set(key, next);
  return next;
}

export function clearSetupSession(guildId: string, userId: string): void {
  setupSessions.delete(keyFor(guildId, userId));
}

export function getSettingsSession(guildId: string, userId: string): SettingsDraftSession | null {
  pruneExpired();
  return settingsSessions.get(keyFor(guildId, userId)) ?? null;
}

export function setSettingsSession(
  guildId: string,
  userId: string,
  session: Omit<SettingsDraftSession, 'updatedAt'>
): SettingsDraftSession {
  pruneExpired();
  const key = keyFor(guildId, userId);
  if (!settingsSessions.has(key)) evictOldestIfFull(settingsSessions);
  const next: SettingsDraftSession = { ...session, updatedAt: Date.now() };
  settingsSessions.set(key, next);
  return next;
}

export function clearSettingsSession(guildId: string, userId: string): void {
  settingsSessions.delete(keyFor(guildId, userId));
}

export function clearGuildSessions(guildId: string): void {
  const prefix = `${guildId}:`;
  for (const key of setupSessions.keys()) {
    if (key.startsWith(prefix)) setupSessions.delete(key);
  }
  for (const key of settingsSessions.keys()) {
    if (key.startsWith(prefix)) settingsSessions.delete(key);
  }
}
