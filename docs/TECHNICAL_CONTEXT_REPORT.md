# FrameVault — Technical Context Report & Audit

> **Audit Mode:** Read-only evidence-based technical context report. Zero application source files, configurations, tests, or assets were modified during this audit or export.  
> **Report Date:** 2026-12-30  
> **Workspace Path:** Repository root (not initialized as a `.git` repository)

| Snapshot Field | Verified Value |
| --- | --- |
| **Application** | FrameVault (`metadata.json:2`) — *"Modular video reverse-engineering studio, template vault, and mood-paired bundle engine."* |
| **Runtime** | Node `v22.24.0`, npm `10.9.9` |
| **Codebase Size** | `34,863` lines across `server.ts`, `server/*.ts`, `server/routes/*.ts`, `src/*.tsx`, `src/audio/*.ts`, `src/core/*.ts`, `src/schemas/*.ts`, `src/services/*.ts`, and `src/components/*/*.tsx` |
| **Test Baseline** | `npx --yes tsx --test src/core/*.test.ts` → **64/64 pass** (`1675.999983 ms`, reported from latest baseline run) |
| **Build / Type Check** | `compile_applet` (`vite build`) clean; `lint_applet` (`tsc --noEmit`) clean (0 errors) |
| **Locked Module** | `src/core/videoExporter.ts` (`3,483` lines, `121,039` bytes, timestamp `Dec 30 07:25`) — zero references to `safeZones`, `voiceHumanizer`, `timelineQc`, `transcriptEdl`, or `retentionCsv` |

## Table of Contents

