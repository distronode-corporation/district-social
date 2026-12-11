// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

/**
 * The custom thumbnail (thumbnails.set) and the synthetic-media disclosure
 * (status.containsSyntheticMedia). The vendor half is tested against a stubbed
 * global fetch answering real Response objects, the transport half end to end
 * through the same stub, so the thumbnail's refusal is the exact 403 body
 * YouTube returns for a channel not verified for custom thumbnails.
 */

import { insertVideo, setThumbnail, setYouTubeTokenResolver, YouTubeError } from "../youtube.js";
import { youtubeTransport } from "../youtube-transport.js";
import type { DirectPublishInput } from "../transport.js";
import type { MediaAsset, PlatformRender } from "../types.js";

const TOKEN = "test-access-token";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";
const THUMB_URL = "https://www.googleapis.com/upload/youtube/v3/thumbnails/set";

/** YouTube's answer to thumbnails.set on a channel without custom-thumbnail rights. */
const UNVERIFIED_BODY = JSON.stringify({
  error: {
    code: 403,
    message: "The authenticated user doesn't have permissions to upload and set custom video thumbnails.",
    errors: [{ message: "The authenticated user doesn't have permissions to upload and set custom video thumbnails.", domain: "youtube.thumbnail", reason: "forbidden" }],
  },
});

const fetchMock = (): Mock => fetch as unknown as Mock;

function video(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return { path: "/c.mp4", type: "video", mimeType: "video/mp4", size: 4, url: "https://cdn.example.com/c.mp4", ...overrides };
}

function image(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return { path: "/t.jpg", type: "image", mimeType: "image/jpeg", size: 3, url: "https://cdn.example.com/t.jpg", ...overrides };
}

function input(render: Partial<PlatformRender>, media: MediaAsset[]): DirectPublishInput {
  return {
    render: { platform: "youtube", content: "Launch day", title: "Launch", mediaIndices: [], ...render },
    media,
    draftId: "d1",
    destination: { title: "Launch" },
  };
}

/** Routes the stubbed fetch by URL: media bytes, the resumable session, the PUT, and thumbnails.set. */
function routeFetch(thumb: () => Response): void {
  fetchMock().mockImplementation((url: string, init?: RequestInit) => {
    if (url.startsWith("https://cdn.example.com/")) return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    if (url.startsWith(`${UPLOAD_URL}?uploadType=resumable`)) {
      return Promise.resolve(new Response(null, { status: 200, headers: { location: `${UPLOAD_URL}?upload_id=u1` } }));
    }
    if (url === `${UPLOAD_URL}?upload_id=u1` && init?.method === "PUT") {
      return Promise.resolve(new Response(JSON.stringify({ id: "vid-1", status: { privacyStatus: "public" } }), { status: 201 }));
    }
    if (url.startsWith(THUMB_URL)) return Promise.resolve(thumb());
    return Promise.reject(new Error(`unexpected fetch ${url}`));
  });
}

function initBody(): { status: Record<string, unknown> } {
  const call = fetchMock().mock.calls.find(([u]) => String(u).includes("uploadType=resumable"));
  return JSON.parse((call![1] as RequestInit).body as string) as { status: Record<string, unknown> };
}

