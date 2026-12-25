import { useEffect, useState } from "react";
import {
  isRemoteMcpAvailable,
  isRemoteMcpEditable,
  remoteMcpClient,
  RemoteMcpStatus,
} from "../composables/realtime/remoteMcp";
import { getRemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import { handleMcpRequest } from "../composables/realtime/websocketChannel";
import type { RemoteMcpServer } from "../mcp/remoteServer";

let server: Promise<RemoteMcpServer> | undefined;

/**
 * Most users don't need this server, so load it on demand.
 */
function getServer(): Promise<RemoteMcpServer> {
  if (!server) {
    server = import("../mcp/remoteServer").then(({ newRemoteMcpServer }) =>
      newRemoteMcpServer({
        getTarget: getRemoteMcpTarget,
        requestApp: handleMcpRequest,
        canEdit: () => remoteMcpClient.getStatus() === "on" && isRemoteMcpEditable(),
      }),
    );
    server.catch(() => (server = undefined));
  }
  return server;
}

export function useRemoteMcpStatus(): RemoteMcpStatus {
  const [state, setState] = useState(() => remoteMcpClient.getStatus());
  useEffect(() => remoteMcpClient.watch(setState), []);
  return state;
}

/**
 * Responds to AI clients while the AI access is on in this tab.
 */
export function useRemoteMcpHandler() {
  useEffect(() => {
    if (!isRemoteMcpAvailable()) return;

    return remoteMcpClient.setHandler(async (name, args) => (await getServer()).callTool(name, args));
  }, []);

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
