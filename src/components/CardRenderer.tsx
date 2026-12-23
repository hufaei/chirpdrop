import { useEffect, useRef, useState } from 'react';
import type { DecodedCard, ReceiveSource } from '../core/types';
import {
  AlertIcon,
  CheckIcon,
  ContactIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  MailIcon,
  NoteIcon,
  PhoneIcon,
  StopIcon,
  VolumeIcon,
  WifiIcon,
} from './Icons';

interface CardRendererProps {
  card: DecodedCard;
  receivedAt?: number;
  source?: ReceiveSource;
  animateEnter?: boolean;
  onAnnounce?: (message: string) => void;
}

const KIND_META = {
  link: { label: 'Link', Icon: LinkIcon },
  wifi: { label: 'Wi-Fi', Icon: WifiIcon },
  contact: { label: 'Contact', Icon: ContactIcon },
  note: { label: 'Note', Icon: NoteIcon },
} as const;

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function formatTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatSource(source: ReceiveSource): string {
  if (source.mode === 'real-air') return 'Real Air';
  const sign = source.snrDb >= 0 ? '+' : '';
  return `Air Lab · ${sign}${source.snrDb.toFixed(1)} dB`;
}

export function CardRenderer({
  card,
  receivedAt,
  source,
  animateEnter = false,
  onAnnounce,
}: CardRendererProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const speechSupported =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (speakingRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyText(value);
    if (!ok) {
      onAnnounce?.('Could not copy automatically');
      return;
    }
    setCopiedKey(key);
    onAnnounce?.('Copied to clipboard');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 1800);
  };

  const handleToggleSpeech = (text: string) => {
    if (!speechSupported) return;
    if (speaking) {
      window.speechSynthesis.cancel();
      speakingRef.current = false;
      setSpeaking(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onend = () => {
      speakingRef.current = false;
      setSpeaking(false);
    };
    utterance.onerror = () => {
      speakingRef.current = false;
      setSpeaking(false);
    };
    speakingRef.current = true;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  };

  const { label: kindLabel, Icon: KindIcon } = KIND_META[card.kind];

  return (
    <article className={`ticket-card${animateEnter ? ' ticket-card--enter' : ''}`}>
      <header className="ticket-card-head">
        <span className="ticket-kind-pill">
          <KindIcon size={14} />
          <span>{kindLabel}</span>
        </span>

        <div className="ticket-meta-right">
          {source && <span className="ticket-source-pill">{formatSource(source)}</span>}
          {receivedAt !== undefined && (
            <time
              className="ticket-time"
              dateTime={new Date(receivedAt).toISOString()}
            >
              {formatTime(receivedAt)}
            </time>
          )}
        </div>
      </header>

      <div className="ticket-card-body">
        {card.kind === 'link' && (
          <>
            <p className="ticket-primary">{card.displayHost || 'Shared URL'}</p>
            <p className="ticket-secondary ticket-break">{card.url}</p>
            {card.safeHref === null && (
              <span className="ticket-warning-pill">
                <AlertIcon size={14} />
                <span>Blocked unsafe URL</span>
              </span>
            )}
          </>
        )}

        {card.kind === 'wifi' && (
          <>
            <p className="ticket-primary">{card.ssid}</p>
            {card.password ? (
              <div className="ticket-secret-row">
                <span className="ticket-secret-value">
                  {showPassword ? card.password : '••••••••••••'}
                </span>
                <button
                  type="button"
                  className="ticket-inline-btn"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide Wi-Fi password' : 'Show Wi-Fi password'}
                >
                  {showPassword ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
                  <span>{showPassword ? 'Hide' : 'Show'}</span>
                </button>
              </div>
            ) : (
              <p className="ticket-secondary">Open network (no password)</p>
            )}
          </>
        )}

        {card.kind === 'contact' && (
          <>
            <p className="ticket-primary">{card.name}</p>
            <p className="ticket-secondary ticket-break">{card.handle}</p>
          </>
        )}

        {card.kind === 'note' && <p className="ticket-note-text">{card.text}</p>}
      </div>

      <footer className="ticket-card-actions">
        {card.kind === 'link' && (
          <>
            {card.safeHref !== null && (
              <a
                href={card.safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="ticket-action-btn ticket-action-btn--primary"
              >
                <ExternalLinkIcon size={15} />
                <span>Open</span>
              </a>
            )}
            <button
              type="button"
              className="ticket-action-btn"
              onClick={() => void handleCopy('link', card.url)}
            >
              {copiedKey === 'link' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              <span>{copiedKey === 'link' ? 'Copied' : 'Copy'}</span>
            </button>
          </>
        )}

        {card.kind === 'wifi' && (
          <>
            {card.password && (
              <button
                type="button"
                className="ticket-action-btn ticket-action-btn--primary"
                onClick={() => void handleCopy('wifi-pass', card.password)}
              >
                {copiedKey === 'wifi-pass' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
                <span>{copiedKey === 'wifi-pass' ? 'Copied' : 'Copy Password'}</span>
              </button>
            )}
            <button
              type="button"
              className="ticket-action-btn"
              onClick={() =>
                void handleCopy(
                  'wifi-all',
                  card.password ? `SSID: ${card.ssid}\nPassword: ${card.password}` : `SSID: ${card.ssid}`,
                )
              }
            >
              {copiedKey === 'wifi-all' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              <span>{copiedKey === 'wifi-all' ? 'Copied' : 'Copy All'}</span>
            </button>
          </>
        )}

        {card.kind === 'contact' && (
          <>
            {card.actionHref !== null && card.actionLabel !== null && (
              <a
                href={card.actionHref}
                {...(/^https?:\/\//i.test(card.actionHref)
                  ? { target: '_blank', rel: 'noopener noreferrer' }
                  : {})}
                className="ticket-action-btn ticket-action-btn--primary"
              >
                {card.actionLabel === 'Open' && <ExternalLinkIcon size={15} />}
                {card.actionLabel === 'Email' && <MailIcon size={15} />}
                {card.actionLabel === 'Call' && <PhoneIcon size={15} />}
                <span>{card.actionLabel}</span>
              </a>
            )}
            <button
              type="button"
              className="ticket-action-btn"
              onClick={() => void handleCopy('contact', `${card.name} — ${card.handle}`)}
            >
              {copiedKey === 'contact' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              <span>{copiedKey === 'contact' ? 'Copied' : 'Copy'}</span>
            </button>
          </>
        )}

        {card.kind === 'note' && (
          <>
            <button
              type="button"
              className="ticket-action-btn ticket-action-btn--primary"
              onClick={() => void handleCopy('note', card.text)}
            >
              {copiedKey === 'note' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              <span>{copiedKey === 'note' ? 'Copied' : 'Copy'}</span>
            </button>
            {speechSupported && (
              <button
                type="button"
                className="ticket-action-btn"
                onClick={() => handleToggleSpeech(card.text)}
                aria-pressed={speaking}
              >
                {speaking ? <StopIcon size={15} /> : <VolumeIcon size={15} />}
                <span>{speaking ? 'Stop' : 'Read Aloud'}</span>
              </button>
            )}
          </>
        )}
      </footer>
    </article>
  );
}
