# opencode-claude-artifacts

An [OpenCode](https://opencode.ai) plugin for Claude artifacts (the pages at `claude.ai/artifact/…`): read them, publish local HTML as one, list yours, see their versions, narrow who can open them, and delete them. Built on [claude-artifacts-sdk](https://github.com/rexdotsh/claude-artifacts-sdk).

> **Unofficial.** It speaks claude.ai's private artifact API, as Claude Code does. Anthropic can change or close it at any time.

## Install

Add this to your global or project `opencode.json`. OpenCode V2 installs the plugin from GitHub:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["github:rexdotsh/opencode-claude-artifacts"]
}
```

To configure it, replace that entry with an object. All options are optional. Omit `tokenCommand` to use the environment or login helper.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:rexdotsh/opencode-claude-artifacts",
      "options": {
        "tokenCommand": ["op", "read", "op://Personal/Claude artifacts token/credential"],
        "maxReadChars": 20000,
        "saveDir": "/absolute/path/for/artifact-files"
      }
    }
  ]
}
```

## Token

The plugin uses the first configured source of a claude.ai OAuth access token:

1. `tokenCommand`: a command and its arguments, run without a shell. Its trimmed stdout must be the token. A failed command stops the lookup.
2. `CLAUDE_ARTIFACTS_TOKEN` in OpenCode's environment.
3. The login file: `$XDG_CONFIG_HOME/opencode-claude-artifacts/token`, or `~/.config/opencode-claude-artifacts/token` by default.

Mint one with the login helper. It prints a claude.ai link; sign in, approve, and paste back the code the page shows:

```sh
bunx github:rexdotsh/opencode-claude-artifacts login           # saves it to the file above (mode 600)
bunx github:rexdotsh/opencode-claude-artifacts login --print   # prints it instead, to pipe into a secret store
```

The helper requests a one-year token and never refreshes it. The plugin caches the token until Claude rejects it. If that happens, update the configured source or log in again. The plugin never logs the token or includes it in tool results.

## Tools

All under the `claude_artifacts` namespace:

| Tool | Does |
|---|---|
| `read` | Show the title, version, audience, file list and one file's source (`index.html` by default), or a description for binary files. |
| `publish` | Create an artifact from an `.html` or `.htm` file or a directory with `index.html`. Pass `url` to update one you own. |
| `list` | Your artifacts, ones shared with you, or both; 50 a page |
| `versions` | An artifact's version history (owner only) |
| `unshare` | Make an artifact private or remove named grants by account UUID. Removing a named grant does not revoke organization access. |
| `delete` | Delete an artifact you own for everyone. There is no undo. |

**Publishing cannot share with an organization.** A new artifact is private. OAuth can only narrow access (`oauth_widen`). To grant access, use **Share** on claude.ai. Folders are browser-only.

Directory uploads skip hidden entries, `node_modules`, symlinks and unknown file extensions. Updates use `patch` by default, keeping files left out. `replace` makes the upload the whole artifact. The title defaults to the HTML `<title>` or the file or directory name, including on updates.

### Reading and saving

`maxReadChars` caps the **whole reply**, including paths and truncation notes (default 20,000). File and skipped-file listings show up to 50 entries each. Without `saveDir`, only the requested file is fetched.

Set `saveDir` to an absolute directory path to download all files within the SDK limits (32 MiB per file, 64 MiB per read). The directory must not be a symlink. Files are saved in full as `artifact-<uuid>-<version>.<manifest index>-<flattened path>`. Reading the same version reuses identical copies and atomically replaces changed ones, including local edits. Other versions stay on disk.

Each time the plugin opens `saveDir`, it removes abandoned temporary files older than one hour. Only regular files named `.<lowercase UUID v4>.tmp` qualify.

## Permissions

`delete` asks every time unless a rule denies `claude_artifact_delete`.

`publish` reads the local files to determine the title, then checks `claude_artifact_publish` before sending anything. The rule and saved approval match one resource containing the target UUID (or `new`), effective mode, absolute path and title. For example:

```text
target=new&mode=replace&path=%2Fwork%2Freport.html&title=Q3+report
```

Values use URL form encoding, with literal `*` encoded as `%2A`. Replace old path-only rules, including denials, with patterns for this format. To ask before every upload unless a more specific rule allows it:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "permissions": [{ "action": "claude_artifact_publish", "resource": "*", "effect": "ask" }],
}
```

## Development

```sh
bun install --frozen-lockfile
bun run check   # format, lint, typecheck, tests
```

To try a local checkout, point `plugins` at its directory (`"package": "/path/to/opencode-claude-artifacts"`).
