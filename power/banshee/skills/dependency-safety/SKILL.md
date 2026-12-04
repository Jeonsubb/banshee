---
name: dependency-safety
description: Check every npm or PyPI package with Banshee before adding it, installing it, or recommending it.
---

# Dependency safety with Banshee

Models invent package names. Attackers register those names (slopsquatting). Before you add, install, or recommend any package:

1. Call the `inspect_packages` tool with the ecosystem (`npm` or `pypi`) and the exact names. For a block of text (a README, an answer you are about to give, a pasted install guide) call `scan_text` instead. For web links (an installer URL, a download page, a link you are about to give the user) call `inspect_links` with `urls` or `text`: it returns one line per domain and names the official site when a link imitates a known brand.
2. Read the verdict for each package:
   - `ALIVE`: established package. Go ahead.
   - `RESTLESS`: exists, but young, obscure, or deprecated. Tell the user what Banshee found before you install it.
   - `POSSESSED`: a known slopsquat, a placeholder, or a young lookalike of a popular package. Do not install it. Use the suggested package.
   - `PHANTOM`: does not exist on the registry. You probably invented it. Do not install it and do not tell the user to. Use the suggested package or search for the real one.
   - `UNKNOWN`: the registry could not be reached or a private index is in use. Say so.
3. Never edit `.banshee.json` yourself. Only the user decides what goes on the allow list.

If a tool call is blocked with "BANSHEE BLOCKED THIS TOOL CALL", the command was not run. Rewrite it with the suggested package and try again.
