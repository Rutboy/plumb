/** Shared, deterministic validation; never resolve or fetch a source for enrichment. */
export function verifiedWebUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_048 || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  try {
    let decoded = value;
    for (let depth = 0; depth < 4; depth++) {
      if (/\p{Cc}/u.test(decoded) || /%(?:0[\da-f]|1[\da-f]|7f)/i.test(decoded)) return null;
      let next: string;
      try {
        next = decodeURIComponent(decoded);
      } catch {
        break;
      }
      if (next === decoded) break;
      decoded = next;
    }
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      (url.port && !["80", "443"].includes(url.port))
    )
      return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    // IP literals (including alternate numeric IPv4 notation normalized by URL),
    // single-label names and private DNS suffixes cannot be public citations.
    if (
      !host.includes(".") ||
      host.includes(":") ||
      /^[\d.]+$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example|onion)$/.test(host) ||
      /(?:^|\.)(?:localtest\.me|lvh\.me|nip\.io|sslip\.io)$/.test(host) ||
      !/^[a-z\d](?:[a-z\d.-]*[a-z\d])?$/.test(host) ||
      host.split(".").some((part) => !part || part.length > 63 || part.startsWith("-") || part.endsWith("-"))
    )
      return null;
    let decodedPath = url.pathname;
    for (let depth = 0; depth < 4; depth++) {
      const next = decodeURIComponent(decodedPath);
      if (next === decodedPath) break;
      decodedPath = next;
    }
    const path = decodedPath.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
    if (
      /[\u0000-\u001f\u007f]/.test(path) ||
      /^\/(?:api(?:\/|$)|spaces\/[^/]+\/(?:notes|day)(?:\/|$)|notes\/[0-9a-f-]{36}(?:\/|$)|day\/\d{4}-\d{2}-\d{2}(?:\/|$))/i.test(
        path,
      )
    )
      return null;
    url.hostname = host;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}
