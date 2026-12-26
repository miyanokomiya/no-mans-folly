import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { newFeatureFlags } from "../featureFlags";

export const INDEXEDDB_DIAGRAM_KEY = "test-project-diagram";

const { indexedDBMode } = newFeatureFlags();

export function newIndexeddbPersistence(key: string, doc: Y.Doc): IndexeddbPersistence | undefined {
  return !indexedDBMode ? undefined : new IndexeddbPersistence(key, doc);
}

export async function clearIndexeddbPersistence(name: string) {
  const tmpDoc = new Y.Doc();
  const tmpProvider = newIndexeddbPersistence(name, tmpDoc);
  await tmpProvider?.clearData();
  await tmpProvider?.destroy();
  tmpDoc.destroy();
}

export async function clearIndexeddbPersistenceAll() {
  const databases = await indexedDB.databases();
  databases.forEach((db) => {
    if (db.name) {
      indexedDB.deleteDatabase(db.name);
    }
  });
}

export async function saveIndexeddbPersistence(sheetId: string, sheetDoc: Y.Doc) {
  const sheetProvider = newIndexeddbPersistence(sheetId, sheetDoc);
  await sheetProvider?.whenSynced;
  sheetProvider?.destroy();
}
