import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  getRemoteMcpSecret,
  newRemoteMcpClient,
  isRemoteMcpEditable,
  setRemoteMcpEditable,
  watchRemoteMcpEditable,
} from "./remoteMcp";

class SocketMock extends EventTarget {
  sent: string[] = [];
  closed = false;
  constructor(
    public url: string,
    public protocols: string[],
  ) {
    super();
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }
  drop(code: number) {
    this.dispatchEvent(Object.assign(new Event("close"), { code }));
  }
}

function setup() {
  const sockets: SocketMock[] = [];
  const client = newRemoteMcpClient((url, protocols) => {
    const socket = new SocketMock(url, protocols);
    sockets.push(socket);
    return socket as any;
  });
  return { client, sockets };
}

function mockNavigation(type: string) {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type } as any]);
}

describe("newRemoteMcpClient", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("should send nothing until it receives a request", async () => {
    const { client, sockets } = setup();
    const handler = vi.fn(async () => ({ name: "a" }));
    client.setHandler(handler);
    client.turnOn();
    expect(client.getStatus()).toBe("connecting");
    expect(sockets[0].url).toContain("claim=1");
    expect(sockets[0].protocols[1]).toBe(`secret.${getRemoteMcpSecret()}`);
    expect(getRemoteMcpSecret()).toMatch(/^[\w-]{43}$/);

    sockets[0].open();
    expect(client.getStatus()).toBe("on");
    expect(sockets[0].sent).toEqual([]);
    expect(handler).not.toHaveBeenCalled();

    sockets[0].receive({ type: "request", id: "1", method: "call-tool", name: "read", args: { a: 1 } });
    expect(handler).toHaveBeenCalledWith("read", { a: 1 }, expect.any(AbortSignal));
    expect(JSON.parse(sockets[0].sent[0])).toEqual({ type: "accepted", id: "1" });
    await vi.waitFor(() => expect(sockets[0].sent).toHaveLength(2));
    expect(JSON.parse(sockets[0].sent[1])).toEqual({ type: "response", id: "1", result: { name: "a" } });
  });

  test("should respond with the error when the request can't be handled", async () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    const request = async (method = "call-tool") => {
      sockets[0].sent = [];
      sockets[0].receive({ type: "request", id: "1", method, name: "read" });
      await vi.waitFor(() => expect(sockets[0].sent).toHaveLength(2));
      return JSON.parse(sockets[0].sent[1]).error;
    };
    expect(await request()).toBe("The app isn't ready.");
    expect(await request("unknown")).toContain("Reload the app");
    client.setHandler(async () => "a".repeat(5_000_000));
    expect(await request()).toContain("too large");
  });

  test("should not send the result via another connection", async () => {
    const { client, sockets } = setup();
    let resolve: (val: string) => void = () => {};
    const handler = vi.fn((..._: unknown[]) => new Promise((r) => (resolve = r)));
    client.setHandler(handler);
    client.turnOn();
    sockets[0].open();
    sockets[0].receive({ type: "request", id: "1", method: "call-tool", name: "read" });
    const signal = handler.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    sockets[0].drop(1006);
    expect(signal.aborted).toBe(true);
    vi.advanceTimersByTime(1000);
    sockets[1].open();
    resolve("a");
    await vi.advanceTimersByTimeAsync(10);
    expect(sockets[0].sent).toHaveLength(1);
    expect(sockets[1].sent).toEqual([]);
  });

  test("should reconnect without claiming when the connection is lost", () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    sockets[0].drop(1006);
    expect(client.getStatus()).toBe("connecting");
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toContain("claim=0");
  });

  test("should reconnect when the relay doesn't reply to a ping", () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    vi.advanceTimersByTime(1000 * 50);
    expect(sockets[0].sent).toEqual(["ping"]);
    sockets[0].dispatchEvent(new MessageEvent("message", { data: "pong" }));
    vi.advanceTimersByTime(1000 * 49);
    expect(client.getStatus()).toBe("on");

    vi.advanceTimersByTime(1000);
    expect(sockets[0].sent).toEqual(["ping", "ping"]);
    vi.advanceTimersByTime(1000 * 10);
    expect(client.getStatus()).toBe("connecting");
    expect(sockets[0].closed).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toContain("claim=0");
  });

  test("should wait longer only when connections fail in a row", () => {
    const { client, sockets } = setup();
    client.turnOn();
    for (let i = 0; i < 5; i++) {
      sockets[i].open();
      vi.advanceTimersByTime(1000 * 10);
      sockets[i].drop(1006);
      vi.advanceTimersByTime(1000);
      expect(sockets).toHaveLength(i + 2);
    }

    sockets[5].drop(1006);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(6);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(7);
  });

  test("wakeUp: should check the connection, or connect immediately while waiting", () => {
    const { client, sockets } = setup();
    client.wakeUp();
    expect(sockets).toHaveLength(0);

    client.turnOn();
    client.wakeUp();
    expect(sockets[0].sent).toEqual([]);
    sockets[0].open();
    client.wakeUp();
    client.wakeUp();
    expect(sockets[0].sent).toEqual(["ping"]);

    sockets[0].drop(1006);
    client.wakeUp();
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1000 * 5);
    expect(sockets).toHaveLength(2);

    client.turnOff();
    client.wakeUp();
    expect(sockets).toHaveLength(2);
  });

  test("should not reconnect when another tab gets the access", () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    sockets[0].drop(4001);
    expect(client.getStatus()).toBe("replaced");
    vi.advanceTimersByTime(1000 * 60 * 10);
    expect(sockets).toHaveLength(1);
  });

  test("should turn off when AI clients are disconnected in another tab", () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    sockets[0].drop(4003);
    expect(client.getStatus()).toBe("off");
    vi.advanceTimersByTime(1000 * 60 * 10);
    expect(sockets).toHaveLength(1);
  });

  test("turnOff: should close the connection and not reconnect", () => {
    const { client, sockets } = setup();
    client.turnOn();
    sockets[0].open();
    client.turnOff();
    expect(sockets[0].closed).toBe(true);
    sockets[0].drop(1000);
    vi.advanceTimersByTime(1000 * 60 * 10);
    expect(client.getStatus()).toBe("off");
    expect(sockets).toHaveLength(1);
  });

  test("resume: should restore the access only when the tab is reloaded", () => {
    mockNavigation("reload");
    setup().client.turnOn();

    const reloaded = setup();
    reloaded.client.resume();
    expect(reloaded.sockets[0].url).toContain("claim=0");

    mockNavigation("navigate");
    const duplicated = setup();
    duplicated.client.resume();
    expect(duplicated.sockets).toHaveLength(0);
    expect(duplicated.client.getStatus()).toBe("off");
  });

  test("isRemoteMcpEditable: should be off until the user turns it on, and tell changes in other tabs", () => {
    expect(isRemoteMcpEditable()).toBe(false);
    setRemoteMcpEditable(true);
    expect(isRemoteMcpEditable()).toBe(true);
    setRemoteMcpEditable(false);
    expect(isRemoteMcpEditable()).toBe(false);

    const callback = vi.fn();
    const unwatch = watchRemoteMcpEditable(callback);
    window.dispatchEvent(new StorageEvent("storage", { key: "other" }));
    expect(callback).toHaveBeenCalledTimes(0);
    window.dispatchEvent(new StorageEvent("storage", { key: "remote_mcp_editable" }));
    expect(callback).toHaveBeenCalledTimes(1);
    unwatch();
    window.dispatchEvent(new StorageEvent("storage", { key: "remote_mcp_editable" }));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  test("resume: should do nothing when the access hasn't been turned on", () => {
    mockNavigation("reload");
    const { client, sockets } = setup();
    client.resume();
    expect(sockets).toHaveLength(0);
    expect(getRemoteMcpSecret()).toBe(undefined);
  });
});
