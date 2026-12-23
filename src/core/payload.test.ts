import { describe, expect, it } from 'vitest';
import {
  QUICK_PRESETS,
  decodePayload,
  encodePayload,
  measureDraftBytes,
  sanitizeSafeHttpUrl,
  utf8ByteLength,
} from './payload';
import {
  INBOX_STORAGE_KEY,
  MAX_INBOX_ENTRIES,
  appendInboxEntry,
  clearInbox,
  createInboxEntry,
  loadInbox,
  saveInbox,
} from './inbox';
import { MAX_PAYLOAD_BYTES, type InboxEntry } from './types';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    dump(): Record<string, string> {
      return Object.fromEntries(store.entries());
    },
  };
}

describe('utf8ByteLength', () => {
  it('counts ASCII, CJK, and emoji bytes accurately', () => {
    expect(utf8ByteLength('')).toBe(0);
    expect(utf8ByteLength('chirp')).toBe(5);
    expect(utf8ByteLength('你好')).toBe(6);
    expect(utf8ByteLength('🚀')).toBe(4);
    expect(utf8ByteLength('Hi 你好 🚀')).toBe(3 + 6 + 1 + 4);
  });
});

describe('sanitizeSafeHttpUrl', () => {
  it('accepts http and https URLs and extracts displayHost', () => {
    expect(sanitizeSafeHttpUrl('https://chirpdrop.app/room?id=1')).toEqual({
      safeHref: 'https://chirpdrop.app/room?id=1',
      displayHost: 'chirpdrop.app',
    });
    expect(sanitizeSafeHttpUrl('http://localhost:5173/test')).toEqual({
      safeHref: 'http://localhost:5173/test',
      displayHost: 'localhost:5173',
    });
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'java\tscript:alert(1)',
    '  javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'not a url',
    '',
  ])('rejects unsafe or malformed URL: %s', (raw) => {
    expect(sanitizeSafeHttpUrl(raw).safeHref).toBeNull();
  });
});

