// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * QA for a Story render (PlatformRender.format "story"): the caption rules are
 * skipped because no caption is sent, a Story must carry exactly one image or
 * one video, only Instagram and Facebook take one, and a first comment on a
 * Story is flagged as never going out.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../claude.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude.js")>()),
  genJson: vi.fn(),
}));

import { channelRuleChecks, deterministicChecks, isTextFixable } from "../qa.js";
import type { ChannelRulesSnapshot } from "../channel-rules.js";
import type { Draft, MediaAsset, Platform, PlatformRender } from "../types.js";

const IMAGE: MediaAsset = {
  path: "card.jpg",
  type: "image",
  mimeType: "image/jpeg",
  size: 100_000,
  url: "https://cdn.example.com/card.jpg",
  altText: "a card",
};
const DOC: MediaAsset = { path: "a.pdf", type: "document", mimeType: "application/pdf", size: 1000 };

function draftWith(renders: PlatformRender[], media: MediaAsset[] = [IMAGE]): Draft {
  return {
    id: "d1",
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
    status: "draft",
    source: { text: "source", hashtags: [], media },
    targets: renders.map((r) => r.platform),
    renders,
  };
}

function story(platform: Platform, extra: Partial<PlatformRender> = {}): PlatformRender {
  return { platform, content: "x", mediaIndices: [0], format: "story", ...extra };
}

const codes = (draft: Draft, platform: Platform) =>
  deterministicChecks(draft)
    .filter((i) => i.platform === platform)
    .map((i) => i.code);

const LONG_TAGGED = `${"word ".repeat(600)} ${Array.from({ length: 40 }, (_, i) => `#tag${i}`).join(" ")}`;

describe("QA on a Story", () => {
  it("skips the caption rules (length, truncation, hashtags) that a feed post with the same text fails", () => {
    const feed = codes(draftWith([story("instagram", { content: LONG_TAGGED, format: undefined })]), "instagram");
    expect(feed).toEqual(expect.arrayContaining(["hashtag-cap"]));
    expect(feed.some((c) => c === "over-limit" || c === "truncation")).toBe(true);

    const asStory = codes(draftWith([story("instagram", { content: LONG_TAGGED })]), "instagram");
    for (const c of ["hashtag-cap", "hashtag-heavy", "truncation", "over-limit"]) expect(asStory).not.toContain(c);
    expect(asStory).not.toContain("story-media");
    expect(asStory).not.toContain("story-unsupported");
  });

  it("skips the live vendor length too", () => {
    const snap: ChannelRulesSnapshot = {
      fetchedAt: "2026-11-27T00:00:00.000Z",
      channels: { facebook: { platform: "facebook", maxLength: 5 } },
    };
    const vendor = (r: PlatformRender) =>
      channelRuleChecks(draftWith([r]), snap).filter((i) => i.code === "vendor-length");
    expect(vendor(story("facebook", { content: "far too long", format: undefined }))).toHaveLength(1);
    expect(vendor(story("facebook", { content: "far too long" }))).toHaveLength(0);
  });

  it.each([
    ["no media", [] as number[], [IMAGE]],
    ["two media", [0, 1], [IMAGE, IMAGE]],
    ["a document", [0], [DOC]],
  ])("fails story-media with %s", (_label, indices, media) => {
    expect(codes(draftWith([story("facebook", { mediaIndices: indices })], media), "facebook")).toContain(
      "story-media",
    );
  });

  it("fails story-unsupported on a platform with no Story publishing", () => {
    expect(codes(draftWith([story("linkedin")]), "linkedin")).toContain("story-unsupported");
  });

  it("flags a first comment on a Story as never going out, even where comments publish", () => {
    const issues = deterministicChecks(draftWith([story("instagram", { firstComment: "link below" })]));
    const hit = issues.find((i) => i.code === "first-comment-unpublished");
    expect(hit?.message).toMatch(/Story takes no comments/);
    expect(hit?.fix).toMatch(/A Story publishes no text: clear the first comment, or put this copy in a feed render/);
    const feed = deterministicChecks(draftWith([story("instagram", { firstComment: "link", format: undefined })]));
    expect(feed.some((i) => i.code === "first-comment-unpublished")).toBe(false);
  });

  it.each(["instagram", "facebook"] as const)("fails a %s Story video under 3 s or over 60 s, and passes 3 s, 60 s and an unknown length", (platform) => {
    const clip = (durationSec?: number): MediaAsset => ({
      path: "clip.mp4",
      type: "video",
      mimeType: "video/mp4",
      size: 4_000_000,
      url: "https://cdn.example.com/clip.mp4",
      ...(durationSec === undefined ? {} : { durationSec }),
    });
    const over = deterministicChecks(draftWith([story(platform)], [clip(61)])).find((i) => i.code === "story-video-length");
    expect(over).toMatchObject({ severity: "fail", platform });
    expect(over?.message).toMatch(/runs 3 to 60s, and this one runs 61s/);
    expect(codes(draftWith([story(platform)], [clip(2)]), platform)).toContain("story-video-length");
    for (const ok of [clip(3), clip(60), clip()]) {
      expect(codes(draftWith([story(platform)], [ok]), platform)).not.toContain("story-video-length");
    }
    // A feed render of the same 61 s video is not a Story.
    expect(codes(draftWith([story(platform, { format: undefined })], [clip(61)]), platform)).not.toContain("story-video-length");
  });

  it("keeps the story findings away from the text rewrite", () => {
    const long: MediaAsset = { path: "c.mp4", type: "video", mimeType: "video/mp4", size: 1, url: "https://cdn.example.com/c.mp4", durationSec: 61 };
    const issues = [
      ...deterministicChecks(draftWith([story("linkedin")])),
      ...deterministicChecks(draftWith([story("facebook", { mediaIndices: [] })])),
      ...deterministicChecks(draftWith([story("instagram")], [long])),
    ].filter((i) => i.code.startsWith("story-"));
    expect(issues.map((i) => i.code).sort()).toEqual(["story-media", "story-unsupported", "story-video-length"]);
    for (const i of issues) expect(isTextFixable(i)).toBe(false);
  });
});
