import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  createUnlockedAudioContext,
  playWaveform,
  startMicListener,
} from './audio/audioSession';
import { encodeAcoustic, getGgwave, runSoloAirLab } from './audio/ggwaveEngine';
import { AcousticScope } from './components/AcousticScope';
import { CardRenderer } from './components/CardRenderer';
import {
  AlertIcon,
  CheckIcon,
  InboxIcon,
  LabIcon,
  ListenIcon,
  SendIcon,
  StopIcon,
  TrashIcon,
} from './components/Icons';
import {
  appendInboxEntry,
  clearInbox,
  createInboxEntry,
  loadInbox,
  saveInbox,
} from './core/inbox';
import {
  QUICK_PRESETS,
  decodePayload,
  encodePayload,
  measureDraftBytes,
} from './core/payload';
import {
  MAX_PAYLOAD_BYTES,
  type AcousticProtocol,
  type CardDraft,
  type CardKind,
  type InboxEntry,
  type PresetItem,
  type SessionStatus,
  type TelemetryFrame,
} from './core/types';

type TabId = 'send' | 'listen' | 'inbox';
type SendDrawer = 'examples' | 'tone' | null;
type ErrorReason = 'mic' | 'audio' | 'air-lab' | null;

type DraftStore = {
  link: Extract<CardDraft, { kind: 'link' }>;
  wifi: Extract<CardDraft, { kind: 'wifi' }>;
  note: Extract<CardDraft, { kind: 'note' }>;
  contact: Extract<CardDraft, { kind: 'contact' }>;
};

type AirLabResult =
  | { ok: true; entry: InboxEntry }
  | { ok: false; error: string; snrDb: number };

interface ChirpConfirmState {
  durationSec: number;
  protocol: AcousticProtocol;
}

interface PresetUndoState {
  previousDraft: CardDraft;
  presetLabel: string;
}

const THEME_STORAGE_KEY = 'chirpdrop.theme.v1';

const CARD_KINDS: readonly { id: CardKind; label: string }[] = [
  { id: 'link', label: 'Link' },
  { id: 'wifi', label: 'Wi-Fi' },
  { id: 'note', label: 'Note' },
  { id: 'contact', label: 'Contact' },
];

const FORM_KIND_LABELS: Record<CardKind, string> = {
  link: 'Link to share',
  wifi: 'Wi-Fi details',
  note: 'Short note',
  contact: 'Contact info',
};

const PROTOCOLS: readonly {
  id: AcousticProtocol;
  label: string;
  description: string;
}[] = [
  { id: 'audible-fast', label: 'Fast', description: 'quick (~1.5s)' },
  { id: 'audible-normal', label: 'Normal', description: 'noisy rooms' },
  { id: 'ultrasound', label: 'Ultra', description: 'near-silent' },
];

const TABS: readonly { id: TabId; label: string }[] = [
  { id: 'send', label: 'Send' },
  { id: 'listen', label: 'Listen' },
  { id: 'inbox', label: 'Inbox' },
];

const STATUS_LABELS: Record<SessionStatus, string> = {
  idle: 'READY',
  sending: 'CHIRPING',
  listening: 'LISTENING',
  decoded: 'DECODED',
  error: 'ERROR',
};

const SEND_CTA_LABELS: Record<CardKind, string> = {
  link: 'Chirp Link',
  wifi: 'Chirp Wi-Fi',
  note: 'Chirp Note',
  contact: 'Chirp Contact',
};

const CAFE_WIFI_PRESET =
  QUICK_PRESETS.find((item) => item.id === 'cafe-wifi') ?? QUICK_PRESETS[0];

function loadInitialHighContrast(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(THEME_STORAGE_KEY) === 'high-contrast'
    );
  } catch {
    return false;
  }
}

function noiseDescriptor(level: number): string {
  if (level === 0) return 'Quiet';
  if (level <= 35) return 'Café';
  if (level <= 70) return 'Crowded';
  return 'Static';
}

function isDraftNonEmpty(draft: CardDraft): boolean {
  switch (draft.kind) {
    case 'link':
      return draft.url.trim().length > 0;
    case 'wifi':
      return draft.ssid.trim().length > 0 || draft.password.trim().length > 0;
    case 'note':
      return draft.text.trim().length > 0;
    case 'contact':
      return draft.name.trim().length > 0 || draft.handle.trim().length > 0;
  }
}

function draftsEqual(a: CardDraft, b: CardDraft): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'link':
      return a.url === (b as Extract<CardDraft, { kind: 'link' }>).url;
    case 'wifi': {
      const bw = b as Extract<CardDraft, { kind: 'wifi' }>;
      return a.ssid === bw.ssid && a.password === bw.password;
    }
    case 'note':
      return a.text === (b as Extract<CardDraft, { kind: 'note' }>).text;
    case 'contact': {
      const bc = b as Extract<CardDraft, { kind: 'contact' }>;
      return a.name === bc.name && a.handle === bc.handle;
    }
  }
}

function friendlyMicError(rawMessage: string): string {
  const lower = rawMessage.toLowerCase();
  if (lower.includes('denied') || lower.includes('notallowed') || lower.includes('permission')) {
    return 'Microphone access was blocked. Allow microphone access in your browser, or test right now in Solo Air Lab.';
  }
  if (lower.includes('notfound') || lower.includes('device')) {
    return 'No microphone was detected on this device. You can still test real acoustic decoding in Solo Air Lab.';
  }
  return `${rawMessage} You can still test real acoustic decoding in Solo Air Lab.`;
}

