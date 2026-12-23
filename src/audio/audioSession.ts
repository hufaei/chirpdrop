/// <reference types="vite/client" />

import type { GgwaveModule } from 'ggwave';
import type { TelemetryFrame } from '../core/types';
import { convertTypedArray, getGgwave } from './ggwaveEngine';
import micWorkletSource from './micWorklet.js?raw';

const FFT_SIZE = 256;
const DEDUPE_WINDOW_MS = 1500;
const RESAMPLED_BATCH_SAMPLES = 4096;
const MIN_LEVEL_DB = -96;

const utf8Decoder = new TextDecoder('utf-8');

type WebkitWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function createAudioContext(): AudioContext {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ?? (window as WebkitWindow).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not available in this browser.');
  }
  return new AudioCtx();
}

export function createUnlockedAudioContext(): AudioContext {
  const ctx = createAudioContext();
  void ctx.resume().catch(() => {});
  return ctx;
}

function readTelemetry(
  analyser: AnalyserNode,
  timeDomain: Float32Array<ArrayBuffer>,
  freqBins: Uint8Array<ArrayBuffer>,
  progress: number,
): TelemetryFrame {
  analyser.getFloatTimeDomainData(timeDomain);
  analyser.getByteFrequencyData(freqBins);

  let sumSq = 0;
  for (let i = 0; i < timeDomain.length; i++) {
    sumSq += timeDomain[i] * timeDomain[i];
  }
  const rms = Math.sqrt(sumSq / timeDomain.length);
  const levelDb = rms > 1e-6 ? Math.max(MIN_LEVEL_DB, 20 * Math.log10(rms)) : MIN_LEVEL_DB;

  return {
    levelDb,
    bins: freqBins,
    progress,
  };
}

export function playWaveform(
  waveform: Float32Array,
  sampleRate: number,
  onTelemetry?: (frame: TelemetryFrame) => void,
  existingCtx?: AudioContext,
): { done: Promise<void>; stop: () => void } {
  let stopped = false;
  let settled = false;
  let rafId: number | null = null;
  let ctx: AudioContext | null = existingCtx ?? null;
  let source: AudioBufferSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let resolveDone!: () => void;
  let rejectDone!: (err: unknown) => void;

  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const settle = (error?: unknown) => {
    if (settled) return;
    settled = true;
    if (error !== undefined) {
      rejectDone(error);
    } else {
      resolveDone();
    }
  };

  const cleanup = (error?: unknown) => {
    stopped = true;

    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped or not started
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      source = null;
    }

    if (analyser) {
      try {
        analyser.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      analyser = null;
    }

    if (ctx) {
      const toClose = ctx;
      ctx = null;
      void toClose.close().catch(() => {});
    }

    settle(error);
  };

  void (async () => {
    try {
      if (!ctx) {
        ctx = createAudioContext();
      }
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (stopped) {
        cleanup();
        return;
      }

      const buffer = ctx.createBuffer(1, waveform.length, sampleRate);
      buffer.getChannelData(0).set(waveform);

      source = ctx.createBufferSource();
      source.buffer = buffer;

      analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.72;

      source.connect(analyser);
      analyser.connect(ctx.destination);

      const durationSec = Math.max(waveform.length / sampleRate, 0.001);
      const startTime = ctx.currentTime;
      const timeDomain = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      const freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

      source.onended = () => {
        if (onTelemetry && !stopped && !document.hidden) {
          freqBins.fill(0);
          onTelemetry({
            levelDb: MIN_LEVEL_DB,
            bins: freqBins,
            progress: 1,
          });
        }
        cleanup();
      };

      const tick = () => {
        if (stopped || !ctx || !analyser) return;
        if (!document.hidden && onTelemetry) {
          const progress = Math.max(0, Math.min(1, (ctx.currentTime - startTime) / durationSec));
          onTelemetry(readTelemetry(analyser, timeDomain, freqBins, progress));
        }
        rafId = requestAnimationFrame(tick);
      };

      source.start();
      if (onTelemetry) {
        rafId = requestAnimationFrame(tick);
      }
    } catch (err) {
      if (stopped) {
        cleanup();
      } else {
        cleanup(err);
      }
    }
  })();

  return {
    done,
    stop: () => cleanup(),
  };
}

async function requestMicStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone capture is not supported in this browser.');
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: false,
      },
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'OverconstrainedError') {
      return navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw err;
  }
}

