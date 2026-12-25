import { describe, expect, test, vi } from "vitest";
import { newIconLibrary, parseIconIndex, searchIcons } from "./iconLibrary";

const index = {
  "Category-Icons": { "Arch-Category_Database_64.svg": "sdatabase-cat.svg" },
  "Architecture-Service-Icons": {
    Arch_Analytics: { "Arch_Amazon-Kinesis-Video-Streams_64.svg": "skinesis----1.svg" },
    "Arch_App-Integration": { "Arch_Amazon-Simple-Queue-Service_64.svg": "ssqs--------1.svg" },
    Arch_Compute: { "Arch_AWS-Lambda_64.svg": "slambda-----1.svg" },
    "Arch_Media-Services": { "Arch_Amazon-Kinesis-Video-Streams_64.svg": "skinesis----2.svg" },
    Arch_Storage: {
      "Arch_Amazon-S3-on-Outposts_64.svg": "soutposts---1.svg",
      "Arch_Amazon-Simple-Storage-Service_64.svg": "ss3---------1.svg",
    },
    "Arch_Management-Governance": { "Arch_AWS-Management-Console_64.svg": "sconsole----1.svg" },
  },
  "Resource-Icons": {
    Res_Compute: { "Res_AWS-Lambda_Lambda-Function_48.svg": "slambda-----2.svg" },
    "Res_General-Icons": {
      "Res_User_48_Dark.svg": "suser-dark--1.svg",
      "Res_User_48_Light.svg": "suser-light-1.svg",
      "Res_AWS-Management-Console_48_Light.svg": "sconsole----2.svg",
      "Res_Database_48_Light.svg": "sdatabase---1.svg",
    },
  },
};
const searchIndex = {
  "Arch_Amazon-Simple-Queue-Service_64.svg": { aka: ["sqs"], tags: ["queue"] },
  "Arch_Amazon-Simple-Storage-Service_64.svg": { tags: ["object bucket"], aka: ["simple storage", "s3"] },
};
const gcpIndex = { bigquery: { "bigquery.svg": "sbigquery---1.svg" }, "a b": { "a b.svg": "sspace------1.svg" } };

describe("parseIconIndex", () => {
  test("should make unique names, and keep all assets", () => {
    const icons = parseIconIndex("aws", index);
    expect(icons.filter((i) => !i.duplicated).map((i) => i.name)).toEqual([
      "aws/Database_Category",
      "aws/Amazon-Kinesis-Video-Streams",
      "aws/Amazon-Simple-Queue-Service",
      "aws/AWS-Lambda",
      "aws/Amazon-S3-on-Outposts",
      "aws/Amazon-Simple-Storage-Service",
      "aws/AWS-Management-Console",
      "aws/AWS-Lambda_Lambda-Function",
      "aws/User_Dark",
      "aws/User",
      "aws/AWS-Management-Console_Resource",
      "aws/Database",
    ]);
    expect(icons.find((i) => i.duplicated)).toMatchObject({
      name: "aws/Amazon-Kinesis-Video-Streams",
      assetId: "skinesis----2.svg",
    });
  });
});

describe("searchIcons", () => {
  const icons = [...parseIconIndex("aws", index, searchIndex), ...parseIconIndex("gcp", gcpIndex)];
  const search = (query: string) => searchIcons(icons, query, 3).icons.map((i) => i.name);

  test("should prioritize services, exact names and other names", () => {
    expect(search("lambda")).toEqual(["aws/AWS-Lambda", "aws/AWS-Lambda_Lambda-Function"]);
    expect(search("S3")).toEqual(["aws/Amazon-Simple-Storage-Service", "aws/Amazon-S3-on-Outposts"]);
    expect(search("amazon sqs")).toEqual(["aws/Amazon-Simple-Queue-Service"]);
    expect(search("users")).toEqual(["aws/User", "aws/User_Dark"]);
    expect(search("database")[0]).toBe("aws/Database");
    expect(search("google big query")).toEqual(["gcp/bigquery"]);
    expect(search("gcp lambda")).toEqual([]);
    expect(search("queue")).toEqual(["aws/Amazon-Simple-Queue-Service"]);
    expect(search("simple storage")[0]).toBe("aws/Amazon-Simple-Storage-Service");
    expect(search("object bucket")).toEqual(["aws/Amazon-Simple-Storage-Service"]);
  });

  test("should fall back to icons matching some words", () => {
    expect(search("sqs mystery")).toEqual(["aws/Amazon-Simple-Queue-Service"]);
    expect(searchIcons(icons, "sqs mystery", 3).partial).toBe(true);
    expect(searchIcons(icons, "sqs", 3).partial).toBe(undefined);
    expect(search("mystery")).toEqual([]);
    expect(search("!?")).toEqual([]);
  });
});

