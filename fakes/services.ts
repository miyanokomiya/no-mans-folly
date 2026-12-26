import { FakeRequest, FakeResponse, newFakeDrive, toJson } from "./drive.ts";
import { FakeRoom, FakeRoomSocket, newFakeRoom } from "./room.ts";

type ClosableSocket = FakeRoomSocket & { close: () => void };

/** State of each browser. */
export interface FakeClient {
  offline: boolean;
  signedIn: boolean;
}

/**
 * Google Drive and the API server that several browsers can share.
 * This doesn't depend on how requests arrive. See "vitePlugin.ts" and "e2e/support/fakeServices.ts" for that.
 */
export function newFakeServices() {
  const drive = newFakeDrive();
  const clients = new Map<string, FakeClient & { sockets: Set<ClosableSocket>; tokens: string[] }>();
  const rooms = new Map<string, FakeRoom>();

  function getOrCreateClient(id: string) {
    const client = clients.get(id) ?? { offline: false, signedIn: true, sockets: new Set(), tokens: [] };
    clients.set(id, client);
    return client;
  }

  return {
    drive,

    getClient(id: string): Readonly<FakeClient> {
      return getOrCreateClient(id);
    },

    patchClient(id: string, patch: Partial<FakeClient>) {
      const client = getOrCreateClient(id);
      Object.assign(client, patch);
      if (client.offline) client.sockets.forEach((s) => s.close());
    },

    /**
     * Handles requests to "API_HOST". The path of the URL has to start with "/api/".
     * "appOrigin" is where the user comes back after signing in.
     */
    handleApi(clientId: string, { url }: FakeRequest, appOrigin = ""): FakeResponse {
      const client = getOrCreateClient(clientId);
      const { pathname, searchParams } = new URL(url);
      switch (pathname.replace(/\/$/, "")) {
        case "/api/google/token": {
          if (!client.signedIn) return toJson("Unauthorized", 401);
          const token = drive.issueToken();
          client.tokens.push(token);
          return toJson({ token });
        }
        case "/api/google/auth": {
          // Nothing asks the user to sign in.
          client.signedIn = true;
          const action = searchParams.get("callback_action");
          const path = action ? `/auth-result/?action=${encodeURIComponent(action)}` : "/";
          return { status: 302, headers: { location: appOrigin + path }, body: "" };
        }
        case "/api/auth/revoke":
          client.signedIn = false;
          drive.expireTokens(client.tokens);
          client.tokens = [];
          return toJson({});
        default:
          return toJson({ success: false, error: "Route not found" }, 404);
      }
    },

    /** Handles WebSocket connections to "/ws/room" of "API_HOST". The client has to be online. */
    joinRoom(clientId: string, url: string, socket: ClosableSocket) {
      const { searchParams } = new URL(url);
      const roomId = searchParams.get("id") ?? "";
      const room = rooms.get(roomId) ?? newFakeRoom();
      rooms.set(roomId, room);

      const { sockets } = getOrCreateClient(clientId);
      sockets.add(socket);
      const { receive, leave } = room.join(socket, searchParams.get("canHost") === "1");
      return {
        receive,
        leave() {
          sockets.delete(socket);
          leave();
        },
      };
    },
  };
}
export type FakeServices = ReturnType<typeof newFakeServices>;
