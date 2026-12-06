import { createHash } from "node:crypto";
import type { PaperlessClient } from "../client.js";
import { unwrap } from "../client.js";

function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || String(id) !== value) {
    throw new Error("Invalid Paperless document ID");
  }
  return id;
}

// Recovery only: deliberately has neither listChanges nor resolveIndexId, so
// it cannot be passed to the index's destructive reconciliation phase.
export function createPaperlessAddOnlyRecovery(clientPromise: Promise<PaperlessClient>) {
  return {
    mode: "add-only" as const,
    resolveQueryId(sourceId: string): number {
      return parseId(sourceId);
    },

    async *listAll(cursor: string | undefined) {
      const after = cursor === undefined ? 0 : parseId(cursor);
      const client = await clientPromise;
      const response = await client.GET("/api/documents/", {
        headers: { Accept: "application/json; version=9" },
        params: { query: { ordering: "id", page_size: 1, fields: ["id"] } },
      });
      const result = unwrap(response);
      if (response.response.headers.get("X-Api-Version") !== "9") {
        throw new Error("Paperless API version 9 is required for recovery");
      }
      // shortcut: v9 returns every visible ID in one response; use a cursor API if Paperless adds one.
      const ids: unknown = (result as { all?: unknown }).all;
      if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
        throw new Error("Paperless API did not return a valid full ID list");
      }
      ids.sort((a: number, b: number) => a - b);
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i] as number;
        if (i > 0 && id === ids[i - 1]) throw new Error("Duplicate Paperless document ID");
      }
      for (const id of ids as number[]) {
        if (id > after) yield { cursor: String(id), id };
      }
    },

    async getCurrent(id: number) {
      parseId(String(id));
      const client = await clientPromise;
      const result = unwrap(
        await client.GET("/api/documents/{id}/", {
          params: { path: { id }, query: { fields: ["id", "modified", "content"] } },
        }),
      );
      if (
        result.id !== id ||
        typeof result.modified !== "string" ||
        typeof result.content !== "string"
      ) {
        throw new Error("Invalid Paperless document response");
      }
      return {
        content: result.content,
        contentHash: createHash("sha256").update(result.content).digest("hex"),
        modifiedAt: result.modified,
      };
    },
  };
}
