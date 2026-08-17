/**
 * Online integration test against a real OpenAI-compatible provider.
 *
 * Recreates the anonymous 6.57 MB four-image regression with REAL PNG bytes
 * (byte-for-byte the fixture's serialized sizes), projects the request with
 * the actual media guard, and sends both the raw and the projected request to
 * a live model to verify:
 *
 *   1. the unguarded aggregate is rejected by the provider (the incident), and
 *   2. the guarded projection is accepted and answered.
 *
 * Usage:
 *   OPENCODE_API_KEY=sk-... npx tsx scripts/online-luna-test.ts [--model gpt-5.6-luna] [--skip-raw]
 *
 * Env:
 *   OPENCODE_API_KEY   required, bearer key for the gateway
 *   OPENCODE_BASE_URL  optional, defaults to the OpenCode Go plan endpoint
 *                      https://opencode.ai/zen/go/v1 (pay-as-you-go credits
 *                      use https://opencode.ai/zen/v1 instead)
 *
 * The key is read from the environment only; it is never written to disk or
 * included in any output.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import type { ImageAttachmentRef } from "@deepseek-ai/dsh-attachment";
import { AttachmentId } from "@deepseek-ai/dsh-attachment";
import type { ContentBlock, Message } from "@deepseek-ai/dsh-llm";
import { createMediaGuard } from "../src/media-guard.js";
import { assistantToolCall, toolResult, user } from "../test/helpers.js";

// The founding incident's Base64 sizes; decoded = serialized / 4 * 3.
const ANONYMOUS_BASE64_LENGTHS = [1_820_000, 740_000, 1_210_000, 2_797_972] as const;

const BASE_URL = process.env.OPENCODE_BASE_URL ?? "https://opencode.ai/zen/go/v1";
const API_KEY = process.env.OPENCODE_API_KEY;
const MODEL = argValue("--model") ?? "gpt-5.6-luna";
const SKIP_RAW = process.argv.includes("--skip-raw");

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

// --- exact-size PNG generation -------------------------------------------

function pngChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])), 0);
  return Buffer.concat([header, data, crc]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Deterministic pseudo-random bytes (xorshift32) so runs are reproducible. */
function noiseBytes(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  return out;
}

/**
 * A valid RGB noise PNG padded with a private ancillary chunk ("pdAt") to an
 * exact decoded byte length. Decoders ignore the pad chunk; the visible image
 * is genuine 400x300 noise, and the total file size is byte-exact.
 */
