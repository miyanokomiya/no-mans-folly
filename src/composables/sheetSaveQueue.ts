import { KeyedQueue, newKeyedQueue } from "../utils/stateful/keyedQueue";

/**
 * Processes that read a sheet and save it should run via this. Otherwise, changes saved by others in between would be lost.
 * Keys are IDs of sheets. Processes for the same sheet run one by one, even if they belong to different tabs.
 */
export function newSheetSaveQueue(): KeyedQueue {
  const queue = newKeyedQueue();
  return {
    // This name has to be different from ones that "FileAccess" uses to write files inside "fn".
    run: (sheetId, fn) => queue.run(sheetId, () => runWithLock(`merge-sheet-${sheetId}`, fn)),
    settle: queue.settle,
  };
}

async function runWithLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  // This is unavailable in insecure contexts. e.g. via the local network
  if (!navigator.locks) return fn();
  return await navigator.locks.request(name, fn);
}
