// PreToolUse (Bash): refuse `git worktree add`, with secret-guard's rule, so agents use
// `git wt add`. The rest of secret-guard is not wired into Claude Code.
// Exit 2 blocks the call and shows stderr to the model.
import { riskyBash, WORKTREE_ADD } from "../../.config/secret-guard/guard.ts";

const { tool_input, cwd } = await Bun.stdin.json();
if (riskyBash(String(tool_input?.command ?? ""), cwd ?? process.cwd())?.reason === WORKTREE_ADD) {
	console.error(`BLOCKED: this ${WORKTREE_ADD}.`);
	process.exit(2);
}
