// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { expect } from "vitest";

// Vitest's asymmetric matchers are typed `any`, so one placed in an object
// literal is an unsafe `any` assignment. These are the same matchers, typed
// `unknown`: what `toEqual` and its kin accept, and nothing more.

/** `expect.stringContaining(text)`. */
export function stringContaining(text: string): unknown {
  return expect.stringContaining(text);
}

/** `expect.stringMatching(pattern)`. */
export function stringMatching(pattern: string | RegExp): unknown {
  return expect.stringMatching(pattern);
}

/** `expect.objectContaining(sample)`. */
export function objectContaining(sample: Record<string, unknown>): unknown {
  return expect.objectContaining(sample);
}

/** `expect.any(type)`. */
export function anyOf(type: abstract new (...args: never[]) => unknown): unknown {
  return expect.any(type);
}
