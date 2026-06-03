// Core scanner logic. No external dependencies — uses Node's global fetch (Node 18+).
//
// Each check is defensive: it inspects a site's *own* public surface to report how
// discoverable / scrapable its content is. Nothing here bypasses protections or
// targets third parties — it only fetches public, advertised resources of the URL given.

const USER_AGENT =
  "DataDrainChecker/1.0 (+https://efcsn.example/data-drain-checker; content-exposure assessment)";
const REQUEST_TIMEOUT_MS = 12000;

// Normalise whatever the user typed into a real URL with an origin we can build paths from.
export function normalizeUrl(input) {
  if (!input || typeof input !== "string") {
    throw new Error("A URL string is required.");
  }
  let raw = input.trim();
  if (!/^https?:\/\//i.test(raw)) {
    raw = "https://" + raw; // assume https if the user omitted the scheme
  }
  const parsed = new URL(raw); // throws if still invalid
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs are supported.");
  }
  return parsed;
}

// fetch wrapper with a timeout and a consistent UA. Never throws — returns a result object.
async function safeFetch(url, { method = "GET" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
    });
    let body = "";
    if (method !== "HEAD") {
      // Only read a bounded slice — we never need the whole page for these checks.
      const text = await res.text();
      body = text.slice(0, 500_000);
    }
    return { ok: true, status: res.status, headers: res.headers, body };
  } catch (err) {
    return { ok: false, error: err.name === "AbortError" ? "timeout" : err.message };
  } finally {
    clearTimeout(timer);
  }
}

// ---- RSS / Atom feeds -------------------------------------------------------
async function checkRss(origin, homepageBody) {
  // 1) Feeds advertised in the homepage <head>.
  const linkTagRegex =
    /<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/gi;
  const advertised = homepageBody ? (homepageBody.match(linkTagRegex) || []) : [];

  // 2) Common conventional feed paths.
  const candidatePaths = ["/feed", "/rss", "/feed.xml", "/rss.xml", "/atom.xml", "/feed/"];
  const found = [];
  for (const path of candidatePaths) {
    const res = await safeFetch(new URL(path, origin).href);
    if (res.ok && res.status >= 200 && res.status < 300) {
      const looksLikeFeed =
        /<rss[\s>]/i.test(res.body) ||
        /<feed[\s>]/i.test(res.body) ||
        /<rdf:RDF/i.test(res.body);
      if (looksLikeFeed) found.push(path);
    }
  }

  const detected = advertised.length > 0 || found.length > 0;
  if (detected) {
    const where = [];
    if (advertised.length) where.push("advertised in the page <head>");
    if (found.length) where.push(`reachable at ${found.join(", ")}`);
    return {
      status: "Detected",
      explanation:
        "Public RSS/Atom feeds were found (" +
        where.join("; ") +
        "). Feeds expose article metadata and often full content in a machine-readable form, making bulk harvesting trivial.",
    };
  }
  return {
    status: "Not detected",
    explanation:
      "No public RSS/Atom feed was advertised or found at common paths. This reduces easy machine-readable bulk access to articles.",
  };
}

