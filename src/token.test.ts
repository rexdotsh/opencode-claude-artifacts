import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTokenLoader, tokenSource } from "./token.js";

const SECRET = "sk-ant-oat01-secret-token";
const dirs: string[] = [];

const scratch = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "token-test-"));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("a token command runs once, and its token is reused until forgotten", async () => {
  const dir = await scratch();
  const runs = join(dir, "runs");
  const script = `require("fs").appendFileSync(${JSON.stringify(runs)}, "x"); console.log("  ${SECRET}  ")`;
  const tokens = createTokenLoader({
    command: ["bun", "-e", script],
    env: null,
    file: join(dir, "token"),
  });
  expect(await Promise.all([tokens.get(), tokens.get()])).toEqual([SECRET, SECRET]);
  expect(await tokens.get()).toBe(SECRET);
  expect(await readFile(runs, "utf8")).toBe("x");
  tokens.forget();
  await tokens.get();
  expect(await readFile(runs, "utf8")).toBe("xx");
});

test("a failing token command reports its stderr, never its stdout", async () => {
  const dir = await scratch();
  const script = `console.log(${JSON.stringify(SECRET)}); console.error("not signed in"); process.exit(1)`;
  const tokens = createTokenLoader({
    command: ["bun", "-e", script],
    env: null,
    file: join(dir, "token"),
  });
  const error = await tokens.get().catch((caught: unknown) => caught);
  expect(String(error)).toContain("not signed in");
  expect(String(error)).not.toContain(SECRET);
});

test.each([
  ["the environment", SECRET, null, SECRET],
  ["the login file", null, `${SECRET}\n`, SECRET],
  ["nowhere", null, null, "bunx opencode-claude-artifacts login"],
])("without a command, the token comes from %s", async (_name, env, saved, expected) => {
  const dir = await scratch();
  const file = join(dir, "token");
  if (saved !== null) {
    await writeFile(file, saved);
  }
  const tokens = createTokenLoader({ command: null, env, file });
  expect(await tokens.get().catch((error: unknown) => String(error))).toContain(expected);
});

test.each([[["op", 1]], [[]], ["op read x"], [[""]]])("tokenCommand %p is refused", (command) => {
  expect(typeof tokenSource({ tokenCommand: command })).toBe("string");
});
