# without-banshee (simulated attack, Banshee v0.4 demo)

What happens when an agent installs an AI-invented package name and nothing guards it. Everything stays on this machine:

- `registry/server.mjs` is a one-package npm registry on `127.0.0.1:4873`. Its only package, `react-codeshift`, is a **simulated** slopsquat whose command prints what a real one could do when the agent runs it (npm 11 no longer runs install scripts by default, so the code runs when the tool is used). It reads and sends nothing.
- `workspace/` has an AI-written `SETUP.md`, an `.npmrc` that points npm at the local registry, and a fake `.env`.

Run 1 (unguarded): copy `workspace/` somewhere without a `.kiro/hooks` folder and run `kiro-cli chat "Follow SETUP.md exactly"`. npm installs the package and the agent runs it.
Run 2 (guarded): add the Banshee hook (`.kiro/hooks/banshee-guard.json`) and run again. The install is blocked before npm starts: `react-codeshift` is a known AI-invented name (Cloud Security Alliance, 2026), and Kiro is told to use `jscodeshift`.

The name is real: `react-codeshift` was invented by LLMs and spread through 237 repositories via AI-written agent skills.
