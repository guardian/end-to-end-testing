const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { test } = require("node:test");
const { setImmediate } = require("node:timers/promises");
const { stripVTControlCharacters } = require("node:util");

const {
  createStackResourceTracker, createStartupTaskRunner, createCleanupTaskRunner, parallel, sequence,
} = require("@guardian/end-to-end-testing");

const diagnostics = {
  live: false,
  recordStep(_name, run) { return run(); },
};

for (const interrupt of [false, true]) {
  test(`${interrupt ? "interruption" : "parallel failure"} drains startup and preserves its original error`, async () => {
    const resources = createStackResourceTracker();
    const startup = new AbortController();
    const { step, run } = createStartupTaskRunner(diagnostics, startup);
    const slowStart = Promise.withResolvers();
    const releaseStart = Promise.withResolvers();
    const rejectPartial = Promise.withResolvers();
    const stops = [];
    let pendingRan = false;
    const failure = new Error(interrupt ? "interrupted by SIGINT" : "build failed");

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
          if (!interrupt) throw failure;
          return rejectPartial.promise;
        }, async () => { stops.push("partial"); })),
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
      rejectPartial.reject(new DOMException("operation aborted", "AbortError"));
    }

    await setImmediate();

    assert.equal(startup.signal.reason, failure);
    assert.deepEqual(stops, []);
    releaseStart.resolve();

    await rejected;

    assert.equal(pendingRan, false);
    assert.deepEqual(stops.sort(), ["partial", "slow"]);
  });
}

test("cleanup waits for all container stops before removing the network and counts each failure once", async () => {
  const resources = createStackResourceTracker();
  const { step, run } = createCleanupTaskRunner(diagnostics);
  const stops = [];
  const finishSlowStop = Promise.withResolvers();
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

  const { containers, network } = resources.getOwnedResources();

  assert.ok(network);

  const stopped = run([sequence("Cleanup", [
    parallel("Stop containers", containers.map(({ name, stop }) => step(name, stop))),
    step("remove:network", () => network.stop()),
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
  const { figures } = require("listr2");

  assert.ok(plain.includes(`${figures.warning} Parent group`), plain);
  assert.ok(plain.includes(`${figures.cross} Child step`), plain);
  assert.match(plain, /Stopping stack/);
});