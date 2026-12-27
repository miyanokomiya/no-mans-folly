import * as Y from "yjs";

export function encodeStateAsUpdateWithGC(doc: Y.Doc): Uint8Array {
  const update = Y.encodeStateAsUpdate(doc);

  // Run "applyUpdate" to activate GC
  const tmp = new Y.Doc();
  Y.applyUpdate(tmp, update);
  const tmpUpdate = Y.encodeStateAsUpdate(tmp);
  tmp.destroy();

  return tmpUpdate;
}

export function uint8ArrayToString(uint8Array: Uint8Array): string {
  let binaryString = "";
  for (let i = 0; i < uint8Array.length; i++) {
    binaryString += String.fromCharCode(uint8Array[i]);
  }
  return btoa(binaryString);
}

export function stringToUint8Array(data: string): Uint8Array {
  const binaryStringDecoded = atob(data);
  const uint8ArrayDecoded = new Uint8Array(binaryStringDecoded.length);
  for (let i = 0; i < binaryStringDecoded.length; i++) {
    uint8ArrayDecoded[i] = binaryStringDecoded.charCodeAt(i);
  }
  return uint8ArrayDecoded;
}

/**
 * Updates waiting for others that haven't arrived yet are left out. They stay in the original doc.
 */
export function cloneDoc(src: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(src));
  doc.store.pendingStructs = null;
  doc.store.pendingDs = null;
  return doc;
}

/**
 * Returns false when the update depends on content that the doc doesn't have.
 * e.g. the content has been replaced since the update was created
 */
export function isApplicable(doc: Y.Doc, update: Uint8Array): boolean {
  const cloned = cloneDoc(doc);
  try {
    Y.applyUpdate(cloned, update);
    return !cloned.store.pendingStructs && !cloned.store.pendingDs;
  } finally {
    cloned.destroy();
  }
}

/**
 * Returns true when the doc has never had any content.
 * Docs whose content has been deleted aren't regarded as empty.
 */
export function isEmptyDoc(doc: Y.Doc): boolean {
  return doc.store.clients.size === 0 && !doc.store.pendingStructs && !doc.store.pendingDs;
}

/**
 * Returns true when the doc is empty, or lacks some of its content.
 */
export function isIncomplete(doc: Y.Doc): boolean {
  return doc.store.clients.size === 0 || !!doc.store.pendingStructs || !!doc.store.pendingDs;
}

/**
 * Returns true when applying updates to the doc wouldn't change it.
 */
export function hasUpdates(doc: Y.Doc, updates: Uint8Array[]): boolean {
  const cloned = cloneDoc(doc);
  try {
    let changed = false;
    cloned.on("update", () => (changed = true));
    updates.forEach((update) => Y.applyUpdate(cloned, update));
    return !changed;
  } finally {
    cloned.destroy();
  }
}
