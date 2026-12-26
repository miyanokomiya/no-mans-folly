import { readFileSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { WebSocketServer } from "ws";
import {
  FakeDriveFile,
  FakeDriveOperation,
  FakeRequest,
  FakeResponse,
  FOLDER_MIME_TYPE,
  ROOT_ID,
  toJson,
} from "./drive.ts";
import { newFakeServices } from "./services.ts";

const PREFIX = "/__fake__/";
/** The app regards this as "API_HOST". */
const API_PATH = "api-host/";

interface Failure {
  target: "" | "save" | "load";
  status: number;
}

/**
 * Replaces Google Drive and the API server with fake ones while developing.
 * This is off by default. Run the dev server with "FAKE_SERVICES=on" to turn it on. This never works for builds.
 */
export function fakeServices(): Plugin | undefined {
  if (process.env.FAKE_SERVICES !== "on") return;

  const services = newFakeServices();
  const { drive } = services;
  let failure: Failure = { target: "", status: 500 };
  drive.failure = ({ type }: FakeDriveOperation) => {
    const target = type === "create" || type === "update" ? "save" : "load";
    return failure.target === target ? failure.status : undefined;
  };

  function getState(clientId: string) {
    const toTree = (file: FakeDriveFile): object => ({
      id: file.id,
      name: file.name,
      size: file.content.length,
      modifiedAt: file.modifiedAt,
      children: file.mimeType === FOLDER_MIME_TYPE ? drive.getChildren(file.id).map(toTree) : undefined,
    });
    const { offline, signedIn } = services.getClient(clientId);
    return { offline, signedIn, latency: drive.latency, failure, files: drive.getChildren(ROOT_ID).map(toTree) };
  }

  function control(clientId: string, { action, ...data }: any) {
    switch (action) {
      case "client":
        return services.patchClient(clientId, data);
      case "latency":
        drive.latency = data.latency;
        return;
      case "failure":
        failure = data.failure;
        return;
      case "expire":
        return drive.expireTokens();
      case "copy":
        drive.copyFolder(data.id, data.name);
        return;
      case "delete":
        return drive.deleteFile(data.id);
      case "clear":
        return drive.clear();
      default:
        throw new Error(`Unknown action: ${action}`);
    }
  }

  async function handle(clientId: string, path: string, request: FakeRequest): Promise<FakeResponse | "offline"> {
    if (path === "") return { status: 200, headers: { "content-type": "text/html" }, body: readAsset("control.html") };
    if (path === "state") return toJson(getState(clientId));
    if (path === "control" && request.method === "POST") {
      control(clientId, JSON.parse(request.body!.toString()));
      return toJson(getState(clientId));
    }

    if (services.getClient(clientId).offline) return "offline";
    if (path.startsWith(API_PATH)) {
      return services.handleApi(clientId, { ...request, url: `http://fake/${path.slice(API_PATH.length)}` });
    }

    const [, host, rest] = path.match(/^google\/([^/]+)\/(.*)$/) ?? [];
    if (host === "www.googleapis.com") {
      const response = await drive.handle({ ...request, url: `https://${host}/${rest}` });
      // It can go offline while waiting for the response. The file has changed in that case, as if only the response were lost.
      return services.getClient(clientId).offline ? "offline" : response;
    }
    if (host) return { status: 200, headers: { "content-type": "text/javascript" }, body: readAsset("googleApis.js") };
    return toJson({ error: "Not found" }, 404);
  }

  return {
    name: "fake-services",
    apply: "serve",
    config: () => ({
      // The host isn't known here, because the dev server can be accessed via several ones.
      define: { "process.env.API_HOST": "window.__FAKE_API_HOST__" },
    }),
    transformIndexHtml: () => [
      {
        tag: "script",
        children: readAsset("redirect.js")
          .replaceAll("__FAKE_PREFIX__", PREFIX)
          .replaceAll("__FAKE_API_PATH__", API_PATH),
        injectTo: "head-prepend",
      },
    ],
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith(PREFIX)) return next();

        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const response = await handle(getClientId(req), req.url.slice(PREFIX.length), {
            method: req.method ?? "GET",
            url: req.url,
            headers: req.headers as Record<string, string>,
            body: Buffer.concat(chunks),
          });
          // The browser regards this as a network error.
          if (response === "offline") return req.socket.destroy();
          respond(res, response);
        } catch (e) {
          server.config.logger.error(`Fake services failed: ${req.method} ${req.url}\n${(e as Error).stack}`);
          respond(res, toJson({ error: "Fake services failed" }, 500));
        }
      });

      const roomServer = new WebSocketServer({ noServer: true });
      const roomPath = `${PREFIX}${API_PATH}ws/room?`;
      server.httpServer?.on("upgrade", (req: IncomingMessage, socket, head) => {
        // Others are for Vite.
        if (!req.url?.startsWith(roomPath)) return;

        const clientId = getClientId(req);
        if (services.getClient(clientId).offline) return socket.destroy();
        roomServer.handleUpgrade(req, socket, head, (ws) => {
          const { receive, leave } = services.joinRoom(clientId, `http://fake${req.url}`, {
            send: (message) => ws.send(message),
            close: () => ws.terminate(),
          });
          const logError = (e: unknown) => server.config.logger.error(`Fake room failed: ${(e as Error).message}`);
          ws.on("message", (data) => {
            // An error thrown here would stop the dev server.
            try {
              receive(data.toString());
            } catch (e) {
              logError(e);
            }
          });
          ws.on("close", leave);
          ws.on("error", logError);
        });
      });

      const { printUrls } = server;
      server.printUrls = () => {
        printUrls();
        server.config.logger.info(`  Fake Google Drive and rooms are on. Open ${PREFIX} to control them.`);
      };
    },
  };
}

// Read files every time, so that changes are available without restarting the dev server.
function readAsset(name: string): string {
  return readFileSync(resolve(import.meta.dirname, "browser", name), "utf8");
}

function getClientId(req: IncomingMessage): string {
  return req.headers.cookie?.match(/(?:^|; )fake_client=([^;]+)/)?.[1] ?? "";
}

function respond(res: ServerResponse, { status, headers, body }: FakeResponse) {
  res.writeHead(status, { "cache-control": "no-store", ...headers });
  res.end(body);
}
