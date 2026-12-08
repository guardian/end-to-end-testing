import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApplicationContainer, ChekovContainer, LocalAwsContainer, MockApiContainer,
  createStackDiagnostics, createStackResourceTracker, createStartupTaskRunner, createCleanupTaskRunner,
  createTrackedContainerStarter, formatDuration, parallel, sequence,
  type StackDiagnostics, type StackResourceTracker, type StackTask,
} from "@guardian/end-to-end-testing";
import { GenericContainer, type StartedTestContainer } from "testcontainers";

async function smoke() {
  for (const original of [ApplicationContainer, ChekovContainer, LocalAwsContainer, MockApiContainer]) {
    assert.equal(typeof original, "function");
  }
  assert.equal(formatDuration(60), "1m 0s");
  const root = mkdtempSync(join(tmpdir(), "packed-stack-"));
  try {
    const diagnostics: StackDiagnostics = createStackDiagnostics(root);
    const resources: StackResourceTracker = createStackResourceTracker();
    const startContainer = createTrackedContainerStarter(resources, diagnostics);
    type Context = { ready: boolean; container?: StartedTestContainer };
    const { step, run } = createStartupTaskRunner<Context>(diagnostics, new AbortController());
    const tasks: StackTask<Context>[] = [sequence("Startup", [
      parallel("Services", [
        {
          ...step("start:app", async (ctx) => {
            ctx.container = await startContainer("app", new GenericContainer("redis:7"));
          }), enabled: false
        },
        { ...sequence("Optional services", [step("disabled", async () => assert.fail("disabled group ran"))]), enabled: false },
      ]),
      step("ready", async (ctx) => { ctx.ready = true; }),
    ])];
    assert.equal((await run(tasks, { ready: false })).ready, true);
    assert.deepEqual(resources.getOwnedResources(), { containers: [], network: undefined });
    const cleanup = createCleanupTaskRunner(diagnostics);
    assert.equal(await cleanup.run([cleanup.step("metadata", async () => { })], {}), 0);
    assert.match(readFileSync(join(diagnostics.directory, "stack.log"), "utf8"), /ready\s+DONE/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

smoke().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});