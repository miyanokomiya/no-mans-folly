/**
 * Runs processes having the same key one by one. Ones having different keys run independently.
 */
export function newKeyedQueue() {
  const runningMap = new Map<string, Promise<unknown>>();

  /**
   * "fn" is called synchronously when nothing is running for the key.
   */
  function run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = runningMap.get(key);
    const current = previous ? previous.then(fn, fn) : fn();
    runningMap.set(key, current);
    const finish = () => {
      if (runningMap.get(key) === current) runningMap.delete(key);
    };
    current.then(finish, finish);
    return current;
  }

  /**
   * Waits for processes having the key, or all processes when it's omitted, regardless of whether they succeed.
   */
  async function settle(key?: string): Promise<void> {
    if (key !== undefined) {
      while (runningMap.has(key)) {
        await Promise.allSettled([runningMap.get(key)]);
      }
      return;
    }
    while (runningMap.size > 0) {
      await Promise.allSettled(runningMap.values());
    }
  }

  return { run, settle };
}
export type KeyedQueue = ReturnType<typeof newKeyedQueue>;
