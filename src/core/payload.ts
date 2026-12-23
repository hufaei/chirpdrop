import {
  MAX_PAYLOAD_BYTES,
  type CardDraft,
  type DecodedCard,
  type EncodePayloadResult,
  type PresetItem,
} from './types';

const utf8Encoder = new TextEncoder();
const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const EXPLICIT_MAILTO_RE = /^mailto:/i;
const EXPLICIT_TEL_RE = /^tel:/i;
const RESERVED_PREFIX_RE = /^[LWCN]\t/;
export const EMAIL_RE = /^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/;
const PHONE_RE = /^[+\d][\d\s().-]{5,}$/;

function sanitizeField(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim();
}

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function sanitizeSafeHttpUrl(raw: string): {
  safeHref: string | null;
  displayHost: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { safeHref: null, displayHost: '' };
  }

  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return { safeHref: null, displayHost: '' };
    }
    return { safeHref: parsed.href, displayHost: parsed.host };
  } catch {
    return { safeHref: null, displayHost: '' };
  }
}

function normalizePhoneHref(rawPhone: string): string | null {
  if (!PHONE_RE.test(rawPhone)) {
    return null;
  }
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 7) {
    return null;
  }
  const prefix = rawPhone.startsWith('+') ? '+' : '';
  return `tel:${prefix}${digits}`;
}

function resolveContactAction(handle: string): {
  actionHref: string | null;
  actionLabel: 'Open' | 'Email' | 'Call' | null;
} {
  const trimmed = handle.trim();
  if (!trimmed) {
    return { actionHref: null, actionLabel: null };
  }

  if (EXPLICIT_MAILTO_RE.test(trimmed)) {
    const email = trimmed.slice(7);
    return EMAIL_RE.test(email)
      ? { actionHref: `mailto:${email}`, actionLabel: 'Email' }
      : { actionHref: null, actionLabel: null };
  }

  if (EXPLICIT_TEL_RE.test(trimmed)) {
    const telHref = normalizePhoneHref(trimmed.slice(4).trim());
    return telHref
      ? { actionHref: telHref, actionLabel: 'Call' }
      : { actionHref: null, actionLabel: null };
  }

  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    const { safeHref } = sanitizeSafeHttpUrl(trimmed);
    return safeHref
      ? { actionHref: safeHref, actionLabel: 'Open' }
      : { actionHref: null, actionLabel: null };
  }

  if (EMAIL_RE.test(trimmed)) {
    return { actionHref: `mailto:${trimmed}`, actionLabel: 'Email' };
  }

  const telHref = normalizePhoneHref(trimmed);
  if (telHref) {
    return { actionHref: telHref, actionLabel: 'Call' };
  }

  return { actionHref: null, actionLabel: null };
}

export function measureDraftBytes(draft: CardDraft): number {
  switch (draft.kind) {
    case 'link': {
      const cleaned = sanitizeField(draft.url);
      if (!cleaned) return 0;
      const candidate = EXPLICIT_SCHEME_RE.test(cleaned) ? cleaned : `https://${cleaned}`;
      const { safeHref } = sanitizeSafeHttpUrl(candidate);
      return utf8ByteLength(`L\t${safeHref ?? candidate}`);
    }
    case 'wifi': {
      const ssid = sanitizeField(draft.ssid);
      const password = sanitizeField(draft.password);
      if (!ssid && !password) return 0;
      return utf8ByteLength(`W\t${ssid}\t${password}`);
    }
    case 'contact': {
      const name = sanitizeField(draft.name);
      const handle = sanitizeField(draft.handle);
      if (!name && !handle) return 0;
      return utf8ByteLength(`C\t${name}\t${handle}`);
    }
    case 'note': {
      const text = draft.text.trim();
      if (!text) return 0;
      return utf8ByteLength(RESERVED_PREFIX_RE.test(text) ? `N\t${text}` : text);
    }
  }
}

export function encodePayload(draft: CardDraft): EncodePayloadResult {
  let wire = '';

  switch (draft.kind) {
    case 'link': {
      const cleaned = sanitizeField(draft.url);
      if (!cleaned) {
        return { ok: false, error: 'Enter a URL to share.', byteLength: 0 };
      }
      const candidate = EXPLICIT_SCHEME_RE.test(cleaned) ? cleaned : `https://${cleaned}`;
      const { safeHref } = sanitizeSafeHttpUrl(candidate);
      if (!safeHref) {
        return {
          ok: false,
          error: 'Only valid http:// or https:// URLs are allowed.',
          byteLength: 0,
        };
      }
      wire = `L\t${safeHref}`;
      break;
    }

    case 'wifi': {
      const ssid = sanitizeField(draft.ssid);
      const password = sanitizeField(draft.password);
      if (!ssid) {
        return { ok: false, error: 'Enter a Wi-Fi network name (SSID).', byteLength: 0 };
      }
      wire = `W\t${ssid}\t${password}`;
      break;
    }

    case 'contact': {
      const name = sanitizeField(draft.name);
      const handle = sanitizeField(draft.handle);
      if (!name || !handle) {
        return {
          ok: false,
          error: 'Enter both a name and a contact handle.',
          byteLength: 0,
        };
      }
      wire = `C\t${name}\t${handle}`;
      break;
    }

    case 'note': {
      const text = draft.text.trim();
      if (!text) {
        return { ok: false, error: 'Enter a note to transmit.', byteLength: 0 };
      }
      wire = RESERVED_PREFIX_RE.test(text) ? `N\t${text}` : text;
      break;
    }
  }

  const byteLength = utf8ByteLength(wire);
  if (byteLength > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      error: `Payload is ${byteLength} bytes (max ${MAX_PAYLOAD_BYTES} bytes).`,
      byteLength,
    };
  }

  return { ok: true, wire, byteLength };
}

export function decodePayload(raw: string): DecodedCard {
  if (raw.startsWith('L\t')) {
    const url = raw.slice(2);
    const { safeHref, displayHost } = sanitizeSafeHttpUrl(url);
    return { kind: 'link', url, displayHost, safeHref };
  }

  if (raw.startsWith('W\t')) {
    const rest = raw.slice(2);
    const sep = rest.indexOf('\t');
    const ssid = sep === -1 ? rest : rest.slice(0, sep);
    const password = sep === -1 ? '' : rest.slice(sep + 1);
    return { kind: 'wifi', ssid, password };
  }

  if (raw.startsWith('C\t')) {
    const rest = raw.slice(2);
    const sep = rest.indexOf('\t');
    if (sep !== -1) {
      const name = rest.slice(0, sep);
      const handle = rest.slice(sep + 1);
      const { actionHref, actionLabel } = resolveContactAction(handle);
      return { kind: 'contact', name, handle, actionHref, actionLabel };
    }
  }

  if (raw.startsWith('N\t')) {
    return { kind: 'note', text: raw.slice(2) };
  }

  return { kind: 'note', text: raw };
}

export const QUICK_PRESETS: readonly PresetItem[] = [
  {
    id: 'cafe-wifi',
    label: 'Café Wi-Fi',
    draft: { kind: 'wifi', ssid: 'Roastery-5G', password: 'pour-over-42' },
  },
  {
    id: 'demo-link',
    label: 'Demo Link',
    draft: { kind: 'link', url: 'https://chirpdrop.app/hello' },
  },
  {
    id: 'quick-contact',
    label: 'Quick Contact',
    draft: { kind: 'contact', name: 'Alex Chen', handle: 'alex@chirpdrop.app' },
  },
  {
    id: 'secret-note',
    label: 'Secret Note',
    draft: { kind: 'note', text: 'Meet by the north window at 3pm ☕' },
  },
];
