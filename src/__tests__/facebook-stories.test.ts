// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

// Facebook Page Stories (PlatformRender.format "story"), against the mocked
// Meta client facebook-transport.test.ts uses.
vi.mock("../meta-graph.js", async (importActual) => {
  const actual = await importActual<typeof import("../meta-graph.js")>();
  return { ...actual, graphRequest: vi.fn(), metaCredentials: vi.fn(), ruploadHostedVideo: vi.fn() };
});

import { MetaGraphError, graphRequest, metaCredentials, ruploadHostedVideo } from "../meta-graph.js";
import { REEL_POLL, facebookTransport } from "../facebook-transport.js";
import { PublishPreflightError } from "../publish.js";
import { isUnknownOutcome } from "../retry.js";
import type { DirectPublishInput } from "../transport.js";
import type { MediaAsset, PlatformRender } from "../types.js";

const graphRequestMock = graphRequest as unknown as Mock;
const metaCredentialsMock = metaCredentials as unknown as Mock;
const ruploadMock = ruploadHostedVideo as unknown as Mock;

const CREDS = { appSecret: "app-secret-xyz", pageToken: "page-token-abc", pageId: "page-1" };
const AUTH = { accessToken: "page-token-abc", appSecret: "app-secret-xyz" };
const UPLOADED = { status: { uploading_phase: { status: "complete" } } };

function render(overrides: Partial<PlatformRender> = {}): PlatformRender {
  return { platform: "facebook", content: "hello", mediaIndices: [0], format: "story", ...overrides };
}

function image(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    path: "/tmp/card.jpg",
    type: "image",
    mimeType: "image/jpeg",
    size: 900_000,
    url: "https://cdn.example.com/card.jpg",
    altText: "a card",
    ...overrides,
  };
}

function clip(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    path: "clip.mp4",
    type: "video",
    mimeType: "video/mp4",
    size: 4_000_000,
    durationSec: 10,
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
  ruploadMock.mockReset().mockResolvedValue(undefined);
});

describe("facebook Page Stories: photo", () => {
  it("uploads the photo unpublished, then photo_stories with its id; no caption and no first comment", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ id: "photo-9" })
      .mockResolvedValueOnce({ success: true, post_id: "page-1_story-9" });

    const result = await facebookTransport.publishNow(input({ render: render({ firstComment: "more below" }) }));

    expect(result.ref).toBe("page-1_story-9:photo:photo-9");
    expect(result.warnings).toBeUndefined();
    expect(graphRequestMock).toHaveBeenNthCalledWith(1, "page-1/photos", {
      method: "POST",
      params: { url: "https://cdn.example.com/card.jpg", published: false, alt_text_custom: "a card" },
      ...AUTH,
    });
    expect(graphRequestMock).toHaveBeenNthCalledWith(2, "page-1/photo_stories", {
      method: "POST",
      params: { photo_id: "photo-9" },
      ...AUTH,
    });
    expect(graphRequestMock).toHaveBeenCalledTimes(2);
  });

  it("refuses when the unpublished upload returns no id, before anything is public", async () => {
    graphRequestMock.mockResolvedValueOnce({});
    await expect(facebookTransport.publishNow(input())).rejects.toThrow(/returned no id; nothing was published/);
    expect(graphRequestMock).toHaveBeenCalledTimes(1);
  });

  it("treats an accepted photo Story with no post_id as an unknown outcome, never a re-send", async () => {
    graphRequestMock.mockResolvedValueOnce({ id: "photo-9" }).mockResolvedValueOnce({ success: true });
    const err = await facebookTransport.publishNow(input()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MetaGraphError);
    expect(isUnknownOutcome(err)).toBe(true);
    expect((err as Error).message).toMatch(/photo Story was accepted/);
  });
});

