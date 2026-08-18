/** Response header used to publish the validated home-row refresh cadence. */
export const REPORT_POLL_INTERVAL_HEADER = "x-media-guard-poll-interval-ms";

/** Default cadence used when the plugin config omits `statusPollIntervalMs`. */
export const DEFAULT_REPORT_POLL_INTERVAL_MS = 2_000;
