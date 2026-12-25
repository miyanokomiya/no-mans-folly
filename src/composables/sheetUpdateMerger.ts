import * as Y from "yjs";
import { FileAccess } from "../utils/fileAccess";
import { KeyedQueue } from "../utils/stateful/keyedQueue";
import { newLeveledThrottle } from "../utils/stateful/throttle";

type Option = {
  fileAccess: Pick<FileAccess, "hasHandle" | "openSheet" | "overwriteSheetDoc">;
  intervals: number[];
  /** Every process saving sheets should share this. Otherwise, files can change between being read and saved here. */
  saveQueue: KeyedQueue;
  onSaved?: (sheetId: string, doc: Y.Doc) => Promise<void>;
  /** "pending" is true while any update isn't saved yet. */
  onPendingChange?: (pending: boolean) => void;
};

/**
 * Merges updates into the files of sheets that aren't open in the app.
 * When a file can't be loaded or saved, it's left as it is and its updates are kept to try again later.
 */
export function newSheetUpdateMerger({ fileAccess, intervals, saveQueue, onSaved, onPendingChange }: Option) {
  const updatesMap = new Map<string, Uint8Array[]>();
  const throttleMap = new Map<string, ReturnType<typeof newLeveledThrottle>>();
  let heldSheetId: string | undefined;

  /**
   * Returns true when no update remains.
   */
  async function merge(sheetId: string): Promise<boolean> {
    const updates = get(sheetId);
    if (updates.length === 0) return true;
    if (!fileAccess.hasHandle()) {
      // The workspace has been disconnected.
      remove(sheetId, updates);
      return true;
    }
    if (heldSheetId === sheetId) return false;

    const doc = new Y.Doc();
    try {
      if (!(await fileAccess.openSheet(sheetId, doc))) throw new Error("The workspace isn't available.");
      applyUpdates(doc, updates);
      if (!(await fileAccess.overwriteSheetDoc(sheetId, doc))) throw new Error("The workspace isn't available.");
      remove(sheetId, updates);
      await onSaved?.(sheetId, doc);
    } catch (e) {
      console.error("Failed to merge sheet: ", sheetId, e);
    } finally {
      doc.destroy();
    }
    return !updatesMap.has(sheetId);
  }

  function schedule(sheetId: string) {
    let throttle = throttleMap.get(sheetId);
    if (!throttle) {
      throttle = newLeveledThrottle(async () => {
        const finished = await saveQueue.run(sheetId, () => merge(sheetId));
        if (!finished) schedule(sheetId);
      }, intervals);
      throttleMap.set(sheetId, throttle);
    }
    throttle();
  }

  function add(sheetId: string, update: Uint8Array) {
    updatesMap.set(sheetId, [...get(sheetId), update]);
    schedule(sheetId);
    onPendingChange?.(true);
  }

  /**
   * Returns updates that aren't saved yet.
   */
  function get(sheetId: string): Uint8Array[] {
    return updatesMap.get(sheetId) ?? [];
  }

  /**
   * This should be called when the updates have been saved.
   */
  function remove(sheetId: string, updates: Uint8Array[]) {
    const rest = get(sheetId).filter((update) => !updates.includes(update));
    if (rest.length > 0) {
      updatesMap.set(sheetId, rest);
    } else {
      updatesMap.delete(sheetId);
    }
    onPendingChange?.(updatesMap.size > 0);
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

  return { add, get, remove, hold, flush };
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
