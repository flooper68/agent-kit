# Upgrading the agents

Once a month, or when an agent's program changes in a way that shows. The
agents change under us more than anything else in this code.

1. On a branch `chore/0.x-agent-upgrade`, update the Claude Agent SDK and the
   other dependencies that talk to an agent. Note the versions of the Codex and
   Antigravity programs on the machine; do not change their settings.
2. Run `bun run check`. Read the release notes of each update for changed
   messages or options.
3. Re-record the fixtures whose messages changed, and fix the mapping until the
   fixture tests pass.
4. One short live turn per agent on a development service, as
   [develop.md](develop.md#real-agent-turns) says.
5. `bun audit`. Fix what is high or critical, or write why not.
6. One pull request, `chore(deps): agent upgrade <month>`, listing the versions
   before and after and what the live turns showed.
