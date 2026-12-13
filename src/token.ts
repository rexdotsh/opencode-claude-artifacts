import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const COMMAND_TIMEOUT_MS = 120_000;
const execute = promisify(execFile);
export const LOGIN_COMMAND = "bunx github:rexdotsh/opencode-claude-artifacts login";

/** Where `opencode-claude-artifacts login` saves the token. */
export const tokenPath = (): string =>
  join(
    process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"),
    "opencode-claude-artifacts",
    "token",
  );

export type TokenSource = {
  /** Run once, without a shell; its trimmed stdout is the token. */
  command: readonly string[] | null;
  env: string | null;
  file: string;
};

export type TokenLoader = {
  get: () => Promise<string>;
  /** Drops the cached token, after the server rejects it. */
  forget: () => void;
};

export const tokenSource = (options: Readonly<Record<string, unknown>>): TokenSource | string => {
  const command = options["tokenCommand"];
  if (
    command !== undefined &&
    (!Array.isArray(command) ||
      command.length === 0 ||
      !command.every((part): part is string => typeof part === "string" && part !== ""))
  ) {
    return 'tokenCommand must be a list of strings, e.g. ["op", "read", "op://Personal/Claude artifacts token/credential"]';
  }
  const env = process.env["CLAUDE_ARTIFACTS_TOKEN"]?.trim();
  return {
    command: command ?? null,
    env: env === undefined || env === "" ? null : env,
    file: tokenPath(),
  };
};

const run = async ([file = "", ...args]: readonly string[]): Promise<string> => {
  try {
    const { stdout } = await execute(file, args, {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch {
    // execFile errors can include the arguments and both output streams.
    throw new Error("tokenCommand failed; check the command and your secret store sign-in");
  }
};

const readSavedToken = async (path: string): Promise<string> => {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new Error(
      `No Claude artifacts token: run \`${LOGIN_COMMAND}\`, set CLAUDE_ARTIFACTS_TOKEN or configure tokenCommand.`,
    );
  }
};

/** The token from the configured command, else the environment, else the login file; loaded once. */
export const createTokenLoader = (source: TokenSource): TokenLoader => {
  let pending: Promise<string> | null = null;
  const load = async (): Promise<string> => {
    const raw =
      source.command === null
        ? (source.env ?? (await readSavedToken(source.file)))
        : await run(source.command);
    const token = raw.trim();
    if (token === "" || /\s/.test(token)) {
      throw new Error("the Claude artifacts token source gave an empty or malformed token");
    }
    return token;
  };
  return {
    get: () => {
      pending ??= load().catch((error: unknown) => {
        pending = null;
        throw error;
      });
      return pending;
    },
    forget: () => {
      pending = null;
    },
  };
};
