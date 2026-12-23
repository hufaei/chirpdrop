import { useEffect, useRef, useState, type RefObject } from 'react';
import type { AcousticProtocol, SessionStatus, TelemetryFrame } from '../core/types';

interface AcousticScopeProps {
  status: SessionStatus;
  telemetry: TelemetryFrame | null;
  telemetryRef: RefObject<TelemetryFrame | null>;
  decodeNonce: number;
  protocol: AcousticProtocol;
  sampleRate: number;
  airLabEnabled: boolean;
  noiseLevel: number;
  lastSnrDb: number | null;
  errorReason?: 'mic' | 'audio' | 'air-lab' | null;
  highContrast: boolean;
}

const PROTOCOL_LABELS: Record<AcousticProtocol, string> = {
  'audible-fast': 'FAST · 1–4 kHz',
  'audible-normal': 'NORMAL · 1–4 kHz',
  ultrasound: 'ULTRA · 15–19 kHz',
};

const HALO_DURATION_MS = 620;
const BAR_COUNT = 36;

interface ScopePalette {
  bg: string;
  wave: string;
  grid: string;
  muted: string;
  decoded: string;
  error: string;
}

function readPalette(el: HTMLElement): ScopePalette {
  const styles = getComputedStyle(el);
  return {
    bg: styles.getPropertyValue('--stage-bg').trim() || '#0B2540',
    wave: styles.getPropertyValue('--stage-wave').trim() || '#FBBF24',
    grid: styles.getPropertyValue('--stage-grid').trim() || 'rgba(158, 192, 224, 0.16)',
    muted: styles.getPropertyValue('--stage-muted').trim() || '#9EC0E0',
    decoded: styles.getPropertyValue('--stage-decoded').trim() || '#2DD4BF',
    error: styles.getPropertyValue('--stage-error').trim() || '#F87171',
  };
}

