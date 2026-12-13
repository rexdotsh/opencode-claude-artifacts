import { expect, test } from "bun:test";
import { mkdtempDisposable, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createPkce, exchangeCode, parseCode, saveToken } from "./login.js";

test("login replaces an old link with a private file without writing through it", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "login-"));
  const token = join(dir.path, "token");
  const target = join(dir.path, "other");
  await writeFile(target, "unchanged");
  await symlink(target, token);
  await saveToken(token, "test-secret");
  expect(await readFile(target, "utf8")).toBe("unchanged");
  expect((await stat(token)).mode & 0o777).toBe(0o600);
  expect((await readFile(token, "utf8")).trim()).toBe("test-secret");
});

test.each([
  ["code#state", "abc#S", "abc"],
  ["bare code", " abc ", "abc"],
  ["callback URL", "https://platform.claude.com/oauth/code/callback?code=abc&state=S", "abc"],
  ["another sign-in's code", "abc#OTHER", null],
  [
    "another sign-in's callback",
    "https://platform.claude.com/oauth/code/callback?code=abc&state=X",
    null,
  ],
  ["nothing", "  ", null],
  ["malformed URL", "https://%", null],
])("parses %s", (_name, input, expected) => {
  const parsed = parseCode(input, "S");
  expect(parsed instanceof Error ? null : parsed).toBe(expected);
});

test.each([
  ["a year", 365 * 86_400, "sk-ant-oat01-x"],
  ["eight hours", 8 * 3_600, null],
  ["no expiry", undefined, null],
])("a token granted for %s", async (_name, expiresIn, expected) => {
  const fetcher = async (): Promise<Response> =>
    Response.json({ access_token: "sk-ant-oat01-x", expires_in: expiresIn });
  const token = await exchangeCode("abc", createPkce(), fetcher);
  expect(token instanceof Error ? null : token).toBe(expected);
});
