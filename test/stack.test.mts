import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { Readable } from "node:stream";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { figures } from "listr2";
import runtime from "testcontainers/build/container-runtime/clients/client.js";

import {
  createStackResourceTracker, createStartupTaskRunner, createCleanupTaskRunner, parallel, sequence,
  createTrackedContainerStarter, waitForHttpReady, withContainerExitWatch, type StackDiagnostics,
} from "@guardian/end-to-end-testing";

const diagnostics: Pick<StackDiagnostics, "live" | "recordStep"> = {
  live: false,
  recordStep(_name, run) { return run(); },
};

test("HTTP readiness retries network errors and nonmatching statuses", async (context) => {
  const erroredBody = new ReadableStream({
    start(controller) { controller.error(new Error("response body connection lost")); },
  });
  const attempts = [
    new TypeError("not listening"),
    new Response(null, { status: 204 }),
    new Response(erroredBody, { status: 503 }),
    new Response(null, { status: 200 }),
  ];
  const fetch = context.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, _options?: RequestInit) => {
    const next = attempts.shift();
    assert.ok(next);
    if (next instanceof Error) throw next;
    return next;
  });

  await waitForHttpReady("http://example.test/health", {
    signal: new AbortController().signal, timeoutMs: 5_000, acceptStatus: (status) => status === 200,
  });

  assert.equal(fetch.mock.callCount(), 4);
  assert.equal(fetch.mock.calls[0].arguments[1]?.redirect, "manual");
});

test("HTTP readiness times out when the service is still unavailable", async (context) => {
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(waitForHttpReady("http://example.test/health", {
    signal: new AbortController().signal, timeoutMs: 50,
  }), /did not pass its health check within 50ms/);
});

test("HTTP readiness aborts an active request with the caller's reason", async (context) => {
  const requested = Promise.withResolvers<void>();
  const shutdown = new AbortController();
  const reason = new Error("startup interrupted");
  const fetch = context.mock.method(globalThis, "fetch", (_url: RequestInfo | URL, { signal }: RequestInit) => {
    assert.ok(signal);
    requested.resolve();
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });

  const failure = assert.rejects(waitForHttpReady("http://example.test/health", {
    signal: shutdown.signal, timeoutMs: 5_000,
  }), (error) => error === reason);
  await requested.promise;
  shutdown.abort(reason);
  await failure;
  assert.equal(fetch.mock.callCount(), 1);
});

const app = { getId: () => "app-id" };

function mockExitWait(context: TestContext, wait: (options: { abortSignal: AbortSignal }) => Promise<unknown>) {
  const getContainer = context.mock.fn((_id: string) => ({ wait }));
  context.mock.method(runtime, "getContainerRuntimeClient", async () => ({
    container: { dockerode: { getContainer } },
  }));
  return getContainer;
}

