import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

interface StatusPayload {
  readonly latest: {
    readonly sequence: number;
    readonly timestamp: number;
    readonly report: {
      readonly pressure: "green" | "yellow" | "red";
      readonly currentPressure: "green" | "yellow" | "red";
      readonly before: { readonly blocks: number };
      readonly after: { readonly serializedBytes: number };
      readonly budget: { readonly maxSerializedMediaBytes: number };
      readonly kept: number;
      readonly compressed: number;
      readonly externalized: number;
      readonly deduplicated: number;
    };
  };
}

function payload(sequence: number, compressed = 1): StatusPayload & { reports: unknown[] } {
  const latest = {
    sequence,
    timestamp: 1_700_000_000_000 + sequence,
    report: {
      pressure: "red" as const,
      currentPressure: "green" as const,
      before: { blocks: 4 },
      after: { serializedBytes: 1_572_864 },
      budget: { maxSerializedMediaBytes: 2_097_152 },
      kept: 4,
      compressed,
      externalized: 0,
      deduplicated: 0,
    },
  };
  return { latest, reports: [latest] };
}

function loadClient() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  execFileSync(process.execPath, ["scripts/build-client.mjs"], { cwd: root, stdio: "ignore" });
  const source = readFileSync(resolve(root, "dist/client.js"), "utf8");
  const styleTags: Array<{
    textContent: string;
    setAttribute: (name: string, value: string) => void;
  }> = [];
  const timerCallbacks: Array<() => void> = [];
  const clearedTimers: unknown[] = [];
  const stores: Array<{
    getSnapshot: () => unknown;
    set: (next: unknown) => void;
    setCalls: number;
  }> = [];
  const registrations: Array<{
    options: { inject: (sessionId: string) => Record<string, unknown> };
    component: (props: Record<string, unknown>) => unknown;
  }> = [];
  const declarationCallbacks: Array<() => () => void> = [];
  const effects: Array<() => void> = [];
  const fetchCalls: string[] = [];
  const responses: Array<StatusPayload | Error> = [];

  const createSnapshotStore = (initial: unknown) => {
    let snapshot = initial;
    const listeners = new Set<() => void>();
    const store = {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      set: (next: unknown) => {
        store.setCalls += 1;
        snapshot = next;
        for (const listener of listeners) listener();
      },
      setCalls: 0,
    };
    stores.push(store);
    return store;
  };

  const document = {
    head: {
      appendChild(tag: (typeof styleTags)[number]) {
        styleTags.push(tag);
      },
    },
    querySelector: () => null,
    createElement: () => {
      let textContent = "";
      const attributes = new Map<string, string>();
      return {
        get textContent() {
          return textContent;
        },
        set textContent(value: string) {
          textContent = value;
        },
        setAttribute(name: string, value: string) {
          attributes.set(name, value);
        },
      };
    },
  };

  let loaded: { apply: (ctx: Record<string, unknown>) => void; inject: string[] } | undefined;
  const window = {
    __ModuleLoader__: {
      load(entry: { factory: (require: (name: string) => unknown) => unknown }) {
        loaded = entry.factory((name) => {
          if (name === "react") {
            return {
              createElement: (
                type: unknown,
                props: Record<string, unknown>,
                ...children: unknown[]
              ) => ({
                type,
                props: { ...props, children },
              }),
              useEffect: (effect: () => void) => {
                effects.push(effect);
              },
            };
          }
          if (name === "@deepseek-ai/dsh-client-runtime/client") return { createSnapshotStore };
          throw new Error(`unexpected client dependency: ${name}`);
        }) as typeof loaded;
      },
    },
  };

  const context = {
    window,
    document,
    fetch: async (url: string) => {
      fetchCalls.push(url);
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) => (name === "x-media-guard-poll-interval-ms" ? "2000" : null),
        },
        json: async () => response ?? payload(99),
      };
    },
    setTimeout: (callback: () => void) => {
      timerCallbacks.push(callback);
      return timerCallbacks.length;
    },
    clearTimeout: (handle: unknown) => clearedTimers.push(handle),
  };
  vm.runInNewContext(source, context);
  assert.ok(loaded);

  const locale = {
    register: () => undefined,
  };
  const slots = {
    inject: (_key: string, callback: () => () => void) => {
      declarationCallbacks.push(callback);
      return () => undefined;
    },
    register: (
      options: { inject: (sessionId: string) => Record<string, unknown> },
      component: (props: Record<string, unknown>) => unknown,
    ) => {
      registrations.push({ options, component });
      return () => undefined;
    },
  };
  const ctx = {
    locale,
    slots,
    effect: (effect: () => unknown) => effect(),
  };
  loaded.apply(ctx);
  const declarationCleanup = declarationCallbacks[0]?.();
  assert.ok(declarationCleanup);
  assert.equal(registrations.length, 1);
  const registration = registrations[0];
  assert.ok(registration);
  return {
    loaded,
    registration,
    declarationCleanup,
    stores,
    styleTags,
    timerCallbacks,
    clearedTimers,
    effects,
    fetchCalls,
    responses,
    payload,
  };
}

