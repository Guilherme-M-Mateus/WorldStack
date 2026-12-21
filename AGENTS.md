# Agent skills

## Always active

- **Ponytail** (`ponytail`): apply its smallest complete solution approach to every coding task. Default to `full`; switch levels only when the user requests it. Follow the skill's validation, security, and quality requirements.
- **Graphify** (`graphify`): consult its guidance for codebase, architecture, and project content questions. Use an existing `graphify-out/graph.json` when it can answer the question. After modifying code files in a session, run `graphify update .` before finishing to keep `graphify-out/` current (AST-only, no API cost). A full rebuild (`/graphify`) still needs the user's command; do not install dependencies just because this skill is active.

## Explicit command only

Keep these installed skills dormant unless the user directly invokes the named skill or command:

- **Impeccable**: only on `/impeccable` or an explicit request to use Impeccable.
- **Handoff**: only on `/handoff` or an explicit request to use the handoff skill. Install only the handoff skill from Matt Pocock's repository.
- **Humanizer**: only on `/humanizer` or an explicit request to use Humanizer.

Do not invoke these three based only on the task being about design, transferring work, or polishing prose. The user's direct command controls activation.
