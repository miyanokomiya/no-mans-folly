import { expect, test } from "vitest";
import { ROOT_ID } from "./drive";
import { newFakeServices } from "./services";

test("newFakeServices: should sign out only the browser that revokes the connection", async () => {
  const services = newFakeServices();
  const request = (clientId: string, path: string) =>
    services.handleApi(clientId, { method: "GET", url: `http://fake/api/${path}`, headers: {} });
  const getToken = (clientId: string) => JSON.parse(request(clientId, "google/token/").body.toString()).token;
  const list = async (token: string) => {
    const url = `https://www.googleapis.com/drive/v3/files?q='${ROOT_ID}' in parents`;
    const res = await services.drive.handle({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
    return res.status;
  };

  const [a, b] = [getToken("a"), getToken("b")];
  expect(await Promise.all([list(a), list(b)])).toEqual([200, 200]);
  expect(request("a", "auth/revoke/").status).toBe(200);
  expect(await Promise.all([list(a), list(b)])).toEqual([401, 200]);
  expect(request("a", "google/token/").status).toBe(401);
  expect(request("b", "google/token/").status).toBe(200);

  expect(request("a", "google/auth/?callback_action=retrieval").headers.location).toBe(
    "/auth-result/?action=retrieval",
  );
  expect(request("a", "google/token/").status).toBe(200);
});
