/** Browser half: a live one-line Media Guard summary in the home composer dock. */

import type {} from "@deepseek-ai/dsh-client-locale/client";
import {
  type ClientContext,
  createSnapshotStore,
  type SessionId,
  type SnapshotStore,
} from "@deepseek-ai/dsh-client-runtime/client";
// Type-only imports merge the conversation dock and locale contracts into this
// client program. The browser bundle keeps these edges out of the value graph.
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { InjectFace, PropsLocale, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import { createElement, useEffect } from "react";
import { en, type MediaGuardKey, NS, zh } from "./client-locales.js";
import {
  formatMediaGuardStatus,
  type MediaGuardStatusCopy,
  type MediaGuardStatusSnapshot,
} from "./client-status.js";
import css from "./client-status.module.css";
import { DEFAULT_REPORT_POLL_INTERVAL_MS, REPORT_POLL_INTERVAL_HEADER } from "./report-protocol.js";
import type { StoredGuardReport } from "./report-ui.js";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface LocaleNamespaceMap {
    /** The compact home status row's copy. */
    mediaGuard: MediaGuardKey;
  }
}

const REPORT_API_PATH = "/media-guard/api/reports";

function reportApiUrl(sessionId: SessionId): string {
  return `${REPORT_API_PATH}?sessionId=${encodeURIComponent(String(sessionId))}`;
}

