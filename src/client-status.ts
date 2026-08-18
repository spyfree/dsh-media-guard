/** Compact, metadata-only status data shared by the Web home row. */

import type { SessionId } from "@deepseek-ai/dsh-client-runtime/client";
import type { StoredGuardReport } from "./report-ui.js";

export interface MediaGuardStatusSnapshot {
  readonly sessionId: SessionId | null;
  readonly status: "waiting" | "live" | "unavailable";
  readonly latest: StoredGuardReport | null;
}

export interface MediaGuardStatusCopy {
  readonly waiting: string;
  readonly unavailable: string;
  readonly safeNow: string;
  readonly nearLimitNow: string;
  readonly overLimitNow: string;
  readonly imagesKept: (kept: number, total: number) => string;
  readonly size: (after: string, budget: string) => string;
  readonly compressed: (count: number) => string;
  readonly externalized: (count: number) => string;
  readonly deduplicated: (count: number) => string;
  readonly inputOverLimit: string;
}

export const EN_MEDIA_GUARD_STATUS_COPY: MediaGuardStatusCopy = {
  waiting: "media guard waiting",
  unavailable: "media guard unavailable",
  safeNow: "media safe now",
  nearLimitNow: "media near limit now",
  overLimitNow: "media over limit now",
  imagesKept: (kept, total) => `${kept}/${total} images kept`,
  size: (after, budget) => `${after}/${budget}`,
  compressed: (count) => `${count} compressed`,
  externalized: (count) => `${count} externalized`,
  deduplicated: (count) => `${count} deduplicated`,
  inputOverLimit: "input over limit",
};

/** Format bytes in the compact binary units used by the Pi status line. */
export function formatMediaBytes(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)}M`;
  if (bytes >= 1_024) return `${Math.round(bytes / 1_024)}K`;
  return `${Math.max(0, Math.round(bytes))}B`;
}

function pressureLabel(report: StoredGuardReport["report"], copy: MediaGuardStatusCopy): string {
  switch (report.currentPressure) {
    case "green":
      return copy.safeNow;
    case "yellow":
      return copy.nearLimitNow;
    case "red":
      return copy.overLimitNow;
  }
}

/** Build the one-line home status, without exposing image contents or paths. */
export function formatMediaGuardStatus(
  snapshot: MediaGuardStatusSnapshot,
  copy: MediaGuardStatusCopy = EN_MEDIA_GUARD_STATUS_COPY,
): string {
  if (snapshot.status === "unavailable") return copy.unavailable;
  if (snapshot.status === "waiting" || snapshot.latest === null) return copy.waiting;

  const report = snapshot.latest.report;
  const groups = [
    pressureLabel(report, copy),
    copy.imagesKept(report.kept, report.before.blocks),
    copy.size(
      formatMediaBytes(report.after.serializedBytes),
      formatMediaBytes(report.budget.maxSerializedMediaBytes),
    ),
  ];
  if (report.compressed > 0) groups.push(copy.compressed(report.compressed));
  if (report.externalized > 0) groups.push(copy.externalized(report.externalized));
  if (report.deduplicated > 0) groups.push(copy.deduplicated(report.deduplicated));
  if (report.pressure === "red") groups.push(copy.inputOverLimit);
  return groups.join(" · ");
}
