---
name: setup-guard
description: Install the Banshee PreToolUse hook in the current Kiro workspace so every agent install is checked before it runs.
---

# Set up the Banshee guard hook

1. Create `.kiro/hooks/banshee-guard.json` in the workspace root with exactly this content:

```json
{
  "version": "v1",
  "hooks": [
    {
      "name": "Banshee guard: shell installs",
      "description": "Blocks installs of packages that do not exist or are slopsquats.",
      "trigger": "PreToolUse",
      "matcher": "shell",
      "timeout": 30,
      "action": { "type": "command", "command": "npx -y github:Jeonsubb/banshee#v0.2.0 hook" }
    },
    {
      "name": "Banshee guard: manifest edits",
      "trigger": "PreToolUse",
      "matcher": "write",
      "timeout": 30,
      "action": { "type": "command", "command": "npx -y github:Jeonsubb/banshee#v0.2.0 hook" }
    }
  ]
}
```

2. Optional: create `.banshee.json` with `{ "allow": [], "mode": "block", "failClosed": false }`. Tell the user that only they should edit it.
3. Optional: run `npx -y github:Jeonsubb/banshee#v0.2.0 watch` in a separate terminal and open https://jeonsubb.github.io/banshee/web/#watch to see the agent's install attempts live.
4. Verify: run `npx -y github:Jeonsubb/banshee#v0.2.0 check "pip install huggingface-cli"`. It must print PHANTOM and exit with code 2.