describe('encodePayload & decodePayload round-trips', () => {
  it('round-trips Link cards and prepends https:// when scheme is omitted', () => {
    const bare = encodePayload({ kind: 'link', url: 'chirpdrop.app/demo' });
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(bare.wire).toBe('L\thttps://chirpdrop.app/demo');
    expect(decodePayload(bare.wire)).toEqual({
      kind: 'link',
      url: 'https://chirpdrop.app/demo',
      displayHost: 'chirpdrop.app',
      safeHref: 'https://chirpdrop.app/demo',
    });

    const httpLink = encodePayload({ kind: 'link', url: 'http://example.org/a' });
    expect(httpLink.ok).toBe(true);
    if (!httpLink.ok) return;
    expect(decodePayload(httpLink.wire)).toEqual({
      kind: 'link',
      url: 'http://example.org/a',
      displayHost: 'example.org',
      safeHref: 'http://example.org/a',
    });

    expect(encodePayload({ kind: 'link', url: '   ' }).ok).toBe(false);
  });

  it('round-trips Wi-Fi cards with password, without password, and tolerates compact wire', () => {
    const secured = encodePayload({ kind: 'wifi', ssid: 'Studio-5G', password: 'secret 123' });
    expect(secured.ok).toBe(true);
    if (!secured.ok) return;
    expect(secured.wire).toBe('W\tStudio-5G\tsecret 123');
    expect(decodePayload(secured.wire)).toEqual({
      kind: 'wifi',
      ssid: 'Studio-5G',
      password: 'secret 123',
    });

    const open = encodePayload({ kind: 'wifi', ssid: 'GuestNet', password: '' });
    expect(open.ok).toBe(true);
    if (!open.ok) return;
    expect(open.wire).toBe('W\tGuestNet\t');
    expect(decodePayload(open.wire)).toEqual({
      kind: 'wifi',
      ssid: 'GuestNet',
      password: '',
    });

    expect(decodePayload('W\tLobbyFree')).toEqual({
      kind: 'wifi',
      ssid: 'LobbyFree',
      password: '',
    });

    expect(encodePayload({ kind: 'wifi', ssid: '  ', password: 'abc' }).ok).toBe(false);
  });

  it('round-trips Contact cards with URL, email, phone, and plain social handles', () => {
    const withUrl = encodePayload({
      kind: 'contact',
      name: 'Ada',
      handle: 'https://ada.dev/profile',
    });
    expect(withUrl.ok).toBe(true);
    if (!withUrl.ok) return;
    expect(decodePayload(withUrl.wire)).toEqual({
      kind: 'contact',
      name: 'Ada',
      handle: 'https://ada.dev/profile',
      actionHref: 'https://ada.dev/profile',
      actionLabel: 'Open',
    });

    const withEmail = encodePayload({
      kind: 'contact',
      name: 'Grace',
      handle: 'grace@navy.mil',
    });
    expect(withEmail.ok).toBe(true);
    if (!withEmail.ok) return;
    expect(decodePayload(withEmail.wire)).toEqual({
      kind: 'contact',
      name: 'Grace',
      handle: 'grace@navy.mil',
      actionHref: 'mailto:grace@navy.mil',
      actionLabel: 'Email',
    });

    const withPhone = encodePayload({
      kind: 'contact',
      name: 'Linus',
      handle: '+1 (415) 555-0199',
    });
    expect(withPhone.ok).toBe(true);
    if (!withPhone.ok) return;
    expect(decodePayload(withPhone.wire)).toEqual({
      kind: 'contact',
      name: 'Linus',
      handle: '+1 (415) 555-0199',
      actionHref: 'tel:+14155550199',
      actionLabel: 'Call',
    });

    const shortDigits = decodePayload('C\tDesk\t123456');
    expect(shortDigits).toEqual({
      kind: 'contact',
      name: 'Desk',
      handle: '123456',
      actionHref: null,
      actionLabel: null,
    });

    const withSocial = encodePayload({
      kind: 'contact',
      name: 'Sam',
      handle: '@chirpdrop',
    });
    expect(withSocial.ok).toBe(true);
    if (!withSocial.ok) return;
    expect(decodePayload(withSocial.wire)).toEqual({
      kind: 'contact',
      name: 'Sam',
      handle: '@chirpdrop',
      actionHref: null,
      actionLabel: null,
    });

    expect(encodePayload({ kind: 'contact', name: '', handle: '@a' }).ok).toBe(false);
    expect(encodePayload({ kind: 'contact', name: 'A', handle: '  ' }).ok).toBe(false);
  });

  it('resolves explicit mailto: and tel: Contact handles and blocks mailto: parameter injection', () => {
    expect(decodePayload('C\tAda\tmailto:ada@chirpdrop.app')).toEqual({
      kind: 'contact',
      name: 'Ada',
      handle: 'mailto:ada@chirpdrop.app',
      actionHref: 'mailto:ada@chirpdrop.app',
      actionLabel: 'Email',
    });

    expect(decodePayload('C\tAda\tMAILTO:ada@chirpdrop.app')).toEqual({
      kind: 'contact',
      name: 'Ada',
      handle: 'MAILTO:ada@chirpdrop.app',
      actionHref: 'mailto:ada@chirpdrop.app',
      actionLabel: 'Email',
    });

    expect(decodePayload('C\tLinus\ttel:+1 (415) 555-0199')).toEqual({
      kind: 'contact',
      name: 'Linus',
      handle: 'tel:+1 (415) 555-0199',
      actionHref: 'tel:+14155550199',
      actionLabel: 'Call',
    });

    expect(decodePayload('C\tDesk\tTEL:415-555-0199')).toEqual({
      kind: 'contact',
      name: 'Desk',
      handle: 'TEL:415-555-0199',
      actionHref: 'tel:4155550199',
      actionLabel: 'Call',
    });

    // Short or malformed tel: rejected
    expect(decodePayload('C\tShort\ttel:123456')).toMatchObject({
      actionHref: null,
      actionLabel: null,
    });
    expect(decodePayload('C\tBad\ttel:alert(1234567)')).toMatchObject({
      actionHref: null,
      actionLabel: null,
    });

    // mailto: query/fragment injection rejected for both explicit and bare emails
    for (const injected of [
      'mailto:ada@chirpdrop.app?subject=phish&body=click',
      'mailto:ada@chirpdrop.app#frag',
      'ada@chirpdrop.app?subject=phish',
      'ada@chirpdrop.app&body=hi',
      'ada@chirpdrop.app#frag',
    ]) {
      expect(decodePayload(`C\tMallory\t${injected}`)).toMatchObject({
        actionHref: null,
        actionLabel: null,
      });
    }
  });

  it('round-trips Note cards including CJK, emoji, and reserved wire prefixes', () => {
    const plain = encodePayload({ kind: 'note', text: 'Hello from across the room' });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.wire).toBe('Hello from across the room');
    expect(decodePayload(plain.wire)).toEqual({
      kind: 'note',
      text: 'Hello from across the room',
    });

    const unicode = encodePayload({ kind: 'note', text: '咖啡馆见面 ☕️🎶' });
    expect(unicode.ok).toBe(true);
    if (!unicode.ok) return;
    expect(decodePayload(unicode.wire)).toEqual({
      kind: 'note',
      text: '咖啡馆见面 ☕️🎶',
    });

    for (const prefixed of ['W\tFakeCafe\t1234', 'L\thttps://spoof.test', 'C\tBob\t@bob', 'N\talready']) {
      const encoded = encodePayload({ kind: 'note', text: prefixed });
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) continue;
      expect(encoded.wire.startsWith('N\t')).toBe(true);
      expect(decodePayload(encoded.wire)).toEqual({
        kind: 'note',
        text: prefixed,
      });
    }

    expect(decodePayload('Plain message from another ggwave app')).toEqual({
      kind: 'note',
      text: 'Plain message from another ggwave app',
    });

    expect(encodePayload({ kind: 'note', text: '   \n\t ' }).ok).toBe(false);
  });

  it('provides 4 valid QUICK_PRESETS that fit under 128 UTF-8 bytes and round-trip cleanly', () => {
    expect(QUICK_PRESETS).toHaveLength(4);
    const labels = QUICK_PRESETS.map((preset) => preset.label);
    expect(labels).toEqual(['Café Wi-Fi', 'Demo Link', 'Quick Contact', 'Secret Note']);

    for (const preset of QUICK_PRESETS) {
      const encoded = encodePayload(preset.draft);
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) continue;
      expect(encoded.byteLength).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      const decoded = decodePayload(encoded.wire);
      expect(decoded.kind).toBe(preset.draft.kind);
    }
  });
});

