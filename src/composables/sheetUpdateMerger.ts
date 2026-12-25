import * as Y from "yjs";
import { FileAccess } from "../utils/fileAccess";
import { newLeveledThrottle } from "../utils/stateful/throttle";

type Option = {
  fileAccess: Pick<FileAccess, "hasHandle" | "openSheet" | "overwriteSheetDoc">;
  intervals: number[];
  /** Lets the caller know running saves. */
  trackSave: (save: Promise<unknown>) => Promise<void>;
  onSaved?: (sheetId: string, doc: Y.Doc) => Promise<void>;
  /** "pending" is true while any update isn't saved yet. */
  onPendingChange?: (pending: boolean) => void;
};

/**
 * Merges updates into the files of sheets that aren't open in the app.
 * When a file can't be loaded or saved, it's left as it is and its updates are kept to try again later.
 */
export function newSheetUpdateMerger({ fileAccess, intervals, trackSave, onSaved, onPendingChange }: Option) {
  const updatesMap = new Map<string, Uint8Array[]>();
  const throttleMap = new Map<string, ReturnType<typeof newLeveledThrottle>>();
  // Merging the same sheet concurrently could lose either of the updates.
  const runningMap = new Map<string, Promise<void>>();
  let heldSheetId: string | undefined;

  function notifyPending() {
    onPendingChange?.(updatesMap.size > 0 || runningMap.size > 0);
  }

  async function merge(sheetId: string) {
    if (!updatesMap.has(sheetId)) return;
    if (!fileAccess.hasHandle()) {
      // The workspace has been disconnected.
      updatesMap.delete(sheetId);
      return;
    }
    if (heldSheetId === sheetId) {
      schedule(sheetId);
      return;
    }

    const updates = take(sheetId);
    const doc = new Y.Doc();
    try {
      if (!(await fileAccess.openSheet(sheetId, doc))) throw new Error("The workspace isn't available.");
      applyUpdates(doc, updates);
      if (!(await fileAccess.overwriteSheetDoc(sheetId, doc))) throw new Error("The workspace isn't available.");
    } catch (e) {
      console.error("Failed to merge sheet: ", sheetId, e);
      updatesMap.set(sheetId, [...updates, ...take(sheetId)]);
      schedule(sheetId);
      doc.destroy();
      return;
    }

    try {
      await onSaved?.(sheetId, doc);
    } finally {
      doc.destroy();
    }
  }

  function run(sheetId: string): Promise<void> {
    const previous = runningMap.get(sheetId) ?? Promise.resolve();
    const current = trackSave(previous.then(() => merge(sheetId)))
      .catch((e) => console.error("Failed to merge sheet: ", sheetId, e))
      .finally(() => {
        if (runningMap.get(sheetId) === current) runningMap.delete(sheetId);
        notifyPending();
      });
    runningMap.set(sheetId, current);
    return current;
  }

  function schedule(sheetId: string) {
    let throttle = throttleMap.get(sheetId);
    if (!throttle) {
      throttle = newLeveledThrottle(() => run(sheetId), intervals);
      throttleMap.set(sheetId, throttle);
    }
    throttle();
  }

  function add(sheetId: string, update: Uint8Array) {
    updatesMap.set(sheetId, [...(updatesMap.get(sheetId) ?? []), update]);
    schedule(sheetId);
    notifyPending();
  }

  /**
   * Returns updates that aren't saved yet, and forgets them.
   */
  function take(sheetId: string): Uint8Array[] {
    const updates = updatesMap.get(sheetId) ?? [];
    updatesMap.delete(sheetId);
    notifyPending();
    return updates;
  }

  /**
   * Keeps updates of the sheet without merging them, until another one is held.
   * The open sheet should be held because the app saves its own doc to the file.
   */
  function hold(sheetId: string | undefined) {
    heldSheetId = sheetId;
  }

  async function flush() {
    await Promise.all(Array.from(throttleMap.values(), (throttle) => throttle.flush()));
  }

  return { add, take, hold, flush };
}

/**
 * Skips malformed updates so that they don't prevent others from being applied.
 */
export function applyUpdates(doc: Y.Doc, updates: Uint8Array[], origin?: string) {
  for (const update of updates) {
    try {
      Y.applyUpdate(doc, update, origin);
    } catch (e) {
      console.error("Failed to apply the update", e);
    }
  }
}
