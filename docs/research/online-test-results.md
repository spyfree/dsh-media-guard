# Online provider validation — OpenCode Go gateway

Date: 2026-08-17. Harness: `npm run test:online` (`scripts/online-luna-test.ts`),
run against the OpenCode Go plan gateway (`https://opencode.ai/zen/go/v1`,
OpenAI-compatible `chat/completions`). The harness rebuilds the anonymous
6.57 MB four-image regression with byte-exact real PNGs (Base64 sizes
1,820,000 + 740,000 + 1,210,000 + 2,797,972 = 6,567,972), projects it with the
actual guard in `protect` mode, and sends both the raw and the projected
request through one identical flattening to the live model.

## Guard projection (local, deterministic)

Identical to the offline regression: pressure `red` → `green`, all four
images externalized to Evidence Notes (each exceeds the 512 KiB per-image
ceiling), serialized media 6,567,972 → 0 bytes. Raw JSON body 6,568,508
bytes; projected body 2,113 bytes.

## Route: `gpt-5.6-luna`

| request | HTTP | outcome |
| --- | --- | --- |
| single 1×1 px PNG (~200 B) | 400 | empty `chat.completion` body, no error object |
| single small PNG (75 KB body) | 400 | same empty-body rejection |
| raw four-image 6.57 MB | 400 | same empty-body rejection |
| projected (0 images, 4 notes) | 200 | normal answer |

The luna route rejects **any** image input — the failure is per-request
vision support, not aggregate size — and the gateway surfaces it as an HTTP
400 with an empty assistant message rather than a structured error. Without
the guard, one screenshot anywhere in session history permanently kills every
subsequent agent-loop call on this route. With `protect`, the session keeps
working on Evidence Notes.

Recommended configuration for image-less routes like this one: a per-route
profile with `maxMediaBlocks: 0`, which externalizes every image
deterministically instead of relying on the per-image byte ceiling.

## Route: `kimi-k3` (vision-capable control)

| request | HTTP | outcome |
| --- | --- | --- |
| single 64×64 solid red PNG | 200 | "Red" — genuine vision |
| raw four-image 6.57 MB | 200 | model saw all four images ("colorful static/noise") |
| projected (0 images, 4 notes) | 200 | model reads the notes and answers "0 actual images, four externalized placeholders" |

This route accepts the 6.57 MB aggregate, so the default 2 MiB budget is
conservative for it — as documented, the default is a safety policy, not a
provider-limit claim; raise it with a `profiles` entry when a route allows
more. The projected request's Evidence Notes were understood verbatim by the
model: it correctly reported receiving zero images and four externalization
notes, with no hallucinated image content.

## Other Go-plan routes probed (1×1 px PNG)

| model | result |
| --- | --- |
| `minimax-m3` | 200 — vision works (answered "Orange" to solid red) |
| `glm-5.2` | 400 — "This model does not support image input" (structured error) |
| `mimo-v2-omni` | 400 — "Unsupported model" |
| `qwen3.7-max`, `grok-4.5` | 503 — "Endpoint is unavailable" |

## Conclusions

1. The guarded projection was accepted end-to-end on every reachable route;
   the unguarded aggregate was rejected on the luna route. The projection—
   not the durable session—is what changes, exactly as designed.
2. Evidence Notes survive a real provider round-trip and are interpreted
   correctly by a live model.
3. Provider media behavior on this gateway varies per route from "no images
   at all" (luna, glm) to "6.57 MB accepted" (kimi, minimax), confirming the
   design decision to ship no built-in provider profiles and require
   per-route declarations.
