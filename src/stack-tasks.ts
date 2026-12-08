import { Listr, PRESET_TIMER, type ListrTask } from "listr2";
import type { StackDiagnostics } from "./stack-diagnostics";
import type { StackResourceTracker } from "./stack-lifecycle";
import { StackRenderer } from "./stack-renderer";

type Diagnostics = Pick<StackDiagnostics, "live" | "recordStep">;

export type StackTask<Context> = { title: string; enabled?: boolean } & (
  { run: (ctx: Context) => Promise<unknown> } |
  { tasks: StackTask<Context>[]; concurrent: boolean }
);

export function sequence<Context>(title: string, tasks: StackTask<Context>[]): StackTask<Context> {
  return { title, tasks, concurrent: false };
}

export function parallel<Context>(title: string, tasks: StackTask<Context>[]): StackTask<Context> {
  return { title, tasks, concurrent: true };
}

function createList<Context extends object>(
  diagnostics: Diagnostics, tasks: ListrTask<Context>[], ctx: Context, shutdownSignal?: AbortSignal,
) {
  return new Listr<Context, typeof StackRenderer | "silent", "silent">(tasks, {
    ctx,
    exitOnError: false,
    collectErrors: "minimal",
    renderer: diagnostics.live ? StackRenderer : "silent",
    fallbackRenderer: "silent",
    rendererOptions: { collapseSubtasks: false, showErrorMessage: false, timer: PRESET_TIMER, shutdownSignal },
    registerSignalListeners: false,
  });
}

function step<Context>(title: string, run: (ctx: Context) => Promise<unknown>): StackTask<Context> {
  return { title, run };
}

function toListrTasks<Context>(
  tasks: StackTask<Context>[], diagnostics: Diagnostics, startup?: AbortController,
): ListrTask<Context>[] {
  return tasks.map((definition) => {
    const { title, enabled } = definition;
    if ("tasks" in definition) {
      const tasks = toListrTasks(definition.tasks, diagnostics, startup);
      return { title, enabled, task: (_, task) => task.newListr(tasks, { concurrent: definition.concurrent }) };
    }

    return {
      title,
      enabled,
      async task(ctx, task) {
        if (startup?.signal.aborted) {
          task.skip();
          return;
        }
        try {
          await diagnostics.recordStep(title, async () => {
            try {
              return await definition.run(ctx);
            } catch (error) {
              startup?.signal.throwIfAborted();
              throw error;
            }
          }, { plainOnly: true });
        } catch (error) {
          startup?.abort(error);
          throw error ?? new Error(`${title} failed`);
        }
      },
    };
  });
}

export function createStartupTaskRunner<Context extends object>(diagnostics: Diagnostics, controller: AbortController) {
  const { signal } = controller;

  async function run(tasks: StackTask<Context>[], ctx: Context, shutdownSignal?: AbortSignal): Promise<Context> {
    signal.throwIfAborted();
    const list = createList(diagnostics, toListrTasks(tasks, diagnostics, controller), ctx, shutdownSignal);
    const result = await list.run();
    signal.throwIfAborted();
    return result;
  }

  return { step: step<Context>, run };
}

export function createCleanupTaskRunner<Context extends object>(diagnostics: Diagnostics) {
  const cleanupStep = step<Context>;

  function ownedResourceSteps(resources: StackResourceTracker): StackTask<Context>[] {
    const { containers, network } = resources.getOwnedResources();
    return [
      {
        ...parallel("Stop containers", containers.map(({ name, stop }) => cleanupStep(`stop:${name}`, stop))),
        enabled: containers.length > 0,
      },
      { ...cleanupStep("remove:network", async () => network?.stop()), enabled: network !== undefined },
    ];
  }

  async function run(tasks: StackTask<Context>[], ctx: Context, shutdownSignal?: AbortSignal): Promise<number> {
    const list = createList(diagnostics, toListrTasks(tasks, diagnostics), ctx, shutdownSignal);
    await list.run();
    return list.errors.length;
  }

  return { step: cleanupStep, run, ownedResourceSteps };
}