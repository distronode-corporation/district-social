// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * A link's preview card (Open Graph title, description and image), read
 * server-side for Bluesky's `app.bsky.embed.external`.
 *
 * ⛔ THE URL COMES FROM A POST'S TEXT, SO THIS IS AN SSRF SURFACE. Every hop
 * goes through the engine's own guard (`preparePinnedHttpsFetch`: https only,
 * no internal host, no private, loopback or reserved address, the connection
 * pinned to the address just checked). Redirects are followed BY HAND, at most
 * MAX_REDIRECTS, each target re-checked from scratch, because a tracked /l/
 * link is a redirect and `redirect: "error"` would refuse every one of them.
 *
 * Bounded: one deadline for the whole read (page and image share it), the
 * page and the image each byte-capped. NEVER THROWS: any failure is `null`
 * (no card), because a missing preview must never stop a post going out.
 *
 * Engine rules apply: relative imports only, no `@/`, no prisma, no next.
 */

import type { Agent as UndiciAgent } from "undici";
import { readCappedBody } from "./read-capped.js";
import { preparePinnedHttpsFetch } from "./ssrf.js";

export const LINK_CARD_LIMITS = {
  timeoutMs: 8_000,
  maxHtmlBytes: 1024 * 1024,
  /** `app.bsky.embed.external#external.thumb` lexicon: `maxSize: 1000000`. */
  maxImageBytes: 1_000_000,
  maxRedirects: 3,
  maxTitleChars: 300,
  maxDescriptionChars: 1000,
} as const;

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export interface LinkCardImage {
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

export interface LinkCard {
  uri: string;
  title: string;
  description: string;
  image?: LinkCardImage;
}

/**
 * The guard's destination check under the card's deadline: a lookup that outlives it
 * fails the hop as the abort, and the dispatcher it builds afterwards is destroyed.
 */
export async function prepareWithin(url: string, signal: AbortSignal): Promise<Awaited<ReturnType<typeof preparePinnedHttpsFetch>>> {
  signal.throwIfAborted();
  const preparing = preparePinnedHttpsFetch(url);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("link card: aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([preparing, aborted]);
  } catch (err) {
    if (signal.aborted) {
      preparing.then((late) => late.dispatcher?.destroy(), () => undefined).catch(() => undefined);
    }
    throw err;
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

/** One guarded GET, following redirects by hand. The caller reads (or cancels) the body. */
async function guardedGet(start: string, signal: AbortSignal): Promise<{ res: Response; url: string; close: () => Promise<void> }> {
  let url = start;
  for (let hop = 0; ; hop++) {
    const prepared = await prepareWithin(url, signal);
    const close = async (): Promise<void> => {
      await prepared.dispatcher?.close();
    };
    let res: Response;
    try {
      res = await fetch(url, {
        signal,
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0 (compatible; district-social-linkcard/1.0)" },
        // Undefined only under NODE_ENV=test (the guard skips DNS), where
        // fetch then uses its global dispatcher.
        dispatcher: prepared.dispatcher,
      } as RequestInit & { dispatcher?: UndiciAgent });
    } catch (err) {
      await close();
      throw err;
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return { res, url, close };
    await res.body?.cancel().catch(() => undefined);
    await close();
    if (hop >= LINK_CARD_LIMITS.maxRedirects) throw new Error("link card: too many redirects");
    url = new URL(location, url).toString();
  }
}

/** The body as bytes when 2xx, of an allowed type, and under the cap; else null. */
async function readBody(
  url: string,
  signal: AbortSignal,
  maxBytes: number,
  accept: (mime: string) => boolean,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string; url: string } | null> {
  const got = await guardedGet(url, signal);
  try {
    const mime = (got.res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!got.res.ok || !accept(mime)) return null;
    const capped = await readCappedBody(got.res, maxBytes);
    return capped.ok ? { bytes: capped.bytes, mime, url: got.url } : null;
  } finally {
    if (!got.res.bodyUsed) await got.res.body?.cancel().catch(() => undefined);
    await got.close();
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The named entities above, and every numeric one (`&#233;`, `&#xE9;`) that names a valid code point. */
function decodeEntities(s: string): string {
  return s.replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (whole, name?: string, dec?: string, hex?: string) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const code = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

const SPACE = new Set([" ", "\t", "\n", "\r", "\f"]);

/**
 * A-Z folded to a-z and nothing else, so every offset in the copy is the same offset in
 * `html` (`toLowerCase` lengthens some characters, `İ` among them, and shifts the rest).
 */
function asciiLower(html: string): string {
  return html.replace(/[A-Z]+/g, (run) => run.toLowerCase());
}

/**
 * Every `<meta ...>` tag's attributes, read in one forward pass over the page (linear in its
 * length, whatever it holds). A quoted value is consumed whole, so a `>` or attribute-like
 * text inside it is never read as markup; names are lower-cased, and the first of a repeated
 * name wins. An unterminated tag or quote ends the scan: nothing after it can close.
 */
function metaTagAttributes(html: string): Array<Map<string, string>> {
  const lower = asciiLower(html);
  const tags: Array<Map<string, string>> = [];
  const n = html.length;
  let i = 0;
  for (;;) {
    const start = lower.indexOf("<meta", i);
    if (start === -1) return tags;
    let j = start + 5;
    if (j < n && !SPACE.has(html[j]) && html[j] !== "/" && html[j] !== ">") {
      i = j; // `<metadata>` and the like
      continue;
    }
    const attrs = new Map<string, string>();
    for (;;) {
      while (j < n && (SPACE.has(html[j]) || html[j] === "/")) j++;
      if (j >= n) return tags;
      if (html[j] === ">") {
        j++;
        break;
      }
      let k = j;
      while (k < n && !SPACE.has(html[k]) && html[k] !== "/" && html[k] !== ">" && html[k] !== "=") k++;
      const name = lower.slice(j, k);
      j = k;
      while (j < n && SPACE.has(html[j])) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && SPACE.has(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, j + 1);
          if (close === -1) return tags;
          value = html.slice(j + 1, close);
          j = close + 1;
        } else {
          let e = j;
          while (e < n && !SPACE.has(html[e]) && html[e] !== ">") e++;
          value = html.slice(j, e);
          j = e;
        }
      }
      if (name && !attrs.has(name)) attrs.set(name, value);
    }
    tags.push(attrs);
    i = j;
  }
}

/** `<meta property|name="key" content="...">`, first match per key, attribute order free. */
export function readMetaTags(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const attrs of metaTagAttributes(html)) {
    const key = (attrs.get("property") ?? attrs.get("name"))?.toLowerCase();
    const content = attrs.get("content");
    if (key && content !== undefined && !out.has(key)) out.set(key, decodeEntities(content).trim());
  }
  return out;
}

/**
 * The first `<title>` whose text is plain (no markup before its `</title>`), found with
 * forward index searches only, so the read is linear however many candidates come first.
 */
export function readTitleTag(html: string): string | undefined {
  const lower = asciiLower(html);
  let open = lower.indexOf("<title");
  while (open !== -1) {
    const after = html[open + 6];
    if (after !== undefined && !SPACE.has(after) && after !== ">" && after !== "/") {
      open = lower.indexOf("<title", open + 6); // `<titlefoo>` is another tag
      continue;
    }
    const gt = html.indexOf(">", open);
    if (gt === -1) return undefined;
    const lt = html.indexOf("<", gt + 1);
    if (lt === -1) return undefined;
    if (lower.startsWith("</title>", lt)) return html.slice(gt + 1, lt);
    open = lower.indexOf("<title", lt);
  }
  return undefined;
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The card for `url`, or null when there is none to show (not https, blocked,
 * unreachable, not HTML, no title, timed out, too large). The image is best
 * effort on its own: a page whose og:image fails still gets a text card.
 */
export async function fetchLinkCard(url: string): Promise<LinkCard | null> {
  const signal = AbortSignal.timeout(LINK_CARD_LIMITS.timeoutMs);
  try {
    const page = await readBody(url, signal, LINK_CARD_LIMITS.maxHtmlBytes, (m) => m === "text/html" || m === "application/xhtml+xml");
    if (!page) return null;
    const html = new TextDecoder().decode(page.bytes);
    const meta = readMetaTags(html);
    const titleTag = readTitleTag(html);
    const title = meta.get("og:title") || meta.get("twitter:title") || (titleTag ? decodeEntities(titleTag).trim() : "");
    if (!title) return null;
    const description = meta.get("og:description") || meta.get("twitter:description") || meta.get("description") || "";
    const card: LinkCard = {
      uri: url,
      title: clip(title, LINK_CARD_LIMITS.maxTitleChars),
      description: clip(description, LINK_CARD_LIMITS.maxDescriptionChars),
    };
    const imageRef = meta.get("og:image") || meta.get("twitter:image");
    if (imageRef) {
      try {
        const img = await readBody(new URL(imageRef, page.url).toString(), signal, LINK_CARD_LIMITS.maxImageBytes, (m) =>
          IMAGE_TYPES.has(m),
        );
        if (img) card.image = { bytes: img.bytes, mimeType: img.mime };
      } catch {
        // No image is still a card: the title and description carry the click.
      }
    }
    return card;
  } catch {
    return null;
  }
}