function exactSizePng(decodedBytes: number, seed: number): Buffer {
  const width = 400;
  const height = 300;
  const ihdr = pngChunk(
    "IHDR",
    Buffer.from([
      ...uint32(width),
      ...uint32(height),
      8, // bit depth
      2, // color type: truecolor RGB
      0,
      0,
      0,
    ]),
  );
  const scanlines = Buffer.alloc(height * (1 + width * 3));
  const noise = noiseBytes(height * width * 3, seed);
  for (let y = 0; y < height; y++) {
    scanlines[y * (1 + width * 3)] = 0; // filter: none
    noise.copy(scanlines, y * (1 + width * 3) + 1, y * width * 3, (y + 1) * width * 3);
  }
  const idat = pngChunk("IDAT", deflateSync(scanlines, { level: 9 }));
  const iend = pngChunk("IEND", Buffer.alloc(0));
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const baseSize = signature.length + ihdr.length + idat.length + iend.length;
  const padLength = decodedBytes - baseSize - 12; // 12 = pad chunk length+type+crc
  if (padLength < 0) throw new Error(`target ${decodedBytes} smaller than base PNG ${baseSize}`);
  const pad = pngChunk("pdAt", noiseBytes(padLength, seed ^ 0x9e3779b9));
  const png = Buffer.concat([signature, ihdr, idat, pad, iend]);
  if (png.length !== decodedBytes) {
    throw new Error(`generated ${png.length} bytes, wanted ${decodedBytes}`);
  }
  return png;
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

// --- fixture messages backed by real bytes --------------------------------

interface RealImage {
  ref: ImageAttachmentRef;
  dataUrl: string;
}

function realImages(): RealImage[] {
  return ANONYMOUS_BASE64_LENGTHS.map((serialized, index) => {
    const decoded = (serialized / 4) * 3;
    const png = exactSizePng(decoded, 0x1234 + index);
    const base64 = png.toString("base64");
    if (base64.length !== serialized) {
      throw new Error(`base64 ${base64.length} bytes, wanted ${serialized}`);
    }
    const hash = createHash("sha256").update(png).digest("hex");
    return {
      ref: {
        attachmentId: AttachmentId(`sha256:${hash}`),
        mediaType: "image/png",
        bytes: decoded,
        width: 400,
        height: 300,
      },
      dataUrl: `data:image/png;base64,${base64}`,
    };
  });
}

function fourImageFailureMessages(images: RealImage[]): Message[] {
  const messages: Message[] = [user({ type: "text", text: "Inspect these four screenshots." })];
  images.forEach((image, index) => {
    const callId = `anonymous-call-${index + 1}`;
    messages.push(assistantToolCall(callId, "read", `{"path":"screenshot-${index + 1}.png"}`));
    messages.push(toolResult(callId, { type: "image", attachment: image.ref }));
  });
  return messages;
}

// --- DSH messages -> OpenAI chat completion -------------------------------

type OpenAiPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/**
 * Flattens the request into one user message: text blocks stay text (evidence
 * notes included), surviving image refs are resolved to their real data URLs.
 * Both the raw and the projected request go through this same mapping, so the
 * only difference between the two provider calls is the guard's projection.
 */
function toOpenAiRequest(messages: Message[], byAttachment: Map<string, string>): object {
  const parts: OpenAiPart[] = [];
  const walk = (blocks: readonly ContentBlock[]): void => {
    for (const block of blocks) {
      if (typeof block !== "object" || block === null) continue;
      if (block.type === "text") parts.push({ type: "text", text: block.text });
      else if (block.type === "image") {
        const url = byAttachment.get(block.attachment.attachmentId as string);
        if (!url) throw new Error(`no bytes for ${block.attachment.attachmentId}`);
        parts.push({ type: "image_url", image_url: { url } });
      } else if (block.type === "tool-result") walk(block.content);
    }
  };
  for (const message of messages) if (Array.isArray(message.content)) walk(message.content);
  parts.push({
    type: "text",
    text: "How many actual images (not textual placeholders) did you receive? Answer with the count and one sentence.",
  });
  return { model: MODEL, max_tokens: 1000, messages: [{ role: "user", content: parts }] };
}

interface CallOutcome {
  status: number;
  bodyExcerpt: string;
  requestBytes: number;
}

async function callProvider(request: object): Promise<CallOutcome> {
  if (!API_KEY) throw new Error("OPENCODE_API_KEY is not set");
  const body = JSON.stringify(request);
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
    body,
  });
  const bodyText = await response.text();
  return {
    status: response.status,
    bodyExcerpt: bodyText.slice(0, 1200),
    requestBytes: body.length,
  };
}

// --- run -------------------------------------------------------------------

async function main(): Promise<void> {
  if (!API_KEY) {
    console.error("OPENCODE_API_KEY is not set; aborting without calling the provider.");
    process.exitCode = 2;
    return;
  }

  const images = realImages();
  const byAttachment = new Map(images.map((i) => [i.ref.attachmentId as string, i.dataUrl]));
  const messages = fourImageFailureMessages(images);

  const guard = createMediaGuard();
  const result = await guard.project(messages, { mode: "protect" });
  console.log("--- guard report ---");
  console.log(
    JSON.stringify(
      {
        pressure: result.report.pressure,
        currentPressure: result.report.currentPressure,
        before: result.report.before,
        after: result.report.after,
        kept: result.report.kept,
        externalized: result.report.externalized,
        budget: result.report.budget,
      },
      null,
      2,
    ),
  );

  if (!SKIP_RAW) {
    console.log(`\n--- raw (unguarded) request -> ${MODEL} ---`);
    const raw = await callProvider(toOpenAiRequest(messages, byAttachment));
    console.log(`request body: ${raw.requestBytes.toLocaleString()} bytes`);
    console.log(`status: ${raw.status}`);
    console.log(raw.bodyExcerpt);
  }

  console.log(`\n--- projected (guarded) request -> ${MODEL} ---`);
  const projected = await callProvider(toOpenAiRequest(result.messages, byAttachment));
  console.log(`request body: ${projected.requestBytes.toLocaleString()} bytes`);
  console.log(`status: ${projected.status}`);
  console.log(projected.bodyExcerpt);
}

await main();
