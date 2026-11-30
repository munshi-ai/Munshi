# Munshi (मुंशी)

**Multilingual AI writing assistant and document scribe for Indian languages and English.**

*Boliye, dikhaiye, likhiye — Speak it, show it, write it.*

[![Next.js](https://img.shields.io/badge/Next.js-16.4.4-black?style=flat-square&logo=next.js)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19.3.1-blue?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0.2-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-v4-38B2AC?style=flat-square&logo=tailwind-css)](https://tailwindcss.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](https://opensource.org/licenses/MIT)

---

## Quick Start (One-Command Docker Startup)

Start Munshi and its PostgreSQL database with **one command** — **no `.env` file and no API keys required**:

```bash
git clone https://github.com/munshi-ai/Munshi.git
cd Munshi
docker compose up --build
```

Once running, open **[http://localhost:3000](http://localhost:3000)** (exposed via `3000:3000` in [`docker-compose.yml`](docker-compose.yml)).

- **Zero-config startup:** PostgreSQL starts automatically, the database schema is pushed on boot ([`scripts/docker-entrypoint.sh`](scripts/docker-entrypoint.sh)), and the full Munshi UI (Studio Home, Templates, Settings, Profile, Editor) loads immediately.
- **No secret keys needed to run:** Any feature that depends on external API keys (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `SARVAM_API_KEY`, `SEARCH_API_KEY`) displays a clear **"API key not set"** message until configured.
- **Optional environment variables:** See [`.env.example`](.env.example) for placeholder values if you want to enable Google OAuth, Sarvam AI, or recipient search.

---

## Demo & Screenshots

[![Munshi Demo Video](https://img.youtube.com/vi/PKKM2zqMgCw/maxresdefault.jpg)](https://youtu.be/PKKM2zqMgCw)

Video walkthrough: [https://youtu.be/PKKM2zqMgCw](https://youtu.be/PKKM2zqMgCw)

![Live Voice Dictation & Fact Extraction](public/assets/munshi-live-dictation.jpg)

![Bilingual Drafting and In-Place Editing](public/assets/munshi-draft-letter.jpg)

---

## Overview

Munshi transforms spoken thoughts, rough notes, and photographed documents (bills, notices, receipts) into structured letters, complaints, RTI applications, emails, academic summaries, and creative pieces.

It decouples **dictation language**, **document language**, **tone**, and **layout** across 11 supported languages (`en-IN`, `hi-IN`, `bn-IN`, `gu-IN`, `kn-IN`, `ml-IN`, `mr-IN`, `or-IN`, `pa-IN`, `ta-IN`, `te-IN`).

### Core Architecture & Guarantees

- **Grounding policies (`strict`, `facts`, `creative`)**: Configured per document type in [`src/config/doctypes.ts`](src/config/doctypes.ts) and enforced by [`src/server/grounding.ts`](src/server/grounding.ts). Strict types require evidence citations and preserve extracted numbers/identifiers; legal types enforce a locked disclaimer block.
- **Regex contact extraction**: Email addresses and portal URLs are extracted strictly via regex in [`src/server/extract.ts`](src/server/extract.ts) from uploaded documents or web search results (with MX record verification via `node:dns`), never generated freehand by an LLM.
- **Client-side export**: Drafts are handed off to `mailto:`, Gmail Web compose (with clipboard fallback for long Indic UTF-8 URLs), plain-text download, or browser print-to-PDF.

---

## Tech Stack

- **Framework**: Next.js 16 (App Router, Turbopack, Node.js runtime API routes)
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Zustand v5
- **Validation**: Zod v4 schemas in [`src/contracts/index.ts`](src/contracts/index.ts)
- **AI Provider**: Sarvam AI (`saaras:v3` STT, `sarvam-vision` OCR, `sarvam-105b-conversations` LLM, `bulbul:v3` TTS, `mayura:v1` translation)
- **Search**: Tavily, Serper, or Brave Search adapters in [`src/server/search/index.ts`](src/server/search/index.ts)
- **Rate Limiting**: In-memory store (development) or Upstash Redis REST (production)

---

## Local Development (Without Docker App Container)

If you prefer running Next.js directly on Node.js instead of the one-command `docker compose up --build` setup above:

### Prerequisites

- **Node.js**: `>= 22.12.0`
- **PostgreSQL**: Local Postgres (`docker compose up postgres -d`) or Neon
- **Optional API Keys** (copy [`.env.example`](.env.example) to `.env.local` to enable cloud auth and AI endpoints):
  - `SARVAM_API_KEY` from [Sarvam AI](https://www.sarvam.ai/)
  - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` for Google sign-in
  - `SEARCH_API_KEY` (Tavily, Serper, or Brave) for recipient contact lookup

### Setup

```bash
git clone https://github.com/munshi-ai/Munshi.git
cd Munshi
cp .env.example .env.local
npm install
npm run db:push
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Environment Variables

| Variable | Required | Description |
|---|:---:|---|
| `DATABASE_URL` | Yes (for auth/cloud sync) | PostgreSQL connection string (set automatically by `docker-compose.yml`) |
| `SARVAM_API_KEY` | For AI features | Sarvam AI subscription API key (STT, OCR, LLM, translation, TTS) |
| `BETTER_AUTH_SECRET` | For auth | Session signing secret (falls back to a local dev secret) |
| `BETTER_AUTH_URL` | For auth | Public app URL (`http://localhost:3000` locally) |
| `GOOGLE_CLIENT_ID` | For Google login | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | For Google login | Google OAuth client secret |
| `SEARCH_PROVIDER` | No | Search adapter (`tavily`, `serper`, or `brave`; defaults to `tavily`) |
| `SEARCH_API_KEY` | No | Search provider API key for recipient lookup |
| `UPSTASH_REDIS_REST_URL` | No | Upstash Redis REST endpoint for rate limiting |
| `UPSTASH_REDIS_REST_TOKEN` | No | Upstash Redis REST token |
| `SARVAM_MODEL` | No | Override default LLM identifier (`sarvam-105b-conversations`) |

---

## Verification & Scripts

```bash
# Strict TypeScript type-checking
npm run typecheck

# Unit, API integration (mocked upstream), and store/helper tests
npm test

# Backend invariant smoke checks
npm run smoke

# Direct Sarvam endpoint capability probe (requires SARVAM_API_KEY)
npm run probe

# Production Next.js build (includes type validation)
npm run build
```

See [`CODING_STYLE.md`](CODING_STYLE.md) for codebase conventions, DRY module boundaries, and contribution guidelines.

---

## API Routes

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/stt` | Transcribe multipart audio (`saaras:v3` sync with batch fallback) |
| `POST` | `/api/vision` | Upload PDF/PNG/JPEG document for async OCR |
| `GET` | `/api/vision/status` | Poll OCR job status by `jobId` |
| `POST` | `/api/understand` | Extract facts, resolve conflicts, classify type, generate follow-ups |
| `POST` | `/api/draft` | Stream NDJSON draft generation / edits / tone rewrites |
| `POST` | `/api/command` | Classify natural-language editor commands |
| `POST` | `/api/translate` | Translate draft blocks (JSON or NDJSON stream) |
| `POST` | `/api/tts` | Synthesize speech chunks (`bulbul:v3`) |
| `POST` | `/api/recipient` | Look up official authority contacts with MX checks |

---

## Deployment

[`render.yaml`](render.yaml) configures deployment on Render:

```bash
npm install && npm run build
npm start
```

---

## License

MIT — see [LICENSE](LICENSE).
