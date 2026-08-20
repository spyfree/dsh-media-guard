import assert from "node:assert/strict";
import { test } from "node:test";
import { offloadRequestImages } from "@deepseek-ai/dsh-llm";
import { resolveGuardConfig } from "../src/config.js";
import { buildMediaLedger } from "../src/ledger.js";
import { createMediaGuard } from "../src/media-guard.js";
import { image, ref, user } from "./helpers.js";

const DSH_RC8_DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;

test("protect output is already safe for DSH rc.8's default adapter offload pass", async () => {
  const config = resolveGuardConfig({}).config;
  const messages = [
    user(...Array.from({ length: 6 }, (_, index) => image(ref(375_000, `aggregate-${index}`)))),
  ];
  const result = await createMediaGuard().project(messages, {
    provider: "official-adapter",
    mode: config.mode,
    profiles: config.profiles,
    adapterMaxRequestImageBytes: config.adapterMaxRequestImageBytes,
    adapterMaxRequestImageBytesByProvider: config.adapterMaxRequestImageBytesByProvider,
  });

  assert.ok(result.report.externalized > 0);
  assert.ok(
    buildMediaLedger(result.messages).reduce((sum, item) => sum + item.serializedBytes, 0) <=
      config.adapterMaxRequestImageBytes,
  );
  assert.equal(
    offloadRequestImages(result.messages, DSH_RC8_DEFAULT_MAX_REQUEST_IMAGE_BYTES),
    result.messages,
    "the official adapter must not perform a second, invisible removal",
  );
});

test("a mirrored route ceiling caps a wider media-guard profile", async () => {
  const config = resolveGuardConfig({
    profiles: {
      vision: {
        maxMediaBlocks: 8,
        maxSerializedMediaBytes: 24 * 1024 * 1024,
        maxDecodedMediaBytes: 24 * 1024 * 1024,
        maxSerializedBytesPerImage: 24 * 1024 * 1024,
        adapterMaxRequestImageBytes: 8 * 1024 * 1024,
      },
    },
  }).config;
  const result = await createMediaGuard().project(
    [
      user(
        image(ref(3_000_000, "route-a")),
        image(ref(3_000_000, "route-b")),
        image(ref(3_000_000, "route-c")),
      ),
    ],
    {
      provider: "vision",
      mode: "protect",
      profiles: config.profiles,
      adapterMaxRequestImageBytes: config.adapterMaxRequestImageBytes,
      adapterMaxRequestImageBytesByProvider: config.adapterMaxRequestImageBytesByProvider,
    },
  );

  assert.equal(result.report.budget.maxSerializedMediaBytes, 8 * 1024 * 1024);
  assert.equal(offloadRequestImages(result.messages, 8 * 1024 * 1024), result.messages);
});
