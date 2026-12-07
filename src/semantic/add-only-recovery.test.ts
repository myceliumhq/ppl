import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createPaperlessClient } from "../client.js";
import { createPaperlessAddOnlyRecovery } from "../semantic-adapter.js";

const adapter = () =>
  createPaperlessAddOnlyRecovery(
    Promise.resolve(
      createPaperlessClient({ baseUrl: "https://paperless.example.com", apiToken: "test" }),
    ),
  );

function response(body: unknown, status = 200, version = "9") {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "X-Api-Version": version },
  });
}

async function collect<T>(items: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const item of items) result.push(item);
  return result;
}

afterEach(() => vi.unstubAllGlobals());

it("maps only canonical positive safe integer index IDs to Paperless IDs", () => {
  const recovery = adapter();
  expect(recovery.resolveQueryId("1")).toBe(1);
  expect(recovery.resolveQueryId(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
  for (const id of [
    "",
    "0",
    "-1",
    "+1",
    "01",
    "1.0",
    "1e0",
    " 1",
    "1 ",
    "NaN",
    "9007199254740992",
  ]) {
    expect(() => recovery.resolveQueryId(id)).toThrow("Invalid Paperless document ID");
  }
});

it("resumes through fresh full ID snapshots and catches late lower IDs in a new sweep", async () => {
  const snapshots = [
    [9, 3, 5],
    [12, 9, 4],
    [12, 9, 4, 3],
  ];
  const fetchMock = vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    expect(request.headers.get("accept")).toBe("application/json; version=9");
    expect(url.searchParams.get("page_size")).toBe("1");
    expect(url.searchParams.get("fields")).toBe("id");
    return response({ all: snapshots.shift(), results: [{ id: 3 }], next: "page=2" });
  });
  vi.stubGlobal("fetch", fetchMock);
  const recovery = adapter();
  const first = recovery.listAll(undefined);
  expect((await first.next()).value).toEqual({ id: 3, cursor: "3" });
  await first.return(undefined);
  expect(await collect(recovery.listAll("3"))).toEqual([
    { id: 4, cursor: "4" },
    { id: 9, cursor: "9" },
    { id: 12, cursor: "12" },
  ]);
  expect(await collect(recovery.listAll(undefined))).toEqual([
    { id: 3, cursor: "3" },
    { id: 4, cursor: "4" },
    { id: 9, cursor: "9" },
    { id: 12, cursor: "12" },
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it.each(["9", "10"])("accepts a v9 snapshot when the server advertises API %s", async (version) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      expect(request.headers.get("accept")).toBe("application/json; version=9");
      return response({ all: [3, 1], results: [], next: null }, 200, version);
    }),
  );
  expect(await collect(adapter().listAll(undefined))).toEqual([
    { id: 1, cursor: "1" },
    { id: 3, cursor: "3" },
  ]);
});

it.each([
  { body: { results: [] }, version: "9" },
  { body: { all: [1, 1] }, version: "9" },
  { body: { all: [Number.MAX_SAFE_INTEGER + 1] }, version: "9" },
  { body: { all: [0] }, version: "10" },
  { body: { all: [-1] }, version: "10" },
  { body: { all: [1.5] }, version: "10" },
  { body: { all: ["1"] }, version: "10" },
  { body: { all: null }, version: "10" },
  { body: { all: [1, 1] }, version: "10" },
])("fails closed on an invalid snapshot", async ({ body, version }) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(body, 200, version)),
  );
  await expect(collect(adapter().listAll(undefined))).rejects.toThrow();
});

it.each([400, 401, 406, 503])("rejects HTTP %s even with a valid ID list", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response({ all: [1] }, status, "10")),
  );
  await expect(collect(adapter().listAll(undefined))).rejects.toThrow("paperless-ngx API error");
});

it("rejects malformed JSON", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{", { headers: { "content-type": "application/json" } })),
  );
  await expect(collect(adapter().listAll(undefined))).rejects.toThrow();
});

it("returns a hash of the fetched content and treats 404 and other errors as retryable", async () => {
  const replies = [
    response({ id: 42, modified: "2026-01-01T00:00:00Z", content: "body" }),
    response({ detail: "Not found" }, 404),
    response({ detail: "Unavailable" }, 503),
    response({ id: 42, modified: "2026-01-01T00:00:00Z" }),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => replies.shift()),
  );
  const recovery = adapter();
  expect(await recovery.getCurrent(42)).toEqual({
    content: "body",
    contentHash: createHash("sha256").update("body").digest("hex"),
    modifiedAt: "2026-01-01T00:00:00Z",
  });
  await expect(recovery.getCurrent(42)).rejects.toThrow();
  await expect(recovery.getCurrent(42)).rejects.toThrow();
  await expect(recovery.getCurrent(42)).rejects.toThrow();
  expect("resolveIndexId" in recovery).toBe(false);
  expect("listChanges" in recovery).toBe(false);
});
