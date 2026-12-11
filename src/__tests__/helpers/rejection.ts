// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

/**
 * What `promise` rejects with, typed as `type`. The test fails when the promise
 * resolves, or rejects with something that is not a `type`.
 */
export async function rejectionOf<E>(
  promise: Promise<unknown>,
  type: abstract new (...args: never[]) => E,
): Promise<E> {
  try {
    await promise;
  } catch (err: unknown) {
    if (err instanceof type) return err;
    throw new Error(`expected a ${type.name} rejection`, { cause: err });
  }
  throw new Error(`expected a ${type.name} rejection, but the promise resolved`);
}

/**
 * A promise that rejects with `value`, which need not be an Error: for the
 * paths that handle a rejection that is a bare string.
 */
export function rejectingWith(value: unknown): Promise<never> {
  return Promise.resolve().then(() => {
    throw value;
  });
}
