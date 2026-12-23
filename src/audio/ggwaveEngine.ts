import ggwaveImport, { type GgwaveEnumValue, type GgwaveFactory, type GgwaveModule } from 'ggwave';
import type { AcousticProtocol, AirLabOutcome } from '../core/types';

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_VOLUME = 30;
const CHANNEL_ATTENUATION = 0.65;
const MAX_SNR_DB = 45;
const MAX_NOISE_SIGMA = 0.36;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

let ggwavePromise: Promise<GgwaveModule> | null = null;

export function convertTypedArray<T extends ArrayBufferView>(
  src: ArrayBufferView,
  Ctor: new (buf: ArrayBuffer) => T,
): T {
  const bytes = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Ctor(copy);
}

export function getGgwave(): Promise<GgwaveModule> {
  if (!ggwavePromise) {
    const raw = ggwaveImport as unknown as GgwaveFactory | { default: GgwaveFactory };
    const factory = typeof raw === 'function' ? raw : raw.default;
    ggwavePromise = factory({
      print: () => {},
      printErr: () => {},
    })
      .then((mod) => {
        mod.disableLog();
        return mod;
      })
      .catch((err) => {
        ggwavePromise = null;
        throw err;
      });
  }
  return ggwavePromise;
}

export function resolveProtocolId(
  ggwave: GgwaveModule,
  protocol: AcousticProtocol,
): GgwaveEnumValue {
  switch (protocol) {
    case 'audible-fast':
      return ggwave.ProtocolId.GGWAVE_PROTOCOL_AUDIBLE_FAST;
    case 'audible-normal':
      return ggwave.ProtocolId.GGWAVE_PROTOCOL_AUDIBLE_NORMAL;
    case 'ultrasound':
      return ggwave.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST;
  }
}

export async function encodeAcoustic(
  payload: string,
  protocol: AcousticProtocol,
  sampleRate = DEFAULT_SAMPLE_RATE,
  volume = DEFAULT_VOLUME,
): Promise<{ waveform: Float32Array; sampleRate: number; durationMs: number }> {
  const ggwave = await getGgwave();
  const parameters = ggwave.getDefaultParameters();
  parameters.operatingMode = ggwave.GGWAVE_OPERATING_MODE_TX;
  parameters.sampleRateOut = sampleRate;
  parameters.sampleFormatOut = ggwave.SampleFormat.GGWAVE_SAMPLE_FORMAT_F32;

  const instance = ggwave.init(parameters);
  try {
    const payloadBytes = utf8Encoder.encode(payload);
    const encodedBytes = ggwave.encode(
      instance,
      payloadBytes,
      resolveProtocolId(ggwave, protocol),
      volume,
    );
    const waveform = convertTypedArray(encodedBytes, Float32Array);
    const durationMs = Math.round((waveform.length / sampleRate) * 1000);
    return { waveform, sampleRate, durationMs };
  } finally {
    ggwave.free(instance);
  }
}

export async function decodeAcousticBuffer(
  waveform: Float32Array,
  sampleRate = DEFAULT_SAMPLE_RATE,
): Promise<string | null> {
  const ggwave = await getGgwave();
  const parameters = ggwave.getDefaultParameters();
  parameters.operatingMode = ggwave.GGWAVE_OPERATING_MODE_RX;
  parameters.sampleRateInp = sampleRate;
  parameters.sampleFormatInp = ggwave.SampleFormat.GGWAVE_SAMPLE_FORMAT_F32;

  const instance = ggwave.init(parameters);
  try {
    const chunkSize =
      sampleRate === parameters.sampleRate
        ? parameters.samplesPerFrame
        : Math.ceil((parameters.samplesPerFrame * sampleRate) / parameters.sampleRate);

    for (let offset = 0; offset < waveform.length; offset += chunkSize) {
      const slice = waveform.subarray(offset, Math.min(offset + chunkSize, waveform.length));
      const res = ggwave.decode(instance, convertTypedArray(slice, Int8Array));
      if (res && res.length > 0) {
        return utf8Decoder.decode(convertTypedArray(res, Uint8Array));
      }
    }
    return null;
  } finally {
    ggwave.free(instance);
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function noiseLevelToSigma(noiseLevel: number): number {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(noiseLevel) ? noiseLevel : 0));
  if (clamped === 0) return 0;
  const t = clamped / 100;
  return MAX_NOISE_SIGMA * t * t;
}

export function applyAirChannel(
  waveform: Float32Array,
  noiseLevel: number,
  seed?: number,
): { noisy: Float32Array; snrDb: number } {
  const sigma = noiseLevelToSigma(noiseLevel);
  const rand = seed === undefined ? Math.random : mulberry32(seed);
  const noisy = new Float32Array(waveform.length);

  let signalPower = 0;
  let noisePower = 0;

  for (let i = 0; i < waveform.length; i++) {
    const attenuated = waveform[i] * CHANNEL_ATTENUATION;
    signalPower += attenuated * attenuated;

    let sample = attenuated;
    if (sigma > 0) {
      const u1 = Math.max(1e-12, rand());
      const u2 = rand();
      const gaussian = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * sigma;
      sample = attenuated + gaussian;
    }

    const clipped = Math.max(-1, Math.min(1, sample));
    const error = clipped - attenuated;
    noisePower += error * error;
    noisy[i] = clipped;
  }

  const snrDb =
    sigma === 0 || noisePower <= 1e-12
      ? MAX_SNR_DB
      : Math.min(MAX_SNR_DB, 10 * Math.log10(Math.max(signalPower, 1e-12) / noisePower));

  return { noisy, snrDb };
}

export async function runSoloAirLab(
  payload: string,
  protocol: AcousticProtocol,
  noiseLevel: number,
  sampleRate = DEFAULT_SAMPLE_RATE,
  seed?: number,
): Promise<AirLabOutcome> {
  const { waveform, sampleRate: sr, durationMs } = await encodeAcoustic(
    payload,
    protocol,
    sampleRate,
  );
  const { noisy, snrDb } = applyAirChannel(waveform, noiseLevel, seed);
  const raw = await decodeAcousticBuffer(noisy, sr);

  if (raw !== null) {
    return {
      ok: true,
      raw,
      snrDb,
      durationMs,
      waveform,
      sampleRate: sr,
    };
  }

  return {
    ok: false,
    error: 'Chirp lost in room noise — lower noise or switch to Audible Normal.',
    snrDb,
    durationMs,
    waveform,
    sampleRate: sr,
  };
}
