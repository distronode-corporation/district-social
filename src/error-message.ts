// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * The message of an unknown thrown value, for logs and vendor-error wrapping.
 *
 * An Error gives its message, a string is returned as is, an object with a
 * `message` field gives `String(message)`, and anything else falls through to
 * `String(value)`.
 *
 * The object case is why this exists: the inline
 * `err instanceof Error ? err.message : String(err)` it replaces logged a
 * plain-object rejection such as `{ message: "rate limited" }` as
 * "[object Object]".
 */
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}
