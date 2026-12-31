// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { blueskyTransport } from "../bluesky-transport.js";
import { facebookTransport } from "../facebook-transport.js";
import { instagramTransport } from "../instagram-transport.js";
import { linkedinTransport } from "../linkedin-transport.js";
import { setMediaUploader, type MediaUploader } from "../media.js";
import { pinterestTransport } from "../pinterest-transport.js";
import { invalidateConnectedAccounts, publishDraft, PublishPreflightError } from "../publish.js";
import { redditTransport } from "../reddit-transport.js";
import { threadsTransport } from "../threads-transport.js";
import { tiktokTransport } from "../tiktok-transport.js";
import { registerAggregator, registerTransport, resetTransports, type DirectTransport } from "../transport.js";
import type { Draft, MediaAsset, Platform, PlatformRender } from "../types.js";
import { xTransport } from "../x-transport.js";
import { youtubeTransport } from "../youtube-transport.js";
import { zernioAggregator } from "../zernio-aggregator.js";

/**
 * No direct transport can send a document (a PDF). Each one picked the media types it
 * knows and published the rest of the post, with a real id, so nothing said that the
 * document was missing. Every one refuses it now, before any request.
 *
 * Reddit is not in this list: it publishes text without the attached media by design, and
 * says so in a warning.
 */

const PDF: MediaAsset = {
  path: "/tmp/price-list.pdf",
  type: "document",
  mimeType: "application/pdf",
  size: 1000,
  url: "https://cdn.example.com/price-list.pdf",
};
const IMAGE: MediaAsset = {
  path: "/tmp/card.jpg",
  type: "image",
  mimeType: "image/jpeg",
  size: 1000,
  url: "https://cdn.example.com/card.jpg",
};
const VIDEO: MediaAsset = {
  path: "/tmp/clip.mp4",
  type: "video",
  mimeType: "video/mp4",
  size: 1000,
  durationSec: 10,
  url: "https://cdn.example.com/clip.mp4",
};

/** Each transport with an asset it can send, to put beside the document. */
const TRANSPORTS: Array<[DirectTransport, MediaAsset]> = [
  [linkedinTransport, IMAGE],
  [blueskyTransport, IMAGE],
  [xTransport, IMAGE],
  [threadsTransport, IMAGE],
  [facebookTransport, IMAGE],
  [instagramTransport, IMAGE],
  [pinterestTransport, IMAGE],
  [youtubeTransport, VIDEO],
  [tiktokTransport, VIDEO],
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a document on a direct route", () => {
  it.each(TRANSPORTS.map(([transport, sendable]) => ({ platform: transport.platform, transport, sendable })))(
    "$platform refuses it, alone and beside media it can send, before any request",
    async ({ platform, transport, sendable }) => {
      for (const media of [[PDF], [PDF, sendable], [sendable, PDF]]) {
        const err: unknown = await transport
          .publishNow({
            render: { platform, content: "Here is our price list", title: "Prices", mediaIndices: [0, 1] },
            media,
            draftId: "draft-1",
            destination: { board: "board-1" },
          })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(PublishPreflightError);
        expect((err as Error).message).toContain("documents are not supported by the direct");
        expect((err as Error).message).toContain("/tmp/price-list.pdf");
      }
      expect(fetch as unknown as Mock).not.toHaveBeenCalled();
    },
  );

  it.each(TRANSPORTS.map(([transport, sendable]) => ({ platform: transport.platform, transport, sendable })))(
    "$platform says so in its preflight, and only for a document",
    ({ platform, transport, sendable }) => {
      const render: PlatformRender = { platform, content: "Here is our price list", mediaIndices: [0] };
      expect(() => transport.preflight!(render, [sendable, PDF])).toThrow(PublishPreflightError);
      expect(() => transport.preflight!(render, [sendable])).not.toThrow();
      expect(() => transport.preflight!(render)).not.toThrow();
    },
  );
});