for (const { result, error } of [
  { result: { StatusCode: 137 }, error: /app container exited with status 137/ },
  { result: { StatusCode: 0, Error: { Message: "wait failed" } }, error: /Docker wait failed for app: wait failed/ },
]) {
  test(`container exit watch aborts readiness on ${error}`, async (context) => {
    const exited = Promise.withResolvers<typeof result>();
    const waiting = Promise.withResolvers<void>();
    const getContainer = mockExitWait(context, () => {
      waiting.resolve();
      return exited.promise;
    });
    const watched = withContainerExitWatch(app, { name: "app", signal: new AbortController().signal },
      (signal) => new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const failure = assert.rejects(watched, error);

    await waiting.promise;
    exited.resolve(result);
    await failure;
    assert.deepEqual(getContainer.mock.calls[0].arguments, ["app-id"]);
  });
}

for (const failure of [undefined, new Error("health check failed")]) {
  test(`container exit watch cancels the Docker wait when readiness ${failure ? "fails" : "succeeds"}`, async (context) => {
    const waiting = Promise.withResolvers<AbortSignal>();
    mockExitWait(context, ({ abortSignal }) => {
      waiting.resolve(abortSignal);
      return new Promise((resolve) => abortSignal.addEventListener("abort", resolve, { once: true }));
    });

    const result = withContainerExitWatch(app, { name: "app", signal: new AbortController().signal }, async () => {
      await waiting.promise;
      if (failure) throw failure;
      return "ready";
    });

    if (failure) await assert.rejects(result, (error) => error === failure);
    else assert.equal(await result, "ready");
    assert.equal((await waiting.promise).aborted, true);
  });
}

type ContainerDefinition = Parameters<ReturnType<typeof createTrackedContainerStarter>>[1];

function containerDefinition(definition: {
  withLabels(labels: Record<string, string>): void;
  withLogConsumer(consume: (stream: Readable) => unknown): void;
  start(): Promise<never>;
}) {
  return definition as unknown as ContainerDefinition;
}

test("a tracked Testcontainers start captures logs and can remove a failed attempt", async (testContext) => {
  const listContainers = testContext.mock.fn(async (_options: object) => [{ Id: "partial" }, { Id: "gone" }]);
  const remove = testContext.mock.fn(async (_options: object) => { });
  const getContainer = testContext.mock.fn((id: string) => ({
    remove: id === "partial" ? remove : async () => {
      throw Object.assign(new Error("already removed"), { statusCode: 404 });
    },
  }));
  testContext.mock.method(runtime, "getContainerRuntimeClient", async () => ({
    container: { dockerode: { listContainers, getContainer } },
  }));

  const resources = createStackResourceTracker();
  const capture = testContext.mock.fn();
  const startContainer = createTrackedContainerStarter(resources, { capture });
  const stream = new PassThrough();
  const failure = new Error("readiness failed");
  let labels: Record<string, string> | undefined;

  await assert.rejects(startContainer("app", containerDefinition({
    withLabels(value) { labels = value; },
    withLogConsumer(consume) { consume(stream); },
    async start() {
      assert.equal(resources.getOwnedResources().containers.length, 1);
      assert.deepEqual(capture.mock.calls[0].arguments, ["containers", "app", stream]);
      throw failure;
    },
  })), (error) => error === failure);

  assert.equal(listContainers.mock.callCount(), 0);
  await resources.getOwnedResources().containers[0].stop();
  assert.ok(labels);
  const [[label, attempt]] = Object.entries(labels);
  assert.ok(attempt);
  assert.deepEqual(listContainers.mock.calls[0].arguments, [{ all: true, filters: { label: [`${label}=${attempt}`] } }]);
  assert.deepEqual(getContainer.mock.calls.map(({ arguments: [id] }) => id), ["partial", "gone"]);
  assert.deepEqual(remove.mock.calls[0].arguments, [{ force: true, v: true }]);
});

test("a tracked Testcontainers start rejects without tracking or starting when already aborted", async () => {
  const resources = createStackResourceTracker();
  const reason = new Error("startup aborted");
  const startContainer = createTrackedContainerStarter(resources, { capture() { } }, AbortSignal.abort(reason));

  await assert.rejects(startContainer("app", containerDefinition({
    withLabels() { },
    withLogConsumer() { },
    async start() { assert.fail("aborted container must not start"); },
  })), (error) => error === reason);
  assert.equal(resources.getOwnedResources().containers.length, 0);
});

for (const interrupt of [false, true]) {
  test(`${interrupt ? "interruption" : "parallel failure"} drains startup and preserves its original error`, async () => {
    const resources = createStackResourceTracker();
    const startup = new AbortController();
    const stepFailures = new Map<string, unknown>();
    const { step, run } = createStartupTaskRunner({
      ...diagnostics,
      async recordStep(name, execute) {
        try {
          return await execute();
        } catch (error) {
          stepFailures.set(name, error);
          throw error;
        }
      },
    }, startup);
    const slowStart = Promise.withResolvers<void>();
    const releaseStart = Promise.withResolvers<void>();
    const lateStart = Promise.withResolvers<void>();
    const rejectLate = Promise.withResolvers<never>();
    const rejectPartial = Promise.withResolvers<never>();
    const stops: string[] = [];
    let pendingRan = false;
    const failure = new Error(interrupt ? "interrupted by SIGINT" : "build failed");
    const partialFailure = interrupt ? new DOMException("operation aborted", "AbortError") : failure;
    const lateFailure = new Error("mock API failed");

    const started = run([
      parallel("Stack components", [
        sequence("App", [
          step("start:slow", () => resources.startContainer("slow", async () => {
            slowStart.resolve();
            await releaseStart.promise;
            return { async stop() { stops.push("slow"); } };
          }, async () => assert.fail("successful start must use its returned handle"))),
          step("start:app", async () => { pendingRan = true; }),
        ]),
        step("start:partial", () => resources.startContainer("partial", async () => {
          await slowStart.promise;
          await lateStart.promise;
          if (!interrupt) throw partialFailure;
          return rejectPartial.promise;
        }, async () => { stops.push("partial"); })),
        step("start:late", async () => {
          lateStart.resolve();
          return rejectLate.promise;
        }),
      ]),
    ], {}).finally(async () => {
      const { containers } = resources.getOwnedResources();
      await Promise.all(containers.map(({ stop }) => stop()));
    });

    const rejected = assert.rejects(started, (error) => error === failure);
    await slowStart.promise;

    if (interrupt) {
      await setImmediate();
      startup.abort(failure);
      rejectPartial.reject(partialFailure);
    }

    await setImmediate();

    assert.equal(startup.signal.reason, failure);
    assert.deepEqual(stops, []);
    rejectLate.reject(lateFailure);
    releaseStart.resolve();

    await rejected;

    assert.equal(pendingRan, false);
    assert.deepEqual(stops.sort(), ["partial", "slow"]);
    assert.deepEqual(stepFailures, new Map([
      ["start:partial", partialFailure],
      ["start:late", lateFailure],
    ]));
  });
}

test("cleanup waits for all container stops before removing the network and counts each failure once", async () => {
  const resources = createStackResourceTracker();
  const { step, run, ownedResourceSteps } = createCleanupTaskRunner(diagnostics);
  const stops: string[] = [];
  const finishSlowStop = Promise.withResolvers<void>();
  const removeFailedStart = async () => assert.fail("unexpected failed-start cleanup");

  await resources.startNetwork(async () => ({
    async stop() { stops.push("network"); throw new Error("network stop failed"); },
  }));
  await resources.startContainer("broken", async () => ({
    async stop() { stops.push("broken"); throw new Error("container stop failed"); },
  }), removeFailedStart);
  await resources.startContainer("slow", async () => ({
    async stop() { stops.push("slow"); await finishSlowStop.promise; },
  }), removeFailedStart);

  const stopped = run([sequence("Cleanup", [
    ...ownedResourceSteps(resources),
    step("remove:config", async () => { stops.push("config"); }),
  ])], {});
  await setImmediate();
  const beforeSlowFinished = [...stops];

  finishSlowStop.resolve();
  assert.equal(await stopped, 2);
  assert.deepEqual(beforeSlowFinished.sort(), ["broken", "slow"]);
  assert.deepEqual(stops.slice(beforeSlowFinished.length), ["network", "config"]);
});

test("live rendering marks failed groups and shows interruption", () => {
  const output = execFileSync(process.execPath, ["--eval", `
    const assert = require('node:assert/strict');
    const { setTimeout: delay } = require('node:timers/promises');
    const { createStartupTaskRunner, sequence } = require('@guardian/end-to-end-testing');
    process.stdout.isTTY = process.stderr.isTTY = true;
    const startup = new AbortController();
    const diagnostics = { live: true, recordStep: (_, run) => run() };
    const runner = createStartupTaskRunner(diagnostics, startup);
    const failure = new Error('Interrupted');
    const result = runner.run([sequence('Parent group', [runner.step('Child step', async () => {
      startup.abort(failure);
      await delay(160);
      throw failure;
    })])], {}, startup.signal);
    assert.rejects(result).catch((error) => { console.error(error); process.exitCode = 1; });
  `], { encoding: "utf8", env: { ...process.env, CI: "", TERM: "xterm", LISTR_FORCE_UNICODE: "1" } });
  const plain = stripVTControlCharacters(output);

  assert.ok(plain.includes(`${figures.warning} Parent group`), plain);
  assert.ok(plain.includes(`${figures.cross} Child step`), plain);
  assert.match(plain, /Stopping stack/);
});
