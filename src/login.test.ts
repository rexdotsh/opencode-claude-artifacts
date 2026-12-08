import { expect, test } from "bun:test";

import { createPkce, exchangeCode, parseCode } from "./login.js";

test.each([
  ["code#state", "abc#S", "abc"],
  ["bare code", " abc ", "abc"],
  ["callback URL", "https://platform.claude.com/oauth/code/callback?code=abc&state=S", "abc"],
  ["another sign-in's code", "abc#OTHER", "different sign-in"],
  [
    "another sign-in's callback",
    "https://platform.claude.com/oauth/code/callback?code=abc&state=X",
    "different sign-in",
  ],
  ["nothing", "  ", "isn't an authorization code"],
])("parses %s", (_name, input, expected) => {
  const parsed = parseCode(input, "S");
  expect(parsed instanceof Error ? parsed.message : parsed).toContain(expected);
});

test.each([
  ["a year", 365 * 86_400, "sk-ant-oat01-x"],
  ["eight hours", 8 * 3_600, "instead of a year"],
  ["no expiry", undefined, "instead of a year"],
])("a token granted for %s", async (_name, expiresIn, expected) => {
  const fetcher = async (): Promise<Response> =>
    Response.json({ access_token: "sk-ant-oat01-x", expires_in: expiresIn });
  const token = await exchangeCode("abc", await createPkce(), fetcher);
  expect(token instanceof Error ? token.message : token).toContain(expected);
});
