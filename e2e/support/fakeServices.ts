import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Browser, Page, Route } from "@playwright/test";
import { FakeResponse } from "../../fakes/drive.ts";
import { FakeServices } from "../../fakes/services.ts";

const googleApis = readFileSync(resolve(import.meta.dirname, "../../fakes/browser/googleApis.js"), "utf8");
// "API_HOST" isn't set in the build for these tests.
const API_ORIGIN = "https://example.invalid";

/**
 * Connects the page to fake services. Pass the same services to several pages to let them share files and rooms.
 * "clientId" is what "services.patchClient" refers to. Pages that this page opens aren't connected.
 */
export async function connectFakeServices(page: Page, services: FakeServices, clientId: string) {
  const isOffline = () => services.getClient(clientId).offline;

  async function respond(route: Route, getResponse: () => FakeResponse | Promise<FakeResponse>) {
    if (isOffline()) return route.abort("internetdisconnected");
    const response = await getResponse();
    if (isOffline()) return route.abort("internetdisconnected");

    await route.fulfill({
      ...response,
      headers: {
        ...response.headers,
        "access-control-allow-origin": (await route.request().headerValue("origin")) ?? "*",
        "access-control-allow-credentials": "true",
      },
    });
  }

  function toFakeRequest(route: Route) {
    const request = route.request();
    return { method: request.method(), url: request.url(), headers: request.headers(), body: request.postDataBuffer() };
  }

  // Avoid depending on external services. Routes added later take precedence.
  await page.route(
    (url) => url.hostname !== "localhost",
    (route) => route.abort(),
  );
  for (const url of ["https://apis.google.com/js/api.js", "https://accounts.google.com/gsi/client"]) {
    await page.route(url, (route) =>
      respond(route, () => ({ status: 200, headers: { "content-type": "text/javascript" }, body: googleApis })),
    );
  }
  await page.route("https://www.googleapis.com/**", (route) =>
    respond(route, () => services.drive.handle(toFakeRequest(route))),
  );
  await page.route(`${API_ORIGIN}/api/**`, (route) =>
    respond(route, () => services.handleApi(clientId, toFakeRequest(route), new URL(page.url()).origin)),
  );

  const leaves = new Set<() => void>();
  // Sockets aren't always closed when the page goes away.
  const leaveAll = () => leaves.forEach((leave) => leave());
  page.on("domcontentloaded", leaveAll);
  page.on("close", leaveAll);
  await page.routeWebSocket(`${API_ORIGIN.replace("https:", "wss:")}/ws/room?*`, (ws) => {
    if (isOffline()) return void ws.close();

    const { receive, leave } = services.joinRoom(clientId, ws.url(), {
      send: (message) => ws.send(message),
      close: () => {
        finish();
        void ws.close();
      },
    });
    const finish = () => {
      leaves.delete(finish);
      leave();
    };
    leaves.add(finish);
    ws.onMessage((message) => receive(message.toString()));
    ws.onClose(finish);
  });
}

/** Opens the page that shares nothing but the services with others. */
export async function openAnotherBrowser(browser: Browser, services: FakeServices, clientId: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, locale: "en-US" });
  await connectFakeServices(page, services, clientId);
  return page;
}
