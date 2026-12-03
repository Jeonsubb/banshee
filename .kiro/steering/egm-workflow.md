---
inclusion: manual
---
# Elephant-Goldfish workflow (Google EGM) in this repo

We design with an Elephant and review with Goldfish before Kiro implements.

1. Elephant: a long-context session drafts `docs/designs/<feature>.md` (feature spec, then `## Detailed Implementation Plan`). No code is written in this session.
2. Goldfish: fresh sessions with no conversation history review the document with EGM personas from github.com/google/elephant-goldfish-model (`agents/comprehension.md`, `agents/design_critic.md`, `agents/implementation_readiness.md`). Reports go to `docs/egm/`.
3. Resolve: each finding is marked FIX, CONTEST, or DECLINE in `docs/egm/resolution.md`, and the fixes are folded into the Kiro spec in `.kiro/specs/`.
4. Kiro implements the spec tasks. Hooks run the tests after each task and after every save under `core/`.

When asked to change behavior, update the design doc and the Kiro spec first, then the code.
