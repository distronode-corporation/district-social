// SPDX-FileCopyrightText: Distronode Corporation
//
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";

/**
 * The publish path's edges: what the transport is actually TOLD, what happens
 * when a per-destination lookup cannot answer, and what a failure that is not an
 * `Error` leaves behind.
 *
 * `publish.test.ts` covers the guards and the bookkeeping. This file covers the
 * places where publish is a translator rather than a gatekeeper, and every one
 * of them has the same failure shape: nothing throws, a post goes out, and it is
 * WRONG in a way nobody can see from our side.
 *
 *   - `publishDestination` is the only thing that fills a Pinterest board, a
 *     pin's click-through link, a Reddit title and flair, and a YouTube title.
 *     A dropped field there is a pin that goes nowhere or a Reddit submission
 *     rejected for a missing field, reported by the vendor as a bare error.
 *   - The Reddit-rules and Pinterest-boards lookups exist to STOP a publish
 *     being refused. If the lookup itself starts refusing publishes it has
 *     inverted its own purpose, so every way it can fail has to degrade to
 *     "publish on the defaults".
 *   - A vendor client that rejects with a string rather than an `Error` is
 *     common (a thrown fetch body, a rejected promise from a hand-rolled SDK).
 *     Read carelessly that becomes `lastError: "bluesky: undefined"`, which
 *     tells an operator nothing at all.
 */

vi.mock("../media.js", () => ({
  ensureUploaded: vi.fn((asset: { path: string; url?: string }) => {
    asset.url ??= `https://cdn.example.test/${asset.path.split("/").pop()}`;
    return Promise.resolve(asset);
  }),
}));

import { ensureUploaded } from "../media.js";
import { BlueskyError } from "../bluesky.js";
import {
  assertPinterestBoard,
  assertPublishable,
  connectedAccounts,
  invalidateConnectedAccounts,
  publishDestination,
  publishDraft,
  PublishNotSentError,
  resolveRedditRestrictions,
  type ConnectedMap,
  type PublishOptions,
} from "../publish.js";
import {
  registerAggregator,
  registerTransport,
  resetTransports,
  setTransportOverridesResolver,
} from "../transport.js";
import type { Aggregator, DirectTransport, TransportOverrides } from "../transport.js";
import type { Draft, MediaAsset, Platform, PlatformRender, SourcePost } from "../types.js";
import { zernioAggregator } from "../zernio-aggregator.js";
import { rejectingWith } from "./helpers/rejection.js";

const publishNow = vi.fn<DirectTransport["publishNow"]>(() => Promise.resolve({ ref: "post-1" }));
const connectStatus = vi.fn<DirectTransport["connectStatus"]>(() => Promise.resolve({
  connected: true,
  accountId: "acct-1",
  displayName: "Acme",
}));

function fakeTransport(platform: Platform): DirectTransport {
  return {
    platform,
    channelRules: () => ({ maxLength: 40000, countMode: "utf16" }),
    connectStatus,
    publishNow,
    deletePost: async () => {},
    postFacts: () => Promise.resolve(new Map()),
    postUrl: (r: string) => `https://example.test/${r}`,
  };
}

function render(overrides: Partial<PlatformRender> & { platform: Platform }): PlatformRender {
  return { content: "hello", mediaIndices: [], ...overrides };
}

function source(overrides: Partial<SourcePost> = {}): SourcePost {
  return { text: "Body text", hashtags: [], media: [], ...overrides };
}

function image(path = "/tmp/a.jpg"): MediaAsset {
  return { path, type: "image", mimeType: "image/jpeg", size: 1000 };
}

function draft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: "d1",
    createdAt: "2026-08-26T00:00:00.000Z",
    updatedAt: "2026-08-26T00:00:00.000Z",
    status: "draft",
    source: source(),
    targets: [],
    renders: [],
    ...overrides,
  };
}

/** The connected map the publish path builds, in the shape the helpers take. */
function connected(...platforms: Platform[]): ConnectedMap {
  return Object.fromEntries(
    platforms.map((p) => [p, { accountId: `acct-${p}`, displayName: `Acme ${p}` }]),
  );
}

const FUTURE = new Date(Date.now() + 3_600_000).toISOString();

/** Silence and capture the "publishing on defaults" warnings. Typed by inference. */
function spyWarn() {
  return vi.spyOn(console, "warn").mockImplementation(() => {});
}
let warn: ReturnType<typeof spyWarn>;

beforeEach(() => {
  vi.clearAllMocks();
  invalidateConnectedAccounts();
  resetTransports();
  // ⚠️ `clearAllMocks` empties `mock.calls` but LEAVES the implementation, so a
  // test that made ensureUploaded throw would keep throwing for every test
  // after it. Re-seed the default rather than relying on ordering.
  (ensureUploaded as unknown as Mock).mockImplementation(
    (asset: MediaAsset) => {
      asset.url ??= `https://cdn.example.test/${asset.path.split("/").pop()}`;
      return Promise.resolve(asset);
    },
  );
  publishNow.mockResolvedValue({ ref: "post-1" });
  connectStatus.mockResolvedValue({
    connected: true,
    accountId: "acct-1",
    displayName: "Acme",
  });
  warn = spyWarn();
  process.env.SOCIALMETA_TRANSPORT_OVERRIDES = JSON.stringify({
    bluesky: "direct",
    reddit: "direct",
    pinterest: "direct",
  });
  registerTransport(fakeTransport("bluesky"));
});

