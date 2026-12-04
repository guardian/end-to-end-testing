interface Stoppable {
  stop(): Promise<unknown>;
}

export type StackResourceTracker = ReturnType<typeof createStackResourceTracker>;

export function createStackResourceTracker() {
  const containers: { name: string; stop: () => Promise<unknown> }[] = [];
  let network: Stoppable | undefined;

  async function startNetwork<Network extends Stoppable>(start: () => Promise<Network>): Promise<Network> {
    const started = await start();
    network = started;
    return started;
  }

  async function startContainer<Container extends Stoppable>(
    name: string, start: () => Promise<Container>, removeFailedStart: () => Promise<unknown>,
  ): Promise<Container> {
    const resource = { name, stop: removeFailedStart };
    containers.push(resource);
    const container = await start();
    resource.stop = () => container.stop();
    return container;
  }

  function getOwnedResources() {
    return { containers, network };
  }

  return { startNetwork, startContainer, getOwnedResources };
}