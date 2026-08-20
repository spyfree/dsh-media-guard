import type { GuardMode, MediaBudget, MediaBudgetOverride } from "./domain.js";
import { DEFAULT_COMPRESSION_TIMEOUT_MS } from "./media-guard.js";
import { DEFAULT_REPORT_POLL_INTERVAL_MS } from "./report-protocol.js";

export const DSH_DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;

/** A route budget plus the matching downstream adapter request ceiling. */
export type ProviderBudgetOverride = MediaBudgetOverride & {
  /** Mirrors the route's adapter setting; it does not configure the adapter. */
  adapterMaxRequestImageBytes?: number;
};

/** Plugin configuration accepted from the cordis layer (`config:` in a patch). */
export interface Config {
  /** `false` bypasses the guard entirely — no inventory, no projection. */
  enabled?: boolean;
  /** `observe` reports only; `optimize` compresses only; `protect` (default) compresses then externalizes. */
  mode?: GuardMode;
  /** Overrides applied on top of the default budget for every provider. */
  budget?: MediaBudgetOverride;
  /**
   * Mirror of the downstream adapter's aggregate Base64 image ceiling. The
   * guard's serialized budget is capped to it. Defaults to DSH rc.8's 20 MiB.
   * This field does not configure the adapter itself.
   */
  adapterMaxRequestImageBytes?: number;
  /** Per-provider-route budget and adapter-ceiling overrides. */
  profiles?: Record<string, ProviderBudgetOverride>;
  /** Upper bound per image compression attempt; non-positive disables the timeout. */
  compressionTimeoutMs?: number;
  /** `true` prints a one-line report summary to stderr after each projection. */
  log?: boolean;
  /** Refresh cadence advertised to the browser home status row, in milliseconds. */
  statusPollIntervalMs?: number;
}

export interface ResolvedGuardConfig {
  enabled: boolean;
  mode: GuardMode;
  budget?: MediaBudgetOverride;
  profiles: Record<string, MediaBudgetOverride>;
  adapterMaxRequestImageBytes: number;
  adapterMaxRequestImageBytesByProvider: Record<string, number>;
  compressionTimeoutMs: number;
  log: boolean;
  statusPollIntervalMs: number;
}

export interface GuardConfigResolution {
  config: ResolvedGuardConfig;
  /** Human-readable rejections; each rejected field fell back to its default. */
  diagnostics: string[];
}

const DEFAULT_CONFIG: ResolvedGuardConfig = Object.freeze({
  enabled: true,
  mode: "protect",
  profiles: Object.freeze({}),
  adapterMaxRequestImageBytes: DSH_DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  adapterMaxRequestImageBytesByProvider: Object.freeze({}),
  compressionTimeoutMs: DEFAULT_COMPRESSION_TIMEOUT_MS,
  log: false,
  statusPollIntervalMs: DEFAULT_REPORT_POLL_INTERVAL_MS,
});

const BUDGET_KEYS: readonly (keyof MediaBudget)[] = [
  "maxMediaBlocks",
  "maxSerializedMediaBytes",
  "maxDecodedMediaBytes",
  "maxSerializedBytesPerImage",
];

const MODES: readonly GuardMode[] = ["observe", "optimize", "protect"];