afterEach(() => {
  warn.mockRestore();
  resetTransports();
  delete process.env.SOCIALMETA_TRANSPORT_OVERRIDES;
  delete process.env.SOCIALMETA_DEFAULT_SUBREDDIT;
  delete process.env.SOCIALMETA_DEFAULT_PINTEREST_BOARD;
  invalidateConnectedAccounts();
});

/* -------------------------------------------------------------------------- */
/* publishDestination: the fields only this function can fill                  */
/* -------------------------------------------------------------------------- */

describe("what publishDestination hands a Pinterest publish", () => {
  it("prefers the render's own board and title, and carries the source link", () => {
    const dest = publishDestination(
      render({ platform: "pinterest", title: "T".repeat(140), board: { id: "board-render" } }),
      source({ link: "https://example.com/district", title: "Source title" }),
    );

    expect(dest.board).toBe("board-render");
    // ⛔ THE LINK IS ITS OWN FIELD AND THIS IS THE ONLY PLACE IT IS SET. The
    // Pinterest playbook strips URLs out of the copy precisely because the
    // click-through is meant to travel here. A pin published without it
    // succeeds and goes nowhere.
    expect(dest.link).toBe("https://example.com/district");
    expect(dest.title).toHaveLength(100);
  });

  it("falls back to the Social HQ default board and the source's title", () => {
    process.env.SOCIALMETA_DEFAULT_PINTEREST_BOARD = "board-default";

    const dest = publishDestination(
      render({ platform: "pinterest" }),
      source({ title: "Source title", link: "https://example.com" }),
    );

    expect(dest.board).toBe("board-default");
    expect(dest.title).toBe("Source title");
  });

  it("OMITS link and title entirely rather than sending empty ones", () => {
    process.env.SOCIALMETA_DEFAULT_PINTEREST_BOARD = "board-default";

    const dest = publishDestination(render({ platform: "pinterest" }), source());

    // ⚠️ Assert on key PRESENCE, not on the value. The spread form
    // (`...(x ? {k: v} : {})`) exists so the key is absent; asserting
    // `dest.link === undefined` passes either way and would let a future
    // `link: source.link` refactor through, which sends `link: undefined` to a
    // vendor that treats a present-but-empty field as a clear.
    expect("link" in dest).toBe(false);
    expect("title" in dest).toBe(false);
    expect(dest.board).toBe("board-default");
  });

  /**
   * A pin links straight to the post, with the UTMs its tracked link would have
   * carried (Pinterest blocks or warns on redirecting links).
   * The stamp is used only while it still points at the post's link.
   */
  const POST = "https://example.ca/fr/blog/x?ref=a";
  const STAMP = `${POST}&utm_source=pinterest&utm_medium=social&utm_campaign=socialhq_1&utm_content=pinCode`;

  it("sends the render's pinLink, UTMs and all, while it points at the post's link", () => {
    const dest = publishDestination(render({ platform: "pinterest", pinLink: STAMP }), source({ link: POST }));
    expect(dest.link).toBe(STAMP);
  });

  it("sends the plain link when the render carries no pinLink", () => {
    const dest = publishDestination(render({ platform: "pinterest" }), source({ link: POST }));
    expect(dest.link).toBe(POST);
  });

  // ensureDraftLinks does nothing once the link stops being trackable, so the
  // old stamp survives an edit to source.link. It must not win over the edit.
  it("ignores a stale pinLink stamped for a previous link", () => {
    const dest = publishDestination(
      render({ platform: "pinterest", pinLink: STAMP }),
      source({ link: "https://example.org/elsewhere" }),
    );
    expect(dest.link).toBe("https://example.org/elsewhere");
  });

  it("falls back to the link when either side does not parse", () => {
    expect(
      publishDestination(render({ platform: "pinterest", pinLink: "not a url" }), source({ link: POST })).link,
    ).toBe(POST);
    expect(
      publishDestination(render({ platform: "pinterest", pinLink: STAMP }), source({ link: "not a url" })).link,
    ).toBe("not a url");
  });

  it("gives no other platform a link from pinLink", () => {
    for (const platform of ["reddit", "bluesky", "facebook"] as const) {
      const dest = publishDestination(render({ platform, pinLink: STAMP }), source({ link: POST }));
      expect("link" in dest).toBe(false);
    }
  });
});

