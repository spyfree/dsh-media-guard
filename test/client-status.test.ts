import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMediaGuardStatus, type MediaGuardStatusSnapshot } from "../src/client-status.js";
import type { GuardReport } from "../src/domain.js";
import { DEFAULT_MEDIA_BUDGET } from "../src/policy.js";

function report(overrides: Partial<GuardReport> = {}): GuardReport {
  return {
    mode: "protect",
    pressure: "red",
    currentPressure: "yellow",
    budget: DEFAULT_MEDIA_BUDGET,
    budgetProfile: "default",
    before: { blocks: 4, serializedBytes: 6_000_000, decodedBytes: 4_500_000 },
    after: { blocks: 4, serializedBytes: 1_572_864, decodedBytes: 1_200_000 },
    kept: 4,
    compressed: 2,
    externalized: 0,
    externalizedCurrent: 0,
    deduplicated: 0,
    ...overrides,
  };
}

function live(reportValue = report()): MediaGuardStatusSnapshot {
  return {
    sessionId: null,
    status: "live",
    latest: { sequence: 1, timestamp: 1_700_000_000_000, report: reportValue },
  };
}

test("formats the latest projection as the compact home status line", () => {
  assert.equal(
    formatMediaGuardStatus(live()),
    "media near limit now · 4/4 images kept · 1.5M/2.0M · 2 compressed · input over limit",
  );
});

test("adds externalized and deduplicated counts only when present", () => {
  assert.equal(
    formatMediaGuardStatus(
      live(
        report({
          currentPressure: "green",
          externalized: 1,
          deduplicated: 2,
          compressed: 0,
          pressure: "yellow",
        }),
      ),
    ),
    "media safe now · 4/4 images kept · 1.5M/2.0M · 1 externalized · 2 deduplicated",
  );
});

test("keeps the home row useful before the first report and after a failed refresh", () => {
  assert.equal(
    formatMediaGuardStatus({ sessionId: null, status: "waiting", latest: null }),
    "media guard waiting",
  );
  assert.equal(
    formatMediaGuardStatus({ sessionId: null, status: "unavailable", latest: null }),
    "media guard unavailable",
  );
});
