import { EMAIL_RE, sanitizeSafeHttpUrl } from './payload';
import type { DecodedCard, InboxEntry, ReceiveSource } from './types';

export const INBOX_STORAGE_KEY = 'chirpdrop.inbox.v1';
export const MAX_INBOX_ENTRIES = 30;
const SAFE_TEL_HREF_RE = /^tel:\+?\d{7,}$/;

function getDefaultStorage(): Storage | undefined {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return globalThis.localStorage;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidCard(value: unknown): value is DecodedCard {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;

  switch (value.kind) {
    case 'link':
      return (
        typeof value.url === 'string' &&
        typeof value.displayHost === 'string' &&
        (value.safeHref === null ||
          (typeof value.safeHref === 'string' &&
            sanitizeSafeHttpUrl(value.safeHref).safeHref !== null))
      );
    case 'wifi':
      return typeof value.ssid === 'string' && typeof value.password === 'string';
    case 'note':
      return typeof value.text === 'string';
    case 'contact': {
      if (typeof value.name !== 'string' || typeof value.handle !== 'string') {
        return false;
      }
      switch (value.actionLabel) {
        case 'Open':
          return (
            typeof value.actionHref === 'string' &&
            sanitizeSafeHttpUrl(value.actionHref).safeHref !== null
          );
        case 'Email':
          return (
            typeof value.actionHref === 'string' &&
            value.actionHref.startsWith('mailto:') &&
            EMAIL_RE.test(value.actionHref.slice(7))
          );
        case 'Call':
          return (
            typeof value.actionHref === 'string' &&
            SAFE_TEL_HREF_RE.test(value.actionHref)
          );
        case null:
          return value.actionHref === null;
        default:
          return false;
      }
    }
    default:
      return false;
  }
}

function isValidSource(value: unknown): value is ReceiveSource {
  if (!isRecord(value) || typeof value.mode !== 'string') return false;
  if (value.mode === 'real-air') return true;
  if (value.mode === 'air-lab') {
    return (
      typeof value.noiseLevel === 'number' &&
      Number.isFinite(value.noiseLevel) &&
      typeof value.snrDb === 'number' &&
      Number.isFinite(value.snrDb)
    );
  }
  return false;
}

function isValidInboxEntry(value: unknown): value is InboxEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.receivedAt === 'number' &&
    Number.isFinite(value.receivedAt) &&
    typeof value.raw === 'string' &&
    isValidCard(value.card) &&
    isValidSource(value.source)
  );
}

export function createInboxEntry(
  raw: string,
  card: DecodedCard,
  source: ReceiveSource,
  now: number = Date.now(),
): InboxEntry {
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${now}-${Math.random().toString(36).slice(2, 10)}`;

  return {
    id,
    receivedAt: now,
    raw,
    card,
    source,
  };
}

export function loadInbox(storage?: Pick<Storage, 'getItem'>): InboxEntry[] {
  const target = storage ?? getDefaultStorage();
  if (!target) return [];

  try {
    const raw = target.getItem(INBOX_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidInboxEntry).slice(0, MAX_INBOX_ENTRIES);
  } catch {
    return [];
  }
}

export function saveInbox(entries: InboxEntry[], storage?: Pick<Storage, 'setItem'>): void {
  const target = storage ?? getDefaultStorage();
  if (!target) return;

  try {
    target.setItem(INBOX_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_INBOX_ENTRIES)));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function appendInboxEntry(
  entries: InboxEntry[],
  entry: InboxEntry,
  storage?: Pick<Storage, 'setItem'>,
): InboxEntry[] {
  const next = [entry, ...entries].slice(0, MAX_INBOX_ENTRIES);
  saveInbox(next, storage);
  return next;
}

export function clearInbox(storage?: Pick<Storage, 'removeItem'>): InboxEntry[] {
  const target = storage ?? getDefaultStorage();
  if (target) {
    try {
      target.removeItem(INBOX_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
  }
  return [];
}
