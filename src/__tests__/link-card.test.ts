// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

/**
 * Bluesky's link card: the guarded Open Graph read (link-card.ts) and the
 * transport attaching it as `app.bsky.embed.external` (bluesky-transport.ts).
 *
 * The SSRF guard's shape checks stay REAL (https only, no internal host, no
 * private or loopback literal). Only the dispatcher it returns is replaced:
 * under NODE_ENV=test the guard skips DNS and returns none, while production
 * always hands back a pinned undici Agent the caller must close, so a stand-in
 * with a `close` spy is the state it really produces there.
 */
const closes = vi.hoisted(() => ({
  count: 0,
  /** When set, the next destination check waits on it (a stalled DNS lookup). */
  stall: null as Promise<void> | null,
  /** After a stall: the late check refuses instead of answering. */
  lateError: false,
  /** The late dispatcher's destroy rejects. */
  destroyFails: false,
  destroyed: 0,
}));
vi.mock("../ssrf.js", async (importActual) => {
  const actual = await importActual<typeof import("../ssrf.js")>();
  return {
    ...actual,
    preparePinnedHttpsFetch: async (raw: string) => {
      await actual.preparePinnedHttpsFetch(raw);
      if (closes.stall) await closes.stall;
      if (closes.lateError) throw new Error("SSRF guard: late refusal");
      return {
        dispatcher: {
          close: () => {
            closes.count++;
            return Promise.resolve();
          },
          destroy: () => {
            closes.destroyed++;
            if (closes.destroyFails) return Promise.reject(new Error("socket already gone"));
            return Promise.resolve();
          },
        },
        redirect: "error",
      };
    },
  };
});

vi.mock("../bluesky.js", async (importActual) => {
  const actual = await importActual<typeof import("../bluesky.js")>();
  return { ...actual, buildRichText: vi.fn(), createPost: vi.fn(), uploadBlob: vi.fn() };
});

import { buildRichText, createPost, uploadBlob } from "../bluesky.js";
import { blueskyTransport } from "../bluesky-transport.js";
import { fetchLinkCard, LINK_CARD_LIMITS, prepareWithin, readMetaTags, readTitleTag } from "../link-card.js";

const fetchMock = (): Mock => fetch as unknown as Mock;
const buildRichTextMock = buildRichText as unknown as Mock;
const createPostMock = createPost as unknown as Mock;
const uploadBlobMock = uploadBlob as unknown as Mock;

const PAGE = "https://news.example.com/blog/launch";
const HTML_TYPE = { "content-type": "text/html; charset=utf-8" };

function html(head: string, status = 200): Response {
  return new Response(`<html><head>${head}</head><body>x</body></html>`, { status, headers: HTML_TYPE });
}

function png(bytes = new Uint8Array([137, 80, 78, 71])): Response {
  return new Response(bytes, { headers: { "content-type": "image/png" } });
}

/** Answers each URL from the table; anything else is a test bug. */
function route(table: Record<string, () => Response | Promise<Response>>): void {
  fetchMock().mockImplementation(async (url: string) => {
    const answer = table[url];
    if (!answer) throw new Error(`unexpected fetch ${url}`);
    return answer();
  });
}

