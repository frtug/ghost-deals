import { HTTP_TIMEOUT_MS, USER_AGENT } from "../config.js";

async function get(url: string, label: string, accept: string): Promise<Response> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: accept },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  return response;
}

/** GET a URL and parse JSON, failing with a readable message on non-2xx responses. */
export async function getJson<T>(url: string, label: string): Promise<T> {
  const response = await get(url, label, "application/json");
  try {
    return await response.json() as T;
  } catch {
    throw new Error(`${label} returned a response that is not valid JSON`);
  }
}

/** GET a public web page as text. */
export async function getHtml(url: string, label: string): Promise<string> {
  return (await get(url, label, "text/html")).text();
}

/** Reads the JSON a Next.js page embeds in `<script id="__NEXT_DATA__">`. */
export function extractNextData(html: string): unknown {
  const match = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) return undefined;
  try { return JSON.parse(match[1]!); } catch { return undefined; }
}

/**
 * Reads a JSON object assigned in an inline script, e.g. `window.__PRELOADED_STATE__ = {...};`.
 * Scans braces (string-aware) to find where the object ends, then parses just that slice.
 */
export function extractAssignedJson(html: string, marker: string): unknown {
  const start = html.indexOf("{", html.indexOf(marker) + marker.length);
  if (html.indexOf(marker) < 0 || start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === "\"") inString = false;
    } else if (char === "\"") inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); } catch { return undefined; }
    }
  }
  return undefined;
}

export function formatMoney(amount: number | undefined, currency: string | undefined): string | undefined {
  if (amount === undefined || !Number.isFinite(amount) || !currency) return undefined;
  if (amount === 0) return "Free";
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}
