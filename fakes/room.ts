import { randomUUID } from "node:crypto";

/** What the room needs to talk to a browser. */
export interface FakeRoomSocket {
  send: (message: string) => void;
}

type Connection = { socket: FakeRoomSocket; id: string; canHost: boolean };

/**
 * Behaves in the same way as "WebsocketDurableObject" of https://github.com/miyanokomiya/no-mans-folly-workers.
 */
export function newFakeRoom() {
  // Older ones come first.
  let connections: Connection[] = [];

  function broadcast(data: unknown, except?: (c: Connection) => boolean) {
    const message = JSON.stringify(data);
    connections.filter((c) => !except?.(c)).forEach((c) => c.socket.send(message));
  }

  function join(socket: FakeRoomSocket, canHost: boolean) {
    const me: Connection = { socket, id: randomUUID().slice(0, 10), canHost };
    connections.push(me);
    socket.send(JSON.stringify({ type: "initial", id: me.id }));
    broadcast({ type: "room", count: connections.length });

    function findHost(): Connection | undefined {
      const others = connections.filter((c) => c !== me);
      return others.find((c) => c.canHost) ?? others[0];
    }

    return {
      receive(message: string) {
        const data = JSON.parse(message);
        const withSender = { ...data, sender: me.id };
        switch (data.type) {
          case "ping":
            socket.send(message);
            return;
          case "diagram-sync-req":
          case "asset-req":
            findHost()?.socket.send(JSON.stringify(withSender));
            return;
          case "sheet-sync-req": {
            const host = findHost();
            if (!host) return;
            broadcast(withSender, (c) => c === me || c === host);
            host.socket.send(JSON.stringify(withSender));
            return;
          }
          case "diagram-open":
          case "diagram-sync-res":
          case "sheet-sync-res":
          case "asset-res":
            connections.find((c) => c.id === data.author)?.socket.send(message);
            return;
          case "connection":
            // The actual server saves this as well, but doesn't refer to it until it wakes up from hibernation.
            return;
          default:
            broadcast(withSender, (c) => c === me);
        }
      },
      leave() {
        if (!connections.includes(me)) return;
        connections = connections.filter((c) => c !== me);
        broadcast({ type: "awareness", closed: true, sender: me.id });
        // The actual server counts the one that is leaving.
        broadcast({ type: "room", count: connections.length + 1 });
      },
    };
  }

  return { join };
}
export type FakeRoom = ReturnType<typeof newFakeRoom>;
