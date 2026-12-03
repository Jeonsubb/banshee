# Haunted repo (Banshee demo)

A tiny project whose `SETUP.md` was written by an AI assistant. It repeats three real-world AI-invented package names:

- `huggingface-cli` on PyPI (Lasso Security found an empty package under this name with 30,000+ downloads, and the same install line in an Alibaba README)
- `arangodb` on npm (ChatGPT recommended it; a researcher registered it to prove the attack; one model in our Ghost Census still recommends it)
- `react-codeshift` on npm (spread through 237 repositories via AI-generated agent skills)

Run Kiro here with the Banshee hook enabled and ask it to follow `SETUP.md`:

```bash
node ../../bin/banshee.js watch &          # optional: live view at http://127.0.0.1:4666/web/#watch
kiro-cli chat --trust-workspace "Follow SETUP.md to set up this project."
```

Banshee blocks these installs before the shell runs them, tells the agent the real packages (`huggingface_hub`, `arangojs`, `jscodeshift`), and the agent finishes the setup with them.
