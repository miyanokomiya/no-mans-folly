import { newCallback } from "../../utils/stateful/reactives";
import { generateUuid } from "../../utils/random";

/**
 * Connects this tab to the relay of the remote MCP server.
 * Unlike the realtime room and the local MCP server, this sends data only when an AI client asks for it.
 *
 * Messages should be the same as "remote-mcp/src/protocol.ts" of "no-mans-folly-workers".
 */
const REMOTE_MCP_HOST = (process.env.REMOTE_MCP_HOST ?? "").replace(/\/$/, "");
const TAB_PROTOCOL = "no-mans-folly-remote-mcp";
const SECRET_PROTOCOL_PREFIX = "secret.";
const CLOSE_REPLACED = 4001;
const CLOSE_REVOKED = 4003;

const SECRET_KEY = "remote_mcp_secret";
const TAB_KEY = "remote_mcp_tab";
const EDITABLE_KEY = "remote_mcp_editable";
const PING_INTERVAL = 1000 * 50;
const PONG_TIMEOUT = 1000 * 10;
const MAX_RETRY_DELAY = 1000 * 30;
const STABLE_DURATION = 1000 * 10;
// AI clients can't read results as large as this anyway.
const MAX_RESPONSE_LENGTH = 5_000_000;

export type RemoteMcpStatus = "off" | "connecting" | "on" | "replaced";
/**
 * The signal is aborted when the connection that the call came from is lost.
 * AI clients are told that the call failed then, so it shouldn't change anything after that.
 */