export async function startMicListener(
  callbacks: {
    onDecoded: (raw: string) => void;
    onTelemetry: (frame: TelemetryFrame) => void;
    onError: (message: string) => void;
  },
  options?: { audioContext?: AudioContext; signal?: AbortSignal },
): Promise<{ stop: () => void; sampleRate: number }> {
  const signal = options?.signal;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = options?.audioContext ?? null;
  let micSource: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let captureNode: AudioNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let scriptNode: ScriptProcessorNode | null = null;
  let muteGain: GainNode | null = null;
  let rafId: number | null = null;
  let ggwave: GgwaveModule | null = null;
  let ggwaveInstance: number | null = null;
  let stopped = false;

  const stop = () => {
    stopped = true;

    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (workletNode) {
      workletNode.port.onmessage = null;
      workletNode = null;
    }

    if (scriptNode) {
      scriptNode.onaudioprocess = null;
      scriptNode = null;
    }

    for (const node of [micSource, analyser, captureNode, muteGain]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }
    micSource = null;
    analyser = null;
    captureNode = null;
    muteGain = null;

    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }

    if (ctx) {
      const toClose = ctx;
      ctx = null;
      void toClose.close().catch(() => {});
    }

    if (ggwaveInstance !== null && ggwave) {
      const instanceToFree = ggwaveInstance;
      ggwaveInstance = null;
      ggwave.free(instanceToFree);
    }
  };

  if (signal?.aborted) {
    stop();
    return { stop, sampleRate: 48000 };
  }

  try {
    ggwave = await getGgwave();
    if (signal?.aborted) {
      stop();
      return { stop, sampleRate: 48000 };
    }

    stream = await requestMicStream();
    if (signal?.aborted) {
      stop();
      return { stop, sampleRate: 48000 };
    }

    if (!ctx) {
      ctx = createAudioContext();
    }
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (signal?.aborted) {
      stop();
      return { stop, sampleRate: 48000 };
    }

    const activeGgwave = ggwave;
    const parameters = activeGgwave.getDefaultParameters();
    parameters.operatingMode = activeGgwave.GGWAVE_OPERATING_MODE_RX;
    parameters.sampleRateInp = ctx.sampleRate;
    parameters.sampleRateOut = ctx.sampleRate;
    parameters.sampleFormatInp = activeGgwave.SampleFormat.GGWAVE_SAMPLE_FORMAT_F32;
    parameters.sampleFormatOut = activeGgwave.SampleFormat.GGWAVE_SAMPLE_FORMAT_F32;
    ggwaveInstance = activeGgwave.init(parameters);

    let lastPayload = '';
    let lastDecodedAt = 0;

    // ggwave@0.4.0 resampler drops frames on 1024-sample chunks at 44.1 kHz,
    // so batch non-48kHz worklet chunks to 4096 samples for 100% decode rate.
    const needsBatching = ctx.sampleRate !== parameters.sampleRate;
    const batchBuffer = needsBatching ? new Float32Array(RESAMPLED_BATCH_SAMPLES) : null;
    let batchOffset = 0;

    const decodeChunk = (samples: Float32Array) => {
      if (stopped || ggwaveInstance === null) return;
      const result = activeGgwave.decode(ggwaveInstance, convertTypedArray(samples, Int8Array));
      if (result && result.length > 0) {
        const text = utf8Decoder.decode(convertTypedArray(result, Uint8Array));
        const now = Date.now();
        if (text === lastPayload && now - lastDecodedAt < DEDUPE_WINDOW_MS) {
          return;
        }
        lastPayload = text;
        lastDecodedAt = now;
        callbacks.onDecoded(text);
      }
    };

    const handleWorkletSamples = (samples: Float32Array) => {
      if (!batchBuffer) {
        decodeChunk(samples);
        return;
      }

      let readIndex = 0;
      while (readIndex < samples.length) {
        const toCopy = Math.min(batchBuffer.length - batchOffset, samples.length - readIndex);
        batchBuffer.set(samples.subarray(readIndex, readIndex + toCopy), batchOffset);
        batchOffset += toCopy;
        readIndex += toCopy;

        if (batchOffset === batchBuffer.length) {
          decodeChunk(batchBuffer);
          batchOffset = 0;
        }
      }
    };

    micSource = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0.72;

    muteGain = ctx.createGain();
    muteGain.gain.value = 0;

    let workletReady = false;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      const blob = new Blob([micWorkletSource], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(blobUrl);
        if (signal?.aborted) {
          stop();
          return { stop, sampleRate: 48000 };
        }
        workletNode = new AudioWorkletNode(ctx, 'chirpdrop-mic-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            handleWorkletSamples(event.data);
          }
        };
        captureNode = workletNode;
        workletReady = true;
      } catch {
        if (signal?.aborted) {
          stop();
          return { stop, sampleRate: 48000 };
        }
        workletReady = false;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }

    if (signal?.aborted) {
      stop();
      return { stop, sampleRate: 48000 };
    }

    if (!workletReady) {
      scriptNode = ctx.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
        const input = event.inputBuffer.getChannelData(0);
        decodeChunk(input);
      };
      captureNode = scriptNode;
    }

    micSource.connect(analyser);
    micSource.connect(captureNode!);
    captureNode!.connect(muteGain);
    muteGain.connect(ctx.destination);

    const timeDomain = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    const freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    const tick = () => {
      if (stopped || !analyser) return;
      if (!document.hidden) {
        callbacks.onTelemetry(readTelemetry(analyser, timeDomain, freqBins, 0));
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return {
      stop,
      sampleRate: ctx.sampleRate,
    };
  } catch (err) {
    stop();
    if (signal?.aborted) {
      return { stop, sampleRate: 48000 };
    }
    const message =
      err instanceof Error ? err.message : 'Unable to start microphone listener.';
    callbacks.onError(message);
    throw err;
  }
}
