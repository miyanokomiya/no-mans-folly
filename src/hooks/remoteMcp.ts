import { useEffect, useRef, useState } from "react";
import {
  isRemoteMcpAvailable,
  isRemoteMcpEditable,
  remoteMcpClient,
  RemoteMcpStatus,
} from "../composables/realtime/remoteMcp";
import { getRemoteMcpTarget } from "../composables/realtime/remoteMcpTarget";
import { handleMcpRequest } from "../composables/realtime/websocketChannel";
import type { RemoteMcpServer } from "../mcp/remoteServer";
import { loadRemoteMcpServer } from "../lazyModules";

/**
 * Most users don't need this server, so load it on demand.
 * Each connection has its own server, so that calls from the lost one can't change anything.
 */
function newServerGetter(isBlocked: () => boolean) {
  const servers = new WeakMap<AbortSignal, Promise<RemoteMcpServer>>();
  return (signal: AbortSignal): Promise<RemoteMcpServer> => {
    const current = servers.get(signal);
    if (current) return current;

    const server = loadRemoteMcpServer().then(({ newRemoteMcpServer }) =>
      newRemoteMcpServer({
        getTarget: getRemoteMcpTarget,
        requestApp: handleMcpRequest,
        canEdit: isRemoteMcpEditable,
        isBlocked,
        signal,
      }),
    );
    servers.set(signal, server);
    server.catch(() => servers.delete(signal));
    return server;
  };
}

export function useRemoteMcpStatus(): RemoteMcpStatus {
  const [state, setState] = useState(() => remoteMcpClient.getStatus());
  useEffect(() => remoteMcpClient.watch(setState), []);
  return state;
}

type Option = {
  /** Set true when the diagram shouldn't be changed. e.g. while opening or saving a workspace */
  blocked: boolean;
};

/**
 * Responds to AI clients while the AI access is on in this tab.
 */
export function useRemoteMcpHandler({ blocked }: Option) {
  const blockedRef = useRef(blocked);
  useEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);

  useEffect(() => {
    if (!isRemoteMcpAvailable()) return;

    const getServer = newServerGetter(() => blockedRef.current);
    return remoteMcpClient.setHandler(async (name, args, signal) => (await getServer(signal)).callTool(name, args));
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
