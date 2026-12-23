# ChirpDrop — Design Document

> **Date:** 2026-12-23  
> **Repository:** Standalone public open-source repository (`chirpdrop`, MIT License)  
> **Context:** Built for [Plus Mobile Hackathon](https://plus.devpost.com/) (deadline 2026-12-25 06:00 GMT+8) and kept as a clean, reusable portfolio utility.

---

## 1. Intent & Why

Sharing a quick link, café Wi-Fi password, contact handle, or short note with someone sitting right next to you still requires adding friends, unlocking accounts, switching platforms (AirDrop doesn't work with Android/Windows), or squinting to scan a blurry QR code.

**ChirpDrop** is a zero-account, offline-capable, mobile-first web app that transmits compact everyday information **over sound** ("acoustic AirDrop"). Press **Chirp**, your phone plays a 2–4 second musical data tone through its speaker, and any nearby phone or laptop listening in a browser decodes it into an actionable card instantly.

Because the hackathon's judging focuses on **mobile UX & cleanliness, working execution, creativity, and everyday accessibility**, the goal is a focused, tactile, zero-clutter instrument that works reliably in real air and also delights a solo judge testing on a single device.

---

## 2. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| --- | --- | --- | --- |
| **A. `ggwave` WASM Core + High-Craft Mobile Product Layer** | Use `ggerganov/ggwave` (MIT, ~8k stars, multi-tone FSK + Reed-Solomon FEC) via WebAssembly + Web Audio API; invest effort into mobile UX, structured everyday cards, accessibility, and a single-device Air Lab. | Adds a small WASM dependency and ~140-byte payload ceiling, but delivers battle-tested real-speaker/mic noise resilience and fast execution. | **Chosen** |
| **B. Zero-Dependency Custom TypeScript MFSK + Goertzel Codec** | Hand-roll pentatonic MFSK modulation, Goertzel demodulation, and error correction in pure TypeScript. | Musical customization and zero runtime deps, but real-world speaker frequency response, room reverb, and mobile AGC tuning risk consuming most of the build window. | Rejected |
| **C. `quiet.js` (libquiet WASM)** | Use legacy libquiet browser port for acoustic modulation. | Larger footprint and poorly maintained compared to `ggwave`. | Rejected |

---

## 3. Goals, Non-Goals & Anti-Goals

### Goals
- **One-handed mobile-first UX**: All primary actions reachable in the bottom thumb zone; feels native on mobile (`390×844` and similar viewports) and sits in a clean centered phone chassis on desktop.
- **Instant zero-setup usability**: Opens straight into a ready-to-use state with built-in 1-tap sample presets; no login, no backend, no permissions prompt until the user explicitly taps **Listen**.
- **Actionable structured cards**: Go beyond raw text — automatically recognize and render **Link**, **Wi-Fi**, **Contact**, and **Note** cards with 1-tap actions (Copy, Open, Read Aloud).
- **Reliable solo + dual-device demo**: Works between two real devices over air **and** includes a **Solo Air Lab** mode so a single reviewer can hear the real chirp, inject simulated room noise, and watch the real `ggwave` decoder reconstruct the card.
- **Inclusive & accessible**: 1-tap High-Contrast + Large-Text mode, ≥48px touch targets, `aria-live` announcements on receive, Web Speech `Read Aloud`, and `prefers-reduced-motion` support.

### Non-Goals
- No large file, image, or long-document transfer (strictly honest about the ~140-byte acoustic packet ceiling).
- No cloud sync, user accounts, rooms, or server relay (100% client-side, works offline after load).
- No multi-page onboarding tutorials or sprawling settings panels.

### Anti-Goals
- Must **not** feel like a generic AI-generated form or cluttered developer debug console.
- Must **not** ask for microphone access on initial page load or crash when microphone access is denied/unavailable.
- Must **not** execute or render unsafe URL schemes (`javascript:`, `data:`, `vbscript:`) received over sound.

---

## 4. Constraints

- **Hackathon rules & timeline**: Public open-source repository (MIT), live static URL (GitHub Pages / Vercel), ≤3 min public YouTube demo video, original code written during the hackathon window; target shipping comfortably ahead of 2026-12-25 00:00 GMT+8.
- **Acoustic payload ceiling**: `ggwave` supports up to ~140 UTF-8 bytes per transmission. The app must count **UTF-8 bytes** (not JS `string.length`) so CJK and emoji inputs never silently overflow, keeping a conservative UI budget (e.g., **128 bytes** max including the compact framing prefix).
- **Mobile browser audio realities**:
  - `AudioContext` must be created/resumed inside a user gesture (required by iOS Safari & Android Chrome).
  - Microphone capture must explicitly request `{ audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false } }` so browser voice DSP does not destroy FSK tones.
  - Sample rate mismatch between `AudioContext.sampleRate` (often 44.1 kHz or 48 kHz) and `ggwave` must be handled explicitly by passing `sampleRateInp` / `sampleRateOut` (or resampling cleanly) so decoding never fails on 44.1 kHz devices.
  - Near-ultrasound (~15–19 kHz) depends on speaker/mic hardware; default to **Audible Fast** and note ultrasound hardware limits honestly.

---

## 5. Product & Technical Design

### 5.1 Visual Direction *(Settled via `jl-impeccable` Design Research)*
- **"Acoustic Transit Pass" (Swiss-Japanese Wayfinding aesthetic)**:
  - **2-state theme system** *(intentional daylight-paper + deep acoustic-stage default rather than auto-inverting on OS Dark Mode, paired with an explicit 1-tap AAA high-contrast accessibility mode)*:
    1. **Default Acoustic Transit Pass Theme**:
       - **Deep Prussian-Cobalt Acoustic Stage**: `#0B2540` stage ground, `#F4F8FC` ink, `#9EC0E0` muted labels, and `#FBBF24` amber waveform.
       - **Daylight Paper Workspace**: `#F2F4F7` ground, `#FFFFFF` card surface, `#0E1B2A` primary ink, `#46586B` muted text, `#D3DCE6` dividers, and `#7C90A6` control borders.
       - **Semantic Wayfinding Accents**: Signal Vermilion transmit CTA (`#C43D0A`), Cobalt active/listen (`#0D47A1`), Emerald-Teal decoded lock (`#0B6E66`), and error red (`#B42318`).
    2. **1-Tap `Aa+` AAA High-Contrast + Large-Text Mode (1.2× scale)**: `#05080D` ground, `#101722` surface, `#FFFFFF` ink, `#D2DEEC` muted text, `#7C95B0` control border, `#FFD447` primary CTA (with `#05080D` ink), `#4AE39B` decoded state, `#FFA6A6` error text, and 1.2× enlarged typography with generous spacing.
  - **Self-Hosted Typography**: `@fontsource/atkinson-hyperlegible` (Braille Institute typeface for glare & low-vision clarity) paired with crisp tabular monospace telemetry (`48 kHz`, `38 / 128 B`, `AUDIBLE FAST`, live `dBFS` in Real Air, calibrated `SNR` in Air Lab) so the screen reads like a pocket acoustic instrument without visual clutter.
  - Respects `prefers-reduced-motion` across all canvas and UI transitions.

### 5.2 Language & Copy *(Agent Default Call — open to override)*
- **English UI** by default (for international judges and demo video), minimal and plain-spoken.
- Full **UTF-8 payload support** so users can send Chinese, Japanese, emoji, or any Unicode text seamlessly.

### 5.3 Information Architecture (Single Mobile Shell)
- **Top Bar**:
  - `ChirpDrop` wordmark + tiny status LED (Idle / Sending / Listening / Decoded).
  - Compact `Aa+` button (toggles High-Contrast + Large-Text mode).
  - Compact `Air Lab` badge/pill (opens/toggles Solo Air Lab mode).
- **Center Instrument Stage**:
  - Live **Acoustic Scope / Signal Canvas**: shows idle baseline, active transmit waveform/frequency energy bars during chirp playback, or live microphone spectrum + lock-on pulse while listening. Falls back to static subtle progress bar when `prefers-reduced-motion` is enabled.
- **Primary Mode Views** (switched via bottom thumb-zone tab bar: **Send** · **Listen** · **Inbox** with unread count):
  1. **Send**:
     - 4 segmented card-type pills: `Link` · `Wi-Fi` · `Note` · `Contact`.
     - Compact 1–2 field form per type + live UTF-8 byte counter (`42 / 128 B`).
     - Row of 1-tap **Quick Presets** (`Café Wi-Fi`, `Demo Link`, `Quick Contact`, `Secret Note`) that fill the form instantly.
     - Acoustic protocol selector pill: `Audible Fast` (default) · `Audible Normal` · `Ultrasound`.
     - Optional inline **Solo Air Lab** toggle (`Test on this device`) with a room-noise slider (`0% Quiet` → `100% Heavy Static`).
     - Large tactile primary button: **Send Chirp** (or **Chirp & Decode** in Solo Air Lab mode).
  2. **Listen**:
     - Large tactile **Start Listening / Stop** button (requests microphone only on tap).
     - Live microphone `AnalyserNode` spectrum + real-time input level (`dBFS`) and clear honest states (`Ready`, `Listening for chirps...`, `Decoded!`) — *(Agent call: use stock npm `ggwave` WASM without custom Emscripten builds or flaky speech-sensitive carrier-lock heuristics; show exact `SNR` in Air Lab where channel noise is known)*.
     - Graceful error state if mic permission is denied or unavailable, offering a 1-tap jump to **Solo Air Lab** so the app stays usable without a mic.
     - When a payload arrives: tactile visual flash, `aria-live="polite"` announcement, and the decoded **Structured Action Card** slides in immediately (also saved to Inbox).
  3. **Inbox (Session History)**:
     - Clean chronological list of received cards persisted in `localStorage` (with a 1-tap `Clear` button).
     - Each card displays its type badge, timestamp, protocol/mode tag (`Real Air` or `Air Lab · 15% noise`), content, and 1-tap actions (`Open Link`, `Copy Password`, `Copy`, `Read Aloud`).

### 5.4 Compact Wire Protocol (≤ 128 UTF-8 Bytes)
All structured payloads use a minimal ASCII prefix + tab (`\t`) delimiter so bytes aren't wasted on JSON syntax, while raw text from any external `ggwave` sender still decodes cleanly as a `Note`:

| Card Type | Wire Format | Receiver Behavior |
| --- | --- | --- |
| **Link** | `L\t<url>` | Normalizes missing `https://` on encode; receiver strictly validates `http:` / `https:` URL before enabling **Open Link**; always allows **Copy**. |
| **Wi-Fi** | `W\t<ssid>\t<password>` | Renders clean Wi-Fi credentials card with SSID, revealable/visible password, and 1-tap **Copy Password** + **Copy All**. |
| **Contact** | `C\t<name>\t<handle>` | Renders mini contact card; auto-detects if `<handle>` is an `http(s)` URL, `mailto:`/`@` email, or phone/social handle for smart action button + **Copy**. |
| **Note** | `<plain UTF-8 text>` (or `N\t<text>` if text starts with a reserved prefix) | Renders clean readable note card with 1-tap **Copy** and **Read Aloud** (Web Speech API). |

Tab characters inside user fields are sanitized to spaces on encode so delimiters never corrupt parsing.

### 5.5 Solo Air Lab (Single-Device Acoustic Verification)
To ensure a solo reviewer on one device gets a real (not faked) acoustic experience:
1. `ggwave.encode()` generates the real PCM waveform for the payload and selected protocol.
2. The waveform plays out loud through the browser's `AudioContext` so the user actually hears the chirp and sees the live oscilloscope animate.
3. Simultaneously (synchronized with playback progress), a copy of the **real PCM waveform** passes through a pure-TypeScript simulated air channel *(Agent call: calibrated to `ggwave`'s real narrowband processing gain so the slider genuinely spans clean → borderline → failure)*:
   - Mild gain attenuation (`0.65`)
   - Additive white Gaussian noise mapped non-linearly from the `0%–100%` slider to an empirically calibrated RMS noise-to-signal scale (verified in Vitest against real `ggwave` so `0%–45%` cleanly decodes, mid-high noise highlights `Audible Normal` resilience over `Audible Fast`, and `90%–100%` reliably triggers honest decode failure) + hard clipping to `[-1, 1]`
   - Deterministic seeded PRNG in Vitest tests; fresh random seed per UI attempt so retrying at borderline noise behaves realistically
   - Chunked streaming into a fresh **real `ggwave` decoder instance** (`ggwave.decode()`).
4. Once `ggwave` genuinely decodes the packet from the noisy waveform, the app transitions to the decoded card and logs it into Inbox (tagged `Air Lab · <SNR> dB`). If noise exceeds `ggwave`'s recovery threshold, the UI honestly reports decode failure and suggests lowering noise or switching to `Audible Normal`.

### 5.6 Tech Stack & Deployment *(Settled)*
- **Framework & Build**: Vite + React 19 + TypeScript (strict mode).
- **Typography**: Self-hosted `@fontsource/atkinson-hyperlegible` bundled into static assets (zero external font CDN calls, fully offline-ready) paired with tabular monospace telemetry.
- **Acoustic Engine**: Stock npm `ggwave` (MIT, WASM build) wrapped in a clean TypeScript service isolating WASM init, sample-rate configuration, encoding, streaming mic capture, and Solo Air Lab channel simulation.
- **PWA / Offline Scope**: Ship a clean Web App Manifest (`#0B2540` theme color) + geometric SVG app icon and perform zero runtime network calls once loaded (works completely offline while open), skipping Service Worker precaching to avoid GitHub Pages subpath (`base: './'`) cache-invalidation issues.
- **Testing**: Vitest (Node environment) covering:
  1. Wire codec round-trips (Link, Wi-Fi, Contact, Note, CJK/emoji UTF-8 byte limits, reserved-prefix escaping, XSS URL rejection).
  2. Simulated air channel + real `ggwave` WASM encode → calibrated noise → decode round-trip tests (verifying clean recovery at low/moderate noise and honest failure at high noise).
- **Hosting**: Static output (`dist/`) ready for GitHub Pages (`base: './'`) or Vercel.

---

## 6. Left to the Builder

- Internal `src/` directory layout, CSS file/token structure, and component boundaries.
- Exact canvas oscilloscope/spectrum rendering algorithm and spring animation timings (guided by restrained mobile motion and `prefers-reduced-motion`).
- Exact wording of micro-copy, preset values, and SVG icon paths.
- Choice between `AudioWorkletNode` with `ScriptProcessorNode` fallback for mic streaming (must work cleanly on both desktop Chrome and mobile Safari/Chrome without bundling breakages).
- Exact `README.md` and `LICENSE` (MIT) formatting for the standalone repo.
