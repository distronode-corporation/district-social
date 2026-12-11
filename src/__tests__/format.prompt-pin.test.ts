// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../claude.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude.js")>()),
  genJson: vi.fn(() => Promise.resolve({ renders: [] })),
}));

import { genJson } from "../claude.js";
import { formatPost } from "../format.js";
import { ALL_PLATFORMS, type MediaAsset, type SourcePost } from "../types.js";

/**
 * ⛔ THE FORMATTER'S PROMPT, PINNED AS TEXT BESIDE THE CODE THAT BUILDS IT.
 *
 * Every input to the formatPost prompt lives in format.ts (the role, the rules,
 * the output contract, the JSON schema) or specs.ts (each platform's limits and
 * notes, through specBlock). The brand pack's verdict corpus hashes the same
 * prompt, but it sits under brand-pack/ and was red on main for two commits
 * that changed only these files (a2d7455a0, f40c4b957), because nothing beside
 * them failed. This pin fails in the formatter's own tests instead, with a text
 * diff that names the line that moved.
 *
 * A deliberate prompt change updates this snapshot in the same commit
 * (`npx vitest run -u` on this file) AND the brand pack's
 * `verdict-corpus.prompts.json`, which hashes the branded form of it.
 */

const MEDIA: MediaAsset[] = [
  { path: "/tmp/photo.jpg", type: "image", mimeType: "image/jpeg", size: 1000, width: 1080, height: 1350, altText: "A phone on a desk" },
  { path: "/tmp/clip.mp4", type: "video", mimeType: "video/mp4", size: 5000, width: 1080, height: 1920, durationSec: 30 },
];

const SOURCE: SourcePost = {
  text: "We shipped a thing.",
  title: "A thing, shipped",
  hashtags: ["#launch", "#smallbusiness"],
  link: "https://example.com/launch",
  notes: "Keep it plain.",
  media: MEDIA,
};

describe("the formatPost prompt (format.ts and specs.ts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Cleared by prefix, then re-asserted by name, as the verdict corpus does.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("SOCIALMETA_")) vi.stubEnv(key, "");
    }
    vi.stubEnv("SOCIALMETA_TIMEZONE", "America/Toronto");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The prompt and schema of one formatPost call for every platform, with no brand and no live rules. */
  async function sent(): Promise<{ prompt: string; schema: unknown }> {
    // The empty mocked answer makes the formatter throw after the prompt is sent.
    await expect(formatPost(structuredClone(SOURCE), [...ALL_PLATFORMS], "keep it short", null)).rejects.toThrow(/no render/);
    const calls = vi.mocked(genJson).mock.calls;
    expect(calls).toHaveLength(1);
    const [prompt, options] = calls[0]!;
    return { prompt, schema: (options as { schema: unknown }).schema };
  }

  it("sends every platform's rules, so the pin covers all of specs.ts", async () => {
    const { prompt } = await sent();
    for (const platform of ALL_PLATFORMS) expect(prompt).toContain(platform);
  });

  it("sends the recorded prompt text", async () => {
    const { prompt } = await sent();
    await expect(prompt.endsWith("\n") ? prompt : `${prompt}\n`).toMatchFileSnapshot("./__snapshots__/format.prompt.txt");
  });

  it("sends the recorded output schema", async () => {
    const { schema } = await sent();
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot("./__snapshots__/format.schema.json");
  });
});
