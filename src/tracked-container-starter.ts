import { randomUUID } from "node:crypto";
import { getContainerRuntimeClient, type GenericContainer, type StartedTestContainer } from "testcontainers";
import type { StackDiagnostics } from "./stack-diagnostics";
import type { StackResourceTracker } from "./stack-lifecycle";

const START_ATTEMPT_LABEL = "uk.co.guardian.e2e.start-attempt";

async function removeFailedStart(attempt: string): Promise<void> {
    const { dockerode } = (await getContainerRuntimeClient()).container;
    const matches = await dockerode.listContainers({ all: true, filters: { label: [`${START_ATTEMPT_LABEL}=${attempt}`] } });
    const results = await Promise.allSettled(matches.map(async ({ Id }) => {
        try {
            await dockerode.getContainer(Id).remove({ force: true, v: true });
        } catch (error) {
            if (!(error instanceof Error && "statusCode" in error && error.statusCode === 404)) throw error;
        }
    }));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
}

export function createTrackedContainerStarter(
    resources: StackResourceTracker,
    diagnostics: Pick<StackDiagnostics, "capture">,
    signal?: AbortSignal,
) {
    return async function startContainer<Container extends StartedTestContainer>(
        name: string,
        definition: Pick<GenericContainer, "withLabels" | "withLogConsumer"> & { start(): Promise<Container> },
    ): Promise<Container> {
        signal?.throwIfAborted();
        const attempt = randomUUID();
        return resources.startContainer(name, () => {
            definition.withLabels({ [START_ATTEMPT_LABEL]: attempt });
            definition.withLogConsumer((stream) => diagnostics.capture("containers", name, stream));
            return definition.start();
        }, () => removeFailedStart(attempt));
    };
}