interface JsonObject {
  readonly [key: string]: unknown;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPressure(value: unknown): value is "green" | "yellow" | "red" {
  return value === "green" || value === "yellow" || value === "red";
}

/** Validate only metadata the row actually renders before publishing it. */
function parseStoredReport(value: unknown): StoredGuardReport | null {
  if (
    !isObject(value) ||
    !isFiniteNonNegative(value.sequence) ||
    !isFiniteNonNegative(value.timestamp)
  ) {
    return null;
  }
  const report = value.report;
  if (!isObject(report) || !isPressure(report.pressure) || !isPressure(report.currentPressure))
    return null;
  const before = report.before;
  const after = report.after;
  const budget = report.budget;
  if (!isObject(before) || !isObject(after) || !isObject(budget)) return null;
  if (
    !isFiniteNonNegative(before.blocks) ||
    !isFiniteNonNegative(after.serializedBytes) ||
    !isFiniteNonNegative(budget.maxSerializedMediaBytes) ||
    !isFiniteNonNegative(report.kept) ||
    !isFiniteNonNegative(report.compressed) ||
    !isFiniteNonNegative(report.externalized) ||
    !isFiniteNonNegative(report.deduplicated)
  ) {
    return null;
  }
  return value as unknown as StoredGuardReport;
}

function latestReportOf(payload: unknown): StoredGuardReport | null {
  if (!isObject(payload) || !Array.isArray(payload.reports))
    throw new Error("invalid report snapshot");
  if ("latest" in payload) {
    if (payload.latest === null) return null;
    const latest = parseStoredReport(payload.latest);
    if (latest === null) throw new Error("invalid latest media report");
    return latest;
  }
  const first = payload.reports[0];
  if (first === undefined) return null;
  const report = parseStoredReport(first);
  if (report === null) throw new Error("invalid latest media report");
  return report;
}

function pollIntervalOf(response: Response): number | undefined {
  const raw = response.headers.get(REPORT_POLL_INTERVAL_HEADER);
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Owns polling and publishes a stable observable source for the slot renderer. */
class MediaGuardStatusController {
  readonly store: SnapshotStore<MediaGuardStatusSnapshot> = createSnapshotStore({
    sessionId: null,
    status: "waiting",
    latest: null,
  });

  private sessionId: SessionId | undefined;
  private generation = 0;
  private pollIntervalMs = DEFAULT_REPORT_POLL_INTERVAL_MS;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  setSession = (sessionId: SessionId): void => {
    if (!this.running) return;
    if (this.sessionId === sessionId) return;
    this.cancelTimer();
    this.pollIntervalMs = DEFAULT_REPORT_POLL_INTERVAL_MS;
    this.sessionId = sessionId;
    this.generation += 1;
    this.publish({ sessionId, status: "waiting", latest: null });
    void this.refresh();
  };

  private publish(next: MediaGuardStatusSnapshot): void {
    const current = this.store.getSnapshot();
    const sameLatest =
      (current.latest === null && next.latest === null) ||
      (current.latest !== null &&
        next.latest !== null &&
        current.latest.sequence === next.latest.sequence &&
        current.latest.timestamp === next.latest.timestamp);
    if (current.sessionId === next.sessionId && current.status === next.status && sameLatest)
      return;
    this.store.set(next);
  }

  async refresh(): Promise<void> {
    const sessionId = this.sessionId;
    if (sessionId === undefined) return;
    const generation = ++this.generation;
    try {
      const response = await fetch(reportApiUrl(sessionId), {
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const pollIntervalMs = pollIntervalOf(response) ?? DEFAULT_REPORT_POLL_INTERVAL_MS;
      const latest = latestReportOf((await response.json()) as unknown);
      if (generation !== this.generation) return;
      this.pollIntervalMs = pollIntervalMs;
      this.publish({ sessionId, status: "live", latest });
      this.schedule(pollIntervalMs);
    } catch {
      if (generation !== this.generation) return;
      this.publish({ sessionId, status: "unavailable", latest: null });
      this.schedule(this.pollIntervalMs);
    }
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    if (!this.running || this.sessionId === undefined) return;
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, delayMs);
  }

  /** Start refresh scheduling and return the Cordis effect cleanup. */
  start(): () => void {
    this.running = true;
    void this.refresh();
    return () => {
      if (!this.running) return;
      this.running = false;
      this.generation += 1;
      this.sessionId = undefined;
      this.pollIntervalMs = DEFAULT_REPORT_POLL_INTERVAL_MS;
      this.cancelTimer();
      this.publish({ sessionId: null, status: "waiting", latest: null });
    };
  }
}

interface MediaGuardStatusFace {
  hooks: {
    mediaGuardStatus: SnapshotStore<MediaGuardStatusSnapshot>;
  };
  setMediaGuardSession: (sessionId: SessionId) => void;
}

type MediaGuardStatusRowProps = PropsRuntime<"conversation.composer.dock"> &
  InjectFace<MediaGuardStatusFace> &
  PropsLocale<"mediaGuard">;

function statusCopy(t: MediaGuardStatusRowProps["t"]): MediaGuardStatusCopy {
  return {
    waiting: t("status.waiting"),
    unavailable: t("status.unavailable"),
    safeNow: t("status.safe"),
    nearLimitNow: t("status.nearLimit"),
    overLimitNow: t("status.overLimit"),
    imagesKept: (kept, total) => t("status.imagesKept", { kept, total }),
    size: (after, budget) => t("status.size", { after, budget }),
    compressed: (count) => t("status.compressed", { count }),
    externalized: (count) => t("status.externalized", { count }),
    deduplicated: (count) => t("status.deduplicated", { count }),
    inputOverLimit: t("status.inputOverLimit"),
  };
}

/** One ambient line, deliberately parallel to DSH's existing StatsLine. */
function MediaGuardStatusRow({
  session,
  setMediaGuardSession,
  useMediaGuardStatus,
  t,
}: MediaGuardStatusRowProps) {
  useEffect(() => {
    setMediaGuardSession(session.sessionId);
  }, [session.sessionId, setMediaGuardSession]);
  const snapshot = useMediaGuardStatus((value) => value);
  const scopedSnapshot =
    snapshot.sessionId === session.sessionId
      ? snapshot
      : ({
          sessionId: session.sessionId,
          status: "waiting",
          latest: null,
        } satisfies MediaGuardStatusSnapshot);
  const line = formatMediaGuardStatus(scopedSnapshot, statusCopy(t));
  return createElement(
    "div",
    {
      role: "status",
      "aria-live": "polite",
      "data-media-guard-status": "true",
      title: t("status.aria"),
      className: css.root,
    },
    line,
  );
}

/** Client services used by this plugin. */
export const inject = ["slots", "locale"];

/** Register the row into the existing home composer dock. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), "media-guard: dictionaries");

  const controller = new MediaGuardStatusController();

  ctx.slots.inject("conversation.composer.dock", () => {
    const disposeRegistration = ctx.slots.register(
      {
        name: "conversation.composer.dock",
        id: "media-guard",
        order: 10,
        locale: NS,
        inject: (_sessionId) => ({
          hooks: { mediaGuardStatus: controller.store },
          setMediaGuardSession: controller.setSession,
        }),
      },
      MediaGuardStatusRow,
    );
    const stop = controller.start();
    return () => {
      disposeRegistration();
      stop();
    };
  });
}
