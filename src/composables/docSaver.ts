import * as Y from "yjs";
import { newLeveledThrottle } from "../utils/stateful/throttle";

type Option = {
  doc: Y.Doc;
  intervals: number[];
  /** Loads the content of the file. When this is omitted, the file is replaced without being merged. */
  load?: (doc: Y.Doc) => Promise<true | undefined>;
  save: (doc: Y.Doc) => Promise<true | undefined>;
  /** Runs the process of loading and saving. Use this to avoid conflicts with others. */
  run?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** The doc isn't saved while this returns true. */
  isDetached: () => boolean;
  onSavingChange?: (saving: boolean) => void;
  onSaved?: () => void;
  /** "active" is false when this saver has already stopped. */
  onFailed?: (e: unknown, active: boolean) => void;
};

/**
 * Saves the doc to its file at intervals.
 * When it fails while this is active, it's retried even if nothing changes after that.
 */
export function newDocSaver({
  doc,
  intervals,
  load,
  save,
  run = (fn) => fn(),
  isDetached,
  onSavingChange,
  onSaved,
  onFailed,
}: Option) {
  let active = false;
  const running = new Set<Promise<void>>();

  async function process() {
    onSavingChange?.(true);
    try {
      if (isDetached()) return;
      await run(() => (load ? mergeAndSave(doc, load, save) : save(doc)));
      onSaved?.();
    } catch (e) {
      onFailed?.(e, active);
      if (active && !isDetached()) throttle();
    } finally {
      onSavingChange?.(false);
    }
  }

  const throttle = newLeveledThrottle(async () => {
    const current = process();
    running.add(current);
    await current.finally(() => running.delete(current));
  }, intervals);

  /** Waits for saves that already started. They aren't covered by "flush". */
  async function settle(): Promise<void> {
    while (running.size > 0) {
      await Promise.allSettled(running);
    }
  }

  /**
   * Activates this until the returned function is called. It can be called again after that.
   * "onPendingChange" gets true while there are changes that haven't been saved.
   */
  function start(onPendingChange: (pending: boolean) => void): () => void {
    active = true;
    const unwatch = throttle.watch(onPendingChange);
    return () => {
      active = false;
      throttle.flush();
      unwatch();
      onPendingChange(false);
    };
  }

  return {
    start,
    /** Schedules saving the doc. */
    schedule: () => throttle(),
    flush: throttle.flush,
    settle,
    clear: throttle.clear,
    isPending: throttle.isPending,
  };
}
export type DocSaver = ReturnType<typeof newDocSaver>;

/**
 * Keeps the content of the file that the doc doesn't have, such as changes saved by others.
 * When the file can't be loaded, this throws an error without saving it.
 */
export async function mergeAndSave(
  srcDoc: Y.Doc,
  load: (doc: Y.Doc) => Promise<true | undefined>,
  save: (doc: Y.Doc) => Promise<true | undefined>,
): Promise<true> {
  const doc = new Y.Doc();
  try {
    if (!(await load(doc))) throw new Error("The workspace isn't available.");
    const current = Y.encodeStateAsUpdate(doc);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(srcDoc));
    const merged = Y.encodeStateAsUpdate(doc);
    // Someone else may have already saved the same content.
    if (merged.length === current.length && merged.every((v, i) => v === current[i])) return true;
    if (!(await save(doc))) throw new Error("The workspace isn't available.");
    return true;
  } finally {
    doc.destroy();
  }
}
