---
description: Build a task, then have an independent model review it blind
argument-hint: "<task>"
---
Task: $ARGUMENTS

You plan, write and fix the code. If the task is empty, ask for it. Use the
current main session as builder; if not on pi-claude-cli/claude-opus-5-6,
stop and ask me to switch. SCRIPT is ~/.pi/agent/scripts/blind-review-packet.sh.

1. BRIEF
   - Inspect the repo. Ask only about choices that materially change the result.
   - Use `mktemp -d` outside the repo. Write brief.md there with Goal, numbered
     testable Acceptance criteria, Constraints, and Out of scope. Include no
     design reasoning, model, agent, author or review information.
   - Before editing the repo run `SCRIPT snapshot`. Keep its tree ID as BASE
     for the entire run. Preserve existing changes.

2. BUILD
   - Implement only the brief. Add or update tests for changed behavior.
   - Name no AI model, author or review in code, comments, tests or filenames.
   - Run project tests, lint and type checks. Fix regressions before review.
   - For docs, comments or formatting only, skip to step 6 as NOT REVIEWED.

3. BLIND REVIEW
   - Run `SCRIPT packet BASE <brief path>` and record its size. On a leak
     warning remove the offending line and regenerate unless legitimate product
     code. Stop on script failure. Never reuse an old packet for changed code.
   - Call `subagent` once in single mode with `agent: "blind-reviewer"`,
     `context: "fresh"`, `async: false`, `options: {"agentScope":"user"}`
     and exactly this task, replacing only the absolute packet path:

     Review the packet at <packet path>. Follow your output format.

   - Never fork, resume, steer, chain, or add any summary, reasoning, doubts,
     or previous findings. Expect openai-codex/gpt-6.3-astra, a VERDICT line
     (APPROVE or CHANGES), Findings, Requirements and Blindness sections.
     On failure, wrong model or invalid format retry once with a fresh child.
     If that fails stop and report it. Failure never counts as approval.

4. TRIAGE
   - Verify every finding against the code. ACCEPT real in-scope issues.
     REJECT incorrect, far-fetched or out-of-scope findings only with evidence
     (file and line, test or command output). Intent is not evidence.
   - ASK me before rejecting a BLOCKER or deciding a product question.
     Report every finding; defer MINORs unless the fix is trivial.

5. FIX AND REPEAT
   - Apply the smallest fixes, rerun checks. Stop and ask if fixes grow the
     diff substantially. Repeat step 3 on changed behavior with a new packet
     and new reviewer. Limit 3 reviews (5 for security, permissions, data loss
     or concurrency). Reaching the limit is not approval.

6. REPORT
   - APPROVED, NOT APPROVED or NOT REVIEWED. APPROVED requires passing checks
     and review of the current code with no open BLOCKER or MAJOR. Note any
     rejected BLOCKER or MAJOR beside the result.
   - Quote the last verdict verbatim. Summarize changes and checks. List every
     finding as accepted, rejected (with evidence), or deferred. Include review
     count, first and last diff sizes and any blindness leaks.
   - No commit, push or PR unless requested. Include the verdict and rejected
     findings in any requested PR description.
