// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * `social delete <id>` (scripts/social/delete.ts): one DELETE on the draft's
 * path-encoded URL, printed plainly or as JSON; a refusal surfaces as the
 * client's ApiError, carrying the API's own sentence. The client is stubbed.
 */
import { describe, it, expect, vi, beforeEach, type MockInstance } from "vitest";
import { Command } from "commander";
import { ApiError } from "../api.js";
import { registerDelete } from "../delete.js";

const OUT = { deleted: true, draftId: "d1", title: "Launch", mediaCount: 2, assetIds: ["a1", "a2"], linksDeleted: 1 };
const request = vi.fn();
let log: MockInstance<(...data: unknown[]) => void>;

function program() {
  const p = new Command().exitOverride();
  registerDelete(p, () => ({ baseUrl: "https://social.example.com", request }));
  return p;
}

beforeEach(() => {
  request.mockReset().mockResolvedValue(OUT);
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  log.mockClear();
});

describe("the delete command", () => {
  it("DELETEs the draft's path-encoded URL and says what was deleted", async () => {
    await program().parseAsync(["node", "social", "delete", "d1/x"]);
    expect(request).toHaveBeenCalledWith("DELETE", "/drafts/d1%2Fx");
    expect(log).toHaveBeenCalledWith(
      'deleted d1: "Launch", 2 media (a1, a2) now free for a new draft; 1 tracked link removed.',
    );
  });

  it("says untitled, no asset list and plural links when that is what came back", async () => {
    request.mockResolvedValue({ ...OUT, title: null, mediaCount: 0, assetIds: [], linksDeleted: 3 });
    await program().parseAsync(["node", "social", "delete", "d1"]);
    expect(log).toHaveBeenCalledWith('deleted d1: "untitled", 0 media now free for a new draft; 3 tracked links removed.');
  });

  it("prints JSON on --json", async () => {
    await program().parseAsync(["node", "social", "delete", "d1", "--json"]);
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual(OUT);
  });

  it("a refusal is the API's sentence, and nothing is printed as deleted", async () => {
    request.mockRejectedValue(new ApiError(409, { error: "This draft has an approval (1 approval row), so it is the owner's." }));
    await expect(program().parseAsync(["node", "social", "delete", "d1"])).rejects.toThrow(
      "HTTP 409: This draft has an approval (1 approval row), so it is the owner's.",
    );
    expect(log).not.toHaveBeenCalled();
  });
});
