import { afterEach, expect, mock, spyOn, test } from "bun:test";

import type { TokenLoader } from "./token.js";
import { createTools } from "./tools.js";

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

test("a rejected token reads as expired, is forgotten, and never appears in the error", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ token: TOKEN }, { status: 401 }));
  const tokens = loader();
  const error = await createTools(tokens, "/tmp", SETTINGS)
    .read({ url: UUID }, signal)
    .catch((caught: unknown) => String(caught));
  expect(error).toContain("expired or was revoked");
  expect(error).not.toContain(TOKEN);
  expect(tokens.forgotten).toBe(1);
});

test.each([
  ["approved", true, ["GET", "DELETE"]],
  ["refused", false, ["GET"]],
])("a delete the user %s", async (_name, approved, methods) => {
  const sent: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation((async (
    _url: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    sent.push(init?.method ?? "GET");
    return init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(boot);
  }) as typeof fetch);
  const asked: string[] = [];
  const assert = async (action: string, resource: string): Promise<void> => {
    asked.push(`${action} ${resource}`);
    if (!approved) {
      throw new Error("rejected");
    }
  };
  await createTools(loader(), "/tmp", SETTINGS)
    .delete({ url: UUID }, signal, assert)
    .catch(() => undefined);
  expect(asked).toEqual([`claude_artifact_delete ${UUID}`]);
  expect(sent).toEqual(methods);
});
