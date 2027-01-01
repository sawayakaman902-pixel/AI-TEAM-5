# Netlify Gemini Gateway — Phase 1

## 日本語セットアップ手順（Androidスマートフォン向け）

この手順では、既存のAI TEAM 5アプリ（GitHub Pages）を移動・変更せず、Gemini APIへの接続口だけをNetlifyに用意します。**Netlifyの公開フォルダーは必ず `netlify/empty`** にします。

### 1. Netlifyへリポジトリをインポートする

1. GitHubリポジトリをNetlifyへインポートします。
2. リポジトリのルートをBase directoryとして維持します。
3. `netlify.toml` の設定を使い、Publish directoryが `netlify/empty`、Functions directoryが `netlify/functions` であることを確認します。
4. Publish directoryを `.` やリポジトリ全体に変更しないでください。
5. 公開フォルダーとFunctionsの設定を確認し、サイトを作成します。環境変数は次の手順で登録します。既存のGitHub PagesアプリのURLはそのまま使います。



### 2. スマホで秘密情報を作る

1. Chromeで [秘密情報ジェネレーター](https://github.com/sawayakaman902-pixel/AI-TEAM-5/blob/main/tools/netlify-secret-generator.html) を開きます。
2. ファイルの「Raw」を開き、Chromeのダウンロード機能でHTMLファイルを保存します。
3. Androidの「ダウンロード」または「Files」アプリから保存したHTMLをChromeで開きます。
4. 12〜256文字の新しい合言葉を入力し、「ハッシュと秘密鍵を生成」を押します。
5. 表示されたハッシュと秘密鍵を、それぞれNetlifyの環境変数欄へ直接コピーします。チャット、GitHub、PR、HTMLファイルには貼り付けないでください。
6. 作業後は「入力・生成結果を消去」を押します。クリップボードにコピーした値は、必要に応じて端末側でも上書き・消去してください。

このHTMLは端末内のWeb Crypto機能で生成し、通信やlocalStorage保存を行いません。オフラインでも動作します。暗号機能が使えない場合は、オンラインのハッシュ生成サイトへ代替入力せず、そこで中止してください。


### 3. Netlifyに環境変数を登録する

Netlifyで対象サイトを開き、サイト設定の環境変数（Environment variables）に次の4項目を登録します。値はGitHubやチャットに共有しません。

- `APP_ORIGIN`：GitHub Pagesアプリのオリジン。例 `https://OWNER.github.io`。**末尾の /、パス、クエリ、フラグメントを付けません。HTTPS必須です。**
- `GEMINI_API_KEY`：Google AI Studioで取得したGemini APIキー。
- `AI_TEAM_PASSPHRASE_SHA256`：ジェネレーターのハッシュ出力。
- `AI_TEAM_TOKEN_SECRET`：ジェネレーターの秘密鍵出力。

`APP_ORIGIN` が不正な場合、関数は503で停止します。設定理由は許可されたアプリOriginからのリクエストにだけ返し、第三者Originには詳細を返しません。秘密の値そのものはレスポンスに含めません。

#### トラブルシュート：ブラウザーに設定理由が表示されない場合

これは、設定理由を第三者へ漏らさないための安全動作です。特に `APP_ORIGIN` 自体が未設定・URLとして不正・HTTP・別ホストの場合、ブラウザーは許可Originとして認識されず、理由を読み取れないことがあります。次を確認してください。

1. Netlifyのサイト設定で環境変数 `APP_ORIGIN` が登録されているか確認します。
2. GitHub PagesでAI TEAM 5を開き、アドレス欄の `https://` からホスト名までを確認します。例：`https://OWNER.github.io`。
3. `APP_ORIGIN` はそのオリジンと完全に一致させます。HTTPS必須で、末尾の `/`、リポジトリ名などのパス、クエリ、フラグメントは付けません。
4. `http://` になっていないか、ホスト名の入力間違いや余分な空白がないか確認します。
5. 保存後にNetlifyを再デプロイし、AI TEAM 5からもう一度接続を試します。

設定理由が見えない場合は、まず `APP_ORIGIN` の未設定・HTTP指定・ホスト名のタイプミスを疑ってください。第三者Originへ理由を表示する設定変更は行わないでください。必要ならNetlifyの関数ログを、Netlifyアカウントにログインした本人が確認します。ログやチャットへAPIキー・合言葉・ハッシュ・秘密鍵・Bearerトークンを貼り付けないでください。



### 4. 実機・実デプロイ確認

本番利用前に、Androidスマホで以下を確認してください。

- [ ] ジェネレーターHTMLがネットワーク接続なしで開き、ハッシュと秘密鍵を生成できる。
- [ ] 「入力・生成結果を消去」で入力欄と出力欄が空になる。
- [ ] 4つの環境変数をNetlifyだけに登録し、チャットやGitHubに秘密情報を貼っていない。
- [ ] NetlifyのPublish directoryが `netlify/empty` のみである。
- [ ] 正しい合言葉では認証でき、誤った合言葉では認証が拒否される。
- [ ] 実際のGemini APIリクエストが成功し、失敗・タイムアウト時も安全に処理される。
- [ ] 既存GitHub PagesアプリのURL、localStorage、履歴、下書き、バックアップが変化していない。
- [ ] APIキー、合言葉、ハッシュ、秘密鍵、BearerトークンがGitHub・HTML・JavaScript・localStorage・JSONバックアップに含まれていない。

この段階ではアプリ本体はまだゲートウェイに接続しません。実デプロイと疎通を独立確認した後、別PRでアプリ連携を行います。

---

This repository contains the existing GitHub Pages app and a separate Netlify-only Gemini gateway. Netlify must publish only the tiny placeholder directory configured in `netlify.toml`; it must never publish the repository root or the existing app.

## Function contract

Endpoint: `/.netlify/functions/gemini`

- `POST { "action": "authenticate", "passphrase": "..." }` returns a signed bearer token valid for 12 hours.
- `POST { "action": "generate", "prompt": "..." }` with `Authorization: Bearer <token>` returns `{ "answer": "...", "model": "gemini-3.8-flash" }`.
- Only the exact `APP_ORIGIN` is accepted.
- The model is fixed in server code.
- Prompt length is capped at 12,000 characters; request body at 16 KiB; provider timeout at 45 seconds.
- Invalid prompts do not consume the generation allowance.
- Expired in-memory throttle entries are cleaned up during requests.
- Responses use `Cache-Control: no-store`; provider error details are not returned.

## Generate secrets on an Android phone

No terminal, OpenSSL, external website, or ChatGPT message is needed.

1. Open this repository on your Android phone in Chrome: `https://github.com/sawayakaman902-pixel/AI-TEAM-5/blob/main/tools/netlify-secret-generator.html`.
2. Open the file's **Raw** view, then use Chrome's download option to save the HTML file to the phone.
3. Open the downloaded `netlify-secret-generator.html` from Chrome's Downloads or the phone's Files app. If Android asks which app to use, choose Chrome.
4. Enter a strong passphrase of 12–256 characters that you can keep safely for later sign-in. Do not use a password you use elsewhere.
5. Tap **ハッシュと秘密鍵を生成**. The page uses the browser's built-in Web Crypto API on the phone. It does not make network requests, use localStorage, or save the passphrase.
6. Copy the first output into Netlify's `AI_TEAM_PASSPHRASE_SHA256` environment variable, and the second output into `AI_TEAM_TOKEN_SECRET`. Paste them directly into the corresponding Netlify fields only. Never paste either value into ChatGPT, GitHub, an issue, or a PR comment.
7. Keep the original passphrase private. The app will ask for that same passphrase during authentication. The generated token secret is not the passphrase.

The generator runs locally in the browser tab. If Web Crypto is unavailable, stop; do not use an online hash generator. Reopen the downloaded file directly in current Chrome. The raw passphrase is sent to the gateway only over HTTPS when the app authenticates; the server stores only its SHA-256 digest.

## Required Netlify environment variables

Set these in the Netlify site environment (never commit values):

- `APP_ORIGIN`: exact deployed app origin, e.g. `https://OWNER.github.io` (no path or trailing slash).
- `GEMINI_API_KEY`: Gemini API key.
- `AI_TEAM_PASSPHRASE_SHA256`: 64-character hexadecimal SHA-256 digest generated by the offline phone page.
- `AI_TEAM_TOKEN_SECRET`: random 64-character hexadecimal secret generated by the offline phone page (server rejects values shorter than 32 characters).

The function returns `503 gateway_not_configured` if the digest format is invalid or the token secret is shorter than 32 characters.

### Troubleshooting: no configuration reason appears in the browser

This is intentional protection against disclosing configuration details to third-party origins. If `APP_ORIGIN` is missing, is not a valid URL, uses HTTP, or names a different host, the browser may not be recognized as an allowed origin and therefore cannot read the diagnostic reason.

1. In Netlify site settings, confirm that `APP_ORIGIN` is present.
2. Open AI TEAM 5 on GitHub Pages and read the address bar. Use the HTTPS origin only, for example `https://OWNER.github.io`.
3. Set `APP_ORIGIN` to that exact origin: HTTPS is required; do not include a trailing slash, repository path, query, or fragment.
4. Check for `http://`, a misspelled hostname, or accidental whitespace.
5. Save the environment variable, redeploy on Netlify, and retry from AI TEAM 5.

If no reason is visible, first suspect a missing `APP_ORIGIN`, HTTP instead of HTTPS, or a hostname typo. Do not weaken the origin check or expose diagnostic reasons to third-party origins. If needed, the account owner can inspect the function logs while signed in to Netlify. Never paste API keys, passphrases, digests, token secrets, or bearer tokens into logs, GitHub, or chat.

## Netlify deployment — gateway only

1. In Netlify, import this GitHub repository.
2. Keep the repository root as the base directory. Do not change the app's GitHub Pages publishing settings.
3. Confirm the deploy settings use the repository's `netlify.toml`: publish directory `netlify/empty`, functions directory `netlify/functions`, and no build command. Do not set the publish directory to `.` or the repository root.
4. Add the four environment variables listed above in Netlify site configuration. Do not send secrets to anyone.
5. Deploy. The Netlify site root should show only a short gateway placeholder page; the GitHub Pages app must remain at its existing address.
6. Verify the function endpoint responds to an unconfigured/invalid request without exposing secrets. Only after the environment variables are set, perform the real Gemini API smoke test from the app in a later integration phase.

## Rate-limit limitation

The function uses best-effort in-memory limits per warm function instance: five failed logins per 15 minutes and ten valid generation requests per five minutes. These limits can reset when Netlify recycles an instance and are not distributed across instances. The function removes expired entries, but this is not a substitute for a durable edge/WAF rate limiter. Keep the endpoint private to this app and add/verify durable rate limiting before wider use.

## Tests and verification checklist

Automated tests: `node --test tests/gemini-gateway.test.mjs` (Node.js 18+). GitHub Actions runs this for pull requests.

Before production use, verify manually on an Android phone:
- [ ] The offline secret generator opens and generates both values without network access.
- [ ] The raw passphrase and generated secrets are entered only into Netlify environment-variable fields.
- [ ] Netlify environment variables are set: `APP_ORIGIN`, `GEMINI_API_KEY`, `AI_TEAM_PASSPHRASE_SHA256`, `AI_TEAM_TOKEN_SECRET`.
- [ ] Netlify publishes only `netlify/empty`; the existing GitHub Pages app address and localStorage data are unchanged.
- [ ] The deployed function authenticates with the chosen passphrase and rejects an incorrect one.
- [ ] A real Gemini API request succeeds and provider failures/timeouts are handled safely.
- [ ] No passphrase, digest, token secret, bearer token, or Gemini API key appears in GitHub, app code, localStorage, or JSON backups.

This phase does not connect or modify the Android app. App integration is a separate PR after the gateway is deployed and independently verified.
