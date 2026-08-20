# Changelog

## 0.1.0-alpha.2 (2026-08-20)

- Align runtime, client, attachment, and Web-server peers and tests with DSH
  0.1.0-rc.8.
- Reposition Media Guard above rc.8's built-in attachment admission and
  `offloadRequestImages()` baseline: compression, content-address dedup,
  intelligent retention, Evidence Notes, and observability remain plugin scope.
- Cap each resolved serialized-media budget to a mirrored adapter
  `maxRequestImageBytes` (20 MiB by default, configurable per route), preventing
  an official adapter from silently applying a second removal after `protect`.
- Add rc.8 coexistence tests proving protected output is a no-op to the core
  oldest-first offload helper.
- Ship the attachment-store-backed sharp codec: deterministic WebP quality and
  dimension reduction, exact serialized-byte enforcement, bounded host saves,
  and source/target variant caching.
- Wire the codec into the plugin entrypoint, making `optimize` mode functional.
- Add a metadata-only report dashboard at `/media-guard`, a read-only JSON
  endpoint, a 100-entry recent history, and process-lifetime totals. The route
  is optional and does not affect headless profiles.
- Add the browser client half: the DSH home composer dock now shows a live,
  metadata-only one-line status summary alongside the existing stats strip,
  scoped to the active session; the detailed dashboard remains available as an
  optional process-wide secondary view.
- Keep a bounded per-session latest index so the home row does not lose its
  current report when the shared detail ring advances; the configured refresh
  cadence is advertised by the report API.
- Add marketplace plugin metadata, optional Web-server peer metadata, and a
  machine-readable privacy/permissions disclosure.

## 0.1.0-alpha.0

Initial port of pi-media-guard to DeepSeek Harness.

- Zero-byte-cost media ledger over content-addressed attachment references,
  including images nested in tool-result blocks.
- Deterministic keep/externalize planner with dedup, per-image and aggregate
  ceilings, and current-turn-first priorities.
- Evidence Notes for externalized media: factual fields only.
- `llm/stream` waterfall wiring: agent-loop requests only, projected
  re-dispatch, structural recursion termination, emergency image-strip on
  projection failure.
- observe/optimize/protect modes; per-field strict config with protective
  fallback; per-provider-route budget profiles.
- `media-guard/report` event after each guarded call.
- 53 tests: unit suites, the four-image 6,567,972-byte aggregate regression,
  and fast-check property invariants.
- No compression codec in this initial alpha: without one the guard
  deduplicates and externalizes deterministically.
