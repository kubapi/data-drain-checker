import express from "express";
import { runCheck } from "./checker.js";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true })); // accept form-encoded bodies too

// Serve the standalone demo page at /demo.html (fallback UI for presentations).
app.use(express.static("public"));

// CORS — Softr (and a browser test page) calls this from another origin.
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Bearer-token auth. Softr sends `Authorization: Bearer <API_KEY>` on every request.
// Set API_KEY in the environment (Vercel → Project → Settings → Environment Variables).
// If API_KEY is unset we allow requests (handy for local testing) but log a warning.
app.use((req, res, next) => {
  const expected = process.env.API_KEY;
  if (!expected) return next(); // open mode — testing only
  if (req.path === "/" || req.path === "/health") return next(); // public liveness routes
  const auth = req.headers.authorization || "";
  if (auth === `Bearer ${expected}`) return next();
  return res.status(401).json({ error: "Unauthorized — send 'Authorization: Bearer <API_KEY>'." });
});

app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get("/", (_req, res) =>
  res.json({
    name: "data-drain-checker",
    usage: "POST /check { \"url\": \"https://example.org\" }  (or GET /check?url=...)",
  })
);

// The endpoint Softr's REST API data source points at.
// Accepts the URL from a JSON body (POST), a form field, or a query string (GET) —
// so it works whichever way Softr is configured to send it.
async function handleCheck(req, res) {
  const url =
    (req.body && (req.body.url || req.body.checked_url)) ||
    req.query.url ||
    req.query.checked_url;

  if (!url) {
    return res.status(400).json({
      error: "Missing 'url'. Send it as JSON body { \"url\": \"...\" } or ?url=...",
    });
  }

  try {
    const result = await runCheck(url);
    return res.json(result);
  } catch (err) {
    return res.status(400).json({ error: err.message || "Could not check that URL." });
  }
}

app.post("/check", handleCheck);
app.get("/check", handleCheck);

// On Vercel the app is imported by api/index.js as a serverless handler, so we must NOT
// call listen() there. Only bind a port when running directly for local development.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    if (!process.env.API_KEY) {
      console.warn("⚠  API_KEY not set — endpoint is OPEN. Set API_KEY before deploying.");
    }
    console.log(`data-drain-checker listening on http://localhost:${PORT}`);
  });
}

export default app;
