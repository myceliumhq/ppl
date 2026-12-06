import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";

const prototype = process.env.PPL_SEMANTICD_PROTOTYPE;

it.skipIf(!prototype)(
  "runs the real binary against synthetic Paperless, embeddings and prototype index",
  async () => {
    if (!prototype) throw new Error("PPL_SEMANTICD_PROTOTYPE is required");
    const semanticd = await import(/* @vite-ignore */ pathToFileURL(prototype).href);
    expect(semanticd.ADD_ONLY_RECOVERY_API).toBe(1);
    const dir = mkdtempSync(join(tmpdir(), "ppl-binary-"));
    let present = true;
    let content = "synthetic text";
    const source = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.setHeader("X-Api-Version", "9");
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/api/documents/") {
        res.end(JSON.stringify({ all: [1], count: 1, results: [{ id: 1 }], next: null }));
      } else if (url.pathname === "/api/documents/1/") {
        res.statusCode = present ? 200 : 404;
        res.end(
          JSON.stringify(
            present
              ? { id: 1, modified: "2026-01-01T00:00:00Z", content }
              : { detail: "not found" },
          ),
        );
      } else if (url.pathname === "/v1/embeddings") {
        let body = "";
        req.on("data", (part: Buffer) => {
          body += part.toString();
        });
        req.on("end", () => {
          const input = JSON.parse(body).input;
          const inputs = Array.isArray(input) ? input : [input];
          res.end(
            JSON.stringify({
              object: "list",
              model: "fake",
              data: inputs.map((_: unknown, i: number) => ({
                object: "embedding",
                index: i,
                embedding: [1, 0],
              })),
              usage: { prompt_tokens: 1, total_tokens: 1 },
            }),
          );
        });
      } else {
        res.statusCode = 404;
        res.end("{}");
      }
    });
    await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
    const sourcePort = (source.address() as { port: number }).port;
    const probe = createNetServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve, reject) =>
      probe.close((err) => (err ? reject(err) : resolve())),
    );
    const hook = join(dir, "hook.mjs");
    const register = join(dir, "register.mjs");
    writeFileSync(
      hook,
      `export async function resolve(specifier, context, next) { if (specifier === '@myceliumhq/semanticd') return { url: ${JSON.stringify(pathToFileURL(prototype).href)}, shortCircuit: true }; return next(specifier, context); }`,
    );
    writeFileSync(
      register,
      `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(hook).href)});`,
    );
    let child: ChildProcess | undefined;
    const stop = async () => {
      if (child && child.exitCode === null) {
        const done = new Promise<void>((resolve) => child?.once("exit", () => resolve()));
        child.kill("SIGTERM");
        await done;
      }
    };
    try {
      const start = () =>
        spawn(process.execPath, ["--import", register, "dist/semanticd-bin.js"], {
          cwd: process.cwd(),
          stdio: "ignore",
          env: {
            ...process.env,
            PAPERLESS_URL: `http://127.0.0.1:${sourcePort}`,
            PAPERLESS_TOKEN: "test",
            PPL_SEMANTIC_SYNC_MODE: "add-only",
            SEMANTICD_PORT: String(port),
            SEMANTICD_INDEX_PATH: join(dir, "index.db"),
            SEMANTICD_SYNC_INTERVAL_MS: "100000",
            EMBEDDING_BASE_URL: `http://127.0.0.1:${sourcePort}/v1`,
            EMBEDDING_API_KEY: "test",
            EMBEDDING_MODEL: "fake",
            EMBEDDING_DIMENSIONS: "2",
          },
        });
      child = start();
      const base = `http://127.0.0.1:${port}`;
      await vi.waitFor(
        async () => {
          const health = (await (await fetch(`${base}/health`)).json()) as {
            sourceCount: number;
            syncing: boolean;
          };
          expect(health.sourceCount).toBe(1);
          expect(health.syncing).toBe(false);
        },
        { timeout: 15000 },
      );
      const query = () => fetch(`${base}/query?q=synthetic`);
      const matches = async () =>
        ((await (await query()).json()) as { matches: unknown[] }).matches;
      expect(await matches()).toHaveLength(1);
      content = "synthetic updated";
      expect(await matches()).toHaveLength(0);
      expect((await fetch(`${base}/recover`, { method: "POST" })).status).toBe(202);
      await vi.waitFor(async () => expect(await matches()).toHaveLength(1));
      present = false;
      expect((await query()).status).toBe(503);
      expect((await fetch(`${base}/recover`, { method: "POST" })).status).toBe(202);
      await vi.waitFor(async () => {
        const health = (await (await fetch(`${base}/health`)).json()) as {
          sourceCount: number;
          durable: { pending: number };
        };
        expect(health.sourceCount).toBe(1);
        expect(health.durable.pending).toBe(1);
      });
      await stop();
      child = start();
      await vi.waitFor(
        async () => {
          const health = (await (await fetch(`${base}/health`)).json()) as {
            sourceCount: number;
            syncing: boolean;
            durable: { pending: number };
          };
          expect(health.syncing).toBe(false);
          expect(health.sourceCount).toBe(1);
          expect(health.durable.pending).toBe(1);
        },
        { timeout: 15000 },
      );
      expect((await query()).status).toBe(503);
      present = true;
      expect((await fetch(`${base}/recover`, { method: "POST" })).status).toBe(202);
      await vi.waitFor(async () => {
        const health = (await (await fetch(`${base}/health`)).json()) as {
          durable: { pending: number };
        };
        expect(health.durable.pending).toBe(0);
      });
      expect(await matches()).toHaveLength(1);
    } finally {
      await stop();
      await new Promise<void>((resolve, reject) =>
        source.close((err) => (err ? reject(err) : resolve())),
      );
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