describe("facebook Page Stories: video", () => {
  it("starts, uploads the hosted file, waits for the upload, then finishes and returns the post id", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ video_id: "v7", upload_url: "https://rupload.facebook.com/video-upload/v7" })
      .mockResolvedValueOnce(UPLOADED)
      .mockResolvedValueOnce({ success: true, post_id: "page-1_vstory-7" });

    const result = await facebookTransport.publishNow(
      input({ media: [clip({ mimeType: "video/quicktime", durationSec: undefined })] }),
    );

    expect(result.ref).toBe("page-1_vstory-7");
    expect(graphRequestMock).toHaveBeenNthCalledWith(1, "page-1/video_stories", {
      method: "POST",
      params: { upload_phase: "start" },
      ...AUTH,
    });
    expect(ruploadMock).toHaveBeenCalledWith("v7", "https://cdn.example.com/clip.mp4", AUTH);
    expect(graphRequestMock).toHaveBeenNthCalledWith(2, "v7", expect.objectContaining({ params: { fields: "status" } }));
    expect(graphRequestMock).toHaveBeenNthCalledWith(3, "page-1/video_stories", {
      method: "POST",
      params: { upload_phase: "finish", video_id: "v7" },
      ...AUTH,
    });
  });

  it("refuses a start that returns no video_id", async () => {
    graphRequestMock.mockResolvedValueOnce({});
    await expect(facebookTransport.publishNow(input({ media: [clip()] }))).rejects.toThrow(/returned no video_id/);
    expect(ruploadMock).not.toHaveBeenCalled();
  });

  it("throws before finish when the upload never completes, so nothing is published", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ video_id: "v8" })
      .mockResolvedValue({ status: { uploading_phase: { status: "in_progress" } } });
    vi.useFakeTimers();
    try {
      const pending = facebookTransport.publishNow(input({ media: [clip()] })).catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const err = await pending;
      expect((err as Error).message).toMatch(new RegExp(`still uploading after ${REEL_POLL.maxAttempts} status checks`));
    } finally {
      vi.useRealTimers();
    }
    expect((graphRequestMock.mock.calls as Array<[string, { params?: Record<string, unknown> }?]>).some(([, opts]) => opts?.params?.upload_phase === "finish")).toBe(false);
  });

  it("treats a finished video Story with no post_id as an unknown outcome", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ video_id: "v9" })
      .mockResolvedValueOnce(UPLOADED)
      .mockResolvedValueOnce({ success: true });
    const err = await facebookTransport.publishNow(input({ media: [clip()] })).catch((e: unknown) => e);
    expect(isUnknownOutcome(err)).toBe(true);
    expect((err as Error).message).toMatch(/video Story was accepted/);
  });
});

describe("facebook Page Stories: refused before any Graph call", () => {
  it.each([
    ["no media", []],
    ["two images", [image(), image({ path: "/tmp/b.jpg" })]],
    ["a document", [image({ type: "document", mimeType: "application/pdf" })]],
    ["an image with no url", [image({ url: undefined })]],
    ["a webm video", [clip({ mimeType: "video/webm" })]],
    ["a 2-second video", [clip({ durationSec: 2 })]],
    ["a 61-second video", [clip({ durationSec: 61 })]],
  ])("%s", async (_label, media) => {
    await expect(facebookTransport.publishNow(input({ media: media as MediaAsset[] }))).rejects.toThrow(
      PublishPreflightError,
    );
    expect(metaCredentialsMock).not.toHaveBeenCalled();
    expect(graphRequestMock).not.toHaveBeenCalled();
  });

  it("accepts a 60-second video", async () => {
    graphRequestMock
      .mockResolvedValueOnce({ video_id: "v1" })
      .mockResolvedValueOnce(UPLOADED)
      .mockResolvedValueOnce({ post_id: "p1" });
    await expect(facebookTransport.publishNow(input({ media: [clip({ durationSec: 60 })] }))).resolves.toMatchObject({
      ref: "p1",
    });
  });
});