describe("what publishDestination hands a Reddit publish", () => {
  it("caps the title at Reddit's 300 and passes the flair through", () => {
    // ⛔ TITLE IS REQUIRED BY REDDIT ON EVERY SUBMISSION KIND. Nothing else
    // populates it, so a draft whose render carries no title of its own used to
    // fail with a vendor error about a missing field rather than about the
    // missing default.
    const dest = publishDestination(
      render({
        platform: "reddit",
        subreddit: "r/SmallBusiness/",
        title: "T".repeat(400),
        flair: { id: "f1", name: "Discussion" },
      }),
      source(),
    );

    expect(dest.subreddit).toBe("smallbusiness");
    expect(dest.title).toHaveLength(300);
    expect(dest.flair).toEqual({ id: "f1", name: "Discussion" });
  });

  it("never sets link on Reddit, even when the source has one", () => {
    const dest = publishDestination(
      render({ platform: "reddit", subreddit: "smallbusiness" }),
      source({ link: "https://example.com" }),
    );

    // ⛔ Reddit models a link post and a self post as DIFFERENT THINGS: a link
    // post has a URL and no body. Populating `link` here turns every Reddit
    // publish into a body-less link submission and silently discards the copy.
    expect("link" in dest).toBe(false);
  });

  it("leaves subreddit undefined, not null, when nothing names one", () => {
    // ⚠️ `normalizeSubreddit` answers `undefined` for junk and for nothing at
    // all, and the `?? undefined` is what keeps that from reaching a transport
    // as a null it would have to special-case. The REFUSAL for a missing
    // subreddit is assertPublishable's job, not this function's.
    const dest = publishDestination(render({ platform: "reddit", subreddit: "  /  " }), source());

    expect(dest.subreddit).toBeUndefined();
  });
});

describe("what publishDestination hands a YouTube publish", () => {
  it("titles the upload from the render, then the source, then the body's first 90 characters", () => {
    const body = "B".repeat(200);

    expect(
      publishDestination(render({ platform: "youtube", title: "Render title", content: body }), source({ title: "Source title" })).title,
    ).toBe("Render title");

    expect(
      publishDestination(render({ platform: "youtube", content: body }), source({ title: "Source title" })).title,
    ).toBe("Source title");

    // The last resort. YouTube refuses an upload with no title at all, so there
    // is no "leave it empty" option here the way there is for Pinterest.
    expect(publishDestination(render({ platform: "youtube", content: body }), source()).title).toHaveLength(90);
  });
});

/* -------------------------------------------------------------------------- */
/* Reddit restrictions: a lookup that must never become a refusal              */
/* -------------------------------------------------------------------------- */