test("client bundle registers the status row in the existing composer dock", () => {
  const loaded = loadClient();
  assert.deepEqual(Array.from(loaded.loaded.inject), ["slots", "locale"]);
  assert.equal(loaded.styleTags.length, 1);
  assert.match(loaded.styleTags[0]?.textContent ?? "", /max-width/);

  const face = loaded.registration.options.inject("session-a");
  assert.equal(typeof face.setMediaGuardSession, "function");
  const props = {
    session: { sessionId: "session-a" },
    ...face,
    useMediaGuardStatus: (selector: (snapshot: unknown) => unknown) =>
      selector(
        (
          face.hooks as { mediaGuardStatus: { getSnapshot: () => unknown } }
        ).mediaGuardStatus.getSnapshot(),
      ),
    t: (key: string, params?: Record<string, unknown>) => {
      const copy: Record<string, string> = {
        "status.aria": "Media Guard request status",
        "status.waiting": "media guard waiting",
        "status.unavailable": "media guard unavailable",
        "status.safe": "media safe now",
        "status.nearLimit": "media near limit now",
        "status.overLimit": "media over limit now",
        "status.size": `${params?.after}/${params?.budget}`,
        "status.imagesKept": `${params?.kept}/${params?.total} images kept`,
        "status.compressed": `${params?.count} compressed`,
        "status.externalized": `${params?.count} externalized`,
        "status.deduplicated": `${params?.count} deduplicated`,
        "status.inputOverLimit": "input over limit",
      };
      return copy[key] ?? key;
    },
  };
  const tree = loaded.registration.component(props) as {
    type: string;
    props: { className: string; children: string[] };
  };
  assert.equal(tree.type, "div");
  assert.equal(tree.props.className, "dsh-media-guard-status");
  assert.equal(tree.props.children[0], "media guard waiting");
});

test("client row gates a stale store snapshot during a session switch", () => {
  const client = loadClient();
  const face = client.registration.options.inject("session-a");
  const store = client.stores[0];
  assert.ok(store);
  (face.setMediaGuardSession as (sessionId: string) => void)("session-a");
  store.set({ sessionId: "session-a", status: "live", latest: client.payload(1).latest });

  const tree = client.registration.component({
    session: { sessionId: "session-b" },
    ...face,
    useMediaGuardStatus: (selector: (snapshot: unknown) => unknown) =>
      selector(
        (
          face.hooks as { mediaGuardStatus: { getSnapshot: () => unknown } }
        ).mediaGuardStatus.getSnapshot(),
      ),
    t: (key: string) => (key === "status.waiting" ? "waiting" : "live"),
  }) as { props: { children: string[] } };
  assert.equal(tree.props.children[0], "waiting");
});

test("client polling is session-scoped, identity-stable, and disposed with the slot declaration", async () => {
  const client = loadClient();
  client.responses.push(client.payload(1));
  const face = client.registration.options.inject("session/a?one");
  client.registration.component({
    session: { sessionId: "session/a?one" },
    ...face,
    useMediaGuardStatus: (selector: (snapshot: unknown) => unknown) =>
      selector(
        (
          face.hooks as { mediaGuardStatus: { getSnapshot: () => unknown } }
        ).mediaGuardStatus.getSnapshot(),
      ),
    t: () => "status",
  });
  const bindSession = client.effects[0];
  assert.ok(bindSession);
  bindSession();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(client.fetchCalls, ["/media-guard/api/reports?sessionId=session%2Fa%3Fone"]);
  const store = client.stores[0];
  assert.ok(store);
  assert.equal(store.setCalls, 2);

  client.responses.push(client.payload(1));
  const timer = client.timerCallbacks[0];
  assert.ok(timer);
  timer();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.setCalls, 2);

  client.responses.push(client.payload(2, 2));
  const nextTimer = client.timerCallbacks[1];
  assert.ok(nextTimer);
  nextTimer();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.setCalls, 3);

  client.declarationCleanup();
  assert.deepEqual(client.clearedTimers, [3]);
  client.responses.push(client.payload(3));
  timer();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(client.fetchCalls.length, 3);
});

test("client keeps retrying after the report endpoint is unavailable", async () => {
  const client = loadClient();
  client.responses.push(new Error("offline"));
  const face = client.registration.options.inject("retry-session");
  client.registration.component({
    session: { sessionId: "retry-session" },
    ...face,
    useMediaGuardStatus: (selector: (snapshot: unknown) => unknown) =>
      selector(
        (
          face.hooks as { mediaGuardStatus: { getSnapshot: () => unknown } }
        ).mediaGuardStatus.getSnapshot(),
      ),
    t: () => "status",
  });
  const bindSession = client.effects[0];
  assert.ok(bindSession);
  bindSession();
  await new Promise<void>((resolve) => setImmediate(resolve));

  const store = client.stores[0];
  assert.ok(store);
  assert.equal((store.getSnapshot() as { status: string }).status, "unavailable");
  assert.equal(client.timerCallbacks.length, 1);

  client.responses.push(client.payload(1));
  client.timerCallbacks[0]?.();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((store.getSnapshot() as { status: string }).status, "live");
  assert.equal(client.timerCallbacks.length, 2);
  client.declarationCleanup();
});
