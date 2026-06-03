# Data Drain Checker

A backend scanner for the EFCSN/Softr dashboard. A user enters a URL, Softr sends it to
this backend, and the backend returns a structured **content-exposure assessment** covering:

- **RSS / Atom feeds** — advertised in the page `<head>` and at common paths (`/feed`, `/rss`, …)
- **ClaimReview** — schema.org structured data that lets fact-check repositories ingest your work
- **robots.txt** — whether crawling is published as allowed / partially / fully restricted
- **Cloudflare** — whether an edge/CDN bot-mitigation layer is in front of the content

It only fetches the **public, advertised surface** of the URL you give it. It does not bypass
any protection or touch third parties — it reports how discoverable a site's own content is.

## Run locally

```bash
npm install
npm start          # listens on http://localhost:3000
```

Test it:

```bash
curl -X POST http://localhost:3000/check \
  -H "Content-Type: application/json" \
  -d '{"url":"https://fullfact.org"}'
```

Or in a browser: `http://localhost:3000/check?url=fullfact.org`

## Response shape (what Softr maps to fields)

The endpoint returns a **flat JSON object** — exactly what Softr's schema mapping needs:

```json
{
  "checked_url": "https://examplefactcheck.org/",
  "overall_assessment": "Moderate",
  "rss_status": "Detected",
  "rss_explanation": "Public RSS feeds may expose article metadata or content.",
  "claimreview_status": "Detected",
  "claimreview_explanation": "ClaimReview markup helps repositories identify fact-check content.",
  "robots_status": "Found",
  "robots_explanation": "robots.txt allows crawling of article paths.",
  "cloudflare_status": "Detected",
  "cloudflare_explanation": "Cloudflare appears active but does not fully prevent content discovery."
}
```

| Field                     | Type   | Example                |
|---------------------------|--------|------------------------|
| `checked_url`             | string | the normalized URL     |
| `overall_assessment`      | string | `Low` / `Moderate` / `High` |
| `rss_status`              | string | `Detected` / `Not detected` |
| `rss_explanation`         | string | human-readable detail  |
| `claimreview_status`      | string | `Detected` / `Possible` / `Not detected` |
| `claimreview_explanation` | string | human-readable detail  |
| `robots_status`           | string | `Found` / `Found (partial)` / `Found (restrictive)` / `Not found` |
| `robots_explanation`      | string | human-readable detail  |
| `cloudflare_status`       | string | `Detected` / `Not detected` |
| `cloudflare_explanation`  | string | human-readable detail  |

## Deploy to Vercel

This repo is already structured for Vercel: `api/index.js` is the serverless function (it
just hands requests to the Express app) and `vercel.json` routes all traffic to it while
still serving `demo.html` as a static page.

1. Push this folder to a Git repo (GitHub/GitLab), then in Vercel **Add New → Project →
   Import** it. (Or run `npx vercel` from this folder.)
2. No build settings needed — Vercel detects the `api/` function automatically.
3. **Set the Bearer secret:** Vercel → Project → **Settings → Environment Variables** →
   add `API_KEY` = a long random string (Production + Preview). Redeploy.
4. Your endpoint is now `https://your-app.vercel.app/check` and requires
   `Authorization: Bearer <API_KEY>` on every request.

Sanity-check after deploy:

```bash
curl -X POST https://your-app.vercel.app/check \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://fullfact.org"}'
```

## Authorization (required for Softr)

`/check` is protected by a Bearer token. Set the `API_KEY` env var and **every** request must
send `Authorization: Bearer <API_KEY>`. Requests without it (or with a wrong token) get `401`.
`/` and `/health` stay open as liveness checks.

> If `API_KEY` is left unset the endpoint runs in **open mode** (testing only) and logs a
> warning. Always set it before sharing the URL with Softr.

```bash
API_KEY=super-secret npm start      # local, with auth on
```

## Connecting it to Softr (REST API data source)

> Softr's **REST API** data source is available on **Business / Enterprise** plans. Confirm the
> EFCSN plan supports it before wiring this up — otherwise host this backend and embed
> `demo.html` from a custom-code block instead.

1. In Softr → **Data Sources → + Add → REST API**.
2. Add a resource:
   - **Name:** `urlCheck`
   - **HTTP method:** `POST`
   - **Endpoint URL:** `https://your-app.vercel.app/check`
   - **Header:** `Authorization` = `Bearer YOUR_API_KEY`  *(required — same value as the Vercel env var)*
   - **Header:** `Content-Type` = `application/json`
   - **Body:** JSON → `{ "url": "{{input_url}}" }`
     Use a Softr placeholder/dynamic value for `{{input_url}}` so it's filled from the form
     field, the logged-in user, a selected record, or a search field.
3. Softr reads the JSON response. **Map the schema fields** (`overall_assessment`,
   `rss_status`, `rss_explanation`, …) to the labels/badges/text elements in your block.
4. Build the page: an input/search field bound to `{{input_url}}`, a button that triggers the
   request, and a details/list block displaying the mapped fields.

## Deploy notes

- Pure Node + Express, ESM, no build step.
- Locally `npm start` binds a port; on Vercel the app is imported as a serverless function and
  does **not** call `listen()` (guarded by the `VERCEL` env var).
- Each scan makes a handful of outbound HTTP requests with a 12s timeout, so responses
  typically return in 1–5 seconds.
