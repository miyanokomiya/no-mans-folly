import * as Y from "yjs";
import { FileAccess } from "../utils/fileAccess";
import { KeyedQueue } from "../utils/stateful/keyedQueue";
import { newLeveledThrottle } from "../utils/stateful/throttle";
import { hasUpdates, isApplicable } from "../utils/yjs";

type Option = {
  fileAccess: Pick<FileAccess, "isRemote" | "hasHandle" | "openSheet" | "overwriteSheetDoc">;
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
  // These are discarded instead of waiting for others, when the content they depend on has gone.
  const strictUpdates = new WeakSet<Uint8Array>();
  const refusedUpdates = new WeakSet<Uint8Array>();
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
      const accepted = updates.filter((update) => {
        if (strictUpdates.has(update) && !isApplicable(doc, update)) {
          refusedUpdates.add(update);
          return false;
        }
        applyUpdates(doc, [update]);
        return true;
      });
      if (accepted.length > 0) {
        if (!(await fileAccess.overwriteSheetDoc(sheetId, doc))) throw new Error("The workspace isn't available.");
        if (fileAccess.isRemote) await assertSaved(sheetId, doc);
      }
      remove(sheetId, updates);
      await onSaved?.(sheetId, doc);
    } catch (e) {
      console.error("Failed to merge sheet: ", sheetId, e);
    } finally {
      doc.destroy();
    }
    return !updatesMap.has(sheetId);
  }

  /**
   * Other devices can overwrite the file with the content they read before it was saved here.
   */
  async function assertSaved(sheetId: string, savedDoc: Y.Doc) {
    const doc = new Y.Doc();
    try {
      if (!(await fileAccess.openSheet(sheetId, doc))) throw new Error("The workspace isn't available.");
      if (!hasUpdates(doc, [Y.encodeStateAsUpdate(savedDoc)])) throw new Error("Someone else overwrote the file.");
    } finally {
      doc.destroy();
    }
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
   * Saves the update without waiting for the interval.
   * "refused" means the sheet has been replaced and the update was discarded.
   * "pending" means the update couldn't be saved now. It will be saved later in the same way as others.
   */
  async function save(sheetId: string, update: Uint8Array): Promise<"saved" | "pending" | "refused"> {
    strictUpdates.add(update);
    add(sheetId, update);
    await saveQueue.run(sheetId, () => merge(sheetId));
    // Updates are discarded when the workspace has been disconnected.
    if (refusedUpdates.has(update) || !fileAccess.hasHandle()) return "refused";
    return get(sheetId).includes(update) ? "pending" : "saved";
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

  /** Flushes all sheets when the ID is omitted. */
  async function flush(sheetId?: string) {
    if (sheetId !== undefined) {
      await throttleMap.get(sheetId)?.flush();
      return;
    }
    await Promise.all(Array.from(throttleMap.values(), (throttle) => throttle.flush()));
  }

  return { add, save, get, remove, hold, flush };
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