export function App() {
  const [highContrast, setHighContrast] = useState<boolean>(loadInitialHighContrast);
  const [activeTab, setActiveTab] = useState<TabId>('send');
  const [activeKind, setActiveKind] = useState<CardKind>('link');
  const [drafts, setDrafts] = useState<DraftStore>({
    link: { kind: 'link', url: 'https://chirpdrop.app/hello' },
    wifi: { kind: 'wifi', ssid: '', password: '' },
    note: { kind: 'note', text: '' },
    contact: { kind: 'contact', name: '', handle: '' },
  });
  const [protocol, setProtocol] = useState<AcousticProtocol>('audible-fast');
  const [openDrawer, setOpenDrawer] = useState<SendDrawer>(null);
  const [airLabEnabled, setAirLabEnabled] = useState<boolean>(false);
  const [noiseLevel, setNoiseLevel] = useState<number>(20);
  const [airLabResult, setAirLabResult] = useState<AirLabResult | null>(null);
  const [lastSnrDb, setLastSnrDb] = useState<number | null>(null);

  const [status, setStatus] = useState<SessionStatus>('idle');
  const [errorReason, setErrorReason] = useState<ErrorReason>(null);
  const [sampleRate, setSampleRate] = useState<number>(48000);
  const [telemetry, setTelemetry] = useState<TelemetryFrame | null>(null);
  const [decodeNonce, setDecodeNonce] = useState<number>(0);

  const [formError, setFormError] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState<boolean>(false);
  const [latestReceived, setLatestReceived] = useState<InboxEntry | null>(null);

  const [lastChirpConfirm, setLastChirpConfirm] = useState<ChirpConfirmState | null>(null);
  const [presetUndo, setPresetUndo] = useState<PresetUndoState | null>(null);
  const [inboxUndo, setInboxUndo] = useState<InboxEntry[] | null>(null);

  const [inbox, setInbox] = useState<InboxEntry[]>(() => loadInbox());
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [announcement, setAnnouncement] = useState<string>('');

  const telemetryRef = useRef<TelemetryFrame | null>(null);
  const lastTelemetryCommitRef = useRef<number>(0);
  const playbackStopRef = useRef<(() => void) | null>(null);
  const transmitRunRef = useRef<number>(0);
  const micStopRef = useRef<(() => void) | null>(null);
  const listenRunRef = useRef<number>(0);
  const listenAbortRef = useRef<AbortController | null>(null);
  const decodedTimerRef = useRef<number | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const presetUndoTimerRef = useRef<number | null>(null);
  const inboxUndoTimerRef = useRef<number | null>(null);
  const activeTabRef = useRef<TabId>(activeTab);
  const announcementCounterRef = useRef<number>(0);
  const airLabResultRef = useRef<HTMLDivElement | null>(null);
  const kindTabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const protocolBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);

  activeTabRef.current = activeTab;

  const announce = useCallback((message: string) => {
    announcementCounterRef.current += 1;
    const suffix = announcementCounterRef.current % 2 === 0 ? '\u200B' : '';
    setAnnouncement(`${message}${suffix}`);
  }, []);

  const clearChirpConfirm = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setLastChirpConfirm(null);
  }, []);

  const showChirpConfirm = useCallback(
    (durationSec: number, usedProtocol: AcousticProtocol) => {
      if (confirmTimerRef.current !== null) {
        window.clearTimeout(confirmTimerRef.current);
      }
      setLastChirpConfirm({ durationSec, protocol: usedProtocol });
      confirmTimerRef.current = window.setTimeout(() => {
        confirmTimerRef.current = null;
        setLastChirpConfirm(null);
      }, 6000);
    },
    [],
  );

  const clearPresetUndo = useCallback(() => {
    if (presetUndoTimerRef.current !== null) {
      window.clearTimeout(presetUndoTimerRef.current);
      presetUndoTimerRef.current = null;
    }
    setPresetUndo(null);
  }, []);

  const clearInboxUndo = useCallback(() => {
    if (inboxUndoTimerRef.current !== null) {
      window.clearTimeout(inboxUndoTimerRef.current);
      inboxUndoTimerRef.current = null;
    }
    setInboxUndo(null);
  }, []);

  // Pre-warm ggwave WASM on mount so first transmit/listen tap is immediate
  useEffect(() => {
    void getGgwave().catch(() => {});
  }, []);

  // Sync High-Contrast AAA theme attribute before paint so AcousticScope reads fresh palette
  useLayoutEffect(() => {
    const themeValue = highContrast ? 'high-contrast' : 'daylight';
    document.documentElement.dataset.theme = themeValue;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeValue);
    } catch {
      // Ignore storage access errors
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', highContrast ? '#05080D' : '#0B2540');
    }
  }, [highContrast]);

  // Keep Air Lab decode result visible on compact viewports or 118% high-contrast scale
  useEffect(() => {
    if (!airLabResult || !airLabResultRef.current) return;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    airLabResultRef.current.scrollIntoView({
      block: 'nearest',
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [airLabResult]);

  const clearDecodedTimer = useCallback(() => {
    if (decodedTimerRef.current !== null) {
      window.clearTimeout(decodedTimerRef.current);
      decodedTimerRef.current = null;
    }
  }, []);

  const pushTelemetry = useCallback((frame: TelemetryFrame) => {
    telemetryRef.current = frame;
    const now = performance.now();
    if (now - lastTelemetryCommitRef.current >= 85 || frame.progress >= 1) {
      lastTelemetryCommitRef.current = now;
      setTelemetry(frame);
    }
  }, []);

  const stopPlayback = useCallback(() => {
    transmitRunRef.current += 1;
    if (playbackStopRef.current) {
      const stop = playbackStopRef.current;
      playbackStopRef.current = null;
      stop();
    }
    telemetryRef.current = null;
    setTelemetry(null);
  }, []);

  const stopMic = useCallback(() => {
    listenRunRef.current += 1;
    if (listenAbortRef.current) {
      listenAbortRef.current.abort();
      listenAbortRef.current = null;
    }
    clearDecodedTimer();
    if (micStopRef.current) {
      const stop = micStopRef.current;
      micStopRef.current = null;
      stop();
    }
    setIsListening(false);
    telemetryRef.current = null;
    setTelemetry(null);
  }, [clearDecodedTimer]);

  useEffect(() => {
    return () => {
      stopPlayback();
      stopMic();
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
      if (presetUndoTimerRef.current !== null) window.clearTimeout(presetUndoTimerRef.current);
      if (inboxUndoTimerRef.current !== null) window.clearTimeout(inboxUndoTimerRef.current);
    };
  }, [stopPlayback, stopMic]);

  // Global Escape handler: immediately stop active transmission or listening (or close utility drawer)
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (status === 'sending') {
        event.preventDefault();
        stopPlayback();
        setStatus('idle');
        setErrorReason(null);
        announce('Transmission stopped');
      } else if (isListening) {
        event.preventDefault();
        stopMic();
        setStatus('idle');
        setErrorReason(null);
        announce('Stopped listening');
      } else if (openDrawer !== null) {
        event.preventDefault();
        setOpenDrawer(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [status, isListening, openDrawer, stopPlayback, stopMic, announce]);

  const currentDraft = drafts[activeKind];
  const byteLength = useMemo(() => measureDraftBytes(currentDraft), [currentDraft]);
  const isOverLimit = byteLength > MAX_PAYLOAD_BYTES;

  const updateCurrentDraft = (next: CardDraft) => {
    setFormError(null);
    clearChirpConfirm();
    clearPresetUndo();
    setDrafts((prev) => ({
      ...prev,
      [next.kind]: next,
    }));
  };

  const handleApplyPreset = (preset: PresetItem) => {
    setFormError(null);
    clearChirpConfirm();

    const previousTarget = drafts[preset.draft.kind];
    if (isDraftNonEmpty(previousTarget) && !draftsEqual(previousTarget, preset.draft)) {
      if (presetUndoTimerRef.current !== null) {
        window.clearTimeout(presetUndoTimerRef.current);
      }
      setPresetUndo({ previousDraft: previousTarget, presetLabel: preset.label });
      presetUndoTimerRef.current = window.setTimeout(() => {
        presetUndoTimerRef.current = null;
        setPresetUndo(null);
      }, 5000);
    } else {
      clearPresetUndo();
    }

    setActiveKind(preset.draft.kind);
    setDrafts((prev) => ({
      ...prev,
      [preset.draft.kind]: preset.draft,
    }));
    setOpenDrawer(null);
    announce(`Loaded preset ${preset.label}`);
  };

  const handleUndoPreset = () => {
    if (!presetUndo) return;
    const { previousDraft } = presetUndo;
    clearPresetUndo();
    setFormError(null);
    setActiveKind(previousDraft.kind);
    setDrafts((prev) => ({
      ...prev,
      [previousDraft.kind]: previousDraft,
    }));
    announce('Restored previous draft');
  };

  const handleTabChange = (nextTab: TabId) => {
    if (nextTab === activeTab) return;
    clearChirpConfirm();
    clearPresetUndo();
    clearInboxUndo();
    setOpenDrawer(null);

    if (status === 'sending') {
      stopPlayback();
      setStatus('idle');
      setErrorReason(null);
    }
    if (activeTab === 'listen') {
      stopMic();
      if (isListening || status === 'listening' || status === 'error') {
        setStatus('idle');
        setErrorReason(null);
      }
    }
    if (activeTab === 'send' && status === 'error') {
      setStatus('idle');
      setErrorReason(null);
    }
    if (nextTab === 'inbox') {
      setUnreadCount(0);
    }
    setActiveTab(nextTab);
  };

  const handleToggleAirLab = () => {
    const next = !airLabEnabled;
    clearChirpConfirm();
    if (status === 'sending') {
      stopPlayback();
    }
    if (next) {
      stopMic();
      setActiveTab('send');
      setStatus('idle');
      setErrorReason(null);
      announce('Solo Air Lab enabled');
    } else {
      setAirLabResult(null);
      setLastSnrDb(null);
      if (status === 'sending' || status === 'decoded' || status === 'error') {
        setStatus('idle');
        setErrorReason(null);
      }
      announce('Solo Air Lab disabled');
    }
    setAirLabEnabled(next);
  };

  const handleOpenAirLab = () => {
    clearChirpConfirm();
    clearInboxUndo();
    if (status === 'sending') {
      stopPlayback();
    }
    stopMic();
    setMicError(null);
    setAirLabEnabled(true);
    setActiveTab('send');
    setStatus('idle');
    setErrorReason(null);
    announce('Switched to Solo Air Lab');
  };

  const handleTransmit = async () => {
    if (status === 'sending') {
      stopPlayback();
      setStatus('idle');
      setErrorReason(null);
      announce('Transmission stopped');
      return;
    }

    if (isOverLimit) {
      announce(
        `${byteLength - MAX_PAYLOAD_BYTES} bytes over the ${MAX_PAYLOAD_BYTES} byte sound limit — shorten text to chirp`,
      );
      return;
    }

    const encoded = encodePayload(currentDraft);
    if (!encoded.ok) {
      setFormError(encoded.error);
      announce(encoded.error);
      return;
    }

    let audioCtx: AudioContext | null = null;
    try {
      audioCtx = createUnlockedAudioContext();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Web Audio API is not available.';
      setFormError(message);
      setErrorReason('audio');
      setStatus('error');
      announce(message);
      return;
    }

    stopMic();
    clearDecodedTimer();
    clearChirpConfirm();
    clearPresetUndo();
    setOpenDrawer(null);
    setFormError(null);
    setAirLabResult(null);
    setErrorReason(null);
    const runId = ++transmitRunRef.current;
    const usedProtocol = protocol;
    setStatus('sending');

    try {
      if (airLabEnabled) {
        announce('Chirping in Solo Air Lab');
        const outcome = await runSoloAirLab(encoded.wire, usedProtocol, noiseLevel);
        if (transmitRunRef.current !== runId) {
          void audioCtx.close().catch(() => {});
          audioCtx = null;
          return;
        }

        setSampleRate(outcome.sampleRate);
        const playback = playWaveform(
          outcome.waveform,
          outcome.sampleRate,
          pushTelemetry,
          audioCtx,
        );
        audioCtx = null;
        playbackStopRef.current = playback.stop;
        await playback.done;

        if (transmitRunRef.current !== runId) return;
        playbackStopRef.current = null;
        telemetryRef.current = null;
        setTelemetry(null);
        setLastSnrDb(outcome.snrDb);

        if (outcome.ok) {
          const card = decodePayload(outcome.raw);
          const entry = createInboxEntry(outcome.raw, card, {
            mode: 'air-lab',
            noiseLevel,
            snrDb: outcome.snrDb,
          });
          setInbox((prev) => appendInboxEntry(prev, entry));
          clearInboxUndo();
          // Air Lab renders decoded card inline on Send — only badge Inbox if user isn't viewing it
          if (activeTabRef.current !== 'send' && activeTabRef.current !== 'inbox') {
            setUnreadCount((count) => count + 1);
          }
          setAirLabResult({ ok: true, entry });
          setErrorReason(null);
          setStatus('decoded');
          setDecodeNonce((n) => n + 1);
          announce(`Decoded ${card.kind} card in Solo Air Lab`);
        } else {
          setAirLabResult({ ok: false, error: outcome.error, snrDb: outcome.snrDb });
          setErrorReason('air-lab');
          setStatus('error');
          announce(outcome.error);
        }
      } else {
        announce('Playing chirp over speaker');
        const { waveform, sampleRate: sr } = await encodeAcoustic(encoded.wire, usedProtocol);
        if (transmitRunRef.current !== runId) {
          void audioCtx.close().catch(() => {});
          audioCtx = null;
          return;
        }

        const durationSec = waveform.length / sr;
        setSampleRate(sr);
        const playback = playWaveform(waveform, sr, pushTelemetry, audioCtx);
        audioCtx = null;
        playbackStopRef.current = playback.stop;
        await playback.done;

        if (transmitRunRef.current !== runId) return;
        playbackStopRef.current = null;
        telemetryRef.current = null;
        setTelemetry(null);
        setErrorReason(null);
        setStatus('idle');
        showChirpConfirm(durationSec, usedProtocol);
        announce(`Chirp played (${durationSec.toFixed(1)}s)`);
      }
    } catch (err) {
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
        audioCtx = null;
      }
      if (transmitRunRef.current !== runId) return;
      playbackStopRef.current = null;
      telemetryRef.current = null;
      setTelemetry(null);
      const message =
        err instanceof Error ? err.message : 'Could not transmit audio chirp.';
      setFormError(message);
      setErrorReason('audio');
      setStatus('error');
      announce(message);
    }
  };

  const handleSendSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleTransmit();
  };

  const handleToggleListen = async () => {
    if (isListening) {
      stopMic();
      setStatus('idle');
      setErrorReason(null);
      announce('Stopped listening');
      return;
    }

    stopPlayback();
    stopMic();
    clearChirpConfirm();
    setMicError(null);
    setErrorReason(null);
    setAirLabEnabled(false);

    let audioCtx: AudioContext;
    try {
      audioCtx = createUnlockedAudioContext();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Web Audio API is not available.';
      setMicError(friendlyMicError(message));
      setIsListening(false);
      setErrorReason('mic');
      setStatus('error');
      announce('Microphone access unavailable');
      return;
    }

    const runId = ++listenRunRef.current;
    const controller = new AbortController();
    listenAbortRef.current = controller;

    try {
      const listener = await startMicListener(
        {
          onDecoded: (raw) => {
            if (listenRunRef.current !== runId) return;
            const card = decodePayload(raw);
            const entry = createInboxEntry(raw, card, { mode: 'real-air' });
            setInbox((prev) => appendInboxEntry(prev, entry));
            clearInboxUndo();
            // Listen displays decoded card inline — only badge Inbox when user isn't viewing Listen or Inbox
            if (activeTabRef.current !== 'listen' && activeTabRef.current !== 'inbox') {
              setUnreadCount((count) => count + 1);
            }
            setLatestReceived(entry);
            setDecodeNonce((n) => n + 1);
            setErrorReason(null);
            setStatus('decoded');
            announce(`Decoded ${card.kind} card over air`);

            clearDecodedTimer();
            decodedTimerRef.current = window.setTimeout(() => {
              if (micStopRef.current && listenRunRef.current === runId) {
                setStatus('listening');
              }
            }, 2200);
          },
          onTelemetry: pushTelemetry,
          onError: (message) => {
            if (listenRunRef.current !== runId || controller.signal.aborted) return;
            setMicError(friendlyMicError(message));
            setIsListening(false);
            setErrorReason('mic');
            setStatus('error');
            announce('Microphone access unavailable');
          },
        },
        { audioContext: audioCtx, signal: controller.signal },
      );

      if (listenAbortRef.current === controller) {
        listenAbortRef.current = null;
      }

      if (listenRunRef.current !== runId || controller.signal.aborted) {
        listener.stop();
        return;
      }

      micStopRef.current = listener.stop;
      setSampleRate(listener.sampleRate);
      setIsListening(true);
      setErrorReason(null);
      setStatus('listening');
      announce('Listening for incoming chirps');
    } catch (err) {
      if (listenAbortRef.current === controller) {
        listenAbortRef.current = null;
      }
      if (listenRunRef.current !== runId || controller.signal.aborted) {
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Unable to access microphone.';
      setMicError(friendlyMicError(message));
      setIsListening(false);
      setErrorReason('mic');
      setStatus('error');
    }
  };

  const handleClearInbox = () => {
    if (inbox.length === 0) return;
    const snapshot = inbox;
    setInbox(clearInbox());
    setUnreadCount(0);
    if (inboxUndoTimerRef.current !== null) {
      window.clearTimeout(inboxUndoTimerRef.current);
    }
    setInboxUndo(snapshot);
    inboxUndoTimerRef.current = window.setTimeout(() => {
      inboxUndoTimerRef.current = null;
      setInboxUndo(null);
    }, 5000);
    const label = snapshot.length === 1 ? '1 chirp' : `${snapshot.length} chirps`;
    announce(`Cleared ${label}`);
  };

  const handleUndoClearInbox = () => {
    if (!inboxUndo) return;
    const restored = inboxUndo;
    clearInboxUndo();
    saveInbox(restored);
    setInbox(restored);
    announce('Restored inbox');
  };

  const handleKindKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % CARD_KINDS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + CARD_KINDS.length) % CARD_KINDS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = CARD_KINDS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    setFormError(null);
    clearChirpConfirm();
    setActiveKind(CARD_KINDS[nextIndex].id);
    kindTabRefs.current[nextIndex]?.focus();
  };

  const handleProtocolKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % PROTOCOLS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + PROTOCOLS.length) % PROTOCOLS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = PROTOCOLS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    setProtocol(PROTOCOLS[nextIndex].id);
    protocolBtnRefs.current[nextIndex]?.focus();
  };

  const activeKindIndex = CARD_KINDS.findIndex((item) => item.id === activeKind);
  const activeTabIndex = TABS.findIndex((item) => item.id === activeTab);
  const activeProtocolMeta =
    PROTOCOLS.find((item) => item.id === protocol) ?? PROTOCOLS[0];

  const showQuickCafeTry = !draftsEqual(currentDraft, CAFE_WIFI_PRESET.draft);

  const fieldDescribedBy =
    [isOverLimit ? 'byte-limit-error' : null, !isOverLimit && formError ? 'form-error' : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const isFieldInvalid = isOverLimit || Boolean(formError);

  const sendCtaText =
    status === 'sending'
      ? 'Stop'
      : airLabEnabled
        ? 'Chirp & Decode'
        : SEND_CTA_LABELS[activeKind];

  const listenCtaText = isListening ? 'Stop Listening' : 'Start Listening';

  return (
    <div className="app-backdrop">
      <div className="phone-shell">
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>

        {/* 1. Committed Prussian-Cobalt Acoustic Stage (Top on mobile, Left column on desktop >= 768px) */}
        <header className="acoustic-stage">
          <div className="stage-header">
            <div className="stage-brand-group">
              <h1 className="brand-wordmark">ChirpDrop</h1>
              <span className={`status-pill status-pill--${status}`}>
                <span className="status-dot" aria-hidden="true" />
                <span>{STATUS_LABELS[status]}</span>
              </span>
            </div>

            <div className="stage-controls">
              <button
                type="button"
                className={`stage-toggle-btn${airLabEnabled ? ' is-active' : ''}`}
                aria-pressed={airLabEnabled}
                onClick={handleToggleAirLab}
              >
                <span className="stage-pill-face">
                  <LabIcon size={14} />
                  <span>Air Lab</span>
                </span>
              </button>

              <button
                type="button"
                className={`stage-toggle-btn${highContrast ? ' is-active' : ''}`}
                aria-pressed={highContrast}
                aria-label="Toggle high contrast and large text"
                title="High contrast & larger text"
                onClick={() => setHighContrast((prev) => !prev)}
              >
                <span className="stage-pill-face stage-pill-face--aa">Aa+</span>
              </button>
            </div>
          </div>

          <AcousticScope
            status={status}
            telemetry={telemetry}
            telemetryRef={telemetryRef}
            decodeNonce={decodeNonce}
            protocol={protocol}
            sampleRate={sampleRate}
            airLabEnabled={airLabEnabled}
            noiseLevel={noiseLevel}
            lastSnrDb={lastSnrDb}
            errorReason={errorReason}
            highContrast={highContrast}
          />
        </header>

        {/* 2. Workspace Column (Task Canvas + Bottom Tab Bar; Right column on desktop >= 768px) */}
        <div className="workspace-col">
          <main className="task-canvas">
            {activeTab === 'send' && (
              <form
                className="view-pane"
                aria-label="Send chirp"
                onSubmit={handleSendSubmit}
                noValidate
              >
                <div className="view-scroll">
                  {/* Above-the-Fold Solo Air Lab Panel (Single DOM instance; visible immediately at top) */}
                  {airLabEnabled && (
                    <div className="airlab-panel">
                      <div className="airlab-head">
                        <label className="airlab-title" htmlFor="airlab-noise-slider">
                          Room Noise
                        </label>
                        <div className="airlab-head-right">
                          <span className="airlab-readout">
                            {noiseLevel}% · {noiseDescriptor(noiseLevel)}
                          </span>
                          {showQuickCafeTry && (
                            <button
                              type="button"
                              className="airlab-sample-btn"
                              onClick={() => handleApplyPreset(CAFE_WIFI_PRESET)}
                            >
                              Try Café Wi-Fi
                            </button>
                          )}
                        </div>
                      </div>

                      <input
                        id="airlab-noise-slider"
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={noiseLevel}
                        aria-valuetext={`${noiseLevel}% ${noiseDescriptor(noiseLevel)}`}
                        className="airlab-slider"
                        onChange={(e) => setNoiseLevel(Number(e.target.value))}
                      />

                      <div className="airlab-scale" aria-hidden="true">
                        <span>0% Quiet</span>
                        <span>100% Static</span>
                      </div>

                      {airLabResult && (
                        <div ref={airLabResultRef} className="airlab-result">
                          {airLabResult.ok ? (
                            <CardRenderer
                              key={airLabResult.entry.id}
                              card={airLabResult.entry.card}
                              source={airLabResult.entry.source}
                              receivedAt={airLabResult.entry.receivedAt}
                              onAnnounce={announce}
                              animateEnter
                            />
                          ) : (
                            <div className="airlab-failure" role="alert">
                              <div className="airlab-failure-head">
                                <AlertIcon size={16} />
                                <span>
                                  Decode failed ({airLabResult.snrDb >= 0 ? '+' : ''}
                                  {airLabResult.snrDb.toFixed(1)} dB SNR)
                                </span>
                              </div>
                              <p className="airlab-failure-copy">{airLabResult.error}</p>
                              {protocol !== 'audible-normal' && (
                                <button
                                  type="button"
                                  className="ticket-action-btn"
                                  onClick={() => {
                                    setProtocol('audible-normal');
                                    announce('Switched tone to Normal');
                                  }}
                                >
                                  Switch to Normal
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 4-Way Segmented Control (ONLY solid Cobalt active fill on Send) */}
                  <div className="segmented-control" role="tablist" aria-label="Card type">
                    {CARD_KINDS.map((item, index) => (
                      <button
                        key={item.id}
                        id={`tab-${item.id}`}
                        ref={(el) => {
                          kindTabRefs.current[index] = el;
                        }}
                        type="button"
                        role="tab"
                        aria-selected={activeKind === item.id}
                        aria-controls="panel-compose"
                        tabIndex={activeKind === item.id ? 0 : -1}
                        className="segmented-btn"
                        onClick={() => {
                          setFormError(null);
                          clearChirpConfirm();
                          setActiveKind(item.id);
                        }}
                        onKeyDown={(e) => handleKindKeyDown(e, index)}
                      >
                        {item.label}
                      </button>
                    ))}

                    <div
                      className="segmented-overlay"
                      aria-hidden="true"
                      style={{
                        clipPath: `inset(0 ${(3 - activeKindIndex) * 25}% 0 ${activeKindIndex * 25}% round 9px)`,
                      }}
                    >
                      {CARD_KINDS.map((item) => (
                        <span key={item.id} className="segmented-overlay-label">
                          {item.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Compact Ticket Form */}
                  <div
                    className="ticket-form"
                    role="tabpanel"
                    id="panel-compose"
                    aria-labelledby={`tab-${activeKind}`}
                  >
                    <div className="ticket-form-meta">
                      <span className="ticket-form-kind">{FORM_KIND_LABELS[activeKind]}</span>
                      <span className={`byte-counter${isOverLimit ? ' is-over' : ''}`}>
                        {byteLength} / {MAX_PAYLOAD_BYTES} B
                      </span>
                    </div>

                    {currentDraft.kind === 'link' && (
                      <div className="field-group">
                        <label className="field-label" htmlFor="field-link-url">
                          URL
                        </label>
                        <input
                          id="field-link-url"
                          type="url"
                          inputMode="url"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          className="field-input"
                          placeholder="https://example.com"
                          value={currentDraft.url}
                          aria-invalid={isFieldInvalid}
                          aria-describedby={fieldDescribedBy}
                          onChange={(e) =>
                            updateCurrentDraft({ kind: 'link', url: e.target.value })
                          }
                        />
                      </div>
                    )}

                    {currentDraft.kind === 'wifi' && (
                      <div className="field-stack">
                        <div className="field-group">
                          <label className="field-label" htmlFor="field-wifi-ssid">
                            Network (SSID)
                          </label>
                          <input
                            id="field-wifi-ssid"
                            type="text"
                            autoCorrect="off"
                            className="field-input"
                            placeholder="Roastery-5G"
                            value={currentDraft.ssid}
                            aria-invalid={isFieldInvalid}
                            aria-describedby={fieldDescribedBy}
                            onChange={(e) =>
                              updateCurrentDraft({
                                kind: 'wifi',
                                ssid: e.target.value,
                                password: currentDraft.password,
                              })
                            }
                          />
                        </div>

                        <div className="field-group">
                          <label className="field-label" htmlFor="field-wifi-pass">
                            Password
                          </label>
                          <input
                            id="field-wifi-pass"
                            type="text"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            className="field-input field-input--mono"
                            placeholder="Optional for open Wi-Fi"
                            value={currentDraft.password}
                            aria-invalid={isFieldInvalid}
                            aria-describedby={fieldDescribedBy}
                            onChange={(e) =>
                              updateCurrentDraft({
                                kind: 'wifi',
                                ssid: currentDraft.ssid,
                                password: e.target.value,
                              })
                            }
                          />
                        </div>
                      </div>
                    )}

                    {currentDraft.kind === 'note' && (
                      <div className="field-group">
                        <label className="field-label" htmlFor="field-note-text">
                          Message
                        </label>
                        <textarea
                          id="field-note-text"
                          rows={3}
                          className="field-textarea"
                          placeholder="Short note (UTF-8 & emoji supported)"
                          value={currentDraft.text}
                          aria-invalid={isFieldInvalid}
                          aria-describedby={fieldDescribedBy}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void handleTransmit();
                            }
                          }}
                          onChange={(e) =>
                            updateCurrentDraft({ kind: 'note', text: e.target.value })
                          }
                        />
                      </div>
                    )}

                    {currentDraft.kind === 'contact' && (
                      <div className="field-stack">
                        <div className="field-group">
                          <label className="field-label" htmlFor="field-contact-name">
                            Name
                          </label>
                          <input
                            id="field-contact-name"
                            type="text"
                            className="field-input"
                            placeholder="Alex Chen"
                            value={currentDraft.name}
                            aria-invalid={isFieldInvalid}
                            aria-describedby={fieldDescribedBy}
                            onChange={(e) =>
                              updateCurrentDraft({
                                kind: 'contact',
                                name: e.target.value,
                                handle: currentDraft.handle,
                              })
                            }
                          />
                        </div>

                        <div className="field-group">
                          <label className="field-label" htmlFor="field-contact-handle">
                            Email, phone, or link
                          </label>
                          <input
                            id="field-contact-handle"
                            type="text"
                            autoCapitalize="none"
                            autoCorrect="off"
                            className="field-input"
                            placeholder="alex@chirpdrop.app"
                            value={currentDraft.handle}
                            aria-invalid={isFieldInvalid}
                            aria-describedby={fieldDescribedBy}
                            onChange={(e) =>
                              updateCurrentDraft({
                                kind: 'contact',
                                name: currentDraft.name,
                                handle: e.target.value,
                              })
                            }
                          />
                        </div>
                      </div>
                    )}

                    {isOverLimit && (
                      <p id="byte-limit-error" className="inline-error" role="alert">
                        <AlertIcon size={15} />
                        <span>
                          {byteLength - MAX_PAYLOAD_BYTES} B over the {MAX_PAYLOAD_BYTES} B sound
                          limit — shorten text to chirp
                        </span>
                      </p>
                    )}

                    {!isOverLimit && formError && (
                      <p id="form-error" className="inline-error" role="alert">
                        <AlertIcon size={15} />
                        <span>{formError}</span>
                      </p>
                    )}
                  </div>

                  {/* Secondary Utility Strip (Examples & Tone drawers — neutral surface, NOT Cobalt solid) */}
                  <div className="utility-section">
                    <div className="utility-strip">
                      <button
                        type="button"
                        className={`utility-pill${openDrawer === 'examples' ? ' is-open' : ''}`}
                        aria-expanded={openDrawer === 'examples'}
                        aria-controls="send-examples-drawer"
                        onClick={() =>
                          setOpenDrawer((prev) => (prev === 'examples' ? null : 'examples'))
                        }
                      >
                        Examples
                      </button>

                      <button
                        type="button"
                        className={`utility-pill${openDrawer === 'tone' ? ' is-open' : ''}`}
                        aria-expanded={openDrawer === 'tone'}
                        aria-controls="send-tone-drawer"
                        onClick={() =>
                          setOpenDrawer((prev) => (prev === 'tone' ? null : 'tone'))
                        }
                      >
                        Tone: {activeProtocolMeta.label}
                      </button>
                    </div>

                    {openDrawer === 'examples' && (
                      <div
                        id="send-examples-drawer"
                        className="utility-drawer"
                        role="group"
                        aria-label="Example presets"
                      >
                        <div className="preset-grid">
                          {QUICK_PRESETS.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              className="preset-chip"
                              onClick={() => handleApplyPreset(preset)}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {openDrawer === 'tone' && (
                      <div id="send-tone-drawer" className="utility-drawer">
                        <div
                          className="tone-radio-group"
                          role="radiogroup"
                          aria-label="Chirp tone"
                        >
                          {PROTOCOLS.map((item, index) => {
                            const selected = protocol === item.id;
                            return (
                              <button
                                key={item.id}
                                ref={(el) => {
                                  protocolBtnRefs.current[index] = el;
                                }}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                tabIndex={selected ? 0 : -1}
                                className={`tone-option${selected ? ' is-selected' : ''}`}
                                onClick={() => setProtocol(item.id)}
                                onKeyDown={(e) => handleProtocolKeyDown(e, index)}
                              >
                                <span className="tone-radio-dot" aria-hidden="true" />
                                <span className="tone-option-label">
                                  <strong>{item.label}</strong> · {item.description}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {protocol === 'ultrasound' && (
                          <p className="protocol-hint">~15–19 kHz · varies by speaker</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Pinned 56px Primary CTA + Calm Inline Feedback Strips */}
                <div className="cta-dock">
                  {presetUndo ? (
                    <div className="feedback-strip" role="status">
                      <span className="feedback-strip-copy">Loaded preset</span>
                      <div className="feedback-strip-actions">
                        <button
                          type="button"
                          className="strip-action-btn"
                          onClick={handleUndoPreset}
                        >
                          Undo
                        </button>
                      </div>
                    </div>
                  ) : (
                    lastChirpConfirm &&
                    !airLabEnabled &&
                    status === 'idle' && (
                      <div className="feedback-strip feedback-strip--confirm" role="status">
                        <span className="feedback-strip-copy">
                          <CheckIcon size={15} />
                          <span>Chirp played ({lastChirpConfirm.durationSec.toFixed(1)}s)</span>
                        </span>
                        <div className="feedback-strip-actions">
                          <button
                            type="button"
                            className="strip-action-btn"
                            onClick={() => void handleTransmit()}
                          >
                            Chirp Again
                          </button>
                          {(lastChirpConfirm.protocol === 'audible-fast' ||
                            lastChirpConfirm.protocol === 'ultrasound') && (
                            <button
                              type="button"
                              className="strip-action-btn"
                              onClick={() => {
                                setProtocol('audible-normal');
                                clearChirpConfirm();
                                announce('Switched tone to Normal');
                              }}
                            >
                              Try Normal
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  )}

                  <button
                    type="submit"
                    className={`primary-cta${status === 'sending' ? ' primary-cta--stop' : ''}`}
                    disabled={isOverLimit && status !== 'sending'}
                  >
                    <span className="cta-label-swap">
                      {status === 'sending' ? <StopIcon size={18} /> : <SendIcon size={18} />}
                      <span>{sendCtaText}</span>
                    </span>
                  </button>
                </div>
              </form>
            )}

            {activeTab === 'listen' && (
              <section className="view-pane" aria-label="Listen for chirp">
                <div className="view-scroll view-scroll--listen">
                  {micError ? (
                    <div className="recovery-card" role="alert">
                      <div className="recovery-head">
                        <AlertIcon size={18} />
                        <h2 className="recovery-title">Microphone unavailable</h2>
                      </div>
                      <p className="recovery-copy">{micError}</p>
                      <div className="recovery-actions">
                        <button
                          type="button"
                          className="ticket-action-btn ticket-action-btn--primary"
                          onClick={handleOpenAirLab}
                        >
                          <LabIcon size={15} />
                          <span>Switch to Solo Air Lab</span>
                        </button>
                        <button
                          type="button"
                          className="ticket-action-btn"
                          onClick={() => void handleToggleListen()}
                        >
                          <span>Retry Mic</span>
                        </button>
                      </div>
                    </div>
                  ) : latestReceived ? (
                    <div className="arrival-slot">
                      <div className={`listen-live-bar${isListening ? ' is-live' : ''}`}>
                        <span className="listen-live-label">
                          {isListening && <span className="listen-live-dot" aria-hidden="true" />}
                          <span>
                            {isListening ? 'Listening for next chirp…' : 'Latest chirp'}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="strip-action-btn"
                          onClick={() => {
                            setLatestReceived(null);
                            announce('Dismissed card');
                          }}
                        >
                          Dismiss
                        </button>
                      </div>
                      <CardRenderer
                        key={latestReceived.id}
                        card={latestReceived.card}
                        receivedAt={latestReceived.receivedAt}
                        source={latestReceived.source}
                        onAnnounce={announce}
                        animateEnter
                      />
                    </div>
                  ) : (
                    <div className="ready-slot">
                      <div className={`ready-emblem${isListening ? ' is-live' : ''}`}>
                        <ListenIcon size={24} />
                      </div>
                      <p className="ready-prompt">
                        {isListening
                          ? 'Listening for incoming chirp…'
                          : 'Hold near another device playing a chirp'}
                      </p>
                      <p className="ready-privacy">
                        Decoded locally on this device — audio is never recorded or uploaded.
                      </p>
                    </div>
                  )}
                </div>

                {/* Pinned 56px Cobalt Listen CTA */}
                <div className="cta-dock">
                  <button
                    type="button"
                    className={`primary-cta primary-cta--cobalt${isListening ? ' primary-cta--stop' : ''}`}
                    onClick={() => void handleToggleListen()}
                  >
                    <span className="cta-label-swap">
                      {isListening ? <StopIcon size={18} /> : <ListenIcon size={18} />}
                      <span>{listenCtaText}</span>
                    </span>
                  </button>
                </div>
              </section>
            )}

            {activeTab === 'inbox' && (
              <section className="view-pane" aria-label="Received inbox">
                <div className="inbox-header">
                  <div className="inbox-title-group">
                    <h2 className="inbox-title">Inbox</h2>
                    <span className="inbox-count">{inbox.length}</span>
                  </div>
                  {inbox.length > 0 && (
                    <button
                      type="button"
                      className="inbox-clear-btn"
                      onClick={handleClearInbox}
                    >
                      <TrashIcon size={15} />
                      <span>Clear</span>
                    </button>
                  )}
                </div>

                <div className="view-scroll view-scroll--inbox">
                  {inboxUndo && (
                    <div className="feedback-strip" role="status">
                      <span className="feedback-strip-copy">
                        Cleared {inboxUndo.length}{' '}
                        {inboxUndo.length === 1 ? 'chirp' : 'chirps'}
                      </span>
                      <div className="feedback-strip-actions">
                        <button
                          type="button"
                          className="strip-action-btn"
                          onClick={handleUndoClearInbox}
                        >
                          Undo
                        </button>
                      </div>
                    </div>
                  )}

                  {inbox.length === 0 ? (
                    <div className="empty-state">
                      <p className="empty-title">No chirps caught yet</p>
                      <p className="empty-copy">
                        Listen for a nearby device or run a real encode-and-decode test on this
                        device.
                      </p>
                      <button
                        type="button"
                        className="ticket-action-btn ticket-action-btn--primary"
                        onClick={handleOpenAirLab}
                      >
                        <LabIcon size={15} />
                        <span>Try Solo Air Lab</span>
                      </button>
                    </div>
                  ) : (
                    <div className="inbox-list">
                      {inbox.map((entry) => (
                        <CardRenderer
                          key={entry.id}
                          card={entry.card}
                          receivedAt={entry.receivedAt}
                          source={entry.source}
                          onAnnounce={announce}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </section>
            )}
          </main>

          {/* 3. Bottom Thumb-Zone Tab Bar (~76–84px incl. safe-area-inset-bottom) */}
          <nav className="tab-bar" aria-label="Primary navigation">
            <div className="tab-bar-inner">
              <div
                className="tab-indicator"
                aria-hidden="true"
                style={{
                  transform: `translateX(${activeTabIndex * 100}%)`,
                }}
              />
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    className={`tab-btn${selected ? ' is-active' : ''}`}
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => handleTabChange(tab.id)}
                  >
                    <span className="tab-icon-wrap">
                      {tab.id === 'send' && <SendIcon size={19} />}
                      {tab.id === 'listen' && <ListenIcon size={19} />}
                      {tab.id === 'inbox' && <InboxIcon size={19} />}
                      {tab.id === 'inbox' && unreadCount > 0 && (
                        <span className="tab-badge" aria-hidden="true">
                          {unreadCount > 99 ? '99+' : unreadCount}
                        </span>
                      )}
                    </span>
                    <span className="tab-label">
                      {tab.label}
                      {tab.id === 'inbox' && unreadCount > 0 && (
                        <span className="sr-only">, {unreadCount} unread</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        </div>
      </div>
    </div>
  );
}
