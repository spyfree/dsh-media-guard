import type {
  ImageAttachmentRef,
  ImageMediaType,
  SaveImageAttachment,
  StoredImageAttachment,
} from "@deepseek-ai/dsh-attachment";
import sharp from "sharp";
import type { ImageCodec, ImageTarget } from "./domain.js";
import { base64BytesForBinary } from "./media-bytes.js";

export interface ImageAttachmentStore {
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment>;
  saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef>;
}

const OUTPUT_MEDIA_TYPE: ImageMediaType = "image/webp";
const MAX_QUALITY = 82;
const MIN_QUALITY = 20;
const DIMENSION_SCALE = 0.75;

function cacheKey(ref: ImageAttachmentRef, target: ImageTarget): string {
  return [ref.attachmentId, target.maxWidth, target.maxHeight, target.maxSerializedBytes].join(":");
}

function variantName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const stem = name.replace(/\.[^./\\]+$/u, "");
  return `${stem || "image"}.webp`;
}

function fitDimensions(ref: ImageAttachmentRef, target: ImageTarget): [number, number] | null {
  if (target.maxWidth < 1 || target.maxHeight < 1 || ref.width < 1 || ref.height < 1) return null;
  const scale = Math.min(1, target.maxWidth / ref.width, target.maxHeight / ref.height);
  return [Math.max(1, Math.floor(ref.width * scale)), Math.max(1, Math.floor(ref.height * scale))];
}

function nextDimensions(width: number, height: number): [number, number] | null {
  if (width === 1 && height === 1) return null;
  return [
    width === 1 ? 1 : Math.max(1, Math.floor(width * DIMENSION_SCALE)),
    height === 1 ? 1 : Math.max(1, Math.floor(height * DIMENSION_SCALE)),
  ];
}

function fits(bytes: Uint8Array, maxSerializedBytes: number): boolean {
  return bytes.byteLength > 0 && base64BytesForBinary(bytes.byteLength) <= maxSerializedBytes;
}

async function encode(
  data: Uint8Array,
  width: number,
  height: number,
  quality: number,
): Promise<Uint8Array> {
  return sharp(data, { animated: true })
    .rotate()
    .resize({ width, height, fit: "inside", withoutEnlargement: true })
    .webp({ quality, effort: 4, smartSubsample: true })
    .toBuffer();
}

async function bestVariant(data: Uint8Array, ref: ImageAttachmentRef, target: ImageTarget) {
  let dimensions = fitDimensions(ref, target);
  while (dimensions !== null) {
    const [width, height] = dimensions;
    const high = await encode(data, width, height, MAX_QUALITY);
    if (fits(high, target.maxSerializedBytes)) return high;

    const low = await encode(data, width, height, MIN_QUALITY);
    if (fits(low, target.maxSerializedBytes)) {
      let accepted = low;
      let lower = MIN_QUALITY + 1;
      let upper = MAX_QUALITY - 1;
      while (lower <= upper) {
        const quality = Math.floor((lower + upper) / 2);
        const candidate = await encode(data, width, height, quality);
        if (fits(candidate, target.maxSerializedBytes)) {
          accepted = candidate;
          lower = quality + 1;
        } else {
          upper = quality - 1;
        }
      }
      return accepted;
    }
    dimensions = nextDimensions(width, height);
  }
  return null;
}

class SharpImageCodec implements ImageCodec {
  private readonly variants = new Map<string, Promise<ImageAttachmentRef | null>>();

  constructor(private readonly store: ImageAttachmentStore) {}

  constrain(ref: ImageAttachmentRef, target: ImageTarget): Promise<ImageAttachmentRef | null> {
    const key = cacheKey(ref, target);
    const cached = this.variants.get(key);
    if (cached !== undefined) return cached;
    const pending = this.createVariant(ref, target).catch((error: unknown) => {
      this.variants.delete(key);
      throw error;
    });
    this.variants.set(key, pending);
    return pending;
  }

  private async createVariant(
    ref: ImageAttachmentRef,
    target: ImageTarget,
  ): Promise<ImageAttachmentRef | null> {
    if (target.maxSerializedBytes < 4) return null;
    const stored = await this.store.readImage(ref);
    const data = await bestVariant(stored.data, stored.ref, target);
    if (data === null) return null;
    const name = variantName(ref.name);
    const variant = await this.store.saveImage({
      data,
      mediaType: OUTPUT_MEDIA_TYPE,
      ...(name === undefined ? {} : { name }),
    });
    if (
      variant.width > target.maxWidth ||
      variant.height > target.maxHeight ||
      base64BytesForBinary(variant.bytes) > target.maxSerializedBytes
    ) {
      return null;
    }
    return variant;
  }
}

/**
 * Create the attachment-store-backed codec used by the plugin. Successful
 * variants are content addressed by the host and reused in-process for every
 * repeated source/target pair; image bytes never enter reports or logs.
 */
export function createSharpImageCodec(store: ImageAttachmentStore): ImageCodec {
  return new SharpImageCodec(store);
}
