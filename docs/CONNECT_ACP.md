# Connect ACP-stdio agents (opencode, devin, agy, myagent)

Chorus can wake any coding agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com)
over stdio (`<bin> acp`) through the generic `AcpSpawner` (`cli/acp-spawner.mjs`). Built-in profiles:

| Agent type | Binary    | Path override          | Notes                          |
|------------|-----------|------------------------|--------------------------------|
| `opencode` | `opencode`| `CHORUS_OPENCODE_PATH` | also installs the opencode plugin |
| `devin`    | `devin`   | `CHORUS_DEVIN_PATH`    |                                |
| `agy`      | `agy`     | `CHORUS_AGY_PATH`      | Antigravity                    |
| `myagent`  | `myagent` | `CHORUS_MYAGENT_PATH`  | a goose build (`goose acp`)    |

## Setup

1. In Chorus, create an agent and copy its API key (`cho_…`). Each agent needs its own key.
2. Run, once per agent:

   ```bash
   export CHORUS_URL=https://your-chorus CHORUS_API_KEY=cho_xxx
   chorus agents add --agents devin --daemon-wake devin
   ```

   `--daemon-wake <agent>` (or `--daemon-wake-all`) opts the agent into being woken by the daemon.
   No plugin is installed for `devin` / `agy` / `myagent`: the daemon injects the Chorus MCP server
   and the agent's credentials into each ACP session (`session/new`).
3. Restart the daemon (`chorus daemon restart`, or `systemctl --user restart chorus-daemon`).

The daemon resolves the binary from the override env var, then `PATH`. Sessions are mapped per
agent in `~/.chorus/<type>-acp-sessions.json` so a conversation can be resumed.
