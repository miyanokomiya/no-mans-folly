import { describe, expect, test } from "vitest";
import { FakeDrive, FakeRequest, newFakeDrive, ROOT_ID } from "./drive";

const HOST = "https://www.googleapis.com";

function getClient(drive: FakeDrive) {
  const authorization = `Bearer ${drive.issueToken()}`;
  return async ({ path, headers, ...others }: Partial<FakeRequest> & { path: string }) => {
    const res = await drive.handle({
      method: "GET",
      url: HOST + path,
      headers: { authorization, ...headers },
      ...others,
    });
    return { ...res, json: () => JSON.parse(res.body.toString()) };
  };
}

function toMultipart(metadata: object, content?: string) {
  const parts = [`Content-Type: application/json\r\n\r\n${JSON.stringify(metadata)}`];
  if (content !== undefined) {
    const base64 = Buffer.from(content).toString("base64");
    parts.push(`Content-Type: text/plain\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64}`);
  }
  return {
    headers: { "content-type": 'multipart/related; boundary="-----abc"' },
    body: Buffer.from(`${parts.map((p) => `\r\n-------abc\r\n${p}`).join("")}\r\n-------abc--`),
  };
}

function getListPath(parentId: string, params = "") {
  return `/drive/v3/files?q='${parentId}' in parents and trashed=false${params}`;
}

describe("newFakeDrive", () => {
  test("should create, update, list and read files", async () => {
    const drive = newFakeDrive();
    const request = getClient(drive);
    const folder = drive.addFolder("folder");
    const upload = "/upload/drive/v3/files";
    const name = "あ.txt";

    const created = await request({
      method: "POST",
      path: `${upload}?uploadType=multipart`,
      ...toMultipart({ name, mimeType: "text/html", parents: [folder.id] }, "abc"),
    });
    expect(created.status).toBe(200);
    const { id } = created.json();
    const list = await request({ path: getListPath(folder.id) });
    expect(list.json().files).toEqual([{ kind: "drive#file", id, name, mimeType: "text/html" }]);

    await request({ method: "PATCH", path: `${upload}/${id}?uploadType=multipart`, ...toMultipart({ name }, "いう") });
    const read = await request({ path: `/drive/v3/files/${id}?alt=media&key=a` });
    expect(read.headers["content-type"]).toBe("text/plain");
    expect(read.body.toString()).toBe("いう");
  });

  test("should allow files to have the same name", async () => {
    const drive = newFakeDrive();
    const request = getClient(drive);
    const item = { method: "POST", path: "/upload/drive/v3/files?uploadType=multipart", ...toMultipart({ name: "a" }) };
    await request(item);
    await request(item);
    expect(drive.getChildren(ROOT_ID)).toHaveLength(2);
  });

  test("should split the list into pages", async () => {
    const drive = newFakeDrive();
    const request = getClient(drive);
    ["a", "b", "c"].forEach((name) => drive.addFolder(name));
    const first = (await request({ path: getListPath(ROOT_ID, "&pageSize=2") })).json();
    expect(first.files.map((f: any) => f.name)).toEqual(["c", "b"]);
    const path = getListPath(ROOT_ID, `&pageSize=2&pageToken=${first.nextPageToken}`);
    const second = (await request({ path })).json();
    expect(second.files.map((f: any) => f.name)).toEqual(["a"]);
    expect(second.nextPageToken).toBe(undefined);
  });

  test("should respond errors in the format of Google", async () => {
    const drive = newFakeDrive();
    const request = getClient(drive);
    expect((await request({ path: "/drive/v3/files/unknown?alt=media" })).status).toBe(404);
    expect((await request({ path: getListPath("unknown") })).status).toBe(404);
    expect((await request({ path: getListPath(ROOT_ID, "&corpora=user") })).status, "unsupported").toBe(400);
    expect((await request({ path: "/drive/v3/files?q=name='a'" })).status, "unsupported").toBe(400);

    drive.failure = ({ type }) => (type === "list" ? 500 : undefined);
    expect((await request({ path: getListPath(ROOT_ID) })).json().error.code).toBe(500);
    drive.failure = undefined;

    drive.expireTokens();
    expect((await request({ path: getListPath(ROOT_ID) })).json().error.code).toBe(401);
  });

  test("copyFolder: should copy everything in the folder", () => {
    const drive = newFakeDrive();
    const folder = drive.addFolder("folder");
    const child = drive.addFolder("child", folder.id);
    drive.addFile({ name: "a", mimeType: "text/plain", parentId: child.id, content: Buffer.from("a") });
    const copied = drive.copyFolder(folder.id, "copied");
    drive.deleteFile(folder.id);
    expect(drive.getChildren(ROOT_ID)).toEqual([copied]);
    const [copiedChild] = drive.getChildren(copied.id);
    expect(copiedChild.name).toBe("child");
    expect(drive.getChildren(copiedChild.id)[0].content.toString()).toBe("a");
  });
});
