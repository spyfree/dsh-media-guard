import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuardReport } from "../src/domain.js";
import { DEFAULT_MEDIA_BUDGET } from "../src/policy.js";
import {
  createReportHistory,
  createReportWebHandler,
  REPORT_API_PATH,
  REPORT_UI_PATH,
} from "../src/report-ui.js";

function report(overrides: Partial<GuardReport> = {}): GuardReport {
  return {
    mode: "protect",
    pressure: "red",
    currentPressure: "green",
    budget: DEFAULT_MEDIA_BUDGET,
    budgetProfile: "default",
    before: { blocks: 4, serializedBytes: 6_000_000, decodedBytes: 4_500_000 },
    after: { blocks: 4, serializedBytes: 1_600_000, decodedBytes: 1_200_000 },
    kept: 4,
    compressed: 4,
    externalized: 0,
    externalizedCurrent: 0,
    deduplicated: 0,
    ...overrides,
  };
}

test("report history bounds details while retaining lifetime totals", () => {
  let now = 1_700_000_000_000;
  const history = createReportHistory(2, () => now++);
  history.record(report({ compressed: 2 }));
  history.record(report({ compressed: 1, externalized: 1 }));
  history.record(report({ compressed: 0, externalized: 3, deduplicated: 1 }));

  const snapshot = history.snapshot();
  assert.equal(snapshot.reports.length, 2);
  assert.deepEqual(
    snapshot.reports.map((entry) => entry.sequence),
    [3, 2],
  );
  assert.deepEqual(snapshot.totals, {
    requests: 3,
    imagesSeen: 12,
    compressed: 3,
    externalized: 4,
    deduplicated: 1,
    inputBytes: 18_000_000,
    outputBytes: 4_800_000,
  });
});

test("report web handler serves the dashboard and metadata-only JSON", () => {
  const history = createReportHistory();
  history.record(report());
  const handler = createReportWebHandler(history);

  const page = responseCapture();
  handler({ method: "GET", url: REPORT_UI_PATH }, page.response);
  assert.equal(page.status(), 200);
  assert.match(page.headers()["content-type"] ?? "", /text\/html/);
  assert.match(page.headers()["content-security-policy"] ?? "", /default-src 'none'/);
  assert.match(page.body(), /Media Guard/);
  assert.match(page.body(), /Deduplicated/);
  assert.match(page.body(), new RegExp(REPORT_API_PATH));

  const api = responseCapture();
  handler({ method: "GET", url: REPORT_API_PATH }, api.response);
  assert.equal(api.status(), 200);
  assert.match(api.headers()["content-type"] ?? "", /application\/json/);
  const payload = JSON.parse(api.body()) as ReturnType<typeof history.snapshot>;
  assert.equal(payload.totals.requests, 1);
  assert.equal(payload.reports[0]?.report.before.blocks, 4);
  assert.equal(api.body().includes("data:image"), false);
});

function responseCapture() {
  let responseStatus = 0;
  let responseHeaders: Record<string, string> = {};
  let responseBody = "";
  return {
    response: {
      writeHead(status: number, headers: Record<string, string>) {
        responseStatus = status;
        responseHeaders = headers;
      },
      end(body = "") {
        responseBody = body;
      },
    },
    status: () => responseStatus,
    headers: () => responseHeaders,
    body: () => responseBody,
  };
}