function thumbCalls(): unknown[][] {
  return fetchMock().mock.calls.filter(([u]) => String(u).startsWith(THUMB_URL));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  setYouTubeTokenResolver(() => Promise.resolve(TOKEN));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("setThumbnail", () => {
  it("POSTs the image bytes to thumbnails.set with the video id, bearer token and content type", async () => {
    fetchMock().mockResolvedValue(new Response(JSON.stringify({ kind: "youtube#thumbnailSetResponse", items: [] })));
    const bytes = new Uint8Array([7, 8]);
    await setThumbnail("vid-1", bytes, "image/png");
    const [url, init] = fetchMock().mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${THUMB_URL}?videoId=vid-1`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, "Content-Type": "image/png" });
    expect(init.body).toBe(bytes);
  });

  it("throws a YouTubeError carrying the vendor's status on a refusal", async () => {
    fetchMock().mockResolvedValue(new Response(UNVERIFIED_BODY, { status: 403 }));
    const err = await setThumbnail("vid-1", new Uint8Array([1]), "image/jpeg").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(YouTubeError);
    expect((err as YouTubeError).status).toBe(403);
    expect((err as YouTubeError).message).toMatch(/custom video thumbnails/);
  });
});

describe("insertVideo containsSyntheticMedia", () => {
  it("sends status.containsSyntheticMedia true only when asked", async () => {
    routeFetch(() => new Response("{}"));
    const base = { title: "t", categoryId: "28", privacyStatus: "public" as const, videoBytes: new Uint8Array([1]), mimeType: "video/mp4" };
    await insertVideo({ ...base, containsSyntheticMedia: true });
    expect(initBody().status).toEqual({ privacyStatus: "public", containsSyntheticMedia: true });
    fetchMock().mockClear();
    await insertVideo({ ...base, containsSyntheticMedia: false });
    expect(initBody().status).toEqual({ privacyStatus: "public" });
  });
});

describe("youtube transport: synthetic media and thumbnail", () => {
  it("discloses a Veo clip as synthetic media and leaves an ordinary clip undisclosed", async () => {
    routeFetch(() => new Response("{}"));
    await youtubeTransport.publishNow(input({}, [video({ aiGenerated: true })]));
    expect(initBody().status.containsSyntheticMedia).toBe(true);
    fetchMock().mockClear();
    await youtubeTransport.publishNow(input({}, [video()]));
    expect(initBody().status).not.toHaveProperty("containsSyntheticMedia");
  });

  it("does not call thumbnails.set when the render did not ask for a thumbnail", async () => {
    routeFetch(() => new Response("{}"));
    const result = await youtubeTransport.publishNow(input({}, [video(), image()]));
    expect(result).toEqual({ ref: "vid-1", url: "https://www.youtube.com/watch?v=vid-1" });
    expect(thumbCalls()).toHaveLength(0);
  });

  it("sets the render's first JPEG or PNG image as the thumbnail after the upload", async () => {
    routeFetch(() => new Response(JSON.stringify({ items: [] })));
    const result = await youtubeTransport.publishNow(
      input({ youtubeThumbnail: true }, [video(), image({ type: "gif", mimeType: "image/gif" }), image({ mimeType: "image/webp" }), image()]),
    );
    expect(result).toEqual({ ref: "vid-1", url: "https://www.youtube.com/watch?v=vid-1" });
    const calls = thumbCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(`${THUMB_URL}?videoId=vid-1`);
    expect((calls[0][1] as RequestInit).headers).toMatchObject({ "Content-Type": "image/jpeg" });
  });

  it("publishes anyway, with a warning, when the channel is not verified for custom thumbnails (403)", async () => {
    routeFetch(() => new Response(UNVERIFIED_BODY, { status: 403 }));
    const result = await youtubeTransport.publishNow(input({ youtubeThumbnail: true }, [video(), image()]));
    expect(result.ref).toBe("vid-1");
    expect(result.url).toBe("https://www.youtube.com/watch?v=vid-1");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0]).toMatch(/custom thumbnail not set.*403/);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/custom thumbnail not set on published video vid-1/));
  });

  it("publishes anyway, with a warning, when the thumbnail image cannot be fetched", async () => {
    routeFetch(() => new Response("{}"));
    const routed = fetchMock().getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock().mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith("/t.jpg") ? new Response("gone", { status: 404 }) : routed(url, init),
    );
    const result = await youtubeTransport.publishNow(input({ youtubeThumbnail: true }, [video(), image()]));
    expect(result.ref).toBe("vid-1");
    expect(result.warnings![0]).toMatch(/failed to fetch media asset \(404\)/);
    expect(thumbCalls()).toHaveLength(0);
  });

  it("publishes anyway, with a warning, when the render has no usable image", async () => {
    routeFetch(() => new Response("{}"));
    const result = await youtubeTransport.publishNow(
      input({ youtubeThumbnail: true }, [video(), image({ url: undefined }), image({ mimeType: "image/webp" })]),
    );
    expect(result.ref).toBe("vid-1");
    expect(result.warnings![0]).toMatch(/no JPEG or PNG image with a URL/);
    expect(thumbCalls()).toHaveLength(0);
  });
});