const UNSAFE_PROFILE_NAMES = new Set(["__proto__", "prototype", "constructor"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveByteCeiling(
  value: unknown,
  where: string,
  diagnostics: string[],
): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  diagnostics.push(`${where} must be a positive integer`);
  return undefined;
}

function parseBudgetOverride(
  value: unknown,
  where: string,
  diagnostics: string[],
  allowAdapterCeiling = false,
): { budget?: MediaBudgetOverride; adapterMaxRequestImageBytes?: number } | undefined {
  if (!isPlainObject(value)) {
    diagnostics.push(`${where} must be an object`);
    return undefined;
  }
  const override: Record<string, number> = {};
  let adapterMaxRequestImageBytes: number | undefined;
  for (const [key, raw] of Object.entries(value)) {
    if (allowAdapterCeiling && key === "adapterMaxRequestImageBytes") {
      adapterMaxRequestImageBytes = parsePositiveByteCeiling(raw, `${where}.${key}`, diagnostics);
      continue;
    }
    if (!BUDGET_KEYS.includes(key as keyof MediaBudget)) {
      diagnostics.push(`${where}.${key} is not a budget field`);
      continue;
    }
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
      diagnostics.push(`${where}.${key} must be a non-negative integer`);
      continue;
    }
    override[key] = raw;
  }
  const budget = Object.keys(override).length > 0 ? (override as MediaBudgetOverride) : undefined;
  if (budget === undefined && adapterMaxRequestImageBytes === undefined) return undefined;
  return {
    ...(budget === undefined ? {} : { budget }),
    ...(adapterMaxRequestImageBytes === undefined ? {} : { adapterMaxRequestImageBytes }),
  };
}

/**
 * Strictly validate the plugin configuration, falling back FIELD BY FIELD to
 * the protective defaults. An invalid value can never widen a budget or turn
 * the guard off: protection degrades toward the defaults, never toward "off".
 * Only an explicit boolean `enabled: false` bypasses the guard.
 */
export function resolveGuardConfig(raw: unknown): GuardConfigResolution {
  const diagnostics: string[] = [];
  if (raw === undefined || raw === null) {
    return { config: { ...DEFAULT_CONFIG }, diagnostics };
  }
  if (!isPlainObject(raw)) {
    diagnostics.push("config must be an object; using defaults");
    return { config: { ...DEFAULT_CONFIG }, diagnostics };
  }
  const config: ResolvedGuardConfig = {
    ...DEFAULT_CONFIG,
    profiles: {},
    adapterMaxRequestImageBytesByProvider: {},
  };
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "enabled": {
        if (typeof value === "boolean") config.enabled = value;
        else diagnostics.push("enabled must be a boolean");
        break;
      }
      case "mode": {
        if (typeof value === "string" && (MODES as readonly string[]).includes(value)) {
          config.mode = value as GuardMode;
        } else diagnostics.push(`mode must be one of ${MODES.join("/")}`);
        break;
      }
      case "budget": {
        const parsed = parseBudgetOverride(value, "budget", diagnostics);
        if (parsed?.budget) config.budget = parsed.budget;
        break;
      }
      case "adapterMaxRequestImageBytes": {
        const ceiling = parsePositiveByteCeiling(value, key, diagnostics);
        if (ceiling !== undefined) config.adapterMaxRequestImageBytes = ceiling;
        break;
      }
      case "profiles": {
        if (!isPlainObject(value)) {
          diagnostics.push("profiles must be an object");
          break;
        }
        for (const [name, profile] of Object.entries(value)) {
          if (UNSAFE_PROFILE_NAMES.has(name)) {
            diagnostics.push(`profiles.${name} is not an allowed profile name`);
            continue;
          }
          const parsed = parseBudgetOverride(profile, `profiles.${name}`, diagnostics, true);
          if (!parsed) continue;
          config.profiles[name] = parsed.budget ?? {};
          if (parsed.adapterMaxRequestImageBytes !== undefined) {
            config.adapterMaxRequestImageBytesByProvider[name] = parsed.adapterMaxRequestImageBytes;
          }
        }
        break;
      }
      case "compressionTimeoutMs": {
        if (typeof value === "number" && Number.isFinite(value)) {
          config.compressionTimeoutMs = value;
        } else diagnostics.push("compressionTimeoutMs must be a finite number");
        break;
      }
      case "log": {
        if (typeof value === "boolean") config.log = value;
        else diagnostics.push("log must be a boolean");
        break;
      }
      case "statusPollIntervalMs": {
        if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) {
          config.statusPollIntervalMs = value;
        } else diagnostics.push("statusPollIntervalMs must be a positive integer");
        break;
      }
      default:
        diagnostics.push(`unknown config field "${key}"`);
    }
  }
  return { config, diagnostics };
}