// ---- ClaimReview structured data -------------------------------------------
function checkClaimReview(homepageBody) {
  if (!homepageBody) {
    return {
      status: "Unknown",
      explanation: "The homepage could not be read, so ClaimReview markup could not be assessed.",
    };
  }
  // ClaimReview appears either in JSON-LD (schema.org) or as microdata itemtype.
  const inJsonLd = /"@type"\s*:\s*["']ClaimReview["']/i.test(homepageBody);
  const inMicrodata = /schema\.org\/ClaimReview/i.test(homepageBody);
  const mentioned = /ClaimReview/i.test(homepageBody);

  if (inJsonLd || inMicrodata) {
    return {
      status: "Detected",
      explanation:
        "ClaimReview structured data is present. This markup is designed to help search engines and fact-check repositories (e.g. Google Fact Check Tools) automatically discover and ingest your fact-checks.",
    };
  }
  if (mentioned) {
    return {
      status: "Possible",
      explanation:
        "The page references ClaimReview but no valid schema.org markup was confirmed on the homepage. It may be present on individual article pages.",
    };
  }
  return {
    status: "Not detected",
    explanation:
      "No ClaimReview structured data was found on the homepage. Note it is commonly added per-article, so individual fact-check pages may still expose it.",
  };
}

// ---- robots.txt -------------------------------------------------------------
async function checkRobots(origin) {
  const res = await safeFetch(new URL("/robots.txt", origin).href);
  if (!res.ok || res.status >= 400) {
    return {
      status: "Not found",
      explanation:
        "No robots.txt was served. Crawlers have no published guidance, which typically means default crawling of all public paths is possible.",
    };
  }
  const body = res.body || "";
  // Does it broadly block everyone? "User-agent: *" followed by "Disallow: /"
  const blocksAll = /user-agent:\s*\*[\s\S]*?disallow:\s*\/\s*(\n|$)/i.test(body);
  const hasDisallow = /disallow:\s*\/\S/i.test(body);

  if (blocksAll) {
    return {
      status: "Found (restrictive)",
      explanation:
        "robots.txt disallows crawling for all user agents. Compliant crawlers are asked not to index the site, lowering automated discovery (note: this is advisory, not enforced).",
    };
  }
  if (hasDisallow) {
    return {
      status: "Found (partial)",
      explanation:
        "robots.txt exists and restricts some paths but still allows crawling of others. Article paths may remain open to compliant crawlers.",
    };
  }
  return {
    status: "Found",
    explanation:
      "robots.txt exists and broadly allows crawling of article paths. Compliant crawlers and indexers are permitted to access content.",
  };
}

// ---- Cloudflare / CDN -------------------------------------------------------
async function checkCloudflare(origin) {
  const res = await safeFetch(origin);
  if (!res.ok) {
    return {
      status: "Unknown",
      explanation: "The site could not be reached to inspect response headers.",
    };
  }
  const server = (res.headers.get("server") || "").toLowerCase();
  const cfRay = res.headers.get("cf-ray");
  const cfCache = res.headers.get("cf-cache-status");
  const detected = server.includes("cloudflare") || !!cfRay || !!cfCache;

  if (detected) {
    return {
      status: "Detected",
      explanation:
        "Cloudflare appears to be active (CDN/edge headers present). It can rate-limit or challenge bots, but on its own it does not prevent content discovery via feeds, sitemaps, or normal page requests.",
    };
  }
  return {
    status: "Not detected",
    explanation:
      "No Cloudflare/edge protection headers were detected. Content is served without an obvious CDN bot-mitigation layer in front of it.",
  };
}

// Roll the individual signals up into a single human-readable exposure level.
function summarize({ rss, claimreview, robots, cloudflare }) {
  let exposure = 0;
  if (rss.status === "Detected") exposure += 2;
  if (claimreview.status === "Detected") exposure += 1;
  if (claimreview.status === "Possible") exposure += 0.5;
  // An open / permissive robots.txt (or none) raises exposure.
  if (robots.status === "Found" || robots.status === "Not found") exposure += 2;
  if (robots.status === "Found (partial)") exposure += 1;
  // Cloudflare *reduces* exposure slightly when present.
  if (cloudflare.status === "Not detected") exposure += 1;

  if (exposure >= 4) return "High";
  if (exposure >= 2) return "Moderate";
  return "Low";
}

// Main entry point. Returns the flat object Softr maps directly to fields.
export async function runCheck(inputUrl) {
  const url = normalizeUrl(inputUrl);
  const origin = url.origin;

  // Fetch the homepage once; reuse its body for the RSS + ClaimReview checks.
  const homepage = await safeFetch(url.href);
  const homepageBody = homepage.ok ? homepage.body : "";

  // robots.txt and cloudflare hit fixed paths/origin and can run in parallel with RSS path probing.
  const [rss, robots, cloudflare] = await Promise.all([
    checkRss(origin, homepageBody),
    checkRobots(origin),
    checkCloudflare(origin),
  ]);
  const claimreview = checkClaimReview(homepageBody);

  const overall_assessment = summarize({ rss, claimreview, robots, cloudflare });

  return {
    checked_url: url.href,
    overall_assessment,
    rss_status: rss.status,
    rss_explanation: rss.explanation,
    claimreview_status: claimreview.status,
    claimreview_explanation: claimreview.explanation,
    robots_status: robots.status,
    robots_explanation: robots.explanation,
    cloudflare_status: cloudflare.status,
    cloudflare_explanation: cloudflare.explanation,
  };
}
