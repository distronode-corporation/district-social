// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";

/**
 * The zernio.ts client's sparse-answer and failure branches, against a mocked
 * `fetch`. zernio-aggregator.test.ts drives the happy paths through the
 * aggregator; this pins what each call returns or throws when the vendor
 * answers with less than the documented shape.
 */

import {
  ZernioError,
  setZernioTokenResolver,
  listAccounts,
  createPost,
  getPost,
  listRedditFlairs,
} from "../zernio.js";
import { isUnknownOutcome } from "../http/retry.js";

function response(status: number, text: string, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: () => Promise.resolve(text),
  } as unknown as Response;
}

let fetchMock: Mock;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  setZernioTokenResolver(() => Promise.resolve("sk_test"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  setZernioTokenResolver(null);
});

describe("token resolver", () => {
  it("refuses with a status-0 ZernioError, before any request, when no resolver is wired", async () => {
    setZernioTokenResolver(null);
    const err = (await listAccounts().catch((e: unknown) => e)) as ZernioError;
    expect(err).toBeInstanceOf(ZernioError);
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/no Zernio token resolver/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("empty and sparse answers", () => {
  it("refuses an empty 200 body rather than reading it as no connected accounts", async () => {
    fetchMock.mockResolvedValue(response(200, ""));
    await expect(listAccounts()).rejects.toThrow(/zernio GET \/accounts: unexpected response shape at \(body\): expected an object, got null/);
  });

  it("reads a body with no accounts key as no accounts", async () => {
    fetchMock.mockResolvedValue(response(200, "{}"));
    await expect(listAccounts()).resolves.toEqual([]);
  });

  it("reads a flairs answer with no flairs key as none", async () => {
    fetchMock.mockResolvedValue(response(200, "{}"));
    await expect(listRedditFlairs("acc_1", "smallbusiness")).resolves.toEqual([]);
  });

  it("returns an empty post, not a crash, for a create that answered 200 with no body", async () => {
    // The aggregator turns a missing _id into its "may be LIVE" error; this layer
    // must hand it something to inspect rather than throwing on null.
    fetchMock.mockResolvedValue(response(200, ""));
    await expect(createPost({ content: "x", platforms: [] })).resolves.toEqual({});
  });

  it("unwraps a bare post that has no {post} envelope", async () => {
    fetchMock.mockResolvedValue(response(200, JSON.stringify({ _id: "zp_1", status: "published" })));
    await expect(getPost("zp_1")).resolves.toMatchObject({ _id: "zp_1" });
  });
});

describe("⛔ a create whose answer cannot be read is an unknown outcome, never a refusal", () => {
  // The post may be live. Read as a refusal, the publish ring would send it again.
  const create = async () => (await createPost({ content: "x", platforms: [] }).catch((e: unknown) => e)) as ZernioError;

  it("a 2xx that is not JSON", async () => {
    fetchMock.mockResolvedValue(response(200, "<!DOCTYPE html><html>"));
    const err = await create();
    expect(err).toBeInstanceOf(ZernioError);
    expect(err).toMatchObject({ status: 0, code: "NON_JSON_200" });
    expect(isUnknownOutcome(err)).toBe(true);
  });

  it("a connection that drops while the body is read", async () => {
    fetchMock.mockResolvedValue({ ...response(200, ""), text: () => Promise.reject(new TypeError("terminated")) });
    const err = await create();
    expect(err).toBeInstanceOf(ZernioError);
    expect(err).toMatchObject({ status: 0, message: "terminated" });
    expect(isUnknownOutcome(err)).toBe(true);
  });

  it("no answer at all, in the words every client uses", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const err = await create();
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/^Zernio POST \/posts: no response after \d+s /);
    expect(isUnknownOutcome(err)).toBe(true);
  });

  it("but not a read with such an answer, which sent no post", async () => {
    fetchMock.mockResolvedValue(response(200, "<!DOCTYPE html><html>"));
    const err = (await listAccounts().catch((e: unknown) => e)) as ZernioError;
    expect(err).toMatchObject({ status: 200, code: "NON_JSON_200" });
    expect(isUnknownOutcome(err)).toBe(false);
  });

  it("nor a refusal whose body cannot be read, which keeps its status and Retry-After", async () => {
    fetchMock.mockResolvedValue({ ...response(429, "", { "retry-after": "7" }), text: () => Promise.reject(new TypeError("terminated")) });
    const err = await create();
    expect(err).toMatchObject({ status: 429, message: "terminated" });
    expect(err.retryAfter).toBeDefined();
    expect(isUnknownOutcome(err)).toBe(false);
  });

  it("while a refusal stays a refusal", async () => {
    fetchMock.mockResolvedValue(response(400, "{}"));
    expect(isUnknownOutcome(await create())).toBe(false);
  });
});

describe("error messages on a non-2xx", () => {
  it("uses the raw body when it is not JSON", async () => {
    fetchMock.mockResolvedValue(response(502, "Bad Gateway"));
    const err = (await listAccounts().catch((e: unknown) => e)) as ZernioError;
    expect(err.message).toBe("Bad Gateway");
    expect(err.status).toBe(502);
  });

  it("falls back to the status when the body is empty, and carries Retry-After", async () => {
    fetchMock.mockResolvedValue(response(429, "", { "retry-after": "30" }));
    const err = (await listAccounts().catch((e: unknown) => e)) as ZernioError;
    expect(err.message).toBe("Zernio 429");
    expect(err.retryAfter).toBe("30");
    expect(err.code).toBeUndefined();
  });

  it("uses the raw JSON text when the error envelope has no error string", async () => {
    fetchMock.mockResolvedValue(response(400, JSON.stringify({ code: "invalid_field_value" })));
    const err = (await listAccounts().catch((e: unknown) => e)) as ZernioError;
    expect(err.message).toBe('{"code":"invalid_field_value"}');
    expect(err.code).toBe("invalid_field_value");
  });
});

describe("ZernioError.retryable", () => {
  it("is true for a rate limit and any 5xx, false for a 4xx decision and a status-0 failure", () => {
    expect(new ZernioError("x", 429).retryable).toBe(true);
    expect(new ZernioError("x", 500).retryable).toBe(true);
    expect(new ZernioError("x", 503).retryable).toBe(true);
    expect(new ZernioError("x", 400).retryable).toBe(false);
    expect(new ZernioError("x", 0).retryable).toBe(false);
  });
});
