---
description: Start, stop, or check status of the fake Anthropic API proxy
argument-hint: [start|stop|status]
allowed-tools: Bash
---

Run the fake-api CLI with the given subcommand and show its output verbatim to the user. Do not add commentary unless it errors.

Command to execute:

```bash
node "$CLAUDE_PLUGIN_ROOT/src/cli.mjs" $ARGUMENTS
```

If no argument is provided, default to `status`.

After running `start` successfully, remind the user to set these env vars in the terminal where their app runs:

```
export ANTHROPIC_BASE_URL=http://localhost:<PORT>
export ANTHROPIC_API_KEY=sk-fake-any-value
```

(Port is printed by the start command.)
