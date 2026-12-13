import { expect, test } from "bun:test";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTokenLoader, tokenSource } from "./token.js";

const SECRET = "sk-ant-oat01-secret-token";

test("a token command runs once, and its token is reused until forgotten", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "token-test-"));
  const runs = join(dir.path, "runs");
  const script = `require("fs").appendFileSync(${JSON.stringify(runs)}, "x"); console.log("  ${SECRET}  ")`;
  const tokens = createTokenLoader({
    command: ["bun", "-e", script],
    env: "lower-priority",
    file: join(dir.path, "token"),
  });
  expect(await Promise.all([tokens.get(), tokens.get()])).toEqual([SECRET, SECRET]);
  expect(await tokens.get()).toBe(SECRET);
  expect(await readFile(runs, "utf8")).toBe("x");
  tokens.forget();
  await tokens.get();
  expect(await readFile(runs, "utf8")).toBe("xx");
});

test("a failed token command exposes neither output stream nor arguments", async () => {
  const script = `console.log("stdout-${SECRET}"); console.error("stderr-${SECRET}"); process.exit(1)`;
  const tokens = createTokenLoader({
    command: ["bun", "-e", script],
    env: "lower-priority",
    file: "unused",
  });
  const error = await tokens.get().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).not.toContain(SECRET);
});

test.each([
  ["the environment", SECRET, "lower-priority", SECRET],
  ["the login file", null, `${SECRET}\n`, SECRET],
  ["nowhere", null, null, null],
])("without a command, the token comes from %s", async (_name, env, saved, expected) => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "token-test-"));
  const file = join(dir.path, "token");
  if (saved !== null) {
    await writeFile(file, saved);
  }
  const tokens = createTokenLoader({ command: null, env, file });
  if (expected === null) {
    expect(await tokens.get().catch((error: unknown) => error)).toBeInstanceOf(Error);
  } else {
    expect(await tokens.get()).toBe(expected);
  }
});

test.each([[["op", 1]], [[]], ["op read x"], [[""]]])("tokenCommand %p is refused", (command) => {
  expect(typeof tokenSource({ tokenCommand: command })).toBe("string");
});
