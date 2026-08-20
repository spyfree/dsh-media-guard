# dsh-media-guard design

Source-verified design notes for porting pi-media-guard's request-image optimizer to DeepSeek Harness. The original ecosystem research lives in [docs/research/dsh-plugin-ecosystem.md](docs/research/dsh-plugin-ecosystem.md); it is retained as a historical rc.5/rc.6 baseline and is superseded where this file says otherwise. Current DSH references are against `deepseek-ai/deepseek-harness` tag `dsh-v0.1.0-rc.8` (`141eb6fe`).

## 1. The rc.8 layering model

DSH rc.8 owns baseline safety:

- attachment admission rejects an image above 3.5 MiB, 40 million pixels, or 2000 px on either side, and rejects a submitted message above 20 images or 100 MiB by default;
- `packages/llm/llm/src/content.ts` exports `offloadRequestImages()`;
- the official Pi AI and DeepSeek adapters call that helper with a configurable `maxRequestImageBytes`, defaulting to 20 MiB of aggregate Base64 image payload;
- the helper replaces oldest images with fixed text until the request fits.

The old premise that DSH has no cross-turn aggregate request ceiling is therefore false as of rc.8. Media Guard does not replace those admission and adapter hard stops. It runs earlier and adds the policy DSH intentionally does not provide: compression/WebP variants, content-address deduplication, current-working-set and source-aware retention, stricter count/per-image/aggregate budgets, factual Evidence Notes, metadata-only reports, and a uniform `llm/stream` layer for third-party adapters that omit the core helper.

The two layers normally do not remove twice. Media Guard's 2 MiB default is below DSH's 20 MiB adapter default. A configured Media Guard serialized budget is additionally capped to a mirrored `adapterMaxRequestImageBytes`; route-specific mirrors win. In `protect` mode this makes the downstream rc.8 offload pass a no-op. `observe` and `optimize` intentionally leave overflow in place, so their report is the Media Guard boundary, not a promise about a later adapter-only removal.

## 2. Hook choice: `llm/stream` short-circuit, no upstream PR

The `llm/stream` waterfall receives the full `GenerateOptions` before the
adapter resolves attachment bytes. Loop-built requests arrive deep-frozen and
carry a process-local identity (`isAgentLoopRequest`); listeners must not
rewrite them. The guard therefore:

1. acts only when `isAgentLoopRequest(options)` is true;
2. computes a projection over the messages (never mutating them);
3. when anything changed, **short-circuits by dispatching a fresh projected
   request** through `ctx.llm.stream(...)` — the same pattern DSH's own
   `dsh-llm-replay` test middleware uses to answer requests without reaching
   the adapter.

