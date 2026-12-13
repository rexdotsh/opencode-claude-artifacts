import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TokenLoader } from "./token.js";
import { type Assert, createTools } from "./tools.js";

const TOKEN = "sk-ant-oat01-secret-token";
const UUID = "910c7c04-23f9-4619-a3e4-783082623ba8";
const signal = new AbortController().signal;
const SETTINGS = { maxReadChars: 20_000, saveDir: null };

const loader = (): TokenLoader & { forgotten: number } => {
  const tokens = { forgotten: 0, get: async () => TOKEN, forget: () => (tokens.forgotten += 1) };
  return tokens;
};

const boot = { ver: "1796000000-abcd", title: "Q3", assetToken: "asset", files: [] };

afterEach(() => {
  mock.restore();
});

test("a rejected token is forgotten and never appears in the error", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ token: TOKEN }, { status: 401 }));
  const tokens = loader();
  const error = await createTools(tokens, "/tmp", SETTINGS)
    .read({ url: UUID }, signal)
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).not.toContain(TOKEN);
  expect(tokens.forgotten).toBe(1);
});

test.each([
  ["approved", true, ["GET", "DELETE"]],
  ["refused", false, ["GET"]],
])("a delete the user %s", async (_name, approved, methods) => {
  const sent = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(boot))
    .mockResolvedValue(new Response(null, { status: 204 }));
  const denied = new Error("rejected");
  const asked: string[] = [];
  const assert = async (action: string, resource: string): Promise<void> => {
    asked.push(`${action} ${resource}`);
    if (!approved) {
      throw denied;
    }
  };
  const result = await createTools(loader(), ".", SETTINGS)
    .delete({ url: UUID }, signal, assert)
    .catch((error: unknown) => error);
  if (approved) {
    expect(typeof result).toBe("string");
  } else {
    expect(result).toBe(denied);
  }
  expect(asked).toEqual([`claude_artifact_delete ${UUID}`]);
  expect(sent.mock.calls.map(([, init]) => init?.method)).toEqual(methods);
  for (const [url] of sent.mock.calls) {
    expect(new URL(url instanceof Request ? url.url : url).pathname).toEndWith(`/${UUID}`);
  }
});

test("one approved publish cannot authorize a different target, mode, file or title", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "publish-"));
  const path = "private.html";
  const page = "<title>Q3 *? &amp; details</title>";
  await Promise.all([
    writeFile(join(dir.path, path), page),
    writeFile(join(dir.path, "other.html"), page),
  ]);
  const sent = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(boot))
    .mockResolvedValueOnce(Response.json({ slug: UUID, version: "v2" }))
    .mockRejectedValue(new Error("unexpected upload"));
  const denied = new Error("denied");
  let approved: string | undefined;
  const assert: Assert = async (action, resource) => {
    expect(action).toBe("claude_artifact_publish");
    expect(resource).not.toMatch(/[?*]/);
    approved ??= resource;
    if (resource !== approved) {
      throw denied;
    }
  };
  const tools = createTools(loader(), dir.path, SETTINGS);
  const url = `https://claude.ai/artifact/${UUID}`;
  await tools.publish({ path, url }, signal, assert);
  expect(sent.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST"]);
  sent.mockClear();
  for (const input of [
    { path, url: "910c7c04-23f9-4619-a3e4-783082623ba9" },
    { path },
    { path, url, mode: "replace" },
    { path: "other.html", url },
    { path, url, title: "other" },
  ] satisfies Parameters<typeof tools.publish>[0][]) {
    const result = await tools.publish(input, signal, assert).catch((error: unknown) => error);
    expect(result).toBe(denied);
  }
  expect(sent).not.toHaveBeenCalled();
});
