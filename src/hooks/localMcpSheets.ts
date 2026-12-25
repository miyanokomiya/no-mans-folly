import { useEffect, useRef } from "react";
import { addSheetNextToSelected } from "../composables/sheets";
import { watchLocalMcpSheetRequests } from "../composables/realtime/websocketChannel";
import { SheetStore } from "../stores/sheets";
import { ShapeStore } from "../stores/shapes";
import { generateUuid } from "../utils/random";

const OPEN_TIMEOUT = 25000;

type Option = { sheetStore: SheetStore; shapeStore: ShapeStore; ready: boolean };

/**
 * Lets the local MCP server add, rename and open sheets in the same way as the user does.
 */
export function useLocalMcpSheetRequests({ sheetStore, shapeStore, ready }: Option) {
  const optionRef = useRef<Option>({ sheetStore, shapeStore, ready });
  const listenersRef = useRef(new Set<() => void>());

  useEffect(() => {
    optionRef.current = { sheetStore, shapeStore, ready };
    // Other effects such as ones for the realtime channel have to be refreshed as well.
    const timer = setTimeout(() => listenersRef.current.forEach((fn) => fn()));
    return () => clearTimeout(timer);
  }, [sheetStore, shapeStore, ready]);

  useEffect(() => {
    const isSettled = () => {
      const { sheetStore, shapeStore, ready } = optionRef.current;
      return ready && getLoadedSheetId(shapeStore) === sheetStore.getSelectedSheet()?.id;
    };

    /**
     * Sheets are loaded asynchronously, and can't be switched until the previous one is loaded.
     */
    function waitForSheet(): Promise<void> {
      if (isSettled()) return Promise.resolve();

      return new Promise((resolve, reject) => {
        const finish = () => {
          clearTimeout(timer);
          listenersRef.current.delete(listener);
        };
        const listener = () => {
          if (!isSettled()) return;
          finish();
          resolve();
        };
        const timer = setTimeout(() => {
          finish();
          reject(new Error("The app is still loading the sheet."));
        }, OPEN_TIMEOUT);
        listenersRef.current.add(listener);
      });
    }

    async function openSheet(id: string) {
      optionRef.current.sheetStore.selectSheet(id);
      await waitForSheet();
      if (optionRef.current.sheetStore.getSelectedSheet()?.id !== id) throw new Error("The user switched sheets.");
    }

    function assertSheet(id: string) {
      if (!optionRef.current.sheetStore.getEntity(id)) throw new Error(`Sheet not found: ${id}`);
    }

    return watchLocalMcpSheetRequests({
      addSheet: async (name) => {
        await waitForSheet();
        const id = generateUuid();
        addSheetNextToSelected(optionRef.current.sheetStore, id, name);
        await openSheet(id);
        return id;
      },
      renameSheet: async (id, name) => {
        assertSheet(id);
        optionRef.current.sheetStore.patchEntity(id, { name });
      },
      openSheet: async (id) => {
        await waitForSheet();
        assertSheet(id);
        await openSheet(id);
      },
    });
  }, []);
}

function getLoadedSheetId(shapeStore: ShapeStore): string | undefined {
  return shapeStore.getScope().doc?.meta?.sheetId;
}
