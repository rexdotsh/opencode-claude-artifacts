#!/usr/bin/env bun
import { createInterface } from "node:readline/promises";

import { authorizeUrl, createPkce, exchangeCode, parseCode, saveToken } from "./login.js";
import { tokenPath } from "./token.js";

const USAGE = `usage: opencode-claude-artifacts login [--print]

Signs in to claude.ai and mints a one-year token for the Claude artifacts
plugin. It's saved to ${tokenPath()} (mode 600), where the plugin finds it;
with --print it's written to stdout instead, to pipe into a secret store.`;

const args = process.argv.slice(2);
if (args[0] !== "login" || args.slice(1).some((arg) => arg !== "--print")) {
  console.error(USAGE);
  process.exit(args[0] === "--help" || args[0] === "-h" ? 0 : 2);
}
const print = args.includes("--print");

const pkce = await createPkce();
console.error(`Open this link, sign in to claude.ai, and approve:\n\n${authorizeUrl(pkce)}\n`);
const prompt = createInterface({ input: process.stdin, output: process.stderr });
const pasted = await prompt.question("Paste the code it shows: ");
prompt.close();

const code = parseCode(pasted, pkce.state);
const token = code instanceof Error ? code : await exchangeCode(code, pkce);
if (token instanceof Error) {
  console.error(token.message);
  process.exit(1);
}
if (print) {
  process.stdout.write(`${token}\n`);
} else {
  await saveToken(tokenPath(), token);
  console.error(`Saved the token to ${tokenPath()}. It lasts a year; run this again then.`);
}
