// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { blueskyTransport } from "../bluesky-transport.js";
import { facebookTransport } from "../facebook-transport.js";
import { instagramTransport } from "../instagram-transport.js";
import { linkedinTransport } from "../linkedin-transport.js";
import { pinterestTransport } from "../pinterest-transport.js";
import { PublishPreflightError } from "../publish.js";
import { threadsTransport } from "../threads-transport.js";
import { tiktokTransport } from "../tiktok-transport.js";
import type { DirectTransport } from "../transport.js";
import type { MediaAsset } from "../types.js";
import { xTransport } from "../x-transport.js";
import { youtubeTransport } from "../youtube-transport.js";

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
});