The projected request is hand-built, so on re-entry the listener passes it
straight through: recursion terminates structurally, not by flags. Acting
only on loop requests also keeps the guard out of other plugins' internal
calls (vision bridges' VLM traffic, compaction summaries, replay fixtures).

Two honest caveats, tracked for the M2 milestone:

- the `llm/stream` doc comment says listeners "read it, never rewrite it"
  (reconstructability). A short-circuit dispatch does not rewrite the frozen
  request, but a sanctioned projection seam upstream (in the adapter
  conversion or `buildRequest`) would be architecture-consistent — worth a
  PR once the plugin has usage evidence;
- a re-dispatched request loses `PreparedLlmCall` binding and re-runs
  earlier waterfall listeners; the coexistence matrix with popular
  vision-bridge plugins needs explicit testing.

## 3. Zero-byte accounting

DSH image blocks are `{ type: "image", attachment: ImageAttachmentRef }`
where the ref carries `attachmentId` (`sha256:<hex>` content address),
`bytes`, `width`, `height`, `mediaType`. Consequences the code leans on:

- identity is free: `hash = ref.attachmentId` — no reading, no digesting
  (the Pi original had to decode and hash Base64 payloads);
- sizes are free: `decodedBytes = ref.bytes`,
  `serializedBytes = 4 * ceil(bytes / 3)` (what a Base64-embedding adapter
  will spend);
- the whole observe/plan path allocates nothing per byte of media.

## 4. What is ported unchanged from pi-media-guard

- the planner: priority ranking (current-turn user 700 → historical other
  300), dedup by hash keeping the first-ranked copy, per-image then
  aggregate ceilings, deterministic reasons (`duplicate`,
  `per-image-budget`, `aggregate-budget`);
- fair-share compression targets divided by keepable **unique** images
  (min(unique, maxMediaBlocks)), duplicates compressed too so dedup keeps
  collapsing, bounded concurrency 2, 10 s per-image timeout;
- evidence notes: factual fields only, no invented descriptions, no
  operative directives;
- the failure policy: projection failure → strip all image leaves via a
  deliberately simpler second path; a second failure passes the request
  through as the lesser evil; never silently send the oversized original;
- modes observe/optimize/protect; per-field strict config that degrades
  toward defaults, never toward "off";
- adapter-ceiling alignment: the default mirror is rc.8's 20 MiB and each
  provider route can mirror a stricter or wider adapter setting; the mirror
  caps the guard budget but never configures the adapter itself;
- the four-image regression fixture (6,567,972 Base64 bytes) and the
  property-test invariants.

## 5. What is intentionally different

- **No built-in provider profiles.** DSH provider routes are
  deployment-defined strings; shipping a table of guessed names would be
  wrong the day it lands. The default budget applies until the user declares
  `profiles.<route-id>`.
- **The codec returns refs, not bytes.** `ImageCodec.constrain(ref, target)`
  → new `ImageAttachmentRef`. The implementation wraps `ctx.attachments`
  (readImage → sharp WebP encode → saveImage), caching variants by the
  original content address plus target; the planning pipeline stays byte-free.
  sharp is this package's own dependency — core's copy belongs to
  `dsh-attachment-local` and pnpm does not expose it to plugins.
- **Reporting stays event-driven.** `media-guard/report` carries the full
  `GuardReport`; the shipped host surface records that same metadata into a
  100-entry in-memory ring and serves it through the optional Web server. The
  browser half passes the active session id to the endpoint and registers a
  compact one-line summary in DSH's existing `conversation.composer.dock` home
  strip; the validated `statusPollIntervalMs` is advertised by the endpoint;
  `/media-guard` remains the process-wide detailed optional page. The host
  retains latest session summaries in a bounded identity index separate from
  the 100-entry detail ring. The guard pipeline does not depend on the UI.
- **Message rebuilding is path-aware.** DSH nests images inside tool-result
  blocks (recursively, per `contentHasImage`), so ledger locations are index
  paths and rebuilds preserve tool-result structure; changed messages are
  re-frozen with their identity kept (`freezeMessage({ ...message, content })`).

## 6. Milestones

- **M0 (complete):** ledger, planner, evidence notes, config,
  `llm/stream` wiring, emergency path, regression and fast-check invariants.
- **M1 (implementation complete; live validation pending):** sharp codec behind the ref interface
  (`ctx.attachments.readImage` → WebP encode → `saveImage`), in-process variant
  cache keyed by source content address and target, and a real `optimize` mode.
  Unit/integration seams are covered; the full-profile codec smoke test remains
  a release gate and must not be inferred from the mocked attachment store.
- **M2 (partially complete):** rc.8 package/API compatibility and coexistence
  with `offloadRequestImages()` are covered; upstream sanctioned-seam PR,
  vision-bridge coexistence matrix, and optional DeepSeek-wire payload audit
  remain open.
- **M3 (implementation complete; publication pending):** metadata-only home
  status row, detailed report UI and JSON endpoint, marketplace-compatible
  manifest/disclosure, and `dsh-plugin` discovery. npm publication with
  provenance and curated-list submissions remain release operations rather than
  runtime implementation.

## 7. Compatibility risk

DSH is a 0.1.0-rc developer preview and announces breaking changes. The
whole host contact surface is: `Context.on/emit`, `ctx.llm.stream`,
`isAgentLoopRequest`, `freezeMessage`, the `Message`/`ContentBlock` shapes,
`ImageAttachmentRef`, `ctx.attachments`, and the optional rc.8 `webServer`
route registry — one adapter file's worth. The report route waits dynamically
for the optional service, so headless profiles keep the same request path.
Peer ranges now start at the verified rc.8 line.

DSH does not expose a provider-neutral route capability carrying the adapter's
resolved `maxRequestImageBytes`, so Media Guard cannot discover a non-default
value. Configuration mirrors it explicitly. A mismatch is observable in
`observe`/`optimize` only after the adapter and cannot be included in Media
Guard's report; `protect` plus a correct mirror avoids that blind second pass.
