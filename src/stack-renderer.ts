import { writeSync } from "node:fs";
import {
  ANSI_ESCAPE_CODES, color, DefaultRenderer, figures,
  type ListrDefaultRendererOptions, type ListrDefaultRendererTask, type ListrEventManager,
} from "listr2";

type StackRendererOptions = ListrDefaultRendererOptions & { shutdownSignal?: AbortSignal };

function hasFailedTask(task: ListrDefaultRendererTask): boolean {
  return task.hasFailed() || (task.subtasks?.some(hasFailedTask) ?? false);
}

export class StackRenderer extends DefaultRenderer {
  static override rendererOptions: StackRendererOptions = DefaultRenderer.rendererOptions;
  private shutdownSignal?: AbortSignal;

  constructor(tasks: ListrDefaultRendererTask[], options: StackRendererOptions, events: ListrEventManager) {
    super(tasks, options, events);
    this.shutdownSignal = options.shutdownSignal?.aborted ? undefined : options.shutdownSignal;
  }

  override async render(): Promise<void> {
    await super.render();
    process.once("exit", this.restoreCursorOnExit);
  }

  override end(): void {
    this.shutdownSignal = undefined;
    try {
      super.end();
    } finally {
      process.off("exit", this.restoreCursorOnExit);
    }
  }

  override create(options?: Parameters<DefaultRenderer["create"]>[0]): string {
    const tree = super.create(options);
    if (this.shutdownSignal?.aborted) {
      const stopping = "Stopping stack\u2026";
      return tree ? `${tree}\n\n${stopping}` : stopping;
    }
    return tree;
  }

  protected override style(task: ListrDefaultRendererTask, output = false): string {
    if (!output && task.isCompleted() && task.subtasks?.some(hasFailedTask)) {
      return color.yellow(figures.warning);
    }
    return super.style(task, output);
  }

  private restoreCursorOnExit = (): void => {
    try {
      writeSync(process.stdout.fd, ANSI_ESCAPE_CODES.CURSOR_SHOW);
    } catch {
      return;
    }
  };
}