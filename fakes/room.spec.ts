import { expect, test } from "vitest";
import { newFakeRoom } from "./room";

function join(room: ReturnType<typeof newFakeRoom>, canHost: boolean) {
  const received: any[] = [];
  const connection = room.join({ send: (message) => received.push(JSON.parse(message)) }, canHost);
  const id = received[0].id as string;
  const send = (data: object) => connection.receive(JSON.stringify(data));
  /** Returns messages received since the last call. */
  const take = () => received.splice(0);
  return { id, send, take, leave: connection.leave };
}

test("newFakeRoom: should deliver messages in the same way as the actual server", () => {
  const room = newFakeRoom();
  const a = join(room, false);
  const b = join(room, true);
  const c = join(room, false);
  expect(c.take()).toEqual([
    { type: "initial", id: c.id },
    { type: "room", count: 3 },
  ]);
  a.take();
  b.take();

  // Only the host gets it.
  c.send({ type: "diagram-sync-req", id: "d" });
  expect([a, b, c].map((v) => v.take())).toEqual([[], [{ type: "diagram-sync-req", id: "d", sender: c.id }], []]);

  // The older one is the host when nobody else can be.
  b.send({ type: "asset-req", id: "d" });
  expect([a, b, c].map((v) => v.take())).toEqual([[{ type: "asset-req", id: "d", sender: b.id }], [], []]);

  // This has no effect until the server wakes up from hibernation.
  a.send({ type: "connection", canHost: true });
  b.send({ type: "connection", canHost: false });
  c.send({ type: "asset-req", id: "d" });
  expect([a, b, c].map((v) => v.take())).toEqual([[], [{ type: "asset-req", id: "d", sender: c.id }], []]);

  // Only the author gets it.
  b.send({ type: "diagram-sync-res", id: "d", author: c.id });
  expect([a, b, c].map((v) => v.take())).toEqual([[], [], [{ type: "diagram-sync-res", id: "d", author: c.id }]]);

  for (const type of ["sheet-sync-req", "sheet-update"]) {
    c.send({ type, id: "s" });
    const message = { type, id: "s", sender: c.id };
    expect([a, b, c].map((v) => v.take())).toEqual([[message], [message], []]);
  }

  c.send({ type: "ping" });
  expect([a, b, c].map((v) => v.take())).toEqual([[], [], [{ type: "ping" }]]);

  a.leave();
  const messages = [
    { type: "awareness", closed: true, sender: a.id },
    { type: "room", count: 3 },
  ];
  expect([a, b, c].map((v) => v.take())).toEqual([[], messages, messages]);
});
