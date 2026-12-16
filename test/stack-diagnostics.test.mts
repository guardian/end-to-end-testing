import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { test, type TestContext } from "node:test";

import { createStackDiagnostics } from "@guardian/end-to-end-testing";

function logRoot(testContext: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "stack-logs-"));
  testContext.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("creates a run-scoped directory for file logs", (testContext) => {
  const diagnostics = createStackDiagnostics(logRoot(testContext));
  const directory = diagnostics.createExtraLogDirectory("chekov");
  assert.equal(directory, join(diagnostics.directory, "extra", "chekov"));

  const accessLog = join(directory, "access.log");
  writeFileSync(accessLog, "proxy log");
  assert.equal(diagnostics.createExtraLogDirectory("chekov"), directory);
  assert.equal(readFileSync(accessLog, "utf8"), "proxy log");

  for (const name of ["", ".", "..", "../chekov", "nested\\chekov"]) {
    assert.throws(() => diagnostics.createExtraLogDirectory(name), /single path component/);
  }
});

test("redacts credentials across stream chunks and in debug output", async (testContext) => {
  const diagnostics = createStackDiagnostics(logRoot(testContext), { debug: true });
  const output = testContext.mock.method(process.stdout, "write", () => true);

  diagnostics.addSecrets(["private-fixture", "private-fixture-extension", "hidden-line-one\nhidden-line-two"]);

  const stream = new PassThrough();

  diagnostics.capture("containers", "app", stream);
  stream.write("token=private-");
  stream.write("fixture-extension\nAuthorization: Bearer hidden-auth\n");
  stream.end("GET /oauthCallback?code=hidden-code 302\nhidden-line-one\nhidden-line-two");

  await finished(stream);

  for (const text of [readFileSync(join(diagnostics.directory, "containers/app.log"), "utf8"),
  output.mock.calls.map(({ arguments: [chunk] }) => chunk).join("")]) {
    assert.match(text, /token=\[REDACTED\]/);
    assert.match(text, /Authorization: \[REDACTED\]/);
    assert.match(text, /GET \/oauthCallback 302/);
    assert.doesNotMatch(text, /private-fixture|hidden-/);
  }
});

test("tree mode keeps progress and build output on disk", async (testContext) => {
  const root = logRoot(testContext);
  const originalTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  testContext.after(() => {
    if (originalTTY) Object.defineProperty(process.stdout, "isTTY", originalTTY);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  });
  testContext.mock.property(process, "env", { ...process.env, CI: "", TERM: "xterm", E2E_PROGRESS: "" });

  const output = testContext.mock.method(console, "log", () => { });
  const diagnostics = createStackDiagnostics(root, { debug: false });

  assert.equal(diagnostics.live, true);
  assert.equal(diagnostics.directory, join(root, diagnostics.runId));

  await diagnostics.recordStep("build:app", async () => { }, { plainOnly: true });

  const stream = new PassThrough();

  diagnostics.capture("builds", "app", stream);
  stream.write("unterminated output");
  diagnostics.flush();
  stream.end();

  await finished(stream);

  assert.equal(output.mock.callCount(), 1);
  assert.match(readFileSync(join(diagnostics.directory, "stack.log"), "utf8"), /build:app\s+DONE/);
  assert.match(readFileSync(join(diagnostics.directory, "builds/app.log"), "utf8"), /unterminated output\n$/);
});

test("an unwritable log root warns once and preserves the original error", async (testContext) => {
  const file = join(logRoot(testContext), "ordinary-file");
  writeFileSync(file, "");

  const warnings = testContext.mock.method(console, "error", () => { });
  const output = testContext.mock.method(console, "log", () => { });
  const diagnostics = createStackDiagnostics(file);

  diagnostics.addSecrets(["private-fixture"]);

  const failure = new Error("build failed: private-fixture", { cause: new Error("original cause") });
  await assert.rejects(diagnostics.recordStep("build", async () => { throw failure; }), (error) => error === failure);

  assert.equal(warnings.mock.callCount(), 1);

  const report = output.mock.calls.map(({ arguments: [message] }) => message).join("\n");

  assert.match(report, /original cause/);
  assert.doesNotMatch(report, /private-fixture/);
});