describe("newIconLibrary", () => {
  function setup() {
    let time = 0;
    let offline = false;
    const fetchFn = vi.fn(async (url: any) => {
      if (offline) throw new TypeError("fetch failed");
      if (url.endsWith("aws/index.json")) return new Response(JSON.stringify(index));
      if (url.endsWith("gcp/index.json")) return new Response(JSON.stringify(gcpIndex));
      if (url.endsWith("Lambda_64.svg") || url.endsWith("/a%20b/a%20b.svg")) return new Response("<svg>é</svg>");
      if (url.endsWith("Kinesis-Video-Streams_64.svg")) return new Response("<html></html>");
      return new Response("", { status: 404 });
    });
    const library = newIconLibrary({ baseUrl: "https://example.com/a", fetch: fetchFn as any, now: () => time });
    return {
      library,
      fetchFn,
      pass: (ms: number) => (time += ms),
      disconnect: () => (offline = true),
    };
  }

  test("should find icons without search.json, and keep the list for a while", async () => {
    const { library, fetchFn, pass, disconnect } = setup();
    await Promise.all([library.search("lambda"), library.search("lambda", "aws")]);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(fetchFn.mock.calls[0][0]).toBe("https://example.com/a/shapes/aws/index.json");
    pass(1000);
    await library.search("lambda");
    expect(fetchFn).toHaveBeenCalledTimes(4);
    pass(60 * 60 * 1000);
    await library.search("lambda");
    expect(fetchFn).toHaveBeenCalledTimes(8);

    // The old list is still available
    pass(60 * 60 * 1000);
    disconnect();
    expect((await library.search("lambda")).icons).toHaveLength(2);
  });

  test("should return icons only when their files are available", async () => {
    const { library } = setup();
    expect(await library.getIcon("AWS/aws-lambda")).toMatchObject({ assetId: "slambda-----1.svg" });
    expect(await library.getIcon("gcp/a b")).toMatchObject({ assetId: "sspace------1.svg" });
    await expect(library.getIcon("aws/lambda")).rejects.toThrow("Similar ones: aws/AWS-Lambda,");
    await expect(library.getIcon("zzz")).rejects.toThrow("find_icons");
    await expect(library.getIcon("aws/Amazon-Kinesis-Video-Streams")).rejects.toThrow("Couldn't get the file");
  });

  test("should provide files and names only for assets of icons", async () => {
    const { library, fetchFn, disconnect } = setup();
    expect(await library.getFileByAssetId("fd2a1c5e-uploaded.svg")).toBe(undefined);
    expect(await library.getNames(["fd2a1c5e-uploaded.svg"])).toEqual(new Map());
    expect(fetchFn).not.toHaveBeenCalled();

    const file = await library.getFileByAssetId("slambda-----1.svg");
    expect(file?.type).toBe("image/svg+xml");
    expect(Buffer.from(file!.data, "base64").toString()).toBe("<svg>é</svg>");
    expect(await library.getFileByAssetId("sunknown----1.svg")).toBe(undefined);
    expect(await library.getNames(["skinesis----2.svg", "sunknown----1.svg"])).toEqual(
      new Map([["skinesis----2.svg", "aws/Amazon-Kinesis-Video-Streams"]]),
    );

    disconnect();
    expect((await library.getNames(["slambda-----1.svg", "sunknown----1.svg"])).size).toBe(1);
  });

  test("should tell when the network is unavailable", async () => {
    const { library, fetchFn, pass, disconnect } = setup();
    disconnect();
    await expect(library.search("lambda", "gcp")).rejects.toThrow("Couldn't get icons from https://example.com/a/");
    const count = fetchFn.mock.calls.length;
    expect(await library.getNames(["slambda-----1.svg"])).toEqual(new Map());
    // It doesn't try again for a while.
    expect(fetchFn).toHaveBeenCalledTimes(count + 2);
    await library.getNames(["slambda-----1.svg"]);
    expect(fetchFn).toHaveBeenCalledTimes(count + 2);
    pass(60 * 1000);
    await library.getNames(["slambda-----1.svg"]);
    expect(fetchFn).toHaveBeenCalledTimes(count + 6);
  });
});