describe('UTF-8 byte boundaries', () => {
  it('accepts exactly 128 UTF-8 bytes and rejects 129 UTF-8 bytes for ASCII and multi-byte text', () => {
    const ascii128 = encodePayload({ kind: 'note', text: 'a'.repeat(128) });
    expect(ascii128.ok).toBe(true);
    expect(ascii128.byteLength).toBe(128);

    const ascii129 = encodePayload({ kind: 'note', text: 'a'.repeat(129) });
    expect(ascii129.ok).toBe(false);
    expect(ascii129.byteLength).toBe(129);

    // 42 CJK chars = 126 bytes (passes), 43 CJK chars = 129 bytes (fails)
    const cjk126 = encodePayload({ kind: 'note', text: '声'.repeat(42) });
    expect(cjk126.ok).toBe(true);
    expect(cjk126.byteLength).toBe(126);

    const cjk129 = encodePayload({ kind: 'note', text: '声'.repeat(43) });
    expect(cjk129.ok).toBe(false);
    expect(cjk129.byteLength).toBe(129);

    // 32 4-byte emoji = 128 bytes (passes), +1 ASCII byte = 129 bytes (fails)
    const emoji128 = encodePayload({ kind: 'note', text: '🔊'.repeat(32) });
    expect(emoji128.ok).toBe(true);
    expect(emoji128.byteLength).toBe(128);

    const emoji129 = encodePayload({ kind: 'note', text: `${'🔊'.repeat(32)}!` });
    expect(emoji129.ok).toBe(false);
    expect(emoji129.byteLength).toBe(129);

    // Wire prefix bytes count toward the 128-byte limit
    const prefixedOverflow = encodePayload({ kind: 'note', text: `L\t${'x'.repeat(125)}` });
    expect(prefixedOverflow.ok).toBe(false);
    expect(prefixedOverflow.byteLength).toBe(129);

    // UTF-8 URL path characters are percent-encoded by URL serialization (9 bytes per CJK char)
    const utf8UrlDraft = { kind: 'link' as const, url: `https://example.com/${'声'.repeat(12)}` };
    const encodedUtf8Url = encodePayload(utf8UrlDraft);
    // "L\t" (2) + "https://example.com/" (20) + 12 * 9 (108) = 130 bytes > 128
    expect(encodedUtf8Url.ok).toBe(false);
    expect(encodedUtf8Url.byteLength).toBe(130);
    expect(measureDraftBytes(utf8UrlDraft)).toBe(130);
  });

  it('measureDraftBytes matches encodePayload wire bytes across all card kinds', () => {
    expect(measureDraftBytes({ kind: 'link', url: '   ' })).toBe(0);
    expect(measureDraftBytes({ kind: 'wifi', ssid: '', password: '' })).toBe(0);
    expect(measureDraftBytes({ kind: 'contact', name: '', handle: '' })).toBe(0);
    expect(measureDraftBytes({ kind: 'note', text: '  \n\t ' })).toBe(0);

    const drafts = [
      { kind: 'link' as const, url: 'chirpdrop.app/café' },
      { kind: 'wifi' as const, ssid: 'Roastery\t5G', password: 'pour\nover' },
      { kind: 'contact' as const, name: 'Alex Chen', handle: 'alex@chirpdrop.app' },
      { kind: 'note' as const, text: 'W\tescaped note ☕' },
      { kind: 'note' as const, text: 'Plain note' },
    ];

    for (const draft of drafts) {
      const encoded = encodePayload(draft);
      expect(encoded.ok).toBe(true);
      if (!encoded.ok) continue;
      expect(measureDraftBytes(draft)).toBe(encoded.byteLength);
    }
  });
});

