import assert from "node:assert/strict";
import { test } from "node:test";
import { AttachmentId, type ImageAttachmentRef } from "@deepseek-ai/dsh-attachment";
import sharp from "sharp";
import { base64BytesForBinary } from "../src/media-bytes.js";
import { createSharpImageCodec, type ImageAttachmentStore } from "../src/sharp-codec.js";

async function sourceImage(): Promise<{ data: Uint8Array; ref: ImageAttachmentRef }> {
  const data = await sharp({
    create: {
      width: 1600,
      height: 1200,
      channels: 3,
      background: { r: 76, g: 110, b: 245 },
    },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  return {
    data,
    ref: {
      attachmentId: AttachmentId(`sha256:${"a".repeat(64)}`),
      mediaType: "image/png",
      bytes: data.byteLength,
      width: 1600,
      height: 1200,
      name: "dashboard.png",
    },
  };
}

test("sharp codec stores a reusable WebP variant within the serialized budget", async () => {
  const source = await sourceImage();
  let reads = 0;
  const saves: { data: Uint8Array; mediaType: string; name?: string }[] = [];
  const store: ImageAttachmentStore = {
    async readImage(ref) {
      reads += 1;
      assert.equal(ref, source.ref);
      return source;
    },
    async saveImage(input) {
      saves.push(input);
      const metadata = await sharp(input.data).metadata();
      return {
        attachmentId: AttachmentId(`sha256:${"b".repeat(64)}`),
        mediaType: input.mediaType,
        bytes: input.data.byteLength,
        width: metadata.width ?? 0,
        height: metadata.height ?? 0,
        ...(input.name === undefined ? {} : { name: input.name }),
      };
    },
  };
  const codec = createSharpImageCodec(store);
  const target = { maxWidth: 800, maxHeight: 800, maxSerializedBytes: 40_000 };

  const [first, second] = await Promise.all([
    codec.constrain(source.ref, target),
    codec.constrain(source.ref, target),
  ]);

  assert.ok(first);
  assert.equal(second, first);
  assert.equal(reads, 1);
  assert.equal(saves.length, 1);
  assert.equal(first.mediaType, "image/webp");
  assert.ok(first.width <= target.maxWidth);
  assert.ok(first.height <= target.maxHeight);
  assert.ok(base64BytesForBinary(first.bytes) <= target.maxSerializedBytes);
  assert.equal(first.name, "dashboard.webp");
});

test("sharp codec declines a target that cannot contain a valid image", async () => {
  const source = await sourceImage();
  let saves = 0;
  const store: ImageAttachmentStore = {
    async readImage() {
      return source;
    },
    async saveImage() {
      saves += 1;
      throw new Error("unreachable");
    },
  };

  const result = await createSharpImageCodec(store).constrain(source.ref, {
    maxWidth: 1,
    maxHeight: 1,
    maxSerializedBytes: 4,
  });

  assert.equal(result, null);
  assert.equal(saves, 0);
});
