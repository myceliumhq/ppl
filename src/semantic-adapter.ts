import type { SourceAdapter } from "@myceliumhq/index";
import * as semanticd from "@myceliumhq/semanticd";
import { createPaperlessClient } from "./client.js";
import { createPaperlessAddOnlyRecovery } from "./semantic/add-only-recovery.js";
import { createPaperlessSourceAdapter } from "./semantic/source-adapter.js";

// Public entrypoint for external hosts that want to sync this source --
// bin/semanticd.ts passes createAdapter()'s return value straight into
// @myceliumhq/semanticd's runSemanticd().
export {
  createPaperlessClient,
  type PaperlessClient,
  type PaperlessClientConfig,
} from "./client.js";
export { createPaperlessAddOnlyRecovery } from "./semantic/add-only-recovery.js";
export { createPaperlessSourceAdapter } from "./semantic/source-adapter.js";

// Zero-argument factory returning a ready SourceAdapter -- reads its own
// connection config from PAPERLESS_URL/PAPERLESS_TOKEN so the caller never
// has to know this source exists, let alone how to configure it.
export function createAdapter():
  | SourceAdapter<number>
  | ReturnType<typeof createPaperlessAddOnlyRecovery> {
  const baseUrl = process.env.PAPERLESS_URL;
  const apiToken = process.env.PAPERLESS_TOKEN;
  if (!baseUrl || !apiToken) {
    throw new Error("paperless-ngx semantic-adapter: missing PAPERLESS_URL and/or PAPERLESS_TOKEN");
  }
  const client = createPaperlessClient({ baseUrl, apiToken });
  const mode = process.env.PPL_SEMANTIC_SYNC_MODE;
  if (mode === "add-only") {
    if (!("ADD_ONLY_RECOVERY_API" in semanticd) || semanticd.ADD_ONLY_RECOVERY_API !== 1) {
      throw new Error(
        "paperless-ngx semantic-adapter: add-only mode requires compatible semanticd",
      );
    }
    return createPaperlessAddOnlyRecovery(Promise.resolve(client));
  }
  if (mode !== undefined && mode !== "legacy") {
    throw new Error("paperless-ngx semantic-adapter: invalid PPL_SEMANTIC_SYNC_MODE");
  }
  return createPaperlessSourceAdapter(Promise.resolve(client));
}
