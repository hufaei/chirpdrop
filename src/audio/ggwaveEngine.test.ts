import { describe, expect, it } from 'vitest';
import {
  applyAirChannel,
  convertTypedArray,
  decodeAcousticBuffer,
  encodeAcoustic,
  getGgwave,
  noiseLevelToSigma,
  resolveProtocolId,
  runSoloAirLab,
} from './ggwaveEngine';

describe('convertTypedArray', () => {
  it('reinterprets IEEE-754 Float32 bytes via Int8Array into an isolated aligned copy', () => {
    const backing = new Float32Array([99.5, -0.5, 0.25, 1.0, -3.75]);
    const slice = backing.subarray(1, 4); // non-zero byteOffset

    const asBytes = convertTypedArray(slice, Int8Array);
    expect(asBytes.byteLength).toBe(slice.byteLength);
    expect(asBytes.byteOffset).toBe(0);

    // Mutating source must not affect copied bytes
    backing[1] = 42;

    const roundTrip = convertTypedArray(asBytes, Float32Array);
    expect(Array.from(roundTrip)).toEqual([-0.5, 0.25, 1.0]);
  });
});

describe('ggwave WASM singleton and protocol mapping', () => {
  it('caches a single ggwave module instance and maps all supported protocols', async () => {
    const [a, b] = await Promise.all([getGgwave(), getGgwave()]);
    expect(a).toBe(b);

    expect(resolveProtocolId(a, 'audible-fast')).toBe(a.ProtocolId.GGWAVE_PROTOCOL_AUDIBLE_FAST);
    expect(resolveProtocolId(a, 'audible-normal')).toBe(
      a.ProtocolId.GGWAVE_PROTOCOL_AUDIBLE_NORMAL,
    );
    expect(resolveProtocolId(a, 'ultrasound')).toBe(a.ProtocolId.GGWAVE_PROTOCOL_ULTRASOUND_FAST);
  });
});

describe('ggwave WASM acoustic round-trip', () => {
  it('round-trips an ASCII URL payload at 48 kHz', async () => {
    const payload = 'https://chirpdrop.dev/hello?v=1';
    const encoded = await encodeAcoustic(payload, 'audible-fast');

    expect(encoded.sampleRate).toBe(48000);
    expect(encoded.waveform).toBeInstanceOf(Float32Array);
    expect(encoded.waveform.length).toBeGreaterThan(0);
    expect(encoded.durationMs).toBeGreaterThan(500);

    const decoded = await decodeAcousticBuffer(encoded.waveform, encoded.sampleRate);
    expect(decoded).toBe(payload);
  });

  it('round-trips a Wi-Fi payload', async () => {
    const payload = 'WIFI:T:WPA;S:Studio_5G;P:correct-horse-battery;;';
    const encoded = await encodeAcoustic(payload, 'audible-normal');
    const decoded = await decodeAcousticBuffer(encoded.waveform, encoded.sampleRate);
    expect(decoded).toBe(payload);
  });

  it('round-trips a UTF-8 CJK and emoji payload cleanly', async () => {
    const payload = '你好世界 🎵🚀 ChirpDrop';
    const encoded = await encodeAcoustic(payload, 'audible-fast');
    const decoded = await decodeAcousticBuffer(encoded.waveform, encoded.sampleRate);
    expect(decoded).toBe(payload);
  });

  it('round-trips at 44.1 kHz sample rate', async () => {
    const payload = 'https://chirpdrop.dev/44k';
    const encoded = await encodeAcoustic(payload, 'audible-fast', 44100);
    expect(encoded.sampleRate).toBe(44100);

    const decoded = await decodeAcousticBuffer(encoded.waveform, 44100);
    expect(decoded).toBe(payload);
  });

  it('round-trips using the ultrasound protocol', async () => {
    const payload = 'c:Ada|ada@chirpdrop.dev';
    const encoded = await encodeAcoustic(payload, 'ultrasound', 48000);
    const decoded = await decodeAcousticBuffer(encoded.waveform, 48000);
    expect(decoded).toBe(payload);
  });
});