describe('security & sanitization', () => {
  it('blocks malicious URL schemes on encode and never emits unsafe hrefs on decode', () => {
    for (const badUrl of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(document.cookie)',
      'java\tscript:alert(1)',
      '  javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ]) {
      const encoded = encodePayload({ kind: 'link', url: badUrl });
      expect(encoded.ok).toBe(false);

      const decodedLink = decodePayload(`L\t${badUrl}`);
      expect(decodedLink).toMatchObject({ kind: 'link', safeHref: null });

      const decodedContact = decodePayload(`C\tMallory\t${badUrl}`);
      expect(decodedContact).toMatchObject({
        kind: 'contact',
        actionHref: null,
        actionLabel: null,
      });
    }

    // Even when a data: URI happens to look email-like
    expect(decodePayload('C\tMallory\tdata:text/html,foo@bar.com')).toMatchObject({
      kind: 'contact',
      actionHref: null,
      actionLabel: null,
    });
  });

  it('sanitizes tabs and line breaks inside structured fields to single spaces', () => {
    const wifi = encodePayload({
      kind: 'wifi',
      ssid: '  Cafe\t5G\r\nLounge  ',
      password: ' pass\nword\t123 ',
    });
    expect(wifi.ok).toBe(true);
    if (!wifi.ok) return;
    expect(wifi.wire).toBe('W\tCafe 5G Lounge\tpass word 123');
    expect(decodePayload(wifi.wire)).toEqual({
      kind: 'wifi',
      ssid: 'Cafe 5G Lounge',
      password: 'pass word 123',
    });

    const contact = encodePayload({
      kind: 'contact',
      name: ' Alice\r\nSmith\tJr ',
      handle: '  @alice\tdev\n ',
    });
    expect(contact.ok).toBe(true);
    if (!contact.ok) return;
    expect(contact.wire).toBe('C\tAlice Smith Jr\t@alice dev');
    expect(decodePayload(contact.wire)).toMatchObject({
      kind: 'contact',
      name: 'Alice Smith Jr',
      handle: '@alice dev',
    });
  });
});