function formatSampleRate(rate: number): string {
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz.toFixed(0) : khz.toFixed(1)} kHz`;
}

export function AcousticScope({
  status,
  telemetry,
  telemetryRef,
  decodeNonce,
  protocol,
  sampleRate,
  airLabEnabled,
  noiseLevel,
  lastSnrDb,
  errorReason = null,
  highContrast,
}: AcousticScopeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedBarsRef = useRef<Float32Array>(new Float32Array(BAR_COUNT));
  const haloStartRef = useRef<number | null>(null);
  const lastNonceRef = useRef<number>(decodeNonce);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (decodeNonce !== lastNonceRef.current) {
      lastNonceRef.current = decodeNonce;
      if (!reducedMotion && decodeNonce > 0) {
        haloStartRef.current = performance.now();
      }
    }
  }, [decodeNonce, reducedMotion]);

  useEffect(() => {
    if (reducedMotion) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let palette = readPalette(canvas);
    let cssWidth = 0;
    let cssHeight = 0;
    let rafId: number | null = null;
    let disposed = false;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssWidth = Math.max(1, rect.width);
      cssHeight = Math.max(1, rect.height);
      const pixelW = Math.round(cssWidth * dpr);
      const pixelH = Math.round(cssHeight * dpr);
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      palette = readPalette(canvas);
    };

    const drawFrame = (now: number) => {
      const w = cssWidth;
      const h = cssHeight;
      if (w <= 1 || h <= 1) return;

      ctx.clearRect(0, 0, w, h);

      const midY = Math.round(h * 0.52) + 0.5;

      // Subtle precision measurement ticks (real instrument reference grid)
      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(w, midY);
      const tickCount = 6;
      for (let i = 1; i < tickCount; i++) {
        const x = Math.round((w / tickCount) * i) + 0.5;
        ctx.moveTo(x, midY - 4);
        ctx.lineTo(x, midY + 4);
      }
      ctx.stroke();

      const isActive = status === 'sending' || status === 'listening';
      const frame = telemetryRef.current;
      const smoothed = smoothedBarsRef.current;

      if (isActive) {
        const bins = frame?.bins;
        // Focus on the audible/ultrasound FSK energy band (skip lowest DC bin)
        const startBin = 2;
        const usableBins = bins ? Math.max(1, Math.min(bins.length - startBin, 96)) : BAR_COUNT;
        const barGap = 3;
        const totalGap = barGap * (BAR_COUNT - 1);
        const barW = Math.max(2, (w - 8 - totalGap) / BAR_COUNT);
        const startX = (w - (barW * BAR_COUNT + totalGap)) / 2;
        const maxHalfH = h * 0.4;

        ctx.fillStyle = palette.wave;

        // Draw symmetric FSK energy bars
        for (let i = 0; i < BAR_COUNT; i++) {
          let rawVal = 0;
          if (bins && bins.length > startBin) {
            const binStart = startBin + Math.floor((i / BAR_COUNT) * usableBins);
            const binEnd = Math.max(
              binStart + 1,
              startBin + Math.floor(((i + 1) / BAR_COUNT) * usableBins),
            );
            let peak = 0;
            for (let b = binStart; b < binEnd && b < bins.length; b++) {
              if (bins[b] > peak) peak = bins[b];
            }
            rawVal = peak / 255;
          }

          // Smooth attack/decay for readable instrument response
          const prev = smoothed[i];
          const next = rawVal > prev ? prev + (rawVal - prev) * 0.55 : prev * 0.82;
          smoothed[i] = next;

          const halfH = Math.max(1.5, next * maxHalfH);
          const x = startX + i * (barW + barGap);
          ctx.globalAlpha = 0.32 + Math.min(0.68, next * 0.9);
          ctx.fillRect(x, midY - halfH, barW, halfH * 2);
        }

        // Waveform envelope sweep line across top peaks
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = palette.wave;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < BAR_COUNT; i++) {
          const x = startX + i * (barW + barGap) + barW * 0.5;
          const y = midY - smoothed[i] * maxHalfH * 0.92;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;

        // Subtle bottom progress rule during transmit
        if (status === 'sending' && frame) {
          const progressW = Math.max(0, Math.min(1, frame.progress)) * w;
          ctx.fillStyle = palette.wave;
          ctx.globalAlpha = 0.85;
          ctx.fillRect(0, h - 2, progressW, 2);
          ctx.globalAlpha = 1;
        }
      } else {
        // Reset bar memory when idle so next transmission starts cleanly
        smoothed.fill(0);

        // Quiet precision baseline marker
        ctx.strokeStyle =
          status === 'decoded'
            ? palette.decoded
            : status === 'error'
              ? palette.error
              : palette.muted;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = status === 'idle' ? 0.55 : 0.9;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(w, midY);
        ctx.stroke();

        // Center reticule notch
        const cx = Math.round(w / 2) + 0.5;
        ctx.beginPath();
        ctx.arc(cx, midY, status === 'decoded' ? 4 : 2.5, 0, Math.PI * 2);
        ctx.fillStyle =
          status === 'decoded'
            ? palette.decoded
            : status === 'error'
              ? palette.error
              : palette.muted;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Single-shot decode lock halo
      if (haloStartRef.current !== null) {
        const elapsed = now - haloStartRef.current;
        if (elapsed >= HALO_DURATION_MS) {
          haloStartRef.current = null;
        } else {
          const t = elapsed / HALO_DURATION_MS;
          const easeOut = 1 - Math.pow(1 - t, 3);
          const cx = w / 2;
          const radius = 8 + easeOut * Math.min(w * 0.28, h * 0.9);
          ctx.save();
          ctx.strokeStyle = palette.decoded;
          ctx.lineWidth = 2.5 * (1 - t * 0.6);
          ctx.globalAlpha = (1 - t) * 0.95;
          ctx.beginPath();
          ctx.arc(cx, midY, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }
    };

    const shouldLoop = () => {
      if (disposed || document.hidden) return false;
      return (
        status === 'sending' ||
        status === 'listening' ||
        haloStartRef.current !== null
      );
    };

    const loop = (now: number) => {
      rafId = null;
      if (disposed) return;
      drawFrame(now);
      if (shouldLoop()) {
        rafId = requestAnimationFrame(loop);
      }
    };

    const scheduleOrDrawOnce = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      drawFrame(performance.now());
      if (shouldLoop()) {
        rafId = requestAnimationFrame(loop);
      }
    };

    const observer = new ResizeObserver(() => {
      resize();
      scheduleOrDrawOnce();
    });
    observer.observe(canvas);

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        scheduleOrDrawOnce();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    resize();
    scheduleOrDrawOnce();

    return () => {
      disposed = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [status, decodeNonce, highContrast, reducedMotion, telemetryRef]);

  const rightTelemetry = (() => {
    if (airLabEnabled) {
      if (lastSnrDb !== null && (status === 'decoded' || status === 'error')) {
        const sign = lastSnrDb >= 0 ? '+' : '';
        return `SNR ${sign}${lastSnrDb.toFixed(1)} dB`;
      }
      if (status === 'error') {
        return errorReason === 'audio' ? 'AUDIO ERROR' : 'DECODE FAILED';
      }
      return `AIR LAB · ${noiseLevel}% NOISE`;
    }

    if (status === 'sending' || status === 'listening') {
      const db = telemetry?.levelDb ?? -96;
      return db > -90 ? `${db.toFixed(1)} dBFS` : '— dBFS';
    }

    if (status === 'decoded') return 'LOCKED';
    if (status === 'error') {
      if (errorReason === 'audio') return 'AUDIO ERROR';
      if (errorReason === 'air-lab') return 'DECODE FAILED';
      return 'CHECK MIC';
    }
    return 'READY';
  })();

  const reducedMeterRatio = (() => {
    if (status === 'sending') {
      return Math.max(0.08, Math.min(1, telemetry?.progress ?? 0.2));
    }
    if (status === 'listening') {
      const db = telemetry?.levelDb ?? -96;
      return Math.max(0.06, Math.min(1, (db + 64) / 56));
    }
    if (status === 'decoded') return 1;
    return 0;
  })();

  return (
    <div className="scope-shell">
      <div className="scope-viewport">
        {reducedMotion ? (
          <div className="scope-reduced" aria-hidden="true">
            <div className="scope-reduced-track">
              <div
                className={`scope-reduced-fill scope-reduced-fill--${status}`}
                style={{ transform: `scaleX(${reducedMeterRatio})` }}
              />
            </div>
          </div>
        ) : (
          <canvas ref={canvasRef} className="scope-canvas" aria-hidden="true" />
        )}
        {status === 'idle' && (
          <p className="scope-idle-cue">
            Plays a short sound to share nearby · no Wi-Fi needed
          </p>
        )}
      </div>

      <div className="scope-telemetry">
        <span className="telemetry-left">
          {formatSampleRate(sampleRate)} · {PROTOCOL_LABELS[protocol]}
        </span>
        <span className="telemetry-right">{rightTelemetry}</span>
      </div>
    </div>
  );
}
