# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Release workflow note: `.github/workflows/release.yml` publishes to npm from a `vX.Y.Z` tag
whose version equals `package.json`, and only while the `NPM_PUBLISH` repository variable is
`true`; otherwise a tag runs the checks and packs the tarball without publishing. Move the Unreleased section to `## [X.Y.Z] - YYYY-MM-DD`
in the version bump, before the tag.

## [Unreleased]

### Changed

- **Development tools: minimatch 11.0.25.** It comes with eslint and typescript-eslint. The package
  installs neither, so nothing changes for anyone who uses it.

### Fixed

- **A PDF is no longer left out of a post without a word.** The direct routes cannot send documents.
  LinkedIn, Bluesky, X, Threads and Facebook published the text without the PDF and reported
  success, and these and Instagram, Pinterest, YouTube and TikTok left out one that was selected
  beside an image or a video. All nine now refuse that post and name the file, before the PDF is
  uploaded, and the other networks still go out. For a scheduled post the reason is in `lastError`
  at once. Reddit still publishes the text, with a warning.

## [0.3.0] - 2026-12-26

0.3.0 fixes what QA let through and the network then refused, keeps a post that may already be
live from being sent twice, and uses your YouTube visibility setting on every route.

### Before upgrading

- **YouTube uploads through Zernio can become public.** They were always private until now,
  whatever the setting said. They become public when `SOCIALMETA_YOUTUBE_VISIBILITY` is
  `public`, or when it is not set and `config.json` says `public`, as one copied from the
  earlier template does. Check both on the machine that publishes. The variable wins, so with it
  at `public` a change to `config.json` alone does nothing. To keep uploads private, set the one
  in use to `private`, or remove both, and restart the process (#58).
- **An unknown visibility stops the start.** A value in use that is not `public`, `unlisted` or
  `private` makes `wireEngineEnv` throw.
- **QA refuses more, before the post is sent.** Images are held to the limit of the route that
  sends them, and an animated GIF fails where the route takes none. Its findings have two new
  codes, `gif-unsupported` and `image-format`.

### Added

- **QA warns about an image format the route does not list** (`image-format`) where the host has
  no media fitter to convert it. A WebP for Pinterest passed QA there and was then refused at
  publish (#60).

### Changed

- The Bluesky link pattern reads the bare domain from a positional capture group instead of a
  named one, and the response-shape tests build their bigint values with `BigInt()` instead of
  bigint literals, so the sources also compile for an ES2017 target. No behaviour change.

### Removed

- The internal reads of an account's recent posts (`recent-posts.ts` and the `listRecent*`
  functions of X, Bluesky, Threads, Pinterest, Facebook and Instagram). Nothing in the package
  called them and the package never exported them, so no import changes (#61).

### Fixed

- **QA holds an image to the limit of the route that sends it.** With no media fitter wired,
  a 6 MB image for Facebook through Zernio passed QA against Facebook's own 10 MB and was
  then refused at Zernio's 4 MB. QA now uses the route's limit, as it does for video (#56).
- **Fix trims media to the limit QA reported.** Three images on a route that sends one were
  flagged, but Fix compared them with the platform's own limit of ten and changed nothing; the
  same held for file sizes. A media finding now carries its limit (`QAIssue.limit`). Fix also
  no longer removes an oversized image that will be re-encoded at publish time (#57).
- **LinkedIn posts keep their brackets.** LinkedIn reads a post's text as its `little` text
  format, in which `( ) [ ] { } < > @ # * _ ~ |` and the backslash are markup unless escaped,
  and the text went out as written. Each is escaped now. A hashtag at the start of a word
  or after a comma stays one; one right after a bracket or a quote is plain text (#59).
- **A WebP image is converted for Pinterest** where the host has a media fitter. The
  Pinterest transport sends JPEG and PNG only but did not declare it, so the media fitter
  passed a WebP through and the pin failed at publish, on every try (#60). An animated GIF is
  not converted for its format or its size on a platform that takes none, since that would
  publish a still of it. Instagram through Zernio, which takes JPEG only, now refuses one by
  name, when the post is scheduled as well, and QA fails one on every such route
  (`gif-unsupported`).
- **A post this package refuses to send fails once.** A leg stopped by its own checks on
  "publish now" (a missing Pinterest board, an animated GIF for Instagram) was left pending, so a host
  that releases pending legs tried it again on every run, for ever. It is now marked failed,
  with the reason in `lastError` before those of pending legs. A host with its own release job
  should do the same for a `PublishPreflightError`, and a transport of your own should throw that
  error only for what another try cannot change.
- **A Zernio create whose answer cannot be read is no longer sent again.** When Zernio
  answered a create with a 2xx that is not JSON, or the connection dropped while the answer
  was being read, the leg was taken for refused and went out again on the next tick, although
  the first post may be live. Both now read as an unknown outcome, as they do for every other
  client, so the leg is marked failed for the operator to check (#62).
- **`defaults.youtubeVisibility` in the CLI's `config.json` reaches the engine.** `wireEngineEnv`
  never passed it on, so a tool that runs the engine in process with `private` or `unlisted`
  there, and no `SOCIALMETA_YOUTUBE_VISIBILITY` set, uploaded public videos on the direct route.
  The variable still wins when it is set and not blank. A value in use that is not `public`,
  `unlisted` or `private` now stops `wireEngineEnv` with an error, from either place, instead of
  uploading as public. `config.example.json` no longer sets the key; a `config.json` copied from
  the earlier template says `public`, which now counts as your choice: set `private` or
  `unlisted` if you did not mean it.
- **A YouTube upload routed through Zernio honours `SOCIALMETA_YOUTUBE_VISIBILITY`.** It was
  always uploaded private, whatever the setting said, and reported as published. With the
  setting at `public`, `unlisted` or `private`, that value is now used. With it absent or not
  one of these, an upload on this route stays private as before; the direct route is
  unchanged, and public in that case (#58). See "Before upgrading" above.

## [0.2.0] - 2026-12-07

0.2.0 brings in the engine work done since 0.1.0 in the codebase it was extracted from: Stories
on Instagram and Facebook, YouTube thumbnails and the synthetic-media label, Bluesky link
cards, a `delete` command in the CLI, a security fix in how drafts reach the language model,
and a set of fixes that keep a post the network may already have accepted from being sent
twice. It also releases what was under Unreleased: response validation, the direct Bluesky
client and the release assets.

### Added

- **Instagram Stories and Facebook Page Stories.** A render with `format: "story"` publishes
  one image or one video as a Story. A Story takes no caption and no first comment, and QA
  checks a Story render for exactly one image or video and, when the video's length is
  known, for 3 to 60 seconds (both transports also refuse one outside that before any call;
  an unknown length is left to the network). A Story routed through
  Zernio is refused before any call, since that route can only post to the feed.
- **YouTube custom thumbnails.** A YouTube render can carry a thumbnail image
  (`youtubeThumbnail`), set after the upload; QA accepts it beside the video.
- **YouTube's synthetic-media label.** An upload whose asset is marked as AI-generated is
  sent with `containsSyntheticMedia`.
- **Bluesky link cards.** A post with a link and no media gets an `app.bsky.embed.external`
  card built from the page's title, description and image (`src/link-card.ts`). The page is
  fetched through the SSRF guard, and a card that cannot be built leaves the post as it was:
  text with a link.
- **`social delete <id>`** in the CLI deletes one of your own drafts while it is still a
  draft: no approval, no scheduled or published legs and no evidence. Anything else is
  refused with the API's reason.
- Network responses are validated field by field. Every client besides Bluesky (X, Reddit,
  Pinterest, LinkedIn, Threads, Facebook, Instagram, TikTok, YouTube, Zernio and Vertex AI)
  reads each field it uses through `src/http/shape.ts` and refuses a missing or mistyped one
  with `ResponseShapeError`, which never echoes the value and which the retry rule counts as
  an unknown outcome, so a create is never re-sent. Bluesky's schemas (below) throw the
  same error.

- Release assets. A tag's release workflow now attaches the npm tarball, `SHA256SUMS` and the
  provenance npm recorded for it (`.sigstore.json` and `.intoto.jsonl`) to the GitHub
  release, and SECURITY.md says how to verify them.
- Community health files: issue forms, a pull request template and SUPPORT.md, plus a threat
  model in SECURITY.md and badges in the README.
- ARCHITECTURE.md (the parts of the engine, the pipeline and where state lives) and
  SECURITY-MODEL.md (threat model, trust boundaries, secure design principles and the
  weaknesses the code counters). The README gains a quick start and uninstall steps, and
  CONTRIBUTING.md states the style and test rules a change is held to.
- CI checks that the build is repeatable: a second build from the same commit packs to the
  same bytes.

### Changed

- **Zernio's first-comment refusal comes at schedule time.** A first comment folded into a
  body over Zernio's cap is refused by the route's preflight when the draft is scheduled, so
  the reason shows before the release time instead of on every attempt.
- Lint fails on any warning, and a use of a deprecated API is a lint error.
- Media asset fetches go through the SSRF guard (`src/ssrf.ts`): an asset URL must be
  public HTTPS, the connection is pinned to the address that was checked, and a redirect is
  refused rather than followed.
- Reddit's image upload fetches its asset with the shared media fetcher (`src/media-fetch.ts`),
  so it gets the same URL checks, timeout and byte cap as every other network's upload. A
  refused or failed fetch still falls back to a self post.
- Bluesky runs on the engine's own AT Protocol client (`src/bluesky-xrpc.ts`) instead of
  `@atproto/api`: direct XRPC calls for the session, posts, replies, deletes, image uploads
  and reads. Stored sessions resume as before, and the exported types keep their shape.
  - Every Bluesky response is checked field by field against a schema
    (`src/bluesky-schemas.ts`). An answer that does not fit is a `ResponseShapeError` naming
    the field, and on a create it counts as an unknown outcome, so the post is never sent
    twice.
  - The client follows the account's PDS only over https to a public address, and follows
    no redirect.
  - An expired access token is refreshed and the request sent once more, only after the
    refresh succeeded; a 5xx or a request with no answer is never repeated.
  - Facet detection is a port of the library's (`src/bluesky-richtext.ts`), checked against
    its own output, with three fixes: a mention whose handle does not resolve is left as
    plain text instead of a facet with an empty DID; a bare domain always links with
    `https://`, including one that starts with "http" (`httpbin.org`); and a link written
    with an upper-case scheme (`HTTPS://EXAMPLE.COM/x`) is linked, with its scheme and host
    lower-cased, instead of left as plain text.
  - A post over 300 graphemes or 3000 UTF-8 bytes, or with more than four images, is refused
    before the post is sent.
  - New runtime dependencies: `zod` 4.6.6 (the schemas) and `tlds` 1.261.0 (the domain list
    facet detection checks against). NOTICE credits the AT Protocol code the client derives
    from.

### Fixed

- **Security: drafts reach the language model as data.** The QA review, the formatter and the
  reviser now pass the draft and the source post to the model inside a fenced, labelled data
  block beside standing rules that say its contents are not instructions, and redact anything
  in the text that imitates the fence (`src/untrusted.ts`).
- **A post the network may already have accepted is not sent twice.** An answer that says
  neither yes nor no is now an unknown outcome on every network: an empty or unreadable 2xx
  body (TikTok's included), Meta's and Threads' "unknown" and "service" error codes on a 4xx,
  and a Reddit submit with no post id.
- A media fetch given a timeout the runtime refuses fails as the platform's own error, not a
  raw `RangeError`.
- zod advisory GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating a large array): with
  `@atproto/api` gone, the package depends on zod 4.6.6 directly, so an install of it no
  longer resolves zod 3, and the `overrides.zod` this repository carried is dropped. The
  dependency review no longer allows the advisory. The 5 MiB cap on Bluesky responses stays
  (#6).
- A Bluesky create that got no answer (a timeout or a dropped connection) is an unknown
  outcome, the same as on every other network: it reported a status the retry rules read as
  a definite failure, so the leg stayed pending and the post could go out a second time on
  the next run.
- A Bluesky login that fails with no answer or a 5xx, before any post is sent, no longer
  reads as an unknown outcome, so the leg stays pending instead of being marked as possibly
  live.
- A Bluesky session still opening when the credentials resolver or the session store is
  replaced is no longer cached or returned, and no longer writes to the store.
- Linear time on long input: the trailing delimiter trim when a link leaves a long line, the
  fabricated-testimonial check, and the YouTube description's byte truncation.

## [0.1.0] - 2026-11-16

The first release. The npm package is the engine: ES modules with TypeScript declarations,
for Node.js 22 or later. The CLI is in the repository and runs from a clone.

### Added

- The engine (#2). `createEngine` binds a brand pack (the brief every model call reads, plus
  optional QA gates) and the ports an application provides: a clock, a model, and optionally
  stores for drafts, credentials and media, a lock and an approval gate. Every port has an
  in-memory implementation, so a single process runs with no infrastructure.
- Formatting (#2). `formatPost` turns one source post into a render per network from a
  model's structured output, and the engine writes image alt text. Per-network playbooks
  then trim hashtags and move or drop body links in code, so those rules do not depend on
  the model following its prompt.
- QA (#2). `runQa` checks each render against its network's limits and media rules, the
  limits each connected transport declares, the brand pack's compliance gates and an
  optional model review, and returns one pass or fail report (`qaScore` gives it a weighted
  score).
- Revision (#2). `applyMechanicalFixes` clears the issues that are text or media-count edits
  without a model call; `reviseRenders` asks the model for the smallest edit that clears the
  issues still open on the current copy.
- Publishing (#2). `publishDraft` sends each render through its network's own API:
  Instagram, Facebook, Threads, X, LinkedIn, YouTube, Reddit, Bluesky, Pinterest and TikTok.
  A transport override can route a network through an aggregator instead (Zernio is the one
  included). Images are fitted to each destination's limits at publish time, through a
  fitter the application injects.
- Approvals (#2). The `ApprovalGate` port is a single-use approval for one draft and a hash
  of its exact renders, with an in-memory gate. The port has no call that grants an
  approval. `publishDraft` does not consult the gate in this release: the application
  consumes the approval before it publishes.
- Models (#2). The default model client is Claude, with your own Anthropic API key (read
  through `setSecretGetter`) or Anthropic workload identity federation, and any `LlmClient`
  with the same contract can replace it. Video generation is Vertex AI Veo
  (`startVideoGeneration`, `pollVideoOperation`) in your own Google Cloud project.
- Bluesky sessions are bound to the account they were created for (#4). A stored session
  carries a hash of the configured identifier and is resumed only when that matches; a
  session for another identifier, or one stored without the hash, is dropped and the
  configured account logs in once.
- Trims that run in linear time (#4). The trailing-character trims CodeQL flagged as
  polynomial-time regular expressions (URL punctuation in QA and link placement, slashes in
  subreddit names and media base URLs, line-end whitespace in the Threads topic-tag lift)
  give the same output without slowing down on long runs of those characters.
- The CLI, `scripts/social/` (#2). A client of an agent API built on this engine, with
  `new`, `list`, `show`, `qa`, `preflight`, `publish`, `unschedule`, `accounts`, `evidence`
  and `profiles`. It authenticates with a Google ID token from Application Default
  Credentials, sends requests only to the configured https origin, and publishes only by
  citing the id of an approval a person created for that draft.
- The project. CI runs lint, type-check, build and tests at 100 percent coverage per file,
  plus CodeQL, OpenSSF Scorecard, dependency review, zizmor, gitleaks and a licence
  allowlist, with Dependabot for updates. A review-threads check keeps a pull request red
  while any review thread on it is unresolved (#4). The release workflow publishes from a
  version tag with npm trusted publishing and a provenance attestation.

[Unreleased]: https://github.com/distronode-corporation/district-social/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/distronode-corporation/district-social/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/distronode-corporation/district-social/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/distronode-corporation/district-social/releases/tag/v0.1.0