describe('Solo Air Lab calibrated virtual air channel', () => {
  it('maps noise levels monotonically and clamps out-of-range inputs', () => {
    expect(noiseLevelToSigma(-10)).toBe(0);
    expect(noiseLevelToSigma(0)).toBe(0);
    expect(noiseLevelToSigma(35)).toBeGreaterThan(0);
    expect(noiseLevelToSigma(100)).toBeGreaterThan(noiseLevelToSigma(35));
    expect(noiseLevelToSigma(150)).toBe(noiseLevelToSigma(100));
  });

  it('decodes cleanly at noiseLevel = 0 for both audible-fast and audible-normal', async () => {
    const payload = 'https://chirpdrop.dev/clean';

    const fast = await runSoloAirLab(payload, 'audible-fast', 0, 48000, 12345);
    expect(fast.ok).toBe(true);
    if (fast.ok) {
      expect(fast.raw).toBe(payload);
    }
    expect(fast.snrDb).toBe(45);
    expect(fast.waveform.length).toBeGreaterThan(0);

    const normal = await runSoloAirLab(payload, 'audible-normal', 0, 48000, 12345);
    expect(normal.ok).toBe(true);
    if (normal.ok) {
      expect(normal.raw).toBe(payload);
    }
    expect(normal.snrDb).toBe(45);
  });

  it('decodes cleanly at noiseLevel = 35 for both audible-fast and audible-normal', async () => {
    const payload = 'https://chirpdrop.dev/moderate-noise';

    const fast = await runSoloAirLab(payload, 'audible-fast', 35, 48000, 2025);
    expect(fast.ok).toBe(true);
    if (fast.ok) {
      expect(fast.raw).toBe(payload);
    }
    expect(fast.snrDb).toBeLessThan(20);
    expect(fast.snrDb).toBeGreaterThan(-10);

    const normal = await runSoloAirLab(payload, 'audible-normal', 35, 48000, 2025);
    expect(normal.ok).toBe(true);
    if (normal.ok) {
      expect(normal.raw).toBe(payload);
    }
  });

  it('fails decode honestly at noiseLevel = 100 for audible-fast', async () => {
    const payload = 'https://chirpdrop.dev/too-noisy';
    const outcome = await runSoloAirLab(payload, 'audible-fast', 100, 48000, 999);

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.length).toBeGreaterThan(0);
    }
    expect(outcome.snrDb).toBeLessThan(-10);
    expect(outcome.waveform.length).toBeGreaterThan(0);
  });

  it('produces identical SNR, noisy samples, and outcome for a deterministic seed', async () => {
    const payload = 'n:Deterministic air channel check';
    const encoded = await encodeAcoustic(payload, 'audible-fast');

    const chA = applyAirChannel(encoded.waveform, 35, 4242);
    const chB = applyAirChannel(encoded.waveform, 35, 4242);
    expect(chA.snrDb).toBe(chB.snrDb);
    expect(Array.from(chA.noisy.subarray(0, 64))).toEqual(Array.from(chB.noisy.subarray(0, 64)));

    const labA = await runSoloAirLab(payload, 'audible-fast', 35, 48000, 4242);
    const labB = await runSoloAirLab(payload, 'audible-fast', 35, 48000, 4242);
    expect(labA.ok).toBe(labB.ok);
    expect(labA.snrDb).toBe(labB.snrDb);
    expect(labA.durationMs).toBe(labB.durationMs);
  });

  it('exhibits calibrated borderline behavior at mid-high noise with audible-normal >= audible-fast', async () => {
    const payload = 'L\thttps://chirpdrop.app/hello';
    const seeds = [101, 202, 303, 404, 505, 606, 707, 808];
    const noiseLevel = 65;

    let fastPasses = 0;
    let normalPasses = 0;

    for (const seed of seeds) {
      const fast = await runSoloAirLab(payload, 'audible-fast', noiseLevel, 48000, seed);
      if (fast.ok) {
        expect(fast.raw).toBe(payload);
        fastPasses += 1;
      }

      const normal = await runSoloAirLab(payload, 'audible-normal', noiseLevel, 48000, seed);
      if (normal.ok) {
        expect(normal.raw).toBe(payload);
        normalPasses += 1;
      }
    }

    expect(normalPasses).toBeGreaterThanOrEqual(fastPasses);
    const hasBorderlineProtocol =
      (fastPasses > 0 && fastPasses < seeds.length) ||
      (normalPasses > 0 && normalPasses < seeds.length);
    expect(hasBorderlineProtocol).toBe(true);
  });
});
