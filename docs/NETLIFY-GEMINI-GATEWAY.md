# Netlify Gemini Gateway — Phase 1

This PR adds an isolated Netlify Function. It does not change the GitHub Pages app, its service worker, localStorage, or existing API workflow.

## Function contract

Endpoint: `/.netlify/functions/gemini`

- `POST { "action": "authenticate", "passphrase": "..." }` returns a signed bearer token valid for 12 hours.
- `POST { "action": "generate", "prompt": "..." }` with `Authorization: Bearer <token>` returns `{ "answer": "...", "model": "gemini-3.8-flash" }`.
- Only the exact `APP_ORIGIN` is accepted. Requests from other origins are rejected.
- The model is fixed in server code. The browser cannot select another model or provider.
- Prompt length is capped at 12,000 characters; request body at 16 KiB; provider timeout at 45 seconds.
- Provider error bodies are never returned to the browser.
- Responses use `Cache-Control: no-store`.

## Required Netlify environment variables

Set these in the Netlify site environment (do not commit their values):

- `APP_ORIGIN`: exact deployed app origin, e.g. `https://OWNER.github.io` (no path or trailing slash).
- `GEMINI_API_KEY`: Gemini API key.
- `AI_TEAM_PASSPHRASE_SHA256`: lowercase/uppercase SHA-256 hex digest of a strong passphrase (64 hex characters).
- `AI_TEAM_TOKEN_SECRET`: independent random secret, at least 32 random bytes encoded as text.

Generate the passphrase digest locally in a trusted environment:

```sh
printf %s 'YOUR-LONG-RANDOM-PASSPHRASE' | openssl dgst -sha256
```

Generate the token secret:

```sh
openssl rand -hex 32
```

Never put the raw passphrase, digest, token secret, or Gemini key in GitHub, app code, browser storage, or a JSON backup. The raw passphrase is sent only over HTTPS during authentication; the server stores only its SHA-256 digest.

## Important rate-limit limitation

The function includes a small in-memory failed-login throttle (five failures per 15-minute window per warm function instance). Netlify may run multiple instances and recycle them, so this is best-effort only—not a distributed brute-force defense. Do not expose this endpoint as a general public service. Before production use, add an edge/WAF or durable distributed rate limit and verify its configuration. The signed token is a bearer credential; keep it private and expire it by re-authenticating after 12 hours.

## Deploy and verify

1. Connect this repository to Netlify, using the repository root as the base directory. Netlify auto-detects `netlify/functions`.
2. Add all four environment variables above in Netlify site configuration.
3. Deploy the branch/merged revision.
4. Test only after setting real secrets. Do not paste secrets into GitHub issues, PR comments, or ChatGPT.
5. Automated unit tests: `node --test tests/gemini-gateway.test.mjs` (Node.js 18+).

This phase intentionally does not connect the Android app. App integration is a separate PR after the gateway is reviewed and deployed.
