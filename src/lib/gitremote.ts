// Ask a git remote what it has, without ever asking the user to log in.
//
// GitHub answers "authenticate" rather than "not found" for a repo that was
// deleted or made private, so a plain `git ls-remote` opens a Keychain dialog
// or a username prompt that no login can satisfy. Here every credential path is
// switched off, so a dead remote fails at once and can be named.
import { probe, type RunOptions, type RunResult } from "./exec.ts"

export type RemoteState = "ok" | "gone" | "unknown"

/** git's wording when the server answered and the repo is not there for us. */
const GONE =
  /repository not found|could not read username|terminal prompts disabled|authentication failed|returned error: (401|403|404)|does not appear to be a git repository|permission denied \(publickey\)/i

/** Pure: read a `git ls-remote` result. Network trouble is "unknown", never "gone". */
export function classifyLsRemote(result: Pick<RunResult, "code" | "stderr">): RemoteState {
  if (result.code === 0) return "ok"
  return GONE.test(result.stderr) ? "gone" : "unknown"
}

/** `git ls-remote <args>` that can neither prompt nor open a Keychain dialog. */
export function lsRemote(
  args: string[],
  runProbe: (command: string[], options?: RunOptions) => Promise<RunResult> = probe,
): Promise<RunResult> {
  return runProbe(
    [
      "git",
      "-c", "credential.helper=", // clears Homebrew's system osxkeychain helper
      "-c", "core.askPass=",
      "-c", "http.lowSpeedLimit=1000",
      "-c", "http.lowSpeedTime=15",
      "ls-remote", "--quiet", ...args,
    ],
    {
      extraEnv: {
        GIT_TERMINAL_PROMPT: "0",
        GIT_ASKPASS: "",
        SSH_ASKPASS: "",
        GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=15",
      },
    },
  )
}
