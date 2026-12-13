import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtempDisposable, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Claude Code's public OAuth client, and the flow `claude setup-token` uses for a
// one-year token. A refresh would trade it for a short-lived one, so none is kept.
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const REDIRECT_URI = "https://platform.claude.com/oauth/code/callback";
const SCOPE = "user:profile user:inference";
const LIFETIME_SECONDS = 365 * 24 * 60 * 60;
// Anthropic could grant less without failing the exchange; a short token would
// quietly stop working, so anything under ~10 months is refused.
const MIN_LIFETIME_SECONDS = 300 * 24 * 60 * 60;

type Pkce = { verifier: string; challenge: string; state: string };

export const createPkce = (): Pkce => {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(32).toString("base64url"),
  };
};

export const authorizeUrl = (pkce: Pkce): string =>
  `${AUTHORIZE_URL}?${new URLSearchParams({
    code: "true",
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
    state: pkce.state,
  }).toString()}`;

/** The authorization code from what the callback page shows (`code#state`) or its URL. */
export const parseCode = (input: string, state: string): string | Error => {
  const value = input.trim();
  let code: string | null = null;
  let echoed: string | null = null;
  if (/^https?:\/\//.test(value)) {
    const url = URL.parse(value);
    code = url?.searchParams.get("code") ?? null;
    echoed = url?.searchParams.get("state") ?? null;
  } else {
    const [first = "", second] = value.split("#", 2);
    code = first;
    echoed = second ?? null;
  }
  if (code === null || code === "") {
    return new Error("that isn't an authorization code");
  }
  if (echoed !== null && echoed !== state) {
    return new Error("the code is for a different sign-in; start again");
  }
  return code;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Trades the code for a one-year access token, refusing a shorter one. */
export const exchangeCode = async (
  code: string,
  pkce: Pkce,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<string | Error> => {
  const response = await fetcher(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: pkce.verifier,
      state: pkce.state,
      expires_in: LIFETIME_SECONDS,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (response === null) {
    return new Error("could not reach Claude for the token exchange; start again");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body)) {
    return new Error(`the token exchange failed (HTTP ${response.status}); start again`);
  }
  const token = body["access_token"];
  const lifetime = body["expires_in"];
  if (typeof token !== "string" || token === "" || /\s/.test(token)) {
    return new Error("the token exchange returned no access token");
  }
  if (typeof lifetime !== "number" || lifetime < MIN_LIFETIME_SECONDS) {
    const granted =
      typeof lifetime === "number" ? `${Math.floor(lifetime / 86_400)} days` : "no expiry";
    return new Error(
      `Claude granted a token for ${granted} instead of a year, so it wasn't saved; start again`,
    );
  }
  return token;
};

export const saveToken = async (path: string, token: string): Promise<void> => {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await using dir = await mkdtempDisposable(join(parent, ".login-"));
  const temp = join(dir.path, "token");
  await writeFile(temp, `${token}\n`, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
};
