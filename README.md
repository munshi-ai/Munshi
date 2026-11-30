# Munshi (मुंशी)

**Multilingual AI writing assistant and document scribe for Indian languages and English.**

*Boliye, dikhaiye, likhiye — Speak it, show it, write it.*

[![Next.js](https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=next.js)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-blue?style=flat-square&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

---

## Demo Video

> **Video Walkthrough (YouTube):** `[Link coming soon — replace with your YouTube URL]`
>
> <!-- Example once uploaded:
> [![Munshi Demo Video](https://img.youtube.com/vi/YOUR_VIDEO_ID/maxresdefault.jpg)](https://youtu.be/YOUR_VIDEO_ID)
> -->

---

## Quick Start (One-Command Docker Startup)

Start Munshi and its PostgreSQL database with one command — no `.env` file and no API keys required:

```bash
git clone https://github.com/munshi-ai/Munshi.git
cd Munshi
docker compose up --build
```

Once running, open [http://localhost:3000](http://localhost:3000) (exposed via `3000:3000` in [`docker-compose.yml`](https://github.com/munshi-ai/Munshi/blob/main/docker-compose.yml)).

- **Zero-config startup:** PostgreSQL starts automatically, the database schema is pushed on boot ([`scripts/docker-entrypoint.sh`](https://github.com/munshi-ai/Munshi/blob/main/scripts/docker-entrypoint.sh)), and the full Munshi UI (Studio Home, Templates, Settings, Profile, Editor) loads immediately.
- **No secret keys needed to run:** Any feature that depends on external API keys (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, `SARVAM_API_KEY`, `SEARCH_API_KEY`) displays a clear `"API key not set"` message until configured.
- **Optional environment variables:** See [`.env.example`](https://github.com/munshi-ai/Munshi/blob/main/.env.example) for placeholder values if you want to enable Google OAuth, Sarvam AI, or recipient search.

---

## What Munshi Does (At a Glance)

Munshi turns spoken thoughts, rough notes, and photographed documents (bills, notices, receipts) into structured, submission-ready letters, RTI applications, grievances, emails, and creative documents across **11 Indian languages** (`en-IN`, `hi-IN`, `bn-IN`, `gu-IN`, `kn-IN`, `ml-IN`, `mr-IN`, `or-IN`, `pa-IN`, `ta-IN`, `te-IN`).

- **Decoupled Multilingual Workflow:** Dictate in your mother tongue, generate a formal English (or regional) document, and verify line-by-line with a side-by-side companion translation.
- **Fact Grounding & Zero Hallucination:** Strict document policies bind numbers, dates, and identifiers to speech transcripts or OCR evidence, surfacing missing fields as explicit `[ placeholder ]` slots.
- **Verified Contact Lookup:** Recipient emails and portals are extracted via regex from uploaded docs or institutional web search (`.gov.in`, `.nic.in`, `.ac.in`) with DNS MX verification—never invented by an LLM.
- **Client-Side Export:** Hand off drafts directly to `mailto:`, Gmail Web compose, plain-text download, or print-ready A4 PDF.

---

## Tech Stack

- **App:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Zustand v5
- **Database & Auth:** PostgreSQL 17, Drizzle ORM, Better Auth (Google OAuth)
- **AI & Voice:** Sarvam AI (`saaras:v3` STT, `sarvam-vision` OCR, `sarvam-105b-conversations` LLM, `mayura:v1` translation, `bulbul:v3` TTS)
- **Search & Rate Limiting:** Tavily / Serper / Brave Search adapters; in-memory or Upstash Redis

---

## Local Dev & Verification (Without Docker App Container)

Requires **Node.js `>= 22.12.0`** and PostgreSQL (`docker compose up postgres -d`):

```bash
cp .env.example .env.local   # Optional: add API keys for AI/auth/search
npm install
npm run db:push
npm run dev
```

Verification scripts:

```bash
npm run typecheck   # Strict TypeScript check
npm test            # Unit, API integration, and frontend tests
npm run build       # Production build
```

---

## License

MIT — see [LICENSE](LICENSE).
