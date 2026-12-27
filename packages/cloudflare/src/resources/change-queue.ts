// The last change in each queue that has one.
const queues = new Map<string, Promise<unknown>>();

/**
 * Runs `change` once the earlier changes in the queue `id` have ended, whether
 * or not they failed. Deploy runs the operations of several resources at once,
 * so two that each read a list and write it back would otherwise overwrite
 * each other. The queue covers only this process.
 */
export async function inChangeQueue<T>(
  id: string,
  change: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(id) ?? Promise.resolve();
  const current = previous.then(change, change);
  queues.set(id, current);
  try {
    return await current;
  } finally {
    if (queues.get(id) === current) queues.delete(id);
  }
}