const OG = `<meta property="og:title" content="Launch &amp; learn"><meta property="og:description" content='Voice AI &lt;now&gt;'><meta property="og:image" content="/img/card.png">`;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  closes.count = 0;
  closes.stall = null;
  closes.lateError = false;
  closes.destroyFails = false;
  closes.destroyed = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("readMetaTags", () => {
  it("reads property and name keys in either quote style, first match wins, and skips tags with no key or content", () => {
    const tags = readMetaTags(
      `<meta charset="utf-8"><meta name="Description" content="first"><meta name="description" content="second">` +
        `<meta property='og:title' content='Single'><meta property="og:url">`,
    );
    expect(tags.get("description")).toBe("first");
    expect(tags.get("og:title")).toBe("Single");
    expect(tags.has("og:url")).toBe(false);
    expect(tags.size).toBe(2);
  });

  it("keeps a quoted > inside a value, and does not read data-* attributes as property or content", () => {
    const tags = readMetaTags(
      `<meta property="og:title" content="A > B"><meta data-property="og:description" property="og:site_name" data-content="no" content="Site">`,
    );
    expect(tags.get("og:title")).toBe("A > B");
    expect(tags.get("og:site_name")).toBe("Site");
    expect(tags.has("og:description")).toBe(false);
  });

  it("never reads attribute-like text inside another attribute's value", () => {
    const tags = readMetaTags(`<meta name="x" content='a property="og:title" content="Fake"'><meta property="og:title" content="Real">`);
    expect(tags.get("og:title")).toBe("Real");
    expect(tags.get("x")).toBe('a property="og:title" content="Fake"');
  });

  it("reads unquoted values and boolean attributes, and skips <metadata> and the like", () => {
    const tags = readMetaTags(`<metadata name="no" content="no"><META itemprop property=og:type content=website/><meta/name="n" content="v">`);
    expect(tags.get("og:type")).toBe("website/");
    expect(tags.get("n")).toBe("v");
    expect(tags.has("no")).toBe(false);
  });

  it("keeps offsets after a character whose lower case is longer (İ)", () => {
    expect(readMetaTags(`<p>İİİ</p><META property="og:title" content="Kept">`).get("og:title")).toBe("Kept");
  });

  it("allows spaces around the = of an attribute", () => {
    expect(readMetaTags(`<meta property = "og:title"  content =\t'Spaced'>`).get("og:title")).toBe("Spaced");
  });

  it("stops at an unterminated tag or quote, keeping what it read before", () => {
    expect(readMetaTags(`<meta name="a" content="1"><meta name="b" content="2"`).has("b")).toBe(false);
    expect([...readMetaTags(`<meta name="a" content="1"><meta name="b" content="2`).keys()]).toEqual(["a"]);
    expect(readMetaTags(`<meta name="a" content="1"><meta `).get("a")).toBe("1");
  });

  it("reads a hostile page in linear time: thousands of unterminated tags", () => {
    const started = Date.now();
    readMetaTags(`<meta a=b `.repeat(100_000));
    readMetaTags(`<meta "`.repeat(100_000));
    readTitleTag(`<title `.repeat(100_000));
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("decodes numeric entities and the named ones it knows, and leaves the rest as written", () => {
    const tags = readMetaTags(`<meta name="t" content="Caf&#233; &#xE9; &AMP; &#1114112; &#xD800; &eacute;">`);
    expect(tags.get("t")).toBe("Café é & &#1114112; &#xD800; &eacute;");
  });
});

describe("readTitleTag", () => {
  it.each([
    ["<head><TITLE lang=en>Launch</TITLE></head>", "Launch"],
    ["<head></head>", undefined],
    ["<title", undefined],
    ["<title>never closed", undefined],
    ["<title>a <b>bold</b> title</title>", undefined],
    ["<script>x='<title'</script><title>Real</title>", "Real"],
    ["<title>a <b>b</b></title><title>Second</title>", "Second"],
    ["İİ<TITLE>After a dotted capital I</TITLE>", "After a dotted capital I"],
    ["<titlefoo>Wrong</titlefoo><title>Real</title>", "Real"],
    ["<titlefoo>Wrong</title>", undefined],
    ["<title/>Slash</title>", "Slash"],
  ])("reads %j as %j", (html, title) => {
    expect(readTitleTag(html)).toBe(title);
  });
});

describe("prepareWithin", () => {
  it("hands back the destination check when it settles first", async () => {
    const prepared = await prepareWithin(PAGE, new AbortController().signal);
    expect(prepared.dispatcher).toBeDefined();
  });

  it("refuses at once on a signal already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("too late"));
    await expect(prepareWithin(PAGE, controller.signal)).rejects.toThrow("too late");
  });

  it("fails a stalled lookup at the deadline, then destroys the dispatcher it builds late", async () => {
    let release!: () => void;
    closes.stall = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new AbortController();
    const pending = prepareWithin(PAGE, controller.signal);
    controller.abort("timeout");
    await expect(pending).rejects.toThrow("link card: aborted");
    release();
    await vi.waitFor(() => expect(closes.destroyed).toBe(1));
  });

  it.each([
    ["a late check that refuses", { lateError: true, destroyFails: false }, 0],
    ["a late dispatcher whose destroy fails", { lateError: false, destroyFails: true }, 1],
  ])("ends %s quietly after the deadline", async (_label, flags, destroyed) => {
    let release!: () => void;
    closes.stall = new Promise<void>((resolve) => {
      release = resolve;
    });
    Object.assign(closes, flags);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const controller = new AbortController();
      const pending = prepareWithin(PAGE, controller.signal);
      controller.abort(new Error("deadline"));
      await expect(pending).rejects.toThrow("deadline");
      release();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(closes.destroyed).toBe(destroyed);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("passes a refused destination through unchanged", async () => {
    await expect(prepareWithin("http://news.example.com/", new AbortController().signal)).rejects.toThrow(/only HTTPS/);
    expect(closes.destroyed).toBe(0);
  });
});

describe("fetchLinkCard", () => {
  it("builds the card from Open Graph tags, decodes entities, resolves a relative og:image and closes every dispatcher", async () => {
    route({ [PAGE]: () => html(OG), "https://news.example.com/img/card.png": () => png() });
    const card = await fetchLinkCard(PAGE);
    expect(card).toEqual({
      uri: PAGE,
      title: "Launch & learn",
      description: "Voice AI <now>",
      image: { bytes: new Uint8Array([137, 80, 78, 71]), mimeType: "image/png" },
    });
    expect(closes.count).toBe(2);
    const init = fetchMock().mock.calls[0][1] as RequestInit & { dispatcher?: unknown };
    expect(init.redirect).toBe("manual");
    expect(init.dispatcher).toBeDefined();
  });

  it("falls back to twitter tags, then the meta description", async () => {
    route({
      [PAGE]: () =>
        html(`<meta name="twitter:title" content="TT"><meta name="twitter:description" content="TD"><meta name="twitter:image" content="https://cdn.example.com/t.png">`),
      "https://cdn.example.com/t.png": () => png(),
    });
    expect(await fetchLinkCard(PAGE)).toMatchObject({ title: "TT", description: "TD", image: { mimeType: "image/png" } });
    route({ [PAGE]: () => html(`<title> Page &quot;title&quot; </title><meta name="description" content="MD">`) });
    expect(await fetchLinkCard(PAGE)).toEqual({ uri: PAGE, title: 'Page "title"', description: "MD" });
  });

  it("gives an empty description and no image when the page carries neither", async () => {
    route({ [PAGE]: () => html(`<meta property="og:title" content="Only a title">`) });
    expect(await fetchLinkCard(PAGE)).toEqual({ uri: PAGE, title: "Only a title", description: "" });
  });

  it("clips an over-long title and description", async () => {
    const long = "a".repeat(2000);
    route({ [PAGE]: () => html(`<meta property="og:title" content="${long}"><meta property="og:description" content="${long}">`) });
    const card = await fetchLinkCard(PAGE);
    expect(card!.title).toHaveLength(LINK_CARD_LIMITS.maxTitleChars);
    expect(card!.title.endsWith("…")).toBe(true);
    expect(card!.description).toHaveLength(LINK_CARD_LIMITS.maxDescriptionChars);
  });

  it("is no card when the page has no title at all", async () => {
    route({ [PAGE]: () => html(`<meta name="description" content="no title">`) });
    expect(await fetchLinkCard(PAGE)).toBeNull();
  });

  it("follows a tracked short link by hand, relative and absolute hops, re-checking each", async () => {
    route({
      "https://news.example.com/l/abc": () => new Response(null, { status: 301, headers: { location: "/l/next" } }),
      "https://news.example.com/l/next": () => new Response("moved", { status: 302, headers: { location: PAGE } }),
      [PAGE]: () => html(`<meta property="og:title" content="Landed">`),
    });
    expect(await fetchLinkCard("https://news.example.com/l/abc")).toEqual({ uri: "https://news.example.com/l/abc", title: "Landed", description: "" });
    expect(closes.count).toBe(3);
  });

  it("tolerates a body whose cancel rejects (a stream the network already broke)", async () => {
    const broken = (): ReadableStream<Uint8Array> =>
      new ReadableStream({
        start(c) {
          c.error(new Error("connection reset"));
        },
      });
    route({
      "https://news.example.com/l/abc": () => new Response(broken(), { status: 302, headers: { location: PAGE } }),
      [PAGE]: () => new Response(broken(), { status: 503 }),
    });
    expect(await fetchLinkCard("https://news.example.com/l/abc")).toBeNull();
    expect(closes.count).toBe(2);
  });

  it("is no card after too many redirects", async () => {
    fetchMock().mockImplementation(() => Promise.resolve(new Response(null, { status: 302, headers: { location: "https://news.example.com/loop" } })));
    expect(await fetchLinkCard(PAGE)).toBeNull();
    expect(fetchMock()).toHaveBeenCalledTimes(LINK_CARD_LIMITS.maxRedirects + 1);
  });

  it("refuses a redirect into a private, loopback or plain-http target without fetching it", async () => {
    for (const location of ["https://127.0.0.1/admin", "https://10.0.0.5/", "http://news.example.com/", "https://localhost/"]) {
      fetchMock().mockReset();
      fetchMock().mockImplementation(() => Promise.resolve(new Response(null, { status: 302, headers: { location } })));
      expect(await fetchLinkCard(PAGE)).toBeNull();
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    }
  });

  it("never fetches a URL the guard refuses outright", async () => {
    for (const url of ["http://news.example.com/", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "not a url"]) {
      expect(await fetchLinkCard(url)).toBeNull();
    }
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("is no card on a non-2xx, a non-HTML answer, a missing content type, a page over the cap, or a network failure", async () => {
    route({ [PAGE]: () => new Response(null, { status: 404 }) });
    expect(await fetchLinkCard(PAGE)).toBeNull();
    route({ [PAGE]: () => new Response("{}", { headers: { "content-type": "application/json" } }) });
    expect(await fetchLinkCard(PAGE)).toBeNull();
    route({ [PAGE]: () => new Response("<title>x</title>") });
    fetchMock().mockImplementationOnce(() => {
      const res = new Response("<title>x</title>");
      res.headers.delete("content-type");
      return Promise.resolve(res);
    });
    expect(await fetchLinkCard(PAGE)).toBeNull();
    route({
      [PAGE]: () =>
        new Response("<title>x</title>", { headers: { ...HTML_TYPE, "content-length": String(LINK_CARD_LIMITS.maxHtmlBytes + 1) } }),
    });
    expect(await fetchLinkCard(PAGE)).toBeNull();
    route({
      [PAGE]: () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(await fetchLinkCard(PAGE)).toBeNull();
    expect(closes.count).toBe(5);
  });

  it("keeps the text card when the image is the wrong type, too large, blocked, or fails", async () => {
    const img = "https://news.example.com/img/card.png";
    const head = `<meta property="og:title" content="T"><meta property="og:image" content="${img}">`;
    for (const answer of [
      () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      () => new Response("x", { headers: { "content-type": "image/png", "content-length": String(LINK_CARD_LIMITS.maxImageBytes + 1) } }),
      () => {
        throw new TypeError("fetch failed");
      },
    ]) {
      route({ [PAGE]: () => html(head), [img]: answer });
      expect(await fetchLinkCard(PAGE)).toEqual({ uri: PAGE, title: "T", description: "" });
    }
    route({ [PAGE]: () => html(`<meta property="og:title" content="T"><meta property="og:image" content="http://news.example.com/x.png">`) });
    expect(await fetchLinkCard(PAGE)).toEqual({ uri: PAGE, title: "T", description: "" });
  });
});

describe("bluesky transport link card", () => {
  const LINK_FACETS = [
    { index: { byteStart: 0, byteEnd: 4 }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "ai" }] },
    { index: { byteStart: 5, byteEnd: 40 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: PAGE }] },
  ];

  function publish(facets: unknown, media: unknown[] = []) {
    buildRichTextMock.mockResolvedValue({ text: `#ai ${PAGE}`, facets });
    createPostMock.mockResolvedValue({ uri: "at://did:plc:x/app.bsky.feed.post/r1", cid: "c1" });
    return blueskyTransport.publishNow({
      render: { platform: "bluesky", content: `#ai ${PAGE}`, mediaIndices: [] },
      media: media as never,
      draftId: "d1",
      destination: {},
    });
  }

  beforeEach(() => {
    buildRichTextMock.mockReset();
    createPostMock.mockReset();
    uploadBlobMock.mockReset();
  });

  it("attaches the card with its thumb blob to a media-less post with a link", async () => {
    route({ [PAGE]: () => html(OG), "https://news.example.com/img/card.png": () => png() });
    const thumb = { ref: "blob" };
    uploadBlobMock.mockResolvedValue(thumb);
    await publish(LINK_FACETS);
    expect(uploadBlobMock).toHaveBeenCalledWith(new Uint8Array([137, 80, 78, 71]), "image/png");
    expect((createPostMock.mock.calls[0][0] as { external?: unknown }).external).toEqual({
      uri: PAGE,
      title: "Launch & learn",
      description: "Voice AI <now>",
      thumb,
    });
  });

  it("posts the card without a thumb when the page has no image, and when the thumb upload is refused", async () => {
    route({ [PAGE]: () => html(`<meta property="og:title" content="T">`) });
    await publish(LINK_FACETS);
    expect((createPostMock.mock.calls[0][0] as { external?: unknown }).external).toEqual({ uri: PAGE, title: "T", description: "" });
    expect(uploadBlobMock).not.toHaveBeenCalled();

    createPostMock.mockClear();
    route({ [PAGE]: () => html(OG), "https://news.example.com/img/card.png": () => png() });
    uploadBlobMock.mockRejectedValue(new Error("BlobTooLarge"));
    await publish(LINK_FACETS);
    expect((createPostMock.mock.calls[0][0] as { external?: unknown }).external).toEqual({ uri: PAGE, title: "Launch & learn", description: "Voice AI <now>" });
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/thumb upload failed.*BlobTooLarge/));
  });

  it("posts with no card when the page cannot be read, or the text has no link", async () => {
    route({ [PAGE]: () => new Response(null, { status: 500 }) });
    await publish(LINK_FACETS);
    expect(createPostMock.mock.calls[0][0]).not.toHaveProperty("external");

    createPostMock.mockClear();
    fetchMock().mockClear();
    await publish([LINK_FACETS[0]]);
    expect(createPostMock.mock.calls[0][0]).not.toHaveProperty("external");
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("never fetches a card for a render that selects only a document", async () => {
    await publish(LINK_FACETS, [{ path: "/a.pdf", type: "document", mimeType: "application/pdf", size: 4, url: "https://cdn.example.com/a.pdf" }]).catch(
      () => undefined,
    );
    expect(fetchMock().mock.calls.map(([u]): unknown => u)).not.toContain(PAGE);
  });

  it("never fetches a card for a post carrying images", async () => {
    route({ "https://cdn.example.com/i.png": () => png() });
    uploadBlobMock.mockResolvedValue({ ref: "img" });
    await publish(LINK_FACETS, [{ path: "/i.png", type: "image", mimeType: "image/png", size: 4, url: "https://cdn.example.com/i.png" }]);
    expect(createPostMock.mock.calls[0][0]).not.toHaveProperty("external");
    expect(fetchMock().mock.calls.map(([u]): unknown => u)).toEqual(["https://cdn.example.com/i.png"]);
  });
});