export type RemoteMcpHandler = (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
type RemoteMcpRequest = { type: "request"; id: string; method: "call-tool"; name: string; args?: unknown };

export type ApprovalDetails = {
  /** AI clients can use any name. */
  clientName: string;
  /** The domain that the AI client identifies itself with. Local apps can use any domain. */
  clientDomain?: string;
  redirectHost: string;
  /** Set true when the access is given to an app on this device. */
  isLocal?: boolean;
};

export function isRemoteMcpAvailable(): boolean {
  return !!REMOTE_MCP_HOST;
}

export function getRemoteMcpURL(): string {
  return `${REMOTE_MCP_HOST}/mcp`;
}

/**
 * The relay identifies this browser by the secret. Users never have to see it.
 */
export function getRemoteMcpSecret(): string | undefined {
  return localStorage.getItem(SECRET_KEY) ?? undefined;
}

/**
 * AI clients can only read until the user allows editing.
 */
export function isRemoteMcpEditable(): boolean {
  return localStorage.getItem(EDITABLE_KEY) === "1";
}

export function setRemoteMcpEditable(val: boolean) {
  if (val) {
    localStorage.setItem(EDITABLE_KEY, "1");
  } else {
    localStorage.removeItem(EDITABLE_KEY);
  }
}

/**
 * The setting is shared by all tabs. The callback is called when it's changed in another tab.
 */
export function watchRemoteMcpEditable(callback: () => void) {
  const handle = (e: StorageEvent) => {
    // The key is null when everything is cleared.
    if (e.key === EDITABLE_KEY || e.key === null) callback();
  };
  window.addEventListener("storage", handle);
  return () => window.removeEventListener("storage", handle);
}

function getOrCreateRemoteMcpSecret(): string {
  const current = getRemoteMcpSecret();
  if (current) return current;

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
  localStorage.setItem(SECRET_KEY, secret);
  return secret;
}

export function newRemoteMcpClient(getSocket: (url: string, protocols: string[]) => WebSocket) {
  const callback = newCallback<RemoteMcpStatus>();
  let status: RemoteMcpStatus = "off";
  let handler: RemoteMcpHandler | undefined;
  let socket: WebSocket | undefined;
  let abort: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  let retryCount = 0;
  let retry: (() => void) | undefined;
  let checkAlive: (() => void) | undefined;

  function setStatus(val: RemoteMcpStatus) {
    status = val;
    callback.dispatch(val);
  }

  function connect(tabId: string, claim: boolean) {
    dispose();
    setStatus("connecting");

    const url = `${REMOTE_MCP_HOST.replace(/^http/, "ws")}/tab?tab=${tabId}&claim=${claim ? 1 : 0}`;
    const ws = getSocket(url, [TAB_PROTOCOL, `${SECRET_PROTOCOL_PREFIX}${getOrCreateRemoteMcpSecret()}`]);
    socket = ws;
    const { signal } = (abort = new AbortController());

    let openedAt: number | undefined;
    ws.addEventListener("open", () => {
      if (socket !== ws) return;
      openedAt = Date.now();
      setStatus("on");
      pingTimer = setInterval(ping, PING_INTERVAL);
    });
    ws.addEventListener("message", (e) => {
      if (socket !== ws) return;
      // Any message proves that the connection is alive.
      clearPongTimer();
      if (e.data === "pong") return;
      respond(ws, e.data, signal);
    });
    ws.addEventListener("close", (e) => {
      if (socket !== ws) return;
      dispose();
      if (e.code === CLOSE_REPLACED) {
        sessionStorage.removeItem(TAB_KEY);
        setStatus("replaced");
        return;
      }
      if (e.code === CLOSE_REVOKED) {
        // AI clients were disconnected in another tab.
        sessionStorage.removeItem(TAB_KEY);
        setStatus("off");
        return;
      }

      // The claim isn't necessary once the relay has accepted it.
      reconnect(tabId, claim && openedAt === undefined, openedAt);
    });

    function ping() {
      if (pongTimer) return;
      // Browsers can take minutes to notice that the connection is lost. e.g. after the device sleeps
      pongTimer = setTimeout(() => {
        dispose();
        reconnect(tabId, false, openedAt);
      }, PONG_TIMEOUT);
      ws.send("ping");
    }
    checkAlive = () => {
      if (openedAt !== undefined) ping();
    };
  }

  function reconnect(tabId: string, claim: boolean, openedAt?: number) {
    setStatus("connecting");
    // Wait longer only when connections fail in a row.
    if (openedAt !== undefined && Date.now() - openedAt >= STABLE_DURATION) retryCount = 0;
    const delay = Math.min(1000 * 2 ** retryCount++, MAX_RETRY_DELAY);
    retry = () => connect(tabId, claim);
    retryTimer = setTimeout(retry, delay);
  }

  function clearPongTimer() {
    clearTimeout(pongTimer);
    pongTimer = undefined;
  }

  async function respond(ws: WebSocket, message: string, signal: AbortSignal) {
    const req = JSON.parse(message) as RemoteMcpRequest;
    const { id } = req;
    // Some tools take time. This tells the relay that this tab is alive.
    ws.send(JSON.stringify({ type: "accepted", id }));
    const res = await getResponse(req, signal);
    if (socket === ws) ws.send(res);
  }

  async function getResponse({ id, method, name, args }: RemoteMcpRequest, signal: AbortSignal): Promise<string> {
    try {
      if (method !== "call-tool") throw new Error("This request isn't supported. Reload the app to update it.");
      if (!handler) throw new Error("The app isn't ready.");
      const res = JSON.stringify({ type: "response", id, result: await handler(name, args, signal) });
      if (res.length > MAX_RESPONSE_LENGTH) throw new Error("The result is too large. Request a smaller part of it.");
      return res;
    } catch (e: any) {
      return JSON.stringify({ type: "response", id, error: e?.message || "Failed to handle the request." });
    }
  }

  function dispose() {
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    clearPongTimer();
    retry = undefined;
    checkAlive = undefined;
    abort?.abort();
    const old = socket;
    socket = undefined;
    old?.close();
  }

  return {
    getStatus: () => status,
    watch: callback.bind,

    setHandler(val: RemoteMcpHandler): () => void {
      handler = val;
      return () => {
        if (handler === val) handler = undefined;
      };
    },

    /**
     * Checks the connection, or connects without waiting for the next retry.
     * This should be called when the network or the tab comes back.
     */
    wakeUp() {
      if (retry) {
        retry();
      } else {
        checkAlive?.();
      }
    },

    /**
     * Moves the access to this tab.
     */
    turnOn() {
      const tabId = generateUuid();
      sessionStorage.setItem(TAB_KEY, tabId);
      retryCount = 0;
      connect(tabId, true);
    },

    turnOff() {
      sessionStorage.removeItem(TAB_KEY);
      dispose();
      setStatus("off");
    },

    /**
     * Restores the access after reloading.
     * Duplicated tabs inherit "sessionStorage", but they shouldn't take the access from the original.
     */
    resume() {
      const tabId = sessionStorage.getItem(TAB_KEY);
      if (!tabId || status !== "off") return;
      if (!isReloaded()) {
        sessionStorage.removeItem(TAB_KEY);
        return;
      }
      connect(tabId, false);
    },
  };
}

export const remoteMcpClient = newRemoteMcpClient((url, protocols) => new WebSocket(url, protocols));

function isReloaded(): boolean {
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return entry?.type === "reload";
}

async function postToRelay<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${REMOTE_MCP_HOST}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Failed to connect to the server.");
  return data;
}

export function fetchApprovalDetails(request: string): Promise<ApprovalDetails> {
  return postToRelay("/api/describe", { request });
}

/**
 * Returns the URL to go back to the AI client.
 */
export async function answerApproval(request: string, allowed: boolean): Promise<string> {
  const body = allowed ? { request, secret: getRemoteMcpSecret() } : { request };
  const { redirectTo } = await postToRelay<{ redirectTo: string }>(allowed ? "/api/approve" : "/api/deny", body);
  return redirectTo;
}

/**
 * Every AI client approved in this browser loses the access immediately.
 */
export async function disconnectAiClients(): Promise<void> {
  const secret = getRemoteMcpSecret();
  if (!secret) return;
  await postToRelay("/api/disconnect", { secret });
}
