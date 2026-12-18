import { setTimeout as delay } from "node:timers/promises";
import { getContainerRuntimeClient, type StartedTestContainer } from "testcontainers";

export interface HttpReadinessOptions {
    signal: AbortSignal;
    timeoutMs: number;
    acceptStatus?: (status: number) => boolean;
    redirect?: RequestRedirect;
}

export async function waitForHttpReady(url: string | URL, {
    signal, timeoutMs, acceptStatus = (status) => status >= 200 && status < 300, redirect = "manual",
}: HttpReadinessOptions): Promise<void> {
    const deadline = AbortSignal.timeout(timeoutMs);
    const readiness = AbortSignal.any([signal, deadline]);

    try {
        while (true) {
            readiness.throwIfAborted();
            const response = await fetch(url, {
                redirect,
                signal: AbortSignal.any([readiness, AbortSignal.timeout(2_000)]),
            }).catch(() => undefined);
            await response?.body?.cancel().catch(() => undefined);
            readiness.throwIfAborted();
            if (response && acceptStatus(response.status)) return;
            await delay(1_000, undefined, { signal: readiness });
        }
    } catch (error) {
        signal.throwIfAborted();
        if (deadline.aborted) throw new Error(`${url} did not pass its health check within ${timeoutMs}ms`);
        throw error;
    }
}

export interface ContainerExitWatchOptions {
    name: string;
    signal: AbortSignal;
}

export async function withContainerExitWatch<Result>(
    container: Pick<StartedTestContainer, "getId">,
    { name, signal }: ContainerExitWatchOptions,
    run: (signal: AbortSignal) => Promise<Result>,
): Promise<Result> {
    signal.throwIfAborted();
    const watch = new AbortController();
    const readiness = AbortSignal.any([signal, watch.signal]);

    async function watchExit(): Promise<void> {
        try {
            const { dockerode } = (await getContainerRuntimeClient()).container;
            readiness.throwIfAborted();
            const result = await dockerode.getContainer(container.getId()).wait({ abortSignal: readiness });
            if (readiness.aborted) return;
            if (result?.Error?.Message) throw new Error(`Docker wait failed for ${name}: ${result.Error.Message}`);
            if (!Number.isInteger(result?.StatusCode)) throw new Error(`Docker wait did not report an exit status for ${name}`);
            watch.abort(new Error(`${name} container exited with status ${result.StatusCode} during startup`));
        } catch (error) {
            if (!readiness.aborted) watch.abort(error);
        }
    }

    void watchExit();
    try {
        const result = await run(readiness);
        readiness.throwIfAborted();
        return result;
    } catch (error) {
        readiness.throwIfAborted();
        throw error;
    } finally {
        watch.abort();
    }
}