describe("resolving what the target subreddit accepts", () => {
  function redditTransport(rules: DirectTransport["destinationRules"]): DirectTransport {
    return { ...fakeTransport("reddit"), destinationRules: rules };
  }

  it("asks about the Social HQ default subreddit when the render does not name one", async () => {
    process.env.SOCIALMETA_DEFAULT_SUBREDDIT = "SmallBusiness";
    // ⚠️ Typed to the interface member, not left to inference: a zero-argument
    // `vi.fn(async () => x)` types `mock.calls[0]` as a length-0 tuple, and the
    // argument assertion below is the whole point of this test.
    const destinationRules = vi.fn<NonNullable<DirectTransport["destinationRules"]>>(() => Promise.resolve({
      allowSelf: true,
    }));
    registerTransport(redditTransport(destinationRules));

    const out = await resolveRedditRestrictions([render({ platform: "reddit" })], connected("reddit"));

    // Normalised on the way in, so the default may be written however the
    // operator typed it into settings.
    expect(destinationRules).toHaveBeenCalledWith("smallbusiness");
    expect(out?.subreddit).toBe("smallbusiness");
  });

  it("answers nothing, and asks nobody, when no subreddit is configured anywhere", async () => {
    const destinationRules = vi.fn<NonNullable<DirectTransport["destinationRules"]>>(() => Promise.resolve({}));
    registerTransport(redditTransport(destinationRules));

    const out = await resolveRedditRestrictions([render({ platform: "reddit" })], connected("reddit"));

    expect(out).toBeNull();
    expect(destinationRules).not.toHaveBeenCalled();
    // ⛔ The refusal for a missing subreddit belongs to assertPublishable,
    // which words it in terms of what to SET. This lookup returning null is
    // what lets that message be the one the operator sees.
    expect(() =>
      assertPublishable(render({ platform: "reddit" }), draft(), null),
    ).toThrow(/needs a target subreddit/);
  });

  it("leaves link out of the allow list when the subreddit refuses link posts", async () => {
    registerTransport(redditTransport(() => Promise.resolve({ allowSelf: true, allowLink: false })));

    const out = await resolveRedditRestrictions(
      [render({ platform: "reddit", subreddit: "smallbusiness" })],
      connected("reddit"),
    );

    // ⚠️ A MISSING FIELD MEANS "UNKNOWN", NEVER "NOT ALLOWED": the reads behind
    // `allowLink` need scopes the token may not carry, so only an explicit
    // `false` removes a kind. Flipping that default would refuse publishes on
    // subreddits nobody has a reading for.
    expect(out?.allow).toEqual(["self"]);
    // ⛔ "media" is never allowed regardless of the subreddit, because
    // reddit-transport sends at most one image, only for a render with no copy
    // and only with SOCIALMETA_REDDIT_MEDIA_UPLOAD=1, so an image on a render
    // with copy is dropped. Claiming it here would silence the
    // `subreddit-no-media` QA warning for every subreddit.
    expect(out?.allow).not.toContain("media");
  });

  it("reports a mandatory flair with no list when the token could not read the flairs", async () => {
    registerTransport(redditTransport(() => Promise.resolve({ isFlairRequired: true })));

    const out = await resolveRedditRestrictions(
      [render({ platform: "reddit", subreddit: "smallbusiness" })],
      connected("reddit"),
    );

    expect(out).toMatchObject({ isFlairRequired: true, flairs: [] });
    // The refusal still has to be actionable with no names to offer, so it ends
    // at "Set one on the draft." rather than trailing an empty "available:".
    expect(() =>
      assertPublishable(render({ platform: "reddit", subreddit: "smallbusiness" }), draft(), out),
    ).toThrow(/requires a post flair\. Set one on the draft\.$/);
  });

  it("publishes on the defaults when the rules lookup rejects with a bare string", async () => {
    // A hand-rolled vendor client rejecting with its response body rather than
    // an Error. `err.message` is undefined on those, so the warning has to fall
    // back to the value itself or the operator learns nothing from the log.
    registerTransport(
      redditTransport(() => {
        return rejectingWith("reddit 503 Service Unavailable");
      }),
    );

    const out = await resolveRedditRestrictions(
      [render({ platform: "reddit", subreddit: "smallbusiness" })],
      connected("reddit"),
    );

    expect(out).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("r/smallbusiness"), "reddit 503 Service Unavailable");
  });

  it("allows a single-image Reddit draft when the subreddit's rules could not be read", () => {
    // ⛔ THE LOOKUP IS AN ENHANCEMENT AND MUST NOT BECOME A NEW WAY TO FAIL.
    // With no restrictions loaded this keeps the pre-lookup behaviour, so a
    // Reddit outage cannot start refusing drafts that used to publish.
    const d = draft({ source: source({ media: [image()] }) });

    expect(() =>
      assertPublishable(
        render({ platform: "reddit", subreddit: "smallbusiness", mediaIndices: [0] }),
        d,
        null,
      ),
    ).not.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* Pinterest boards: the same rule, the other vendor                          */
/* -------------------------------------------------------------------------- */

describe("asserting a Pinterest board exists", () => {
  it("skips the check entirely when the route's transport cannot list boards", async () => {
    // ⚠️ `listBoards` is OPTIONAL on the transport interface, and an
    // aggregator-bound view of Pinterest does not carry it. Treating a missing
    // method as "no boards" would refuse every Pinterest publish with "the
    // account has no boards", which looks like a Pinterest problem and is not.
    registerTransport(fakeTransport("pinterest"));

    await expect(
      assertPinterestBoard(
        [render({ platform: "pinterest", board: { id: "board-1" } })],
        connected("pinterest"),
      ),
    ).resolves.toBeUndefined();
  });

  it("publishes on the defaults when the boards lookup rejects with a bare string", async () => {
    registerTransport({
      ...fakeTransport("pinterest"),
      listBoards: () => {
        return rejectingWith("pinterest 429");
      },
    });

    await expect(
      assertPinterestBoard(
        [render({ platform: "pinterest", board: { id: "board-1" } })],
        connected("pinterest"),
      ),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Pinterest boards"), "pinterest 429");
  });
});

/* -------------------------------------------------------------------------- */
/* Failures that are not Error instances                                      */
/* -------------------------------------------------------------------------- */

describe("a failure that is not an Error", () => {
  it("records the transport's own words on the leg rather than 'undefined'", async () => {
    publishNow.mockImplementation(() => {
      return rejectingWith("bluesky refused the record");
    });
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    await publishDraft(d, { now: true });

    // ⚠️ `err.message` on a thrown string is undefined, so reading it without
    // the instanceof check leaves the operator with "bluesky: undefined" and
    // nothing to act on. lastError is the only surface this reaches.
    expect(d.lastError).toBe("bluesky: bluesky refused the record");
    expect(d.providerPostId).toBe("bluesky:pending");
  });

  it("carries the same words through PublishNotSentError when nothing was dispatched", async () => {
    const upload = ensureUploaded as unknown as Mock;
    upload.mockImplementation(() => {
      return rejectingWith("the asset store refused the upload");
    });
    const d = draft({
      source: source({ media: [image()] }),
      renders: [render({ platform: "bluesky", mediaIndices: [0] })],
    });

    // ⛔ PublishNotSentError is how the CALLER learns the draft can safely go
    // back to its previous status: nothing reached a vendor, so restoring it
    // cannot cause a double post. Its message is the only explanation the
    // operator gets, so a non-Error cause has to be stringified, not read for a
    // `.message` it does not have.
    await expect(publishDraft(d, { now: true })).rejects.toThrow(PublishNotSentError);
    await expect(publishDraft(d, { now: true })).rejects.toThrow("the asset store refused the upload");
    expect(publishNow).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Half a thread chain                                                        */
/* -------------------------------------------------------------------------- */

/**
 * ⛔ A DRAFT WITH QUEUED REPLIES IS NOT PUBLISHED, AND SAYING IT IS LOSES THEM.
 *
 * `runPublish` used to decide `published` from `entries.every(isTerminalEntry)`
 * alone, never looking at the chain it had just collected. A `--now` publish
 * whose transport deferred its replies therefore settled as `published` with
 * `threadState.queued` still populated, and `releaseDuePosts` scans
 * `status in ("scheduled","publishing")` only — so nothing ever drained it and
 * the replies were never sent. Nothing reported it either: the root post WAS
 * live, so the draft looked entirely successful.
 *
 * The status assertions below are the regression pin. `publish-due.ts`'s own
 * `isSettleable` had the rule right all along
 * (`entries.every(isTerminalEntry) && !chainOutstanding(state)`), and its
 * docblock says explicitly that a gate applying a narrower rule than the thing
 * it guards is how a draft gets stranded. The inline path now shares it.
 */
describe("a transport that returns only half of a deferred chain", () => {
  it("records the queued replies even with no root handle to attach them to", async () => {
    const queued = [{ position: 1, text: "second", dueAt: FUTURE, parent: { ref: "post-1" } }];
    publishNow.mockResolvedValue({ ref: "post-1", queued });
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    const res = await publishDraft(d, { now: true });

    // ⛔ Assert the key is ABSENT, not undefined. A platform whose replies
    // attach by post ref has no separate root handle, and writing
    // `root: undefined` into threadState persists a null the releaser then has
    // to special-case. Dropping the whole entry instead is what loses the
    // replies, which is the bug this whole channel exists to stop.
    expect(res.threads).toHaveLength(1);
    expect("root" in res.threads[0]!).toBe(false);
    expect(res.threads[0]!.queued).toEqual(queued);
    // The root leg itself is still recorded as live, so a retry cannot resend it.
    expect(d.providerPostId).toBe("bluesky:post-1");

    // ⛔ THE REGRESSION PIN. Every leg is terminal here, so the leg-only rule
    // would say "published" and hide this draft from the only scan that could
    // release the reply above.
    expect(d.status).toBe("scheduled");
    expect(d.publishedAt).toBeUndefined();
  });

  it("stays publishable-by-the-releaser until the last queued reply has gone", async () => {
    const queued = [
      { position: 1, text: "second", dueAt: FUTURE, parent: { ref: "post-1" } },
      { position: 2, text: "third", dueAt: FUTURE, parent: { ref: "post-1" } },
    ];
    publishNow.mockResolvedValue({ ref: "post-1", queued });
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    await publishDraft(d, { now: true });

    // ⚠️ A deferred leg has no scheduled time of its own and is due
    // immediately; publish-due reads a null scheduledFor as exactly that. So
    // the draft must not carry a future date it never asked for.
    expect(d.status).toBe("scheduled");
    expect(d.scheduledFor).toBeUndefined();
  });

  it("records an empty queue when the transport hands back a root and defers nothing", async () => {
    publishNow.mockResolvedValue({ ref: "post-1", threadRoot: { uri: "at://root", cid: "c1" } });
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    const res = await publishDraft(d, { now: true });

    // `queued: []` rather than undefined, so the caller persists a chain that is
    // complete rather than one whose replies are unknown.
    expect(res.threads).toEqual([
      { platform: "bluesky", root: { uri: "at://root", cid: "c1" }, queued: [] },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Routing that changes under a publish already in flight                     */
/* -------------------------------------------------------------------------- */

describe("a platform unrouted between the connect sweep and the dispatch", () => {
  it("leaves the leg at the retryable pending seed rather than sending it somewhere nobody chose", async () => {
    // ⛔ THE ROUTE IS RESOLVED AFTER THE CONNECT SWEEP, so an operator changing
    // a platform's routing in Social HQ during a publish (or a settings read
    // failing, which answers `{}` and unroutes everything) leaves a leg that is
    // connected but has nowhere to go. The seed is the failure behaviour: it is
    // already recorded as retryable by the 15-minute ring, so the leg is never
    // both un-sent and forgotten.
    delete process.env.SOCIALMETA_TRANSPORT_OVERRIDES;
    let routed = true;
    setTransportOverridesResolver(() => Promise.resolve(routed ? { bluesky: "direct" } : {}));

    const upload = ensureUploaded as unknown as Mock;
    upload.mockImplementation((asset: MediaAsset) => {
      // The uploads run AFTER the connect sweep and BEFORE the route lookup,
      // which is exactly the window this is about.
      routed = false;
      asset.url ??= "https://cdn.example.test/a.jpg";
      return Promise.resolve(asset);
    });

    const d = draft({
      source: source({ media: [image()] }),
      renders: [render({ platform: "bluesky", mediaIndices: [0] })],
    });

    const res = await publishDraft(d, { now: true });

    expect(publishNow).not.toHaveBeenCalled();
    // The stamp of the route it had when its files were chosen, here the direct one. The
    // release asks whether the platform is on again before it sends the leg.
    expect(res.providerPostId).toBe("bluesky:pending");
    expect(d.status).toBe("scheduled");
    // Not sent, and said so: it used to leave lastError empty and still list
    // the leg under `sent`.
    expect(res.sent).toEqual([]);
    expect(d.lastError).toBe("bluesky: no transport route to publish through; left pending");
  });
});

describe("a platform unrouted between the connect sweep and the route lookup", () => {
  it("leaves the leg at the retryable pending seed rather than sending it somewhere nobody chose", async () => {
    // ⛔ THE ROUTE IS RESOLVED AFTER THE CONNECT SWEEP, so an operator changing
    // a platform's routing in Social HQ in between (or a settings read
    // failing, which answers `{}` and unroutes everything) leaves a leg that is
    // connected but has nowhere to go. The seed is the failure behaviour: it is
    // already recorded as retryable by the 15-minute ring, so the leg is never
    // both un-sent and forgotten.
    delete process.env.SOCIALMETA_TRANSPORT_OVERRIDES;
    let routed = true;
    setTransportOverridesResolver(() => Promise.resolve(routed ? { bluesky: "direct" } : {}));

    registerTransport({
      ...fakeTransport("bluesky"),
      connectStatus: () => {
        // The sweep has its route by now, and the publish looks its own up after the
        // sweep, which is exactly the window this is about.
        routed = false;
        return Promise.resolve({ connected: true, accountId: "a", displayName: "Acme" });
      },
    });

    const d = draft({
      source: source({ media: [image()] }),
      renders: [render({ platform: "bluesky", mediaIndices: [0] })],
    });

    const res = await publishDraft(d, { now: true });

    expect(publishNow).not.toHaveBeenCalled();
    // The PLATFORM namespace, not a route's: nothing can stamp an unrouted leg,
    // so publish-due reports it unroutable instead of releasing it through
    // whichever transport happens to be registered for the platform.
    expect(res.providerPostId).toBe("bluesky:pending");
    expect(d.status).toBe("scheduled");
    // Not sent, and said so: it used to leave lastError empty and still list
    // the leg under `sent`.
    expect(res.sent).toEqual([]);
    expect(d.lastError).toBe("bluesky: no transport route to publish through; left pending");
  });
});

describe("the destination checks when the route changes during the upload", () => {
  const directBoards = vi.fn((): Promise<Array<{ id: string; name: string }>> => Promise.resolve([{ id: "b1", name: "Launches" }]));
  const otherBoards = vi.fn((): Promise<Array<{ id: string; name: string }>> => Promise.resolve([]));
  const directRules = vi.fn(() => Promise.resolve({}));
  const otherRules = vi.fn(() => Promise.resolve({}));
  const otherPublish = vi.fn(() => Promise.resolve({ ref: "z-1" }));
  let overrides: TransportOverrides;

  /** Both platforms start on the direct route; the upload of the image puts `next` in its place. */
  function changeDuringUpload(next: TransportOverrides): void {
    delete process.env.SOCIALMETA_TRANSPORT_OVERRIDES;
    overrides = { pinterest: "direct", reddit: "direct" };
    setTransportOverridesResolver(() => Promise.resolve(overrides));
    registerTransport({ ...fakeTransport("pinterest"), listBoards: directBoards });
    registerTransport({ ...fakeTransport("reddit"), destinationRules: directRules });
    registerAggregator({
      ...zernioAggregator,
      connectStatus: () => Promise.resolve({ connected: true, accountId: "z", displayName: "Zernio" }),
      listBoards: otherBoards,
      destinationRules: otherRules,
      publishNow: otherPublish,
    });
    (ensureUploaded as unknown as Mock).mockImplementation((asset: MediaAsset) => {
      overrides = next;
      asset.url ??= "https://cdn.example.test/a.jpg";
      return Promise.resolve(asset);
    });
  }

  const pin = (board: string) =>
    render({ platform: "pinterest", title: "t", board: { id: board, name: board }, mediaIndices: [0] });
  const post = render({ platform: "reddit", title: "t", subreddit: "smallbusiness", mediaIndices: [0] });
  const publish = (renders: PlatformRender[], opts: PublishOptions = { now: true }) =>
    publishDraft(draft({ source: source({ media: [image()] }), renders }), opts);

  it("checks the Pinterest board with the vendor that sends the pin", async () => {
    changeDuringUpload({ pinterest: "aggregator" });
    const res = await publish([pin("b1")]);

    // The other vendor lists no boards, which would have refused the whole publish.
    expect(otherBoards).not.toHaveBeenCalled();
    expect(directBoards).toHaveBeenCalledTimes(1);
    expect(otherPublish).not.toHaveBeenCalled();
    expect(res.providerPostId).toBe("pinterest:post-1");
  });

  it("reads the subreddit's rules from the vendor that sends the post", async () => {
    changeDuringUpload({ reddit: "aggregator" });
    const res = await publish([post]);

    expect(otherRules).not.toHaveBeenCalled();
    expect(directRules).toHaveBeenCalledTimes(1);
    expect(otherPublish).not.toHaveBeenCalled();
    expect(res.providerPostId).toBe("reddit:post-1");
  });

  it("asks nothing for a platform turned off, so its stale board does not stop the others", async () => {
    changeDuringUpload({ reddit: "direct" });
    const res = await publish([pin("stale"), post]);

    expect(directBoards).not.toHaveBeenCalled();
    expect(res.providerPostId).toBe("pinterest:pending,reddit:post-1");
    expect(res.sent.map((s) => s.platform)).toEqual(["reddit"]);
  });

  it("holds a platform turned off while its board is looked up, whatever the boards are, and sends the others", async () => {
    for (const boards of [[{ id: "b1", name: "Launches" }], []]) {
      publishNow.mockClear();
      changeDuringUpload({ pinterest: "direct", reddit: "direct" });
      directBoards.mockImplementationOnce(() => {
        overrides = { reddit: "direct" };
        return Promise.resolve(boards);
      });
      const res = await publish([pin("b1"), post]);

      expect(publishNow).toHaveBeenCalledTimes(1);
      expect(res.providerPostId).toBe("pinterest:pending,reddit:post-1");
      expect(res.sent.map((s) => s.platform)).toEqual(["reddit"]);
    }
  });

  it("holds Pinterest when it is off for only the first lookup after its boards were read", async () => {
    changeDuringUpload({ pinterest: "direct", reddit: "direct" });
    directBoards.mockImplementationOnce(() => {
      const lookup = vi.fn(() => Promise.resolve(overrides)).mockResolvedValueOnce({ reddit: "direct" });
      setTransportOverridesResolver(lookup);
      return Promise.resolve([]);
    });
    const res = await publish([pin("b1"), post]);

    // On again by the send, but no board was ever confirmed.
    expect(publishNow).toHaveBeenCalledTimes(1);
    expect(res.providerPostId).toBe("pinterest:pending,reddit:post-1");
    expect(res.sent.map((s) => s.platform)).toEqual(["reddit"]);
  });

  it("keeps the aggregator in the stamp of a scheduled leg when its platform is turned off during the lookup", async () => {
    changeDuringUpload({ pinterest: "aggregator" });
    overrides = { pinterest: "aggregator" };
    otherBoards.mockImplementationOnce(() => {
      overrides = {};
      return Promise.resolve([{ id: "b1", name: "Launches" }]);
    });
    const res = await publish([pin("b1")], { at: FUTURE });

    // Direct-shaped, it would be released through the direct transport, which nobody chose.
    expect(res.providerPostId).toBe("via:zernio:pinterest:pending");
  });

  it("holds a platform turned off while another leg of the same aggregator is being sent", async () => {
    changeDuringUpload({ reddit: "aggregator", pinterest: "aggregator" });
    overrides = { reddit: "aggregator", pinterest: "aggregator" };
    otherBoards.mockResolvedValueOnce([{ id: "b1", name: "Launches" }]);
    let release!: (published: { ref: string }) => void;
    otherPublish.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));

    const publishing = publish([post, pin("b1")]);
    await vi.waitFor(() => expect(otherPublish).toHaveBeenCalledTimes(1));
    overrides = { reddit: "aggregator" };
    release({ ref: "z-1" });
    const res = await publishing;

    expect(otherPublish).toHaveBeenCalledTimes(1);
    expect(res.providerPostId).toBe("via:zernio:reddit:z-1,via:zernio:pinterest:pending");
    expect(res.sent.map((s) => s.platform)).toEqual(["reddit"]);
  });
});

/* -------------------------------------------------------------------------- */
/* What `sent` actually means                                                 */
/* -------------------------------------------------------------------------- */

describe("the sent list in the result", () => {
  it("names only the legs a vendor accepted, never one whose send failed", async () => {
    registerTransport(fakeTransport("reddit"));
    process.env.SOCIALMETA_DEFAULT_SUBREDDIT = "smallbusiness";
    publishNow.mockImplementation((input) => {
      if (input.render.platform === "reddit") return Promise.reject(new Error("reddit 500"));
      return Promise.resolve({ ref: "post-ok" });
    });
    const d = draft({
      renders: [render({ platform: "bluesky" }), render({ platform: "reddit" })],
    });

    const res = await publishDraft(d, { now: true });

    // ⛔ `sent` used to be every connected target whatever happened, so the CLI
    // and the copilot reported reddit as published here. It is now the delivery
    // receipt; the failed leg stays pending with its reason in lastError.
    expect(res.sent.map((s) => s.platform)).toEqual(["bluesky"]);
    expect(d.providerPostId).toBe("bluesky:post-ok,reddit:pending");
    expect(d.lastError).toContain("reddit 500");
  });

  it("names every target on the SCHEDULED path too, where nothing was sent at all", async () => {
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    const res = await publishDraft(d, { at: FUTURE });

    expect(publishNow).not.toHaveBeenCalled();
    expect(res.sent.map((s) => s.platform)).toEqual(["bluesky"]);
    expect(res.providerPostId).toBe("bluesky:pending");
  });
});

/* -------------------------------------------------------------------------- */
/* An unknown outcome on "post now"                                           */
/* -------------------------------------------------------------------------- */

/**
 * ⛔ A CREATE WHOSE ANSWER WAS LOST IS NEVER SENT AGAIN BY THE RING.
 *
 * A 5xx, a timeout or a dropped connection on publishNow may mean the post
 * landed and only the answer went missing (retry.ts). The inline path used to
 * leave every failed leg at the seeded `pending`, so publish-due re-sent it on
 * its next tick: a second live post. It now records `failed` with the same
 * operator text publish-due writes for a scheduled leg, and only the Retry
 * button (the rearm route) puts it back in the ring.
 */
describe("an unknown outcome on post now", () => {
  const UNKNOWN_502 =
    "bluesky: outcome unknown, the post may already be live (Bluesky POST createRecord -> 502: Bad Gateway). " +
    "It was not retried, to avoid a duplicate. Check bluesky, and use Retry only if the post is not there.";

  it("fails the leg (not pending) on a vendor 5xx, and the draft with it when nothing went live", async () => {
    publishNow.mockRejectedValue(new BlueskyError(502, "Bad Gateway", "POST", "createRecord"));
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    const res = await publishDraft(d, { now: true });

    expect(d.providerPostId).toBe("bluesky:failed");
    expect(res.providerPostId).toBe("bluesky:failed");
    expect(res.sent).toEqual([]);
    expect(d.lastError).toBe(UNKNOWN_502);
    // Every leg is terminal and none is live: `failed`, as publish-due's
    // settleDraft would write it, never `published` with nothing posted.
    expect(d.status).toBe("failed");
    expect(d.publishedAt).toBeUndefined();
  });

  it("fails the leg on a timeout, which every client reports as status 0", async () => {
    publishNow.mockRejectedValue(new BlueskyError(0, "The operation was aborted due to timeout", "POST", "createRecord"));
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    await publishDraft(d, { now: true });

    expect(d.providerPostId).toBe("bluesky:failed");
    expect(d.lastError).toContain("bluesky: outcome unknown, the post may already be live");
    expect(d.status).toBe("failed");
  });

  it("settles as published when another leg went live, with the unknown leg failed beside it", async () => {
    registerTransport(fakeTransport("reddit"));
    process.env.SOCIALMETA_DEFAULT_SUBREDDIT = "smallbusiness";
    publishNow.mockImplementation((input) => {
      if (input.render.platform === "bluesky") {
        return Promise.reject(new BlueskyError(502, "Bad Gateway", "POST", "createRecord"));
      }
      return Promise.resolve({ ref: "post-ok" });
    });
    const d = draft({
      renders: [render({ platform: "bluesky" }), render({ platform: "reddit" })],
    });

    const res = await publishDraft(d, { now: true });

    expect(d.providerPostId).toBe("bluesky:failed,reddit:post-ok");
    expect(res.sent.map((s) => s.platform)).toEqual(["reddit"]);
    expect(d.lastError).toBe(UNKNOWN_502);
    expect(d.status).toBe("published");
  });

  it("still leaves a clear rejection at pending for the ring to retry", async () => {
    publishNow.mockRejectedValue(new BlueskyError(400, "InvalidRequest", "POST", "createRecord"));
    const d = draft({ renders: [render({ platform: "bluesky" })] });

    await publishDraft(d, { now: true });

    expect(d.providerPostId).toBe("bluesky:pending");
    expect(d.lastError).toBe("bluesky: Bluesky POST createRecord -> 400: InvalidRequest");
    expect(d.status).toBe("scheduled");
  });
});

/* -------------------------------------------------------------------------- */
/* The aggregator sweep                                                       */
/* -------------------------------------------------------------------------- */

describe("sweeping an aggregator that holds several platforms", () => {
  it("asks it once PER PLATFORM, because a connected account is per platform inside one credential", async () => {
    // ⚠️ The sweep memoises the in-flight promise, but its key is
    // `<aggregatorId>|<platform>` and ALL_PLATFORMS has no duplicates, so the
    // memo can never collapse two platforms into one call and is not what keeps
    // the round trip cheap. What IS shared is the account list underneath the
    // vendor's per-platform answer. If this ever becomes one call for two
    // platforms, check first that the vendor really reports both accounts from
    // a single response.
    const aggConnect = vi.fn<Aggregator["connectStatus"]>((p) => Promise.resolve({
      connected: true,
      accountId: `acc_${p}`,
      displayName: "u/examplebrand",
    }));
    registerAggregator({
      id: "zernio",
      platforms: () => ["reddit", "twitter"],
      channelRules: () => ({ maxLength: 40000, countMode: "utf16" }),
      connectStatus: aggConnect,
      publishNow: () => Promise.resolve({ ref: "zp_1" }),
      deletePost: async () => {},
      postFacts: () => Promise.resolve(new Map()),
      postUrl: (_p, ref) => `https://example.test/${ref}`,
    });
    process.env.SOCIALMETA_TRANSPORT_OVERRIDES = JSON.stringify({
      reddit: "aggregator:zernio",
      twitter: "aggregator:zernio",
    });
    invalidateConnectedAccounts();

    const map = await connectedAccounts({ fresh: true });

    expect(aggConnect.mock.calls.map((c) => c[0]).sort()).toEqual(["reddit", "twitter"]);
    expect(map.reddit).toMatchObject({ accountId: "acc_reddit" });
    expect(map.twitter).toMatchObject({ accountId: "acc_twitter" });
  });
});
