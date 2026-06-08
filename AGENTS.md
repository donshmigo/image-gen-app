# AGENTS.md

## Project overview

AdForge (AdForge Studio) is a Node.js Express app that serves a vanilla HTML/JS frontend from `public/` and proxies OpenAI APIs for ad concept and image generation. Entry point: `server.js` on port `3123` (override with `PORT`).

## Cursor Cloud specific instructions

### Services

| Service | Command | Port |
|---------|---------|------|
| Express dev server | `npm run dev` | 3123 |

There is no database, Docker, or separate frontend build step.

### Environment variables

Copy `.env.example` to `.env` and set `OPENAI_API_KEY` for generation endpoints. Without it, `GET /api/health` still works but returns `ok: false`.

Optional: `OPENAI_TEXT_MODEL` (default `gpt-4.1`), `OPENAI_IMAGE_MODEL` (default `gpt-image-1`).

### Lint / test

No lint or test scripts are defined in `package.json`. Verification is manual: start the server and hit `GET /api/health`, then load `http://localhost:3123`.

### Known limitations

- `server.js` references helper functions (`sendError`, `requireOpenAiKey`, `buildConceptPrompt`, etc.) that are not defined in the repo. `POST /api/concepts` and `POST /api/ads` will fail at runtime until those helpers are implemented (logic exists in `adforge_v6_rgba_fix.html`).
- A legacy standalone prototype (`adforge_v6_rgba_fix.html`) can be opened directly in a browser with a user-supplied API key; it does not use the Express server.

### Production

Deployed to Vercel via `vercel.json`. Locally, use `npm start` or `npm run dev` (the latter uses `node --watch` for auto-reload).
