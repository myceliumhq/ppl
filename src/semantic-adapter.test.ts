import { spawnSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { createAdapter } from "./semantic-adapter.js";

vi.mock("@myceliumhq/semanticd", () => ({}));

afterEach(() => vi.unstubAllEnvs());

it("keeps legacy mode by default and rejects unknown modes", () => {
  vi.stubEnv("PAPERLESS_URL", "https://paperless.example.com");
  vi.stubEnv("PAPERLESS_TOKEN", "test");
  vi.stubEnv("PPL_SEMANTIC_SYNC_MODE", undefined);
  expect(createAdapter()).toHaveProperty("listChanged");
  vi.stubEnv("PPL_SEMANTIC_SYNC_MODE", "invalid");
  expect(() => createAdapter()).toThrow("invalid PPL_SEMANTIC_SYNC_MODE");
});

it("fails closed rather than passing add-only to an older semanticd", () => {
  vi.stubEnv("PAPERLESS_URL", "https://paperless.example.com");
  vi.stubEnv("PAPERLESS_TOKEN", "test");
  vi.stubEnv("PPL_SEMANTIC_SYNC_MODE", "add-only");
  expect(() => createAdapter()).toThrow("add-only mode requires compatible semanticd");
});

it("refuses to start the actual binary with an incompatible semanticd", () => {
  const child = spawnSync(process.execPath, ["--import", "tsx", "src/semanticd-bin.ts"], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PAPERLESS_URL: "https://paperless.example.com",
      PAPERLESS_TOKEN: "test",
      PPL_SEMANTIC_SYNC_MODE: "add-only",
    },
  });
  expect(child.status).not.toBe(0);
  expect(child.stderr).toContain("add-only mode requires compatible semanticd");
});
