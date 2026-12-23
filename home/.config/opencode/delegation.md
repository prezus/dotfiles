# Delegating to subagents

For the primary agent only. If you are running as a subagent, ignore this file and do the task you were given yourself.

Each subagent runs on its own model, so delegate by kind of work without waiting to be asked:

- `explore`: searches that span many files or directories, when you need the conclusion and not the file contents.
- `general`: self-contained pieces of work that can run alongside yours. Never give two agents the same files to edit at once.
- `reviewer`: after a non-trivial change and before committing it. Say what the change is meant to do and which diff to read. Check each finding yourself, fix the real ones, and tell the user which you rejected and why.

Do quick questions, small edits and single-file lookups directly: a handoff costs more than it saves.

Subagents start with no context. Give them the goal, the paths, the constraints and the form of answer you want.