1. [Executive Context Snapshot](#1-executive-context-snapshot)
2. [Inventory ("What Is There")](#2-inventory-what-is-there)
3. [Purpose & Intent](#3-purpose--intent)
4. [What Works & How It Works](#4-what-works--how-it-works)
5. [What Is Not Working & Technical Debt](#5-what-is-not-working--technical-debt)
6. [Upgrade Recommendations](#6-upgrade-recommendations)
7. [Replacement Alternatives & Trade-Offs](#7-replacement-alternatives--trade-offs)
8. [Missing Context & Next Questions](#8-missing-context--next-questions)

---

## 1. Executive Context Snapshot

### One-Paragraph Summary

FrameVault is a single-user, browser-first short-form video reverse-engineering studio, template vault, lyric/song director, and multi-track 9:16 timeline editor backed by a lightweight Express server proxy. It serves solo creators and editors who extract structural editing templates from reference videos, generate mood-matched reels and upload kits with Gemini, search royalty-free stock media and synced lyrics, audit captions/safe zones/pacing/dead-air cuts purely in TypeScript, and export rendered MP4 videos directly in the browser. Architecturally, the project is functional and well-segmented on the client side (`src/core/*` carries 64 passing unit tests), with recent additive Phases A–D completed cleanly without touching the locked video exporter—though several backend hardening, asset-hygiene, error-boundary, and cross-layer coupling debts remain open.

### Primary Tech Stack & Models

| Layer | Detected Stack & Versions | Evidence |
| --- | --- | --- |
| **Frontend Framework** | React `^19.0.1`, React DOM `^19.0.1`, Vite `^8.3.0`, `@vitejs/plugin-react` `^6.1.1` | `package.json:18-22` |
| **Styling & Icons** | Tailwind CSS `^4.3.3` via `@tailwindcss/vite` `^4.3.3`, `autoprefixer` `^10.4.21`, `lucide-react` `^0.546.0` | `package.json:17,19,30,32` |
| **Fonts** | 11 Google Fonts families (`Barlow Condensed`, `Cinzel`, `IBM Plex Mono`, `Instrument Serif`, `Inter`, `Montserrat`, `Permanent Marker`, `Playfair Display`, `Plus Jakarta Sans`, `Rubik`, `Silkscreen`) | `index.html:14-17` |
| **Language / Tooling** | TypeScript `^7.0.2`, `tsx` `^4.21.0`, `esbuild` `^0.25.0`, ESM (`"type": "module"`) | `package.json:5,31,33-34` |
| **Backend Server** | Express `^4.21.2`, `dotenv` `^17.2.3`, Vite middleware in dev, static `dist/` in prod | `package.json:23-24`, `server.ts:1-97` |
| **AI SDK & Models** | `@google/genai` `^2.4.0` via `ai.interactions.create` (`store: false`, `maxRetries: 0`); `DEFAULT_GEMINI_MODEL = "gemini-helium"`, `FAST_GEMINI_MODEL = "gemini-3.5-flash-lite"` | `package.json:16`, `server/gemini.ts:1-6`, `server/routes/analyze.ts:192-206`, `server/routes/director.ts:305-319`, `server/routes/editorChat.ts:167-181`, `server/routes/growth.ts:141-155,280-294` |
| **External APIs** | Pexels, Pixabay, Unsplash (`UNSPLASH_HOURLY_CAP = 45`, `UNSPLASH_MIN_REMAINING_BUFFER = 5`), keyless Openverse, keyless LRCLIB (`https://lrclib.net/api`) | `server/routes/media.ts:21-22,488`, `server/routes/lyrics.ts:3` |
| **Persistence** | Client `localStorage` only (6 keys) + manual JSON export/import (`schemaVersion: "2.0.0"`). **No database, no auth.** | `src/services/storage.ts:11-16`, `src/core/vaultIO.ts` |
| **Scripts** | `dev: "tsx server.ts"`, `build: "vite build"`, `start: "node server.ts"`, `preview: "vite preview"`, `clean: "rm -rf dist server.js"`, `lint: "tsc --noEmit"`, `test: "tsx --test src/core/*.test.ts"` | `package.json:6-14` |
| **Capabilities** | `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`, `requestFramePermissions: []` | `metadata.json:4-5` |

---

## 2. Inventory ("What Is There")

### Key Modules & Components

| Component / File / Module | Type | Core Responsibility | Status |
| --- | --- | --- | --- |
| `package.json` | Config | Scripts, ESM mode, runtime/dev dependency manifests | Active |
| `metadata.json` | Config | App name (`FrameVault`), description, server-side Gemini capability flag | Active |
| `index.html` | UI Entry | HTML shell, SEO/OG meta tags, 11 Google Fonts, mounts `/src/main.tsx` | Active |
| `src/main.tsx` | UI Entry | Mounts `<App />` via `createRoot` with no `ErrorBoundary` wrapper | Active |
| `server.ts` (`98` L) | Backend | Express entrypoint, `25mb` JSON parser, mounts 10 API endpoints, Vite dev middleware / prod SPA fallback | Active |
| `server/gemini.ts` (`34` L) | Backend | Gemini client singleton, model constants (`gemini-helium`, `gemini-3.5-flash-lite`), `isGeminiConfigured()` | Active |
| `server/routes/analyze.ts` | Backend Route | `POST /api/analyze` — video frame sampling (`sampleEvenly`) + Gemini structured analysis with 429 fallback to `FAST_GEMINI_MODEL` | Active |
| `server/routes/director.ts` (`411` L) | Backend Route | `POST /api/director/plan` — beat marker sampling (`sampleEvenly`) + Gemini director blueprint with fallback to `FAST_GEMINI_MODEL` | Active |
| `server/routes/editorChat.ts` | Backend Route | `POST /api/editor/patch` — natural-language timeline patch ops from `DEFAULT_GEMINI_MODEL` (no fallback) | Active |
| `server/routes/growth.ts` | Backend Route | `POST /api/growth/reel-pack` and `POST /api/growth/yt-to-skill` via `DEFAULT_GEMINI_MODEL` (no fallback) | Active |
| `server/routes/lyrics.ts` (`305` L) | Backend Route | `GET /api/lyrics/search` — keyless LRCLIB proxy with normalized matches & 50-entry / 15-min FIFO cache | Active |
| `server/routes/media.ts` (`967` L) | Backend Route | `GET /api/media/status`, `/search`, `/proxy`, `POST /api/media/unsplash/download` — stock media aggregator, Unsplash rolling cap (45/hr), 100-entry / 10-min FIFO cache | Active |
| `src/App.tsx` (`1,180` L) | UI Shell | Top-level state orchestration, persistence effects (`voiceProfile` + vault/timeline), Vault export/import pass-through | Active |
| `src/components/director/SongDirectorView.tsx` (`1,987` L) | UI View | Song/lyric planning view, LRCLIB search/apply (`framevault.plans.v1`), blueprint builder | Active |
| `src/components/timeline/TimelineEditorView.tsx` (`1,231` L) | UI View | Multi-track timeline editor, right-sidebar tabs including `QC / EDL`, clickable retention drop-off dots on ruler, `onJumpToClip` handler | Active |
| `src/components/timeline/TimelinePreview.tsx` (`1,558` L) | UI Component | Live preview canvas + isolated canvas-locked `ResizeObserver` 9:16 safe-zone overlay (`Off`/`Reels`/`TikTok`/`Shorts`) | Active |
| `src/components/timeline/TimelineToolsPanel.tsx` (`546` L) | UI Component | Phase C/D `QC \| EDL \| CSV` panel with SVG easing curves, clickable QC jump-to-clip, SRT/VTT loader & ripple control, retention sparkline | Active |
| `src/components/timeline/ExportVideoDrawer.tsx` (`547` L) | UI Component | MP4 export drawer UI wrapping `videoExporter.ts` | Active |
| `src/components/timeline/ClipInspector.tsx` (`546` L) | UI Component | Selected-clip property inspector | Active |
| `src/components/timeline/MediaSearchDrawer.tsx` (`515` L) | UI Component | Stock media search drawer | Active |
| `src/components/analyzer/VideoAnalyzerView.tsx` (`729` L) | UI View | Reference video upload, adaptive frame extraction, Gemini reverse-engineering flow | Active |
| `src/components/vault/TemplateVaultView.tsx` (`459` L) | UI View | Template & mood-paired bundle library browser | Active |
| `src/components/uploadDesk/CaptionLinterPanel.tsx` (`371` L) | UI Component | Collapsed-by-default Voice Profile editor, dual 65/125-char Instagram fold previews, Humanizer report, advisory Hook Checklist | Active |
| `src/components/uploadDesk/ReelPackPanel.tsx` (`409` L) | UI Component | Upload Desk reel-pack generation UI | Active |
| `src/core/videoExporter.ts` (`3,483` L) | Core Engine | Locked browser MP4 exporter & shared procedural editorial backdrop renderer | Active (Locked) |
| `src/core/kineticEngine.ts` (`1,107` L) | Core Engine | Kinetic typography layout and motion engine | Active |
| `src/core/patchEngine.ts` (`762` L) | Core Engine | Timeline patch application and undo/redo snapshot engine | Active |
| `src/core/directorTools.ts` (`758` L) | Core Engine | Song/timeline blueprint generation helpers | Active |
| `src/core/templateExtractor.ts` (`698` L) | Core Engine | Converts `VideoAnalysis` records into reusable `TemplateItem` / bundle structures | Active |
| `src/core/audioAnalyzer.ts` (`671` L) | Core Engine | Client-side beat/energy audio analysis | Active |
| `src/audio/sfxEngine.ts` (`656` L) | Audio Engine | Procedural Web Audio SFX synthesis and cue playback | Active |
| `src/core/builtinBundles.ts` (`581` L) | Core Data | Built-in mood-paired aesthetic bundles | Active |
| `src/core/rawAutoEdit.ts` (`545` L) | Core Engine | Automated raw footage edit assembly | Active |
| `src/core/voiceHumanizer.ts` (`452` L) | Core Engine (Phase B) | `VoiceProfile`, dual IG folds (`65`/`125` chars), AI-slop lexicon Humanizer audit, advisory 0–100 Hook Checklist | Active |
| `src/core/timelineQc.ts` (`390` L) | Core Engine (Phase C) | Media-aware anti-static QC (`4.5s` image/text vs `9.0s` video), visual gap & repeat detection, `MOTION_EASING_PRESETS` | Active |
| `src/core/clientVideoExtractor.ts` (`386` L) | Core Engine | Browser video sampling and local stats extractor | Active |
| `src/core/transcriptEdl.ts` (`377` L) | Core Engine (Phase D) | `parseSrtOrVtt`, auto-caption-aware `detectEdlCuts`, locked-track-safe `buildSimultaneousRipplePatch` | Active |
| `src/core/safeZones.ts` (`354` L) | Core Engine (Phase A) | Platform insets (`reels`, `tiktok`, `shorts`), `measureCanvasOverlayRect`, `estimateTextClipBounds`, `auditTimelineSafeZones` | Active |
| `src/core/retentionCsv.ts` (`291` L) | Core Engine (Phase D) | RFC-4180 CSV parser, localized YouTube Studio header aliases, timeline duration mapping, `>= 6%` drop-off detection | Active |
| `src/core/vaultIO.ts` (`230` L) | Core Engine | Vault JSON export/import serialization (`schemaVersion: "2.0.0"`) with optional `voiceProfile` pass-through | Active |
| `src/core/core.test.ts` (`2,454` L) | Test Suite | Core unit tests (part of 64/64 passing suite alongside Phase A–D test files) | Active |
| `src/services/apiClient.ts` (`465` L) | Service | Typed browser HTTP client for all `/api/*` backend routes | Active |
| `src/services/storage.ts` (`289` L) | Service | `localStorage` persistence wrapper for all 6 `framevault.*` keys returning `StorageWriteResult` | Active |
| `src/schemas/videoAnalysis.ts` (`528` L) | Schema | Types for video analysis and local video stats | Active |
| `src/schemas/validators.ts` (`240` L) | Schema | Runtime payload validators for Vault JSON export/import and timeline sanitization | Active |
| `src/schemas/storyboard.ts` (`52` L) | Schema | Legacy/unused storyboard schema — **0 imports anywhere in `src/`, `server/`, or `server.ts`** | **Unused (Orphan)** |
| `public/assets/aistudio/*.mp4` (8 files, `37 MB`) | Static Media | `WhatsApp_Video_2026-12-28_*.mp4` (`19M`, `4.4M`, `3.4M`, `3.2M`, `2.4M`, `1.9M`, `1.8M`, `777K`) — 0 references anywhere | **Unused (Orphan)** |

### Largest Files by Line Count (Top 20)

| Lines | File |
| ---: | --- |
| 3,483 | `src/core/videoExporter.ts` |
| 2,454 | `src/core/core.test.ts` |
| 1,987 | `src/components/director/SongDirectorView.tsx` |
| 1,558 | `src/components/timeline/TimelinePreview.tsx` |
| 1,231 | `src/components/timeline/TimelineEditorView.tsx` |
| 1,180 | `src/App.tsx` |
| 1,107 | `src/core/kineticEngine.ts` |
| 967 | `server/routes/media.ts` |
| 762 | `src/core/patchEngine.ts` |
| 758 | `src/core/directorTools.ts` |
| 729 | `src/components/analyzer/VideoAnalyzerView.tsx` |
| 698 | `src/core/templateExtractor.ts` |
| 671 | `src/core/audioAnalyzer.ts` |
| 656 | `src/audio/sfxEngine.ts` |
| 581 | `src/core/builtinBundles.ts` |
| 547 | `src/components/timeline/ExportVideoDrawer.tsx` |
| 546 | `src/components/timeline/ClipInspector.tsx` |
| 546 | `src/components/timeline/TimelineToolsPanel.tsx` |
| 545 | `src/core/rawAutoEdit.ts` |
| 528 | `src/schemas/videoAnalysis.ts` |

### Detected Orphaned Assets & Duplicated Logic

- **Orphaned Schema**: `src/schemas/storyboard.ts` (`52` lines) — verified 0 references across `src/`, `server/`, and `server.ts`.
- **Orphaned Media (`37 MB`)**: 8 `.mp4` files under `public/assets/aistudio/`:
  - `WhatsApp_Video_2026-12-28_at_11.57.59_AM_e9b51f36.mp4` (`19M`)
  - `WhatsApp_Video_2026-12-28_at_11.58.06_AM_a38d85b6.mp4` (`4.4M`)
  - `WhatsApp_Video_2026-12-28_at_11.58.05_AM__1__3d9b4fb8.mp4` (`3.4M`)
  - `WhatsApp_Video_2026-12-28_at_11.58.05_AM__2__30cd2cd3.mp4` (`3.2M`)
  - `WhatsApp_Video_2026-12-28_at_11.57.59_AM__1__45e4f9f5.mp4` (`2.4M`)
  - `WhatsApp_Video_2026-12-28_at_11.58.05_AM_e7fc1a0e.mp4` (`1.9M`)
  - `WhatsApp_Video_2026-12-28_at_11.58.06_AM__1__3907eb78.mp4` (`1.8M`)
  - `WhatsApp_Video_2026-12-28_at_11.57.59_AM__2__531f3a99.mp4` (`777K`)
- **Duplicated Helpers & Types**:
  - `sampleEvenly<T>(items: T[], cap: number): T[]` duplicated in `server/routes/analyze.ts:42` and `server/routes/director.ts:107`.
  - `LyricsSearchMatch` and `LyricsSearchResponse` duplicated in `server/routes/lyrics.ts:9-25` and `src/services/apiClient.ts:416-432`.
  - Repeated error classification and `res.on("close")` `AbortController` boilerplate across `analyze.ts`, `director.ts`, `editorChat.ts`, and `growth.ts` `[UNVERIFIED: exact line-by-line duplication count inside editorChat.ts/growth.ts not diffed in this export pass]`.

---

## 3. Purpose & Intent

### Core Problem Solved

FrameVault compresses short-form video creation into a single local studio: creators can reverse-engineer pacing/mood/layout patterns from reference videos, turn songs and lyrics into structured visual timelines, apply mood-paired aesthetic bundles, inspect 9:16 platform safe zones and retention/caption quality without spending extra API tokens, and export vertical MP4s directly inside the browser.

### Inputs, Processing, and Outputs

- **Inputs**:
  - Reference videos (local browser files sampled into frames & pacing stats)
  - Audio tracks, `.srt`/`.vtt` transcripts, and YouTube Studio retention `.csv` files
  - Natural-language timeline editing prompts, hook/caption copy, and user `VoiceProfile` rules
  - Stock media and synced lyrics search queries
- **Processing**:
  - **100% client-side TypeScript**: frame sampling, audio beat analysis, kinetic layout math, safe-zone margin audits, Humanizer & Hook Checklist scoring, media-aware QC, auto-caption-aware EDL dead-air cutting, simultaneous multi-track ripple patching, RFC-4180 retention CSV parsing, Web Audio SFX synthesis, and browser MP4 export.
  - **Express proxy routes (`/api/*`)**: server-side Gemini `ai.interactions.create` calls for video analysis, director plans, timeline patch ops, reel packs, and YouTube-to-skill extraction; proxied stock media search/streaming (Pexels, Pixabay, Unsplash, Openverse); LRCLIB lyrics lookup.
- **Outputs**:
  - Structured `TemplateItem` and mood-paired bundles persisted locally
  - Multi-track timelines with undo/redo snapshots and visual QC/EDL/retention diagnostics
  - Copy-ready captions, Reel Packs, and skill cards
  - Exportable JSON vault backups (`schemaVersion: "2.0.0"`) and rendered MP4 video files

### Key Assumptions & Constraints

- **Single-user local persistence**: All durable state lives in browser `localStorage` across 6 keys (`framevault.vault.v2`, `framevault.timeline.v2`, `framevault.skills.v1`, `framevault.swipe.v1`, `framevault.plans.v1`, `framevault.voice.v1` at `src/services/storage.ts:11-16`). No multi-user accounts, cloud sync, or server database exist.
- **Zero-API-cost QC & Editing Utilities (Phases A–D)**: Safe zones (`safeZones.ts`), Voice/Humanizer/Hooks (`voiceHumanizer.ts`), Timeline QC (`timelineQc.ts`), Transcript EDL (`transcriptEdl.ts`), and Retention CSV (`retentionCsv.ts`) execute 100% in browser TypeScript with zero LLM calls.
- **Locked Exporter Invariant**: `src/core/videoExporter.ts` must remain isolated from Phases A–D and untouched during additive feature work.
- **Provider Limits & Stateless AI**: Gemini calls enforce `store: false` and `maxRetries: 0`. Unsplash requests are guarded by an in-memory rolling cap of `45/hr` with a buffer of `5` (`server/routes/media.ts:21-22`).
- **Canvas Aspect Ratio**: Safe-zone overlays and margin audits deliberately suppress warnings on non-9:16 timelines.

---

## 4. What Works & How It Works

### Verified Working Flows

1. **Startup & Readiness**:
   - `server.ts` loads `.env` via `dotenv/config` (`server.ts:1`), configures `express.json({ limit: "25mb" })` (`server.ts:25`), exposes `GET /api/health` returning `{ ok: true, geminiConfigured }` (`server.ts:28-33`), registers 9 feature routes (`server.ts:35-73`), and attaches Vite middleware in dev (`server.ts:84-90`) or serves `dist/` in prod (`server.ts:75-82`).
   - Browser mounts `<App />` via `src/main.tsx:5` and hydrates persisted records from the 6 `framevault.*` `localStorage` keys (`src/services/storage.ts:11-16`).
2. **Phase A — 9:16 Safe-Zone Guide & Margin Audit**:
   - `TimelinePreview.tsx` attaches a `ResizeObserver` + `window.resize` listener to lock a `pointer-events-none` DOM overlay directly onto the rendered `<canvas>` bounds (`measureCanvasOverlayRect`), keeping safe-zone state strictly isolated from canvas drawing and `videoExporter.ts` (`src/components/timeline/TimelinePreview.tsx:156`).
   - `auditTimelineSafeZones` computes multi-line scaled text clip bounds and reports overflow chips; clicking a chip calls `onJumpToClip` in `TimelineEditorView.tsx`, seeking the playhead and opening the Inspector.
3. **Phase B — Voice Profile, Humanizer, Dual IG Folds, Advisory Hook Checklist**:
   - `src/core/voiceHumanizer.ts` evaluates captions against `INSTAGRAM_REELS_FOLD_CHARS = 65` and `INSTAGRAM_FEED_FOLD_CHARS = 125`, checks AI-slop lexicon / hedge openers / em-dash clusters / banned words / signature phrases, and scores hooks via an advisory 0–100 checklist with negative penalties for vague pronoun openers.
   - `CaptionLinterPanel.tsx` exposes these alongside a collapsed-by-default Voice Profile editor; `src/App.tsx:381` persists changes to `framevault.voice.v1`, and `src/core/vaultIO.ts` passes optional `voiceProfile` through Vault JSON export/import (`schemaVersion: "2.0.0"`).
4. **Phase C — Media-Aware Anti-Static Timeline QC & Easing Reference**:
   - `src/core/timelineQc.ts` applies distinct static-hold thresholds (`4,500ms` for image/text vs. `9,000ms` for video), visual gap detection (`1,000ms`), consecutive repeat detection (`3`), and ships `MOTION_EASING_PRESETS` rendered as SVG curves inside `TimelineToolsPanel.tsx`.
5. **Phase D — Auto-Caption-Aware Transcript EDL & Retention CSV**:
   - `src/core/transcriptEdl.ts` parses `.srt`/`.vtt` (`parseSrtOrVtt`), flags `>= 700ms` inter-cue gaps (`confidence: "high"`) and low-CPS (`< 7.5`) padded auto-caption cues (`confidence: "low"`, `autoSelectable: false`), and builds atomic undo/redo-safe simultaneous ripples across unlocked tracks (`buildSimultaneousRipplePatch`) while keeping locked tracks untouched.
   - `src/core/retentionCsv.ts` parses RFC-4180 CSVs with localized YouTube Studio header aliases, maps positions to `timeline.durationMs`, flags `>= 6%` drop-offs, and renders both a sparkline in `TimelineToolsPanel.tsx` and clickable red drop-off dots on the ruler (`TimelineEditorView.tsx:887-888`).
6. **AI Analysis & Director Planning (with 429 Fallback)**:
   - `POST /api/analyze` (`server/routes/analyze.ts:189-229`) and `POST /api/director/plan` (`server/routes/director.ts:302-342`) call `ai.interactions.create` on `DEFAULT_GEMINI_MODEL` (`gemini-helium`) with `store: false` and `maxRetries: 0`, and fall back to `FAST_GEMINI_MODEL` (`gemini-3.5-flash-lite`, `thinkingLevel: "minimal"`) when triggered.
7. **Core Verification Baseline**:
   - `64/64` tests pass under `tsx --test src/core/*.test.ts`, including static isolation verification confirming zero Phase A–D imports/references inside `src/core/videoExporter.ts`.

### Architecture & Data Flow

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         Browser SPA (React 19)                       │
│  ┌────────────────┐  ┌─────────────────────┐  ┌──────────────────┐  │
│  │ VideoAnalyzer  │  │ SongDirectorView    │  │ UploadDesk       │  │
│  │ TemplateVault  │  │ TimelineEditorView  │  │ CaptionLinter    │  │
│  └───────┬────────┘  │  ├─ TimelinePreview │  └────────┬─────────┘  │
│          │           │  └─ ToolsPanel      │           │            │
│          ▼           └──────────┬──────────┘           ▼            │
│  ┌────────────────────────────────────────────────────────────────┐ │
│  │ Pure TS Core (`src/core/*`) — 64/64 unit tests                 │ │
│  │  • Locked: videoExporter.ts (3,483 L)  • kinetic/patch/audio   │ │
│  │  • Phase A: safeZones.ts               • Phase B: voiceHuman.  │ │
│  │  • Phase C: timelineQc.ts              • Phase D: edl + csv    │ │
│  └────────────────────┬────────────────────────────────┬──────────┘ │
│                       ▼                                ▼            │
│          localStorage (6 keys) + JSON      apiClient.ts (/api/*)    │
└────────────────────────────────────────────────────────┼────────────┘
                                                         │ HTTP JSON / Stream
                                                         ▼
┌──────────────────────────────────────────────────────────────────────┐
│                      Express Proxy (`server.ts`)                     │
│  • /api/health, /api/analyze, /api/director/plan, /api/editor/patch  │
│  • /api/growth/{reel-pack,yt-to-skill}  ──▶ Gemini Interactions API  │
│  • /api/media/{status,search,proxy,unsplash/download} ──▶ Stock APIs │
│  • /api/lyrics/search ──▶ LRCLIB (keyless)                           │
└──────────────────────────────────────────────────────────────────────┘
```

### Strengths Worth Preserving

- **Clean Pure-TS Core Separation**: Phases A–D and core math engines live in framework-free `src/core/*.ts` modules, making them fast to test under `tsx --test` with zero DOM mocks required for logic verification.
- **Strict Exporter Isolation**: Safe-zone state stays strictly inside `TimelinePreview.tsx:156` and never enters the canvas render loop or `src/core/videoExporter.ts`.
- **Resilient Client-Side Data Handling**: Auto-caption-aware EDL heuristics prevent silent deletion of padded cues (`autoSelectable: false`), locked tracks stay safe during ripple cuts, and `vaultIO.ts` keeps `schemaVersion: "2.0.0"` backwards-compatible by making `voiceProfile` optional.
- **Explicit Key & Cache Hygiene**: Server-side Gemini API key stays strictly behind Express routes (`server/gemini.ts:16-33`), `store: false` avoids storing user content remotely, and Unsplash caps outbound requests proactively (`server/routes/media.ts:21-22`).

---

## 5. What Is Not Working & Technical Debt

No `Critical` runtime outage was confirmed in the current single-user baseline. Confirmed and likely defects are grouped below by severity (`High`, `Medium`, `Low`).

### High Severity

1. **Premature Removal of Client-Disconnect Stream Listener**
   - **Location**: `server/routes/media.ts:943-963` (`res.off("close", onClose)` inside `finally` at line `962`, immediately after synchronous `nodeStream.pipe(res)` at line `951`)
   - **Failure Mode**: Because `nodeStream.pipe(res)` returns immediately while streaming continues asynchronously, the `finally` block executes before the response finishes and detaches the `close` listener. Client disconnects during large video streams cannot abort the upstream fetch.
   - **Evidence**: `server/routes/media.ts:951,961-963`
   - **Impact**: Wasted upstream bandwidth, lingering socket/memory consumption, and premature exhaustion of provider quotas during scrubbing or cancelled downloads.
   - **Confidence**: **Confirmed**

2. **37 MB of Unreferenced Video Assets Shipped Into Production Builds**
   - **Location**: `public/assets/aistudio/WhatsApp_Video_2026-12-28_*.mp4` (8 files totaling `37 MB`)
   - **Failure Mode**: Vite copies everything inside `public/` verbatim into `dist/` on `vite build` even though zero files in `src/` or `server/` reference these videos.
   - **Evidence**: `ls -lh public/assets/aistudio` (`total 37M`, largest file `19M`); zero code references.
   - **Impact**: Bloats deployment bundles, build times, and container image sizes by `37 MB` of dead media.
   - **Confidence**: **Confirmed**

3. **Global 25 MB JSON Body Limit & Catch-All SPA Route Shadowing Unknown `/api/*` GETs**
   - **Location**: `server.ts:25` (`app.use(express.json({ limit: "25mb" }))`) and `server.ts:79-81` (`app.get("*", ... res.sendFile(index.html))`)
   - **Failure Mode**: Every endpoint—including tiny text routes—accepts up to `25 MB` JSON payloads. In production (`NODE_ENV === "production"`), any unknown `GET /api/*` request falls through to the SPA wildcard and returns HTTP `200 OK` HTML instead of `404` JSON.
   - **Evidence**: `server.ts:25,75-82`
   - **Impact**: Higher memory pressure on non-upload routes and confusing client JSON parse failures when calling misspelled or deprecated `/api/*` GET endpoints in production.
   - **Confidence**: **Confirmed**

### Medium Severity

4. **No React `ErrorBoundary` Anywhere in the Component Tree**
   - **Location**: `src/main.tsx:1-6`, `src/App.tsx`
   - **Failure Mode**: Any uncaught render-phase exception (e.g., corrupted local state, canvas quirk, or unexpected API payload) unmounts the entire application to a blank dark screen.
   - **Evidence**: `src/main.tsx:5` mounts `<App />` directly; repository-wide grep for `ErrorBoundary` returned zero matches.
   - **Impact**: Poor fault isolation and loss of unsaved in-memory editing state during crashes.
   - **Confidence**: **Confirmed**

5. **Silent `localStorage` Quota Failure on `voiceProfile` Persistence**
   - **Location**: `src/App.tsx:381` calling `saveVoiceProfile(voiceProfile)` (`src/services/storage.ts:266`)
   - **Failure Mode**: `saveVoiceProfile` returns a `StorageWriteResult`, but `App.tsx` discards the return value instead of surfacing quota or serialization errors to the user.
   - **Evidence**: `src/App.tsx:381` (`saveVoiceProfile(voiceProfile);`); `src/services/storage.ts:266`.
   - **Impact**: Users can edit Voice Profile rules and silently lose them on refresh when `localStorage` is full or restricted.
   - **Confidence**: **Confirmed**

6. **Circular Cross-Layer Import Between Core Engine and UI Component**
   - **Location**: `src/core/videoExporter.ts:29` imports types from `../components/timeline/TimelinePreview.tsx`, while `src/components/timeline/TimelinePreview.tsx:35-36` imports runtime functions and types from `../../core/videoExporter.ts`.
   - **Failure Mode**: Core layer (`src/core/`) depends on UI component layer (`src/components/`). Even though `import type` is erased at runtime, the dependency graph is inverted and brittle for tooling/refactoring.
   - **Evidence**: `src/core/videoExporter.ts:29` and `src/components/timeline/TimelinePreview.tsx:35-36`.
   - **Impact**: Harder module extraction, potential future runtime cycle if a type import becomes a value import, and degraded architectural boundaries.
   - **Confidence**: **Confirmed**

7. **Missing 429 Fallback in `editorChat` & `growth` Routes + Unallowlisted Patch Op Spread**
   - **Location**: `server/routes/editorChat.ts:167-181,244` and `server/routes/growth.ts:141-155,280-294`
   - **Failure Mode**: Unlike `analyze.ts` and `director.ts`, neither `editorChat.ts` nor `growth.ts` falls back to `FAST_GEMINI_MODEL` on rate-limit errors (with `maxRetries: 0`). Additionally, `editorChat.ts:244` spreads raw model output (`...op`) without explicit key allowlisting.
   - **Evidence**: Grep of `server/routes/` confirms `FAST_GEMINI_MODEL` appears only in `analyze.ts` and `director.ts`; `...op` confirmed at `server/routes/editorChat.ts:244`. Client-side validator rigor inside `src/core/patchEngine.ts` is `[UNVERIFIED]`.
   - **Impact**: Higher rate-limit failure rate on editor patch / growth endpoints and potential injection of unexpected properties into patch objects before client validation.
   - **Confidence**: **Confirmed** (missing fallback & raw spread); **Likely** (downstream risk pending `patchEngine.ts` audit).

8. **Extensionless Non-Type Runtime Imports in Core Modules**
   - **Location**: `src/core/vaultIO.ts:7-8`, `src/core/templateExtractor.ts:11-12`, `src/core/clientVideoExtractor.ts:2-3`
   - **Failure Mode**: Value imports omit `.ts` extensions while sibling files use explicit `.ts` extensions (`server.ts:6-17`, `src/core/videoExporter.ts:6-29`). Works under Vite and `tsx`, but breaks native Node ESM (`node server.ts` or Node strip-types) if ever imported outside bundler/tsx tooling.
   - **Evidence**: Exact imports verified at `src/core/vaultIO.ts:7-8`, `src/core/templateExtractor.ts:11-12`, `src/core/clientVideoExtractor.ts:2-3`.
   - **Impact**: Portability hazard and inconsistent ESM convention across the repository.
   - **Confidence**: **Confirmed**

9. **Retention CSV Mapping Goes Stale When Timeline Duration Changes**
   - **Location**: `src/components/timeline/TimelineToolsPanel.tsx:202-209` (`handleParseCsv`)
   - **Failure Mode**: `parseRetentionCsv(text, timeline.durationMs)` runs only on input change/upload. If the user trims, extends, or ripples the timeline afterward, `retentionResult` retains timestamps mapped to the previous `timeline.durationMs`.
   - **Evidence**: `src/components/timeline/TimelineToolsPanel.tsx:202-209` (no `useEffect` recomputing on `timeline.durationMs` change).
   - **Impact**: Ruler drop-off markers and sparkline timestamps silently drift out of alignment after EDL ripples or clip edits.
   - **Confidence**: **Confirmed**

### Low Severity

10. **FIFO (Not True LRU) In-Memory Caches & No Server-Side Rate Limiting**
    - **Location**: `server/routes/lyrics.ts:39-60` (max `50`, TTL `15m`) and `server/routes/media.ts:19-20,105-122` (max `100`, TTL `10m`)
    - **Failure Mode**: Cache hits do not refresh key recency before evicting `keys().next().value`, so hot entries can be evicted early. Express routes also lack inbound per-IP rate limiting.
    - **Evidence**: `server/routes/lyrics.ts:41-59`, `server/routes/media.ts:108-122`.
    - **Impact**: Suboptimal cache hit rate under load; acceptable for local single-user use but risky if exposed publicly.
    - **Confidence**: **Confirmed**

11. **Draft Inputs in `CaptionLinterPanel` Do Not Re-Sync on External `voiceProfile` Updates**
    - **Location**: `src/components/uploadDesk/CaptionLinterPanel.tsx:43-44`
    - **Failure Mode**: `bannedDraft` and `sigDraft` initialize via `useState(() => ...)` once on mount. If `voiceProfile` updates via Vault JSON import while mounted, those text fields display stale strings until remount.
    - **Evidence**: `src/components/uploadDesk/CaptionLinterPanel.tsx:43-44`.
    - **Impact**: Minor UI staleness after importing a Vault backup on the Upload Desk view.
    - **Confidence**: **Confirmed**

12. **Inconsistent Outbound `User-Agent` Headers & Orphaned Schema File**
    - **Location**: `server/routes/lyrics.ts:4` (`FrameVault/2.0.0 (local-creator-studio)`), `server/routes/media.ts:488` (`FrameVault/1.0 (+https://openverse.org)`), `src/schemas/storyboard.ts` (`52` lines, 0 imports)
    - **Failure Mode**: Version mismatch across outbound API headers and dead schema file left in repository.
    - **Evidence**: Direct grep matches verified above.
    - **Impact**: Cosmetic maintenance debt and minor confusion during onboarding.
    - **Confidence**: **Confirmed**

13. **Zero Backend Route Tests & Zero E2E Tests**
    - **Location**: `package.json:13` (`"test": "tsx --test src/core/*.test.ts"`)
    - **Failure Mode**: Automated coverage covers only pure `src/core/*.ts` logic; Express route handlers (`media.ts`, `lyrics.ts`, `analyze.ts`, `director.ts`, `editorChat.ts`, `growth.ts`) and browser UI flows lack automated tests.
    - **Evidence**: `package.json:13`.
    - **Impact**: Backend regressions (like the `media.ts:962` stream listener bug) and UI state bugs (like stale retention mapping) go uncaught in CI/local checks.
    - **Confidence**: **Confirmed**

---

## 6. Upgrade Recommendations

Recommendations below preserve the current architecture (no rewrites required).

| Priority | Effort | Recommendation | Why / Expected Gain |
| --- | --- | --- | --- |
| **Quick Win** | Low | Remove `res.off("close", onClose)` from `finally` in `server/routes/media.ts:962` and detach on `nodeStream` `end`/`error` or `res` `finish`/`close` instead. | Fixes broken client-disconnect aborts during proxied video streaming. |
| **Quick Win** | Low | Move or delete the 8 unreferenced `.mp4` files (`37 MB`) under `public/assets/aistudio/` and remove orphaned `src/schemas/storyboard.ts`. | Immediately trims `37 MB` from `dist/` and eliminates dead schema clutter. |
| **Quick Win** | Low | Add an `/api/*` JSON `404` handler before `app.get("*")` (`server.ts:79-81`) and scope the `25mb` JSON limit strictly to upload routes (`/api/analyze`, `/api/director/plan`), lowering global default (e.g., `1mb`). | Eliminates HTML-on-404 API bugs in production and cuts peak memory exposure. |
| **Quick Win** | Low | Wrap `<App />` in a React `ErrorBoundary` (`src/main.tsx:5`) and handle the `StorageWriteResult` returned by `saveVoiceProfile()` (`src/App.tsx:381`). | Prevents white/blank screen crashes and surfaces `localStorage` quota failures. |
| **Quick Win** | Low | Recompute `retentionResult` whenever `timeline.durationMs` changes while `csvRaw` is present (`TimelineToolsPanel.tsx:202-209`), and sync `bannedDraft`/`sigDraft` when `voiceProfile` identity changes externally (`CaptionLinterPanel.tsx:43-44`). | Keeps ruler drop-off dots and Voice Profile drafts accurate after ripples and imports. |
| **Quick Win** | Low | Allowlist keys in `editorChat.ts:244` instead of spreading raw `...op`, and unify `User-Agent` constants (`FrameVault/2.0.0`) across `lyrics.ts` and `media.ts`. | Hardens AI patch responses and cleans up provider headers. |
| **High-Impact** | Medium | Extract shared server helpers: `sampleEvenly<T>()` (`analyze.ts:42` & `director.ts:107`), shared `AbortController`/error classifier, and shared `LyricsSearchMatch`/`LyricsSearchResponse` types in `src/schemas/`. | Removes drift and makes all 6 routes behave consistently. |
| **High-Impact** | Medium | Add `FAST_GEMINI_MODEL` 429 fallback to `server/routes/editorChat.ts` and `server/routes/growth.ts`, matching `analyze.ts` and `director.ts`. | Improves reliability under transient Gemini rate limits without changing prompts or SDK. |
| **High-Impact** | Medium | Move `PreviewBackdropMeta` and `SessionBgMedia` types out of `TimelinePreview.tsx` into `src/schemas/timeline.ts` so `videoExporter.ts:29` no longer imports from `src/components/`. | Breaks the circular cross-layer dependency without changing exporter runtime behavior. |
| **High-Impact** | Medium | Add `.ts` extensions to the 6 extensionless value imports in `vaultIO.ts`, `templateExtractor.ts`, and `clientVideoExtractor.ts`. | Standardizes strict ESM compatibility across the codebase. |
| **High-Impact** | Medium | Add unit/integration tests for `server/routes/*` (mocking `fetch`/Gemini) covering `media.ts` stream cleanup, `lyrics.ts` cache/normalization, `editorChat.ts` op sanitization, and `server.ts` `/api/*` 404 behavior. | Catches backend regressions before deployment. |
| **Deferred** | High | Convert FIFO maps (`lyrics.ts`, `media.ts`) to true LRU and add lightweight rate limiting if FrameVault ever moves beyond single-user local usage. | Avoids premature complexity while single-user local deployment remains sufficient. |
| **Deferred** | High | Split mega-files (`SongDirectorView.tsx` 1,987 L, `TimelinePreview.tsx` 1,558 L, `TimelineEditorView.tsx` 1,231 L, `App.tsx` 1,180 L) into focused feature hooks and subcomponents. | Improves maintainability once active feature churn stabilizes; defer touching `videoExporter.ts` while locked. |

---

## 7. Replacement Alternatives & Trade-Offs

| Current Choice | Proposed Alternative | Why Replace It (Specific Pain Point Solved) | Trade-Offs / Migration Risk | Verdict |
| --- | --- | --- | --- | --- |
| `localStorage` (`6` keys) + manual JSON export | IndexedDB (local) or Firestore / hosted DB (cloud) | `localStorage` has ~5–10 MB synchronous caps and no cross-device sync or multi-user accounts. | IndexedDB adds async migration complexity; Firestore adds auth/rules/cost. | **Later** (Keep `localStorage` while single-user; upgrade if sync/accounts or large project libraries are required) |
| `"start": "node server.ts"` (bare `.ts` execution) | Compiled server JS (`esbuild`/`tsc`) or `tsx server.ts` | Native Node execution of `.ts` depends on exact runtime strip-types behavior across Node versions and strict extension rules. | Small build-step addition (`npm run build` compiles server too). | **Later** (Confirm target prod Node version first; see Section 8) |
| Hand-written Express FIFO `Map` caches | `lru-cache` (or shared Redis in multi-instance prod) | Fixes hot-entry eviction and standardizes TTL/size telemetry. | Adds dependency (or infra for Redis); overkill for single local instance. | **Later** |
| Raw `...op` spread in `editorChat.ts:244` | Explicit schema-validated allowlist / Zod parser | Blocks unexpected keys from LLM JSON output before reaching client state. | Minor code addition per patch op type; very low migration risk. | **Replace Now** |
| `src/core/videoExporter.ts` (locked `3,483` L browser exporter) | Server-side FFmpeg / WebCodecs rewrite | Would enable heavier codecs/batch rendering off-device. | Violates current lock; working at 22+ fps with +0.10s A/V sync; high regression risk. | **Keep** |
| React `19` + Vite `8` + Tailwind `4` + `@google/genai` | Alternative framework/SDK | No structural blocker found in current stack. | Unnecessary rewrite cost. | **Keep** |

---

## 8. Missing Context & Next Questions

The following items are **`[UNVERIFIED]`** and represent the top 5 facts needed to turn this audit into an exact remediation plan:

1. **Production Runtime & Environment Keys `[UNVERIFIED]`**: What exact Node version runs in production (specifically whether `"start": "node server.ts"` in `package.json:9` relies on Node native strip-types or an external wrapper), and which media provider keys (`PEXELS_API_KEY`, `PIXABAY_API_KEY`, `UNSPLASH_ACCESS_KEY`, `GEMINI_API_KEY`) are populated in production vs. development?
2. **Product Scope — Single-User vs. Multi-User `[UNVERIFIED]`**: Is FrameVault strictly staying a single-user local studio (where `localStorage` + JSON backups and FIFO caches remain acceptable), or are user accounts, cross-device sync, and shared vaults on the roadmap?
3. **Disposition of Orphaned Assets `[UNVERIFIED]`**: Should the 8 unreferenced `.mp4` files (`37 MB` in `public/assets/aistudio/`) and unused `src/schemas/storyboard.ts` (`52` L) be deleted outright, moved to an ignored fixture folder for manual QA, or retained for an upcoming feature?
4. **Target Browser Compatibility Matrix `[UNVERIFIED]`**: Are Safari/iOS and Firefox required export targets, or is Chromium-only browser MP4 export sufficient? (Browser codec/WebCodecs behavior inside `src/core/videoExporter.ts` was not runtime-tested across browsers in this read-only audit.)
5. **Production Failure Logs & Client Patch Validator Audit `[UNVERIFIED]`**: Are there real-world HTTP `429`, `502`, or `504` error logs from `/api/editor/patch`, `/api/growth/*`, or `/api/media/proxy`? Additionally, the exact runtime sanitization inside `src/core/patchEngine.ts` (lines ~400–700) should be inspected directly before changing `editorChat.ts:244` to confirm whether unexpected model keys are currently dropped or merged on the client.
