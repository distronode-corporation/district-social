// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

// Instagram Stories (PlatformRender.format "story"), against a mocked
// graphRequest/metaCredentials exactly as instagram-transport.test.ts does.
vi.mock("../meta-graph.js", async (importActual) => {
  const actual = await importActual<typeof import("../meta-graph.js")>();
  return { ...actual, graphRequest: vi.fn(), metaCredentials: vi.fn() };
});

import { graphRequest, metaCredentials } from "../meta-graph.js";
import { instagramTransport } from "../instagram-transport.js";
import { PublishPreflightError } from "../publish.js";
import type { DirectPublishInput } from "../transport.js";
import type { MediaAsset, PlatformRender } from "../types.js";
import { objectContaining } from "./helpers/matchers.js";

const graphRequestMock = graphRequest as unknown as Mock;
const metaCredentialsMock = metaCredentials as unknown as Mock;

const CREDS = { appSecret: "app-secret-xyz", pageToken: "page-token-abc", pageId: "page-1", igUserId: "ig-user-1" };

function render(overrides: Partial<PlatformRender> = {}): PlatformRender {
  return { platform: "instagram", content: "caption copy", mediaIndices: [0], format: "story", ...overrides };
}

function image(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    path: "/tmp/photo.jpg",
    type: "image",
    mimeType: "image/jpeg",
    size: 900_000,
    url: "https://cdn.example.com/photo.jpg",
    altText: "a photo",
    ...overrides,
  };
}

function clip(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    path: "clip.mp4",
    type: "video",
    mimeType: "video/mp4",
    size: 4_000_000,
    durationSec: 8,
    url: "https://cdn.example.com/clip.mp4",
    ...overrides,
  };
}

function input(overrides: Partial<DirectPublishInput> = {}): DirectPublishInput {
  return { render: render(), media: [image()], draftId: "draft-1", destination: {}, ...overrides };
}

beforeEach(() => {
  graphRequestMock.mockReset();
  metaCredentialsMock.mockReset();
  metaCredentialsMock.mockResolvedValue(CREDS);
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no real network calls allowed in this suite"))));
});

describe("instagram Stories", () => {
  it("publishes one image as a STORIES container with no caption, and sends no first comment", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ id: "story-container-1" })
      .mockResolvedValueOnce({ status_code: "FINISHED" })
      .mockResolvedValueOnce({ id: "story-media-1" })
      .mockResolvedValueOnce({ permalink: "https://www.instagram.com/stories/acme/1/" });

    const result = await instagramTransport.publishNow(input({ render: render({ firstComment: "link in bio" }) }));

    expect(result).toEqual({ ref: "story-media-1", url: "https://www.instagram.com/stories/acme/1/" });
    expect(graphRequestMock).toHaveBeenNthCalledWith(
      1,
      "ig-user-1/media",
      expect.objectContaining({ method: "POST", params: { media_type: "STORIES", image_url: "https://cdn.example.com/photo.jpg" } }),
    );
    expect(graphRequestMock).toHaveBeenNthCalledWith(
      2,
      "story-container-1",
      expect.objectContaining({ params: { fields: "status_code,status" } }),
    );
    expect(graphRequestMock).toHaveBeenNthCalledWith(
      3,
      "ig-user-1/media_publish",
      expect.objectContaining({ params: { creation_id: "story-container-1" } }),
    );
    expect(graphRequestMock).toHaveBeenCalledTimes(4);
    expect(graphRequestMock.mock.calls.some(([path]) => String(path).endsWith("/comments"))).toBe(false);
  });

  it.each([
    ["a disclosed AI video", { aiGenerated: true }, true],
    ["an ordinary video", {}, undefined],
  ])("publishes %s as a STORIES video container", async (_label, extra, flag) => {
    graphRequestMock
      .mockResolvedValueOnce({ id: "story-container-2" })
      .mockResolvedValueOnce({ status_code: "IN_PROGRESS" })
      .mockResolvedValueOnce({ status_code: "FINISHED" })
      .mockResolvedValueOnce({ id: "story-media-2" })
      .mockResolvedValueOnce({ permalink: "https://www.instagram.com/stories/acme/2/" });
    vi.useFakeTimers();
    try {
      const pending = instagramTransport.publishNow(input({ media: [{ ...clip(), ...extra } as MediaAsset] }));
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ ref: "story-media-2" });
    } finally {
      vi.useRealTimers();
    }
    expect(graphRequestMock).toHaveBeenNthCalledWith(
      1,
      "ig-user-1/media",
      expect.objectContaining({
        params: { media_type: "STORIES", video_url: "https://cdn.example.com/clip.mp4", is_ai_generated: flag },
      }),
    );
  });

  it.each([
    ["no media", []],
    ["two images", [image(), image({ path: "/tmp/b.jpg" })]],
    ["an image and a document", [image(), image({ type: "document", mimeType: "application/pdf" })]],
  ])("refuses a Story with %s before any Graph call", async (_label, media) => {
    await expect(instagramTransport.publishNow(input({ media: media as MediaAsset[] }))).rejects.toThrow(
      PublishPreflightError,
    );
    expect(metaCredentialsMock).not.toHaveBeenCalled();
    expect(graphRequestMock).not.toHaveBeenCalled();
  });

  it("refuses a Story video over 60 seconds before any Graph call, and takes one at exactly 60", async () => {
    await expect(instagramTransport.publishNow(input({ media: [clip({ durationSec: 61 })] }))).rejects.toThrow(
      /Instagram Stories run at most 60s per video/,
    );
    expect(graphRequestMock).not.toHaveBeenCalled();
    // At exactly 60 the preflight passes and the container create is reached.
    graphRequestMock.mockRejectedValueOnce(new Error("graph reached"));
    await expect(instagramTransport.publishNow(input({ media: [clip({ durationSec: 60 })] }))).rejects.toThrow(
      "graph reached",
    );
    expect(graphRequestMock).toHaveBeenCalledWith("ig-user-1/media", expect.anything());
  });

  it("refuses a Story video with other media, by the Reel rule, before any Graph call", async () => {
    await expect(instagramTransport.publishNow(input({ media: [clip(), image()] }))).rejects.toThrow(
      PublishPreflightError,
    );
    expect(graphRequestMock).not.toHaveBeenCalled();
  });

  it("without the format, one image still publishes as a feed post with its caption", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ id: "c-1" })
      .mockResolvedValueOnce({ status_code: "FINISHED" })
      .mockResolvedValueOnce({ id: "m-1" })
      .mockResolvedValueOnce({ permalink: "https://www.instagram.com/p/x/" });
    await instagramTransport.publishNow(input({ render: render({ format: undefined }) }));
    expect(graphRequestMock).toHaveBeenNthCalledWith(
      1,
      "ig-user-1/media",
      objectContaining({ params: objectContaining({ caption: "caption copy" }) }),
    );
  });
});