describe("publishing a draft whose LinkedIn version selects a document", () => {
  const xPublish = vi.fn<DirectTransport["publishNow"]>();
  const redditPublish = vi.fn<DirectTransport["publishNow"]>();
  const uploader = vi.fn<MediaUploader>();
  let dir: string;

  /** The real transport, connected without a credential. */
  const connected = (transport: DirectTransport, over: Partial<DirectTransport> = {}): DirectTransport => ({
    ...transport,
    connectStatus: () => Promise.resolve({ connected: true, accountId: "a", displayName: "Acme" }),
    ...over,
  });

  /** A file on this machine with no public URL yet, as a CLI or a composer hands it over. */
  function local(name: string, type: MediaAsset["type"], mimeType: string): MediaAsset {
    const file = path.join(dir, name);
    fs.writeFileSync(file, name);
    return { path: file, type, mimeType, size: 10 };
  }

  function draft(media: MediaAsset[], selections: Array<[Platform, number[]]>): Draft {
    return {
      id: "d1",
      createdAt: "2026-08-03T00:00:00.000Z",
      updatedAt: "2026-08-03T00:00:00.000Z",
      status: "draft",
      source: { text: "Here is our price list", hashtags: [], media },
      targets: selections.map(([platform]) => platform),
      renders: selections.map(([platform, mediaIndices]) => ({
        platform,
        content: "Here is our price list",
        title: "Prices",
        subreddit: "acme",
        mediaIndices,
      })),
    };
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "document-refusal-"));
    xPublish.mockReset().mockResolvedValue({ ref: "tweet-1" });
    redditPublish.mockReset().mockResolvedValue({ ref: "t3_1" });
    uploader.mockReset().mockImplementation((name) => Promise.resolve({ url: `https://cdn.example.com/${name}` }));
    vi.stubEnv("SOCIALMETA_TRANSPORT_OVERRIDES", JSON.stringify({ linkedin: "direct", twitter: "direct", reddit: "direct" }));
    resetTransports();
    invalidateConnectedAccounts();
    registerTransport(connected(linkedinTransport));
    registerTransport(connected(xTransport, { publishNow: xPublish }));
    registerTransport(connected(redditTransport, { publishNow: redditPublish, destinationRules: undefined }));
  });

  afterEach(() => {
    setMediaUploader(null);
    resetTransports();
    invalidateConnectedAccounts();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("sends the text to X when no uploader is wired, and fails LinkedIn alone", async () => {
    const d = draft([local("price-list.pdf", "document", "application/pdf")], [["linkedin", [0]], ["twitter", []]]);
    const result = await publishDraft(d, { now: true });

    expect(result.sent.map((s) => s.platform)).toEqual(["twitter"]);
    expect(xPublish).toHaveBeenCalledTimes(1);
    expect(d.status).toBe("published");
    expect(d.providerPostId).toContain("linkedin:failed");
    expect(d.lastError).toMatch(/^linkedin: .*documents are not supported/);
  });

  it("never uploads the document, and still uploads the image beside it", async () => {
    setMediaUploader(uploader);
    const d = draft(
      [local("price-list.pdf", "document", "application/pdf"), local("card.jpg", "image", "image/jpeg")],
      [["linkedin", [0, 1]], ["twitter", []]],
    );
    const result = await publishDraft(d, { now: true });

    expect(uploader.mock.calls.map(([name]) => name)).toEqual(["card.jpg"]);
    expect(d.source.media[0]!.url).toBeUndefined();
    // Uploaded although LinkedIn is refused: once the document is taken out, the image is what goes out.
    expect(d.source.media[1]!.url).toBe("https://cdn.example.com/card.jpg");
    expect(result.sent.map((s) => s.platform)).toEqual(["twitter"]);
  });

  it("sends the text to X when the image beside the document cannot be uploaded, and says so on LinkedIn", async () => {
    const media = () => [local("price-list.pdf", "document", "application/pdf"), local("card.jpg", "image", "image/jpeg")];
    const d = draft(media(), [["linkedin", [0, 1]], ["twitter", []]]);
    const result = await publishDraft(d, { now: true });

    expect(result.sent.map((s) => s.platform)).toEqual(["twitter"]);
    expect(d.providerPostId).toBe("linkedin:failed,twitter:tweet-1");
    expect(d.lastError).toMatch(/^linkedin: .*documents are not supported.* \| linkedin: no media uploader is wired, so card\.jpg /);

    // X needs the image too, so without it nothing goes out.
    xPublish.mockClear();
    const both = draft(media(), [["linkedin", [0, 1]], ["twitter", [1]]]);
    await expect(publishDraft(both, { now: true })).rejects.toThrow("no media uploader is wired");
    expect(xPublish).not.toHaveBeenCalled();
    expect(both.providerPostId).toBeUndefined();
  });

  it("uploads the document when another network's route takes the post", async () => {
    setMediaUploader(uploader);
    const d = draft([local("price-list.pdf", "document", "application/pdf")], [["linkedin", [0]], ["reddit", [0]]]);
    const result = await publishDraft(d, { now: true });

    expect(uploader).toHaveBeenCalledTimes(1);
    expect(result.sent.map((s) => s.platform)).toEqual(["reddit"]);
  });

  it("leaves a document on an aggregator's route as it was", async () => {
    setMediaUploader(uploader);
    const viaZernio = vi.fn(() => Promise.resolve({ ref: "z-1" }));
    registerAggregator({
      ...zernioAggregator,
      connectStatus: () => Promise.resolve({ connected: true, accountId: "z", displayName: "Zernio" }),
      publishNow: viaZernio,
    });
    vi.stubEnv("SOCIALMETA_TRANSPORT_OVERRIDES", JSON.stringify({ linkedin: "aggregator" }));
    await publishDraft(draft([local("price-list.pdf", "document", "application/pdf")], [["linkedin", [0]]]), { now: true });

    expect(uploader).toHaveBeenCalledTimes(1);
    expect(viaZernio).toHaveBeenCalledTimes(1);
  });

  it("keeps the route the files were chosen for when it is changed during the upload", async () => {
    const viaZernio = vi.fn(() => Promise.resolve({ ref: "z-1" }));
    registerAggregator({
      ...zernioAggregator,
      connectStatus: () => Promise.resolve({ connected: true, accountId: "z", displayName: "Zernio" }),
      publishNow: viaZernio,
    });
    setMediaUploader(
      uploader.mockImplementation((name) => {
        vi.stubEnv("SOCIALMETA_TRANSPORT_OVERRIDES", JSON.stringify({ linkedin: "aggregator" }));
        return Promise.resolve({ url: `https://cdn.example.com/${name}` });
      }),
    );
    const d = draft(
      [local("price-list.pdf", "document", "application/pdf"), local("card.jpg", "image", "image/jpeg")],
      [["linkedin", [0, 1]]],
    );
    await publishDraft(d, { now: true });

    expect(uploader.mock.calls.map(([name]) => name)).toEqual(["card.jpg"]);
    // Zernio would have posted without the document, which has no URL, and said nothing.
    expect(viaZernio).not.toHaveBeenCalled();
    expect(d.providerPostId).toBe("linkedin:failed");
    expect(d.lastError).toMatch(/^linkedin: .*documents are not supported/);
  });

  it("says at schedule time that LinkedIn cannot take the document, and schedules X without a word", async () => {
    const d = draft([PDF], [["linkedin", [0]], ["twitter", []]]);
    await publishDraft(d, { at: new Date(Date.now() + 3_600_000).toISOString() });

    expect(d.status).toBe("scheduled");
    expect(d.lastError).toMatch(/^linkedin: .*documents are not supported/);
    expect(d.lastError).not.toContain("twitter");
    // Still pending, so the draft goes out if the document is taken out before then.
    expect(d.providerPostId).toContain("linkedin:pending");
    expect(xPublish).not.toHaveBeenCalled();
  });
});
