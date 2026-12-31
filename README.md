<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/distronode-logo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/distronode-logo-light.png">
  <img alt="Distronode" src=".github/assets/distronode-logo-light.png" width="220">
</picture>

# district-social

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16830/badge)](https://www.bestpractices.dev/projects/16830)
[![OpenSSF Baseline](https://www.bestpractices.dev/projects/16830/baseline)](https://www.bestpractices.dev/projects/16830)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/distronode-corporation/district-social/badge)](https://scorecard.dev/viewer/?uri=github.com/distronode-corporation/district-social)
[![npm version](https://img.shields.io/npm/v/district-social)](https://www.npmjs.com/package/district-social)
[![Latest release](https://img.shields.io/github/v/release/distronode-corporation/district-social?label=release)](https://github.com/distronode-corporation/district-social/releases)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/distronode-corporation/district-social/blob/main/LICENSE)
[![CI](https://github.com/distronode-corporation/district-social/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/distronode-corporation/district-social/actions/workflows/ci.yml?query=branch%3Amain)

**One post in, a checked render for each of ten social networks out, built to publish only
what a person approved, with that approval enforced by your application.**

<img alt="A terminal: a six-line script imports district-social and prints, for one post with an emoji and a link, its length as each of the ten networks counts it against that network's limit: 47 of 280 on X, 57 of 300 on Bluesky, 58 on most others, 60 on YouTube" src=".github/assets/measure.png" width="720">

*Real output of the script shown, run against district-social 0.1.0 from npm. X counts a link as 23 characters, whatever its length.*

```sh
npm install district-social
```

```js
import { vendorLength } from "district-social";
console.log(vendorLength("twitter", "Dark mode: https://example.com/blog")); // 34
```

Made by [Distronode](https://distronode.com) · more open source at
[github.com/distronode-corporation](https://github.com/distronode-corporation) ·
[npm](https://www.npmjs.com/package/district-social) · [Changelog](https://github.com/distronode-corporation/district-social/blob/main/CHANGELOG.md) ·
[Roadmap](https://github.com/distronode-corporation/district-social/blob/main/ROADMAP.md)

## What it is

District Social is an engine and a command-line client for drafting, checking and publishing
social posts. The engine turns one source post into a render per network, runs QA over the
renders (mechanical limits, compliance gates and an optional model review), applies fixes, and
publishes through each network's own API. It is built for publishing only what a person has
approved, exactly as it will be sent, with the approval enforced by the application (see
Using the engine).

## Networks

The engine covers 10 networks, each with a direct API transport:

Instagram, Facebook, Threads, X (Twitter), LinkedIn, YouTube, Reddit, Bluesky, Pinterest and
TikTok.

The platform ids are `ALL_PLATFORMS` in `src/types.ts`, and the per-network limits and
conventions are `SPECS` in `src/specs.ts`. A network publishes only when its transport is
registered, its credentials resolve and its route is set to `"direct"`. Set the route in one
of two ways:

- in code: `setTransportOverridesResolver(async () => ({ bluesky: "direct" }))`;
- in the environment: `SOCIALMETA_TRANSPORT_OVERRIDES='{"bluesky":"direct"}'`. When this
  variable holds a JSON object, the code's resolver is not asked.

## Quick start

With Node.js 22 or later, install the engine and measure a post against two networks' limits,
with no model and no credentials:

```
npm install district-social
node --input-type=module -e '
import { SPECS, vendorLength } from "district-social";
const text = "We shipped dark mode.";
for (const p of ["bluesky", "twitter"]) console.log(p, vendorLength(p, text), "of", SPECS[p].maxChars);
'
```

That prints each network's count of the text, measured the way that network counts, against
its limit (`bluesky 21 of 300`, `twitter 21 of 280`).

Using the engine, below, goes on to formatting, QA and publishing.

## Install

With Node.js 22 or later:

```
npm install district-social
```

The package is the engine: ES modules with TypeScript declarations. The CLI is not in it; it
runs from a clone of this repository, which also builds the package from source:

```
git clone https://github.com/distronode-corporation/district-social.git
cd district-social
npm ci
npm run build    # emits dist/, the package entry point
```

To check that the package you installed is the one this repository's release workflow
built, see Verifying a release in [SECURITY.md](https://github.com/distronode-corporation/district-social/blob/main/SECURITY.md#verifying-a-release).

## Uninstall

The package installs nothing outside `node_modules` and writes no files of its own:

```
npm uninstall district-social
```

For a clone, delete the directory. The CLI's `scripts/social/config.json`, if you created one,
is inside it. Anything the engine stored through your ports (drafts, credentials, media) is in
your application's stores, and is removed there.

## Using the engine

`createEngine` binds a brand pack (the brief every model call reads, plus optional QA gates)
and the ports the application provides: a clock, a model, and optionally stores for drafts,
credentials and media, a lock and an approval gate. The in-memory implementations in
`src/ports.ts` run a single process with no infrastructure.

```ts
import { createEngine, type Draft, type GenJsonOptions, type LlmClient } from "district-social";

// Any model that answers with JSON of the requested schema. Leave `llm` out to use Claude.
const llm: LlmClient = {
  generateJson: async <T>(prompt: string, opts: GenJsonOptions) => (await callYourModel(prompt, opts.schema)) as T,
};

const engine = createEngine({ brand: { name: "example", brief: "Plain, friendly voice. No hype." }, llm });

const source = { text: "We shipped dark mode.", hashtags: [], media: [] };
const renders = await engine.formatPost(source, ["bluesky", "linkedin"]);

const now = new Date().toISOString();
const draft: Draft = { id: "d1", createdAt: now, updatedAt: now, status: "draft", source, targets: ["bluesky", "linkedin"], renders };
const report = await engine.runQa(draft);
console.log(report.issues);
```

`callYourModel` stands for your own model call. The full public surface is `src/index.ts`
(`dist/index.d.ts` in the package).

Approval is the application's to enforce. The engine defines the `ApprovalGate` port: a
single-use approval for one draft and a hash of its exact renders. The port has no call that
grants one; grants come from the application's own human surface (`grant` on
`inMemoryApprovalGate()`, in a single process). `publishDraft` does not consult the gate
itself, so the application calls `consume` on it before it calls `publishDraft`.

### Publishing a draft

This publishes the Bluesky render of the draft above:

```ts
import { createHash } from "node:crypto";
import {
  blueskyTransport,
  inMemoryApprovalGate,
  publishDraft,
  registerTransport,
  setBlueskyCredentialsResolver,
  setTransportOverridesResolver,
  type Draft,
} from "district-social";

// Once, at startup.
registerTransport(blueskyTransport);
setBlueskyCredentialsResolver(async () => ({
  identifier: "example.bsky.social",
  password: process.env.BLUESKY_APP_PASSWORD ?? "",
}));
setTransportOverridesResolver(async () => ({ bluesky: "direct" }));
const gate = inMemoryApprovalGate(); // one process only

// Everything a publish sends, with sorted keys so that a stored draft gives the same hash.
function rendersHash(draft: Draft): string {
  const sortKeys = (_key: string, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  const sent = { targets: draft.targets, renders: draft.renders, source: draft.source };
  return createHash("sha256").update(JSON.stringify(sent, sortKeys)).digest("hex");
}

// Called by your approval page, after a person saw the renders. Never by an agent.
function approve(draft: Draft, approvedBy: string): string {
  const id = crypto.randomUUID();
  gate.grant({ id, draftId: draft.id, rendersHash: rendersHash(draft), approvedBy, mode: "now" });
  return id;
}

async function publishApproved(stored: Draft, approvalId: string) {
  // A copy, so that an edit made while this runs cannot change what is sent.
  const draft = structuredClone(stored);
  const hash = rendersHash(draft);
  await gate.consume(approvalId, { draftId: draft.id, rendersHash: hash }); // throws if refused
  const result = await publishDraft(draft, { now: true, skipUnconnected: true });
  await saveDraft(draft); // your own store
  await gate.recordEvidence({
    approvalId,
    draftId: draft.id,
    rendersHash: hash,
    at: new Date().toISOString(),
    legs: result.sent.map(({ platform }) => ({ platform })),
  });
  return { sent: result.sent, problem: draft.lastError };
}
```

- The engine does not compute `rendersHash`. Hash the draft when the person approves it, and
  again just before `consume`. The hash above covers media by path, URL and id, not by its
  bytes, so do not replace a file after the approval.
- `publishDraft` changes the draft: `status`, `providerPostId`, `publishedAt`, `scheduledFor`
  and `lastError`. Above, that is the copy, so save the copy afterwards and not the draft you
  passed in. A draft that has a `providerPostId` is refused, so it is not sent twice.
- With `now`, a network that fails does not make the call throw. Its reason is in
  `draft.lastError`, and it is missing from `result.sent`. The package does not retry it.
- `skipUnconnected` leaves out networks that are not connected, LinkedIn here. Without it the
  call throws.
- `PublishPreflightError` and `PublishNotSentError` mean that nothing was sent. The approval is
  used all the same, so ask for a new one.

**`at` does not send anything.** `publishDraft(draft, { at: "2030-01-15T09:00:00Z" })` checks the
draft, marks each network as pending and sets the status to `scheduled`. The package has no
scheduler that sends it later. To post at a set time, keep the approved draft and call
`publishApproved` from your own scheduler at that time.

**If your server releases pending networks itself**, from the entries in `providerPostId`, ask
`resolveRoute(entry.platform)` before each release. When its `kind` is `no-route`, the network is
turned off: send nothing and leave the entry `pending`. Otherwise release it with
`transportForEntry(entry)`. That function finds the route the entry was made for, and it does not
check whether the network is still on.

## The CLI

`scripts/social/` is a command-line client for an agent API built on this engine: draft, QA,
check before approval, publish on approval, and read back what went out. The agent API is a
server you provide: this repository does not contain it, and without one the CLI cannot create,
check or publish a draft. The CLI is not in the npm package; it runs from a clone. See [scripts/social/README.md](https://github.com/distronode-corporation/district-social/blob/main/scripts/social/README.md).

## Bring your own credentials and model

No credentials ship with this repository. Each self-hoster registers their own developer
apps with each network, completes that network's review where it requires one, and supplies
the tokens through the engine's credential resolvers or a `CredentialStore`. App approvals
granted to anyone else, including the project's maintainers, do not transfer to your
deployment.

The model is yours too. The default `LlmClient` calls Claude with your own Anthropic
credentials (an API key read through `setSecretGetter`, or workload identity federation); pass any other client with the same contract (the reply has the requested schema,
and a refusal or truncated reply throws) as `llm`.

## Project

- [ARCHITECTURE.md](https://github.com/distronode-corporation/district-social/blob/main/ARCHITECTURE.md): the parts of the engine, how a post moves through them, and where state lives.
- [SECURITY-MODEL.md](https://github.com/distronode-corporation/district-social/blob/main/SECURITY-MODEL.md): the threat model, trust boundaries and the weaknesses the code counters.
- [CONTRIBUTING.md](https://github.com/distronode-corporation/district-social/blob/main/CONTRIBUTING.md): how to run the local gate, and the rules for changes.
- [SECURITY.md](https://github.com/distronode-corporation/district-social/blob/main/SECURITY.md): how to report a vulnerability privately.
- [SUPPORT.md](https://github.com/distronode-corporation/district-social/blob/main/SUPPORT.md): where to ask a question or report a bug.
- [ROADMAP.md](https://github.com/distronode-corporation/district-social/blob/main/ROADMAP.md): what is planned next, and what is not planned.
- [GOVERNANCE.md](https://github.com/distronode-corporation/.github/blob/main/GOVERNANCE.md): who maintains the project, how a change is accepted, how a vulnerability report is handled, and how the project continues without any one person.
- [CHANGELOG.md](https://github.com/distronode-corporation/district-social/blob/main/CHANGELOG.md): what changed, release by release.

Licensed under the [Apache License, Version 2.0](https://github.com/distronode-corporation/district-social/blob/main/LICENSE). Copyright 2026 Distronode
Corporation; see [NOTICE](https://github.com/distronode-corporation/district-social/blob/main/NOTICE).