describe('inbox persistence', () => {
  it('round-trips entries in newest-first order under INBOX_STORAGE_KEY', () => {
    const storage = createMemoryStorage();
    const first = createInboxEntry(
      'Hello',
      decodePayload('Hello'),
      { mode: 'real-air' },
      1_700_000_000_000,
    );
    const second = createInboxEntry(
      'L\thttps://chirpdrop.app/',
      decodePayload('L\thttps://chirpdrop.app/'),
      { mode: 'air-lab', noiseLevel: 0.02, snrDb: 18.5 },
      1_700_000_005_000,
    );

    let entries: InboxEntry[] = [];
    entries = appendInboxEntry(entries, first, storage);
    entries = appendInboxEntry(entries, second, storage);

    expect(storage.getItem(INBOX_STORAGE_KEY)).not.toBeNull();
    expect(loadInbox(storage)).toEqual([second, first]);
  });

  it('caps stored history at MAX_INBOX_ENTRIES (30)', () => {
    expect(MAX_INBOX_ENTRIES).toBe(30);
    const storage = createMemoryStorage();
    let entries: InboxEntry[] = [];

    for (let i = 1; i <= 35; i += 1) {
      const raw = `Msg ${i}`;
      const entry = createInboxEntry(raw, decodePayload(raw), { mode: 'real-air' }, 1_000 + i);
      entries = appendInboxEntry(entries, entry, storage);
    }

    expect(entries).toHaveLength(30);
    expect(entries[0].raw).toBe('Msg 35');
    expect(entries[29].raw).toBe('Msg 6');

    const loaded = loadInbox(storage);
    expect(loaded).toHaveLength(30);
    expect(loaded[0].raw).toBe('Msg 35');
    expect(loaded[29].raw).toBe('Msg 6');
  });

  it('recovers safely from corrupt JSON, invalid entry shapes, quota errors, and clearInbox', () => {
    const corrupt = createMemoryStorage({ [INBOX_STORAGE_KEY]: '{not valid json' });
    expect(loadInbox(corrupt)).toEqual([]);

    const nonArray = createMemoryStorage({ [INBOX_STORAGE_KEY]: '{"foo":1}' });
    expect(loadInbox(nonArray)).toEqual([]);

    const validEntry = createInboxEntry('ok', decodePayload('ok'), { mode: 'real-air' }, 42);
    const validContactEmail = createInboxEntry(
      'C\tAda\tada@chirpdrop.app',
      decodePayload('C\tAda\tada@chirpdrop.app'),
      { mode: 'real-air' },
      43,
    );
    const validContactCall = createInboxEntry(
      'C\tLinus\t+14155550199',
      decodePayload('C\tLinus\t+14155550199'),
      { mode: 'real-air' },
      44,
    );
    const validContactOpen = createInboxEntry(
      'C\tWeb\thttps://chirpdrop.app',
      decodePayload('C\tWeb\thttps://chirpdrop.app'),
      { mode: 'real-air' },
      45,
    );
    const validContactPlain = createInboxEntry(
      'C\tSam\t@chirpdrop',
      decodePayload('C\tSam\t@chirpdrop'),
      { mode: 'real-air' },
      46,
    );

    const mixed = createMemoryStorage({
      [INBOX_STORAGE_KEY]: JSON.stringify([
        validEntry,
        validContactEmail,
        validContactCall,
        validContactOpen,
        validContactPlain,
        null,
        { id: 123 },
        { id: 'bad', receivedAt: 1, raw: 'x', card: { kind: 'bogus' }, source: { mode: 'real-air' } },
        {
          id: 'tampered-link',
          receivedAt: 2,
          raw: 'L\tjavascript:alert(1)',
          card: {
            kind: 'link',
            url: 'javascript:alert(1)',
            displayHost: '',
            safeHref: 'javascript:alert(1)',
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-email-http',
          receivedAt: 3,
          raw: 'C\tX\thttps://evil.test',
          card: {
            kind: 'contact',
            name: 'X',
            handle: 'x@test.com',
            actionHref: 'https://evil.test',
            actionLabel: 'Email',
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-email-query',
          receivedAt: 4,
          raw: 'C\tX\tmailto:x@test.com?subject=phish',
          card: {
            kind: 'contact',
            name: 'X',
            handle: 'x@test.com',
            actionHref: 'mailto:x@test.com?subject=phish',
            actionLabel: 'Email',
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-call-short',
          receivedAt: 5,
          raw: 'C\tX\t123',
          card: {
            kind: 'contact',
            name: 'X',
            handle: '123',
            actionHref: 'tel:123',
            actionLabel: 'Call',
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-open-mailto',
          receivedAt: 6,
          raw: 'C\tX\tmailto:x@test.com',
          card: {
            kind: 'contact',
            name: 'X',
            handle: 'mailto:x@test.com',
            actionHref: 'mailto:x@test.com',
            actionLabel: 'Open',
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-null-label-with-href',
          receivedAt: 7,
          raw: 'C\tX\t@x',
          card: {
            kind: 'contact',
            name: 'X',
            handle: '@x',
            actionHref: 'https://evil.test',
            actionLabel: null,
          },
          source: { mode: 'real-air' },
        },
        {
          id: 'tampered-contact-label-without-href',
          receivedAt: 8,
          raw: 'C\tX\t@x',
          card: {
            kind: 'contact',
            name: 'X',
            handle: '@x',
            actionHref: null,
            actionLabel: 'Open',
          },
          source: { mode: 'real-air' },
        },
      ]),
    });
    expect(loadInbox(mixed)).toEqual([
      validEntry,
      validContactEmail,
      validContactCall,
      validContactOpen,
      validContactPlain,
    ]);

    // Quota error must be swallowed
    const throwingStorage = {
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => saveInbox([validEntry], throwingStorage)).not.toThrow();

    // Clear removes storage key and returns empty array
    const storage = createMemoryStorage();
    saveInbox([validEntry], storage);
    expect(clearInbox(storage)).toEqual([]);
    expect(storage.getItem(INBOX_STORAGE_KEY)).toBeNull();
    expect(loadInbox(storage)).toEqual([]);
  });
});
