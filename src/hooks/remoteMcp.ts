import { useEffect, useState } from "react";
import { isRemoteMcpAvailable, remoteMcpClient, RemoteMcpStatus } from "../composables/realtime/remoteMcp";
import { IAppCanvasContext } from "../contexts/AppCanvasContext";

export function useRemoteMcpStatus(): RemoteMcpStatus {
  const [state, setState] = useState(() => remoteMcpClient.getStatus());
  useEffect(() => remoteMcpClient.watch(setState), []);
  return state;
}

/**
 * Responds to AI clients while the AI access is on in this tab.
 */
export function useRemoteMcpHandler({
  diagramStore,
  sheetStore,
  shapeStore,
}: Pick<IAppCanvasContext, "diagramStore" | "sheetStore" | "shapeStore">) {
  useEffect(() => {
    if (!isRemoteMcpAvailable()) return;

    return remoteMcpClient.setHandler((method) => {
      switch (method) {
        case "get-open-diagram": {
          const openSheetId = sheetStore.getSelectedSheet()?.id;
          return {
            name: diagramStore.getEntity()?.name,
            sheets: sheetStore.getEntities().map((s) => ({ name: s.name, isOpen: s.id === openSheetId || undefined })),
            shapeCountInOpenSheet: shapeStore.getEntities().length,
          };
        }
        default:
          throw new Error("This request isn't supported. Reload the app to update it.");
      }
    });
  }, [diagramStore, sheetStore, shapeStore]);

  useEffect(() => {
    if (!isRemoteMcpAvailable()) return;

    remoteMcpClient.resume();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") remoteMcpClient.wakeUp();
    };
    window.addEventListener("online", remoteMcpClient.wakeUp);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("online", remoteMcpClient.wakeUp);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);
}
