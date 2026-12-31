-- Bring omp back in its pane, in the same session, after the Rex server restarts.
-- omp reports `omp --restore <session file> <flags>` itself; Rex ships no rule for it.
-- Docs: https://www.superlogical.com/rex/docs/customize/resume-rules
--
-- An omp started with a flag that isn't listed here is not resumed. Left out on purpose:
--   --api-key                        Rex saves the resume command in plain text
--   --profile, --session-dir         their sessions live outside the directory trusted below
--   --untrusted-project              needs the --cwd that is dropped here
--   -p, --mode, --export, --no-session, ...   nothing to come back to

local flags = {}

local function add(rule, names)
	for name in names:gmatch("%S+") do
		flags[name] = rule
	end
end

-- What shapes a session comes back, approval mode included, as in Rex's own rules.
add("keep", [[
	--advisor --allow-home --auto-approve --external-thinking --hide-thinking
	--no-context-files --no-extensions --no-judge --no-lsp --no-prewalk --no-pty
	--no-rules --no-skills --no-spotlight --no-title --no-tools --offline --prewalk --yolo
]])
add({ "keep", values = 1 }, [[
	--add-dir --agent-name --append-system-prompt --approval-mode --config -e --extension
	--hook --max-cost --max-fps --model --models --motion --only-mcp --plugin-dir --prepaint
	--preset --prewalk-into --prompt-cache-key --provider --provider-session-id
	--service-tier --skill --skills --slow --smol --spinner-interval --system-prompt
	--system-prompt-template --thinking --tools --trusted-extension --warn-cost
]])
add({ "keep", values = "optional" }, "--plan")

-- What picks a session or starts a task doesn't: --restore does that job. Nor does --cwd:
-- omp reports its directory separately.
add("drop", "-c --continue --from-agy --from-claude --from-codex --plan-yolo")
add({ "drop", values = 1 }, "--cwd --fork --goal --plan-yolo-into --session-id")
add({ "drop", values = "optional" }, "-r --restore --resume --session")

-- omp reports its absolute path, which Rex 1.0.1 doesn't match by name.
local programs = {
	"omp",
	"/opt/homebrew/bin/omp", -- macOS: Homebrew
	os.getenv("HOME") .. "/.local/share/mise/installs/oh-my-pi/latest/omp", -- Linux: mise
}

rex.set("resume.trust.omp", {
	command = { programs, "--restore", rex.match.under("~/.omp/agent/sessions") },
	flags = flags,
})
