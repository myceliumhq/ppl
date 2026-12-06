import { expect, it, vi } from "vitest";
import { createPaperlessClient } from "../client.js";
import { createPaperlessAddOnlyRecovery } from "./add-only-recovery.js";

const prototype = process.env.PPL_PROTOTYPE_INDEX;

it.skipIf(!prototype)(
  "works with the prototype add-only index without deleting on 404",
  async () => {
    if (!prototype) throw new Error("PPL_PROTOTYPE_INDEX is required");
    const { openSemanticIndex } = await import(/* @vite-ignore */ prototype);
    let ids = [1];
    let missing = false;
    vi.stubGlobal("fetch", async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname === "/api/documents/") {
        return Response.json(
          { all: ids, results: [], next: null },
          { headers: { "X-Api-Version": "9" } },
        );
      }
      const id = Number(url.pathname.split("/")[3]);
      if (id === 1 && missing) return Response.json({ detail: "Not found" }, { status: 404 });
      return Response.json({ id, modified: "2026-01-01T00:00:00Z", content: `body ${id}` });
    });
    const adapter = createPaperlessAddOnlyRecovery(
      Promise.resolve(
        createPaperlessClient({ baseUrl: "https://paperless.example.com", apiToken: "test" }),
      ),
    );
    const opened = await openSemanticIndex({
      dbPath: ":memory:",
      embeddingProvider: {
        id: "fake",
        model: "fake",
        dimensions: 2,
        embedBatch: async (texts: string[]) => texts.map(() => [1, 0]),
        embedQuery: async () => [1, 0],
      },
      chunkTokens: 400,
      chunkOverlap: 80,
      embedConcurrency: 1,
      maxItemsPerSync: 1,
      queryTimeoutMs: 3000,
    });
    if (!opened.available) throw new Error(opened.reason);
    const index = opened.index;
    try {
      await index.startAddOnlyRecovery();
      expect(await index.recoverAddOnly(adapter)).toEqual({ checked: 1, complete: false });
      expect(await index.recoverAddOnly(adapter)).toEqual({ checked: 0, complete: true });
      expect((await index.drainAddOnly(adapter)).processed).toBe(1);
      ids = [1, 2];
      missing = true;
      await index.startAddOnlyRecovery();
      expect(await index.recoverAddOnly(adapter)).toEqual({ checked: 1, complete: false });
      expect(await index.recoverAddOnly(adapter)).toEqual({ checked: 1, complete: false });
      expect(await index.recoverAddOnly(adapter)).toEqual({ checked: 0, complete: true });
      expect((await index.drainAddOnly(adapter)).failed).toBe(1);
      expect((await index.drainAddOnly(adapter)).processed).toBe(1);
      expect(await index.durableStatus()).toEqual({ pending: 1, recovery: null });
      expect(await index.sourceCount()).toBe(2);
      expect(await index.search("body", 5)).toEqual(
        expect.arrayContaining([expect.objectContaining({ sourceId: "1" })]),
      );
    } finally {
      await index.close();
      vi.unstubAllGlobals();
    }
  },
);
