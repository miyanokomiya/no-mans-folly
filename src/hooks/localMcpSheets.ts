import { useEffect, useRef } from "react";
import { addSheetNextTo } from "../composables/sheets";
import { getRemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import { getWebsocketClient, watchLocalMcpSheetRequests } from "../composables/realtime/websocketChannel";
import { SheetStore } from "../stores/sheets";
import { ShapeStore } from "../stores/shapes";
import { generateUuid } from "../utils/random";

// This has to be shorter than the timeout of the server, so that the server can tell what happened.
const TIMEOUT = 20000;

type Option = {
  sheetStore: SheetStore;
  shapeStore: ShapeStore;
  ready: boolean;
  /** Set true when the storage failed to load the open sheet. */
  loadFailed: boolean;
  /** Set true when sheets shouldn't be changed. e.g. while opening or saving a workspace */
  blocked: boolean;
};

/**
 * Lets the local MCP server add, rename and open sheets in the same way as the user does.
 */
export function useLocalMcpSheetRequests(option: Option) {
  const { sheetStore, shapeStore, ready, loadFailed, blocked } = option;
  const optionRef = useRef<Option>(option);
  const listenersRef = useRef(new Set<() => void>());

  useEffect(() => {
    optionRef.current = { sheetStore, shapeStore, ready, loadFailed, blocked };
    // Other effects such as ones for the realtime channel have to be refreshed as well.
    const timer = setTimeout(() => listenersRef.current.forEach((fn) => fn()));
    return () => clearTimeout(timer);
  }, [sheetStore, shapeStore, ready, loadFailed, blocked]);

  useEffect(() => {
    /**
     * Each request is valid only for the diagram and the connection that it was made for.
     */
    function newRequest() {
      const { sheetStore } = optionRef.current;
      const client = getWebsocketClient()?.client;
      const deadline = Date.now() + TIMEOUT;

      function assertAvailable() {
        if (optionRef.current.blocked) {
          throw new Error("The user is opening or saving a workspace. Ask them to finish it before trying again.");
        }
        if (optionRef.current.sheetStore !== sheetStore || getWebsocketClient()?.client !== client) {
          throw new Error("The user opened another diagram.");
        }
      }

      /**
       * Sheets are loaded asynchronously, and can't be switched until the previous one is loaded.
       */
      async function waitForSheet(): Promise<void> {
        while (true) {
          assertAvailable();
          const { shapeStore, ready } = optionRef.current;
          if (ready && getLoadedSheetId(shapeStore) === sheetStore.getSelectedSheet()?.id) return;
          if (Date.now() >= deadline) throw new Error("The app is still loading a sheet.");
          await waitForChange(deadline - Date.now());
        }
      }

      async function openSheet(id: string) {
        const previousId = sheetStore.getSelectedSheet()?.id;
        if (previousId === id) {
          if (optionRef.current.loadFailed) throw new Error("The app couldn't load this sheet from the storage.");
          return;
        }

        sheetStore.selectSheet(id);
        await waitForSheet();
        if (sheetStore.getSelectedSheet()?.id !== id) throw new Error("The user switched sheets.");
        if (optionRef.current.loadFailed) {
          // Changes on the sheet that wasn't loaded would overwrite its content.
          if (previousId) sheetStore.selectSheet(previousId);
          await waitForSheet();
          throw new Error("The app couldn't load this sheet from the storage, so the previous one is open again.");
        }
      }

      function assertSheet(id: string) {
        if (!sheetStore.getEntity(id)) throw new Error(`Sheet not found: ${id}`);
      }

      return { sheetStore, assertAvailable, waitForSheet, openSheet, assertSheet };
    }

    function waitForChange(timeout: number): Promise<void> {
      return new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          listenersRef.current.delete(finish);
          resolve();
        };
        const timer = setTimeout(finish, timeout);
        listenersRef.current.add(finish);
      });
    }

    return watchLocalMcpSheetRequests({
      addSheet: async (name, { nextTo, background }) => {
        const { sheetStore, assertAvailable, waitForSheet, openSheet, assertSheet } = newRequest();
        if (background) {
          assertAvailable();
        } else {
          await waitForSheet();
        }
        if (nextTo !== undefined) assertSheet(nextTo);
        const id = generateUuid();
        addSheetNextTo(sheetStore, id, name, nextTo);
        getRemoteMcpTarget()?.markSheetAsNew(id);
        if (background) return id;

        try {
          await openSheet(id);
        } catch (e: any) {
          throw new Error(`The sheet was added as ${id}, but it isn't open: ${e?.message}`, { cause: e });
        }
        return id;
      },
      renameSheet: async (id, name) => {
        const { sheetStore, assertAvailable, assertSheet } = newRequest();
        assertAvailable();
        assertSheet(id);
        sheetStore.patchEntity(id, { name });
      },
      openSheet: async (id) => {
        const { waitForSheet, openSheet, assertSheet } = newRequest();
        await waitForSheet();
        assertSheet(id);
        await openSheet(id);
      },
      updateUnopenedSheet: async (id, update) => {
        const { assertAvailable } = newRequest();
        assertAvailable();
        const target = getRemoteMcpTarget();
        if (!target) throw new Error("The app isn't ready. Try again in a few seconds.");
        return target.updateUnopenedSheet(id, update, assertAvailable);
      },
    });
  }, []);
}

function getLoadedSheetId(shapeStore: ShapeStore): string | undefined {
  return shapeStore.getScope().doc?.meta?.sheetId;
}
