# ChirpDrop

ChirpDrop is a mobile-first, zero-account, offline-capable web application that transmits compact structured cards over sound using [`ggwave`](https://github.com/ggerganov/ggwave) WebAssembly and the Web Audio API. Press **Chirp** on one phone or laptop to play a short frequency-shift keying (FSK) tone through its speaker, and any nearby browser listening via its microphone decodes the payload directly into an actionable card with no accounts, pairing, QR codes, or server relay.

## Features

### Compact Structured Cards (128-Byte UTF-8 Budget)

Payloads use a minimal tab-delimited framing format with a strict **128-byte UTF-8** ceiling (counted in actual UTF-8 bytes so multi-byte scripts and emoji never overflow silently) and built-in 1-tap quick presets (`Café Wi-Fi`, `Demo Link`, `Quick Contact`, `Secret Note`):

| Card Type | Wire Prefix | Actions & Safety |
| --- | --- | --- |
| **Link** | `L\t<url>` | Normalizes missing `https://` on encode; receiver validates `http:` / `https:` URLs before enabling **Open** (blocking unsafe schemes such as `javascript:` or `data:`) and always offers **Copy**. |
| **Wi-Fi** | `W\t<ssid>\t<password>` | Displays SSID with a masked/revealable password, **Copy Password**, and **Copy All**. |
| **Contact** | `C\t<name>\t<handle>` | Validates `http:`/`https:` URLs, `mailto:`/email addresses, and `tel:`/phone numbers to expose safe **Open**, **Email**, or **Call** actions alongside **Copy**. |
| **Note** | Plain UTF-8 (or `N\t<text>` when escaping reserved prefixes) | Supports arbitrary UTF-8 text (including CJK and emoji) with **Copy** and browser **Read Aloud** (Web Speech API). |

Decoded cards are stored locally in the **Inbox** tab (`localStorage`, capped at 30 validated entries) with a 1-tap **Clear** action.

### Dual Acoustic Modes

- **Real Air (Device-to-Device)**: Encodes payloads with `ggwave` using **Audible Fast** (`Fast`, default), **Audible Normal** (`Normal`), or **Ultrasound** (`Ultra`). On the receiving device, microphone capture uses `AudioWorkletNode` (falling back to `ScriptProcessorNode`, with 4096-sample batching when the device sample rate differs from 48 kHz) and renders a live `AnalyserNode` spectrum scope with `dBFS` level telemetry.
- **Solo Air Lab (Single-Device Simulation)**: Lets a single user or reviewer test real end-to-end acoustic encoding and decoding without a second device. ChirpDrop plays the real `ggwave` waveform through the speaker while routing a copy through a calibrated channel model (`0.65` gain attenuation, adjustable `0%–100%` room noise mapped to additive white Gaussian noise and `[-1, 1]` clipping) into a fresh `ggwave` decoder instance, reporting exact channel SNR (`dB`) or an honest decode failure when noise exceeds recovery limits.

### Accessibility

- **Typography**: Self-hosted [Atkinson Hyperlegible](https://brailleinstitute.org/freefont) (`@fontsource/atkinson-hyperlegible`) bundled directly into static assets for glare and low-vision legibility.
- **1-Tap `Aa+` High-Contrast + Large-Text Mode**: Switches to an AAA high-contrast dark palette at `118%` root text scale (persisted in `localStorage`).
- **Assistive & Keyboard Support**: Polite `aria-live` status and decode announcements, roving arrow-key navigation on segmented card-type and protocol selectors, large touch targets, Web Speech **Read Aloud** on decoded notes, and full `prefers-reduced-motion` support (replaces the animated oscilloscope canvas with a static meter and disables UI transitions).

## Getting Started

Prerequisites: Node.js and npm.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. Microphone capture in **Listen** mode requires a secure context (`http://localhost` or `https://`).

## Scripts

Run these commands from the repository root:

```bash
npm run dev        # Start the Vite development server
npm test           # Run Vitest unit & real ggwave WASM acoustic round-trip tests
npm run typecheck  # Type-check with tsc --noEmit
npm run build      # Type-check and build static production assets into dist/
npm run preview    # Preview the production dist/ build locally
```

`vite.config.ts` configures `base: './'` so the static `dist/` output can be deployed directly to subpath hosts such as GitHub Pages or Vercel.

## Android APK (Optional Capacitor Shell)

ChirpDrop includes an optional Capacitor Android wrapper (`capacitor.config.ts` + `android/`) that packages the exact static `dist/` build into a native Android WebView shell without modifying any web application code in `src/`.

- **Secure Context & Microphone Access**: Configured with `server.androidScheme: 'https'` so the WebView serves the app from `https://localhost` (satisfying Web Audio / `getUserMedia` secure-context requirements). `android/app/src/main/AndroidManifest.xml` declares `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, and optional `android.hardware.microphone`, and Capacitor's built-in `BridgeWebChromeClient` handles runtime microphone permission prompts for trusted origins.
- **Local Sync & Build** (requires Node.js 24+, JDK 21, and Android SDK):
  ```bash
  npm run build && npx cap sync android
  cd android && ./gradlew assembleDebug
  ```
- **Automated CI Builds**: Pushing to `main` (or running the workflow manually) triggers [`.github/workflows/build-apk.yml`](./.github/workflows/build-apk.yml). When repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` are configured, CI builds a v1/v2/v3-signed release APK, validates it with `apksigner verify`, and uploads `ChirpDrop-release.apk`. On forks or repositories without signing secrets, it falls back to building and uploading `ChirpDrop-debug.apk`.

## Repository Structure

- [src/core/payload.ts](./src/core/payload.ts) — Compact wire encoder/decoder, UTF-8 byte counter, URL/email/phone sanitization, and quick presets.
- [src/core/inbox.ts](./src/core/inbox.ts) — Runtime-validated `localStorage` inbox persistence.
- [src/audio/ggwaveEngine.ts](./src/audio/ggwaveEngine.ts) — `ggwave` WASM initialization, acoustic encode/decode, and calibrated Solo Air Lab channel model.
- [src/audio/audioSession.ts](./src/audio/audioSession.ts) — Web Audio playback, `AudioWorkletNode` / `ScriptProcessorNode` microphone streaming, and telemetry sampling.
- [src/App.tsx](./src/App.tsx) & [src/components/](./src/components/) — Mobile-first shell, `AcousticScope` canvas, and structured `CardRenderer`.
- [docs/superpowers/specs/2026-12-23-chirpdrop-design.md](./docs/superpowers/specs/2026-12-23-chirpdrop-design.md) — Architecture, visual tokens, and design rationale.

## Honest Limitations

- **128-byte UTF-8 packet cap**: Acoustic data-over-sound is designed for short everyday payloads (links, Wi-Fi credentials, contact handles, brief notes), not files, images, or long documents. Multi-byte Unicode characters (such as CJK or emoji) consume 2–4 bytes each.
- **Ultrasound hardware variability**: Near-ultrasound (`~15–19 kHz`) depends heavily on phone/laptop speaker and microphone frequency response. ChirpDrop defaults to **Audible Fast** for reliable cross-device decoding, and offers **Audible Normal** for noisier environments.
- **Browser microphone DSP**: Listen mode requests raw microphone audio with `echoCancellation: false`, `autoGainControl: false`, and `noiseSuppression: false` (falling back to `{ audio: true }` if a device rejects those constraints). Some operating systems or browsers may still apply hardware-level audio processing that affects acoustic reception. Microphone permission is only requested when you tap **Start Listening**.
- **100% client-side, zero cloud relay**: ChirpDrop makes no runtime network calls once loaded and has no backend, accounts, or cloud sync. Real Air transfers require both devices to be within audible range, and Inbox history stays strictly in your local browser's `localStorage`.

## Credits & License

- **[ggwave](https://github.com/ggerganov/ggwave)** by Georgi Gerganov — tiny data-over-sound library (MIT License).
- **[Atkinson Hyperlegible](https://brailleinstitute.org/freefont)** by the Braille Institute, packaged via `@fontsource/atkinson-hyperlegible` (SIL Open Font License).
- **ChirpDrop** is licensed under the [MIT License](./LICENSE).
