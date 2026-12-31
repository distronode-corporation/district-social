// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { trimLeading, trimLineEnds, trimTrailing } from "../trim.js";

/**
 * Property tests for trim.ts: each helper gives exactly the output of the regex it
 * replaced, for any string. trim.test.ts checks the same on a fixed list of samples, and
 * pins the speed.
 */

/** A run of one character that a trim removes or stops at. */
const run = fc
  .tuple(fc.constantFrom(..."/.,;:!? \t\n\rx"), fc.integer({ min: 1, max: 5 }))
  .map(([char, times]) => char.repeat(times));

/** Mostly such runs, in any order, with arbitrary text between them. */
const text = fc
  .array(fc.oneof({ weight: 4, arbitrary: run }, { weight: 1, arbitrary: fc.string({ unit: "binary" }) }), { maxLength: 12 })
  .map((parts) => parts.join(""));

const RUNS = { numRuns: 500 };

describe("trim property tests", () => {
  it("trimTrailing equals /[.,;:!?]+$/ and /\\/+$/ for any string", () => {
    fc.assert(
      fc.property(text, (s) => {
        expect(trimTrailing(s, ".,;:!?")).toBe(s.replace(/[.,;:!?]+$/, ""));
        expect(trimTrailing(s, "/")).toBe(s.replace(/\/+$/, ""));
      }),
      RUNS,
    );
  });

  it("trimLeading after trimTrailing equals /^\\/+|\\/+$/g for any string", () => {
    fc.assert(
      fc.property(text, (s) => {
        expect(trimLeading(s, "/")).toBe(s.replace(/^\/+/, ""));
        expect(trimLeading(trimTrailing(s, "/"), "/")).toBe(s.replace(/^\/+|\/+$/g, ""));
      }),
      RUNS,
    );
  });

  it("trimLineEnds equals /[ \\t]+\\n/g for any string", () => {
    fc.assert(
      fc.property(text, (s) => {
        expect(trimLineEnds(s)).toBe(s.replace(/[ \t]+\n/g, "\n"));
      }),
      RUNS,
    );
  });
});
