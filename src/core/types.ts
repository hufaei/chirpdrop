export const MAX_PAYLOAD_BYTES = 128;

export type CardKind = 'link' | 'wifi' | 'note' | 'contact';

export type AcousticProtocol = 'audible-fast' | 'audible-normal' | 'ultrasound';

export type CardDraft =
  | { kind: 'link'; url: string }
  | { kind: 'wifi'; ssid: string; password: string }
  | { kind: 'note'; text: string }
  | { kind: 'contact'; name: string; handle: string };

export type DecodedCard =
  | { kind: 'link'; url: string; displayHost: string; safeHref: string | null }
  | { kind: 'wifi'; ssid: string; password: string }
  | { kind: 'note'; text: string }
  | {
      kind: 'contact';
      name: string;
      handle: string;
      actionHref: string | null;
      actionLabel: 'Open' | 'Email' | 'Call' | null;
    };

export type ReceiveSource =
  | { mode: 'real-air' }
  | { mode: 'air-lab'; noiseLevel: number; snrDb: number };

export interface InboxEntry {
  id: string;
  receivedAt: number;
  raw: string;
  card: DecodedCard;
  source: ReceiveSource;
}

export interface PresetItem {
  id: string;
  label: string;
  draft: CardDraft;
}

export type EncodePayloadResult =
  | { ok: true; wire: string; byteLength: number }
  | { ok: false; error: string; byteLength: number };

export type AirLabOutcome =
  | {
      ok: true;
      raw: string;
      snrDb: number;
      durationMs: number;
      waveform: Float32Array;
      sampleRate: number;
    }
  | {
      ok: false;
      error: string;
      snrDb: number;
      durationMs: number;
      waveform: Float32Array;
      sampleRate: number;
    };

export type SessionStatus = 'idle' | 'sending' | 'listening' | 'decoded' | 'error';

export interface TelemetryFrame {
  levelDb: number;
  bins: Uint8Array;
  progress: number;
}
