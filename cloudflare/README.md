# Cloudflare Worker Bridge — setup

This directory contains the first authenticated bridge API for AI TEAM 5.

## Important scope
This version provides pairing-token authentication, task creation, task status, and member-response storage. **It does not call Gemini, Claude, Perplexity, Groq, Muse, or this ChatGPT conversation.** Provider adapters and ChatGPT-side Actions/MCP integration are later steps.

## Cloudflare setup
1. Create a Workers KV namespace named `AI_TEAM_5_DATA`.
2. In the Worker settings, add a KV binding:
   - Variable name: `AI_TEAM_KV`
   - KV namespace: `AI_TEAM_5_DATA`
3. Add a Worker secret named `PAIRING_SECRET`. Generate a long random value (at least 32 characters). Do not commit it to GitHub or paste it into chat.
4. If the PWA will call this Worker from a browser, add a variable `APP_ORIGIN` containing the exact deployed PWA origin (scheme + host, no path). Until this is set, browser cross-origin requests are intentionally not allowed.
5. Deploy the Worker.

## API
- `GET /health`
- `POST /v1/pairing/start` — body: `{"setupSecret":"..." }`; returns a one-time bearer token.
- `POST /v1/tasks` — bearer auth; body: `{"question":"...","memberIds":["gemini","groq"],"mode":"independent","requestId":"unique-id"}`
- `GET /v1/tasks/{taskId}` — bearer auth; returns task status and metadata.
- `GET /v1/tasks/{taskId}/responses` — bearer auth; returns stored member responses.
- `POST /v1/tasks/{taskId}/responses` — bearer auth; body: `{"memberId":"gemini","answer":"...","model":"optional"}`
- `POST /v1/pairing/revoke` — bearer auth; revokes the current token.

Tasks and tokens expire automatically (7 days and 30 days respectively). Responses can only be submitted for members requested in that task. The API validates input size and member IDs. This initial version is a foundation, not a complete production security review; add rate limiting and provider-specific quotas before public exposure.

## GitHub-connected deployment
Configure the Cloudflare Workers Git integration to use this repository and set the root directory to `cloudflare`. The Wrangler configuration in this directory identifies `worker.js` as the entry point. Create the KV namespace and secrets in Cloudflare; they are not stored in this repository.
