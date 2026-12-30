import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Effect, Schema } from "effect";
import { runCommand } from "../lib/command.ts";

const OPEN_TIMEOUT_MS = 10_000;

class UnsupportedPlatform extends Schema.TaggedError<UnsupportedPlatform>()("UnsupportedPlatform", {
  platform: Schema.String,
}) {
  override get message(): string {
    return `/zed does not support ${this.platform}`;
  }
}

class ZedLaunchFailed extends Schema.TaggedError<ZedLaunchFailed>()("ZedLaunchFailed", {
  command: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `Could not open Zed with ${this.command} (${this.reason})`;
  }
}

type ZedLaunch = {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
};

function zedLaunch(platform: string, cwd: string): Effect.Effect<ZedLaunch, UnsupportedPlatform> {
  switch (platform) {
    case "darwin":
      return Effect.succeed({ command: "open", args: ["-a", "Zed", cwd] });
    case "linux":
      return Effect.succeed({ command: "zeditor", args: [cwd] });
    default:
      return Effect.fail(new UnsupportedPlatform({ platform }));
  }
}

const openInZed = Effect.fn("openInZed")(function* (pi: ExtensionAPI, cwd: string) {
  const { command, args } = yield* zedLaunch(process.platform, cwd);
  yield* runCommand(pi, command, args, { timeout: OPEN_TIMEOUT_MS }).pipe(
    Effect.mapError((error) => new ZedLaunchFailed({ command, reason: error.ending })),
  );
});

/** Register `/zed`, which opens the session's working directory in Zed. omp loads this too. */
export default function registerZedCommand(pi: ExtensionAPI): void {
  pi.registerCommand("zed", {
    description: "Open the current project in Zed",
    handler: (_args, ctx) =>
      openInZed(pi, ctx.cwd).pipe(
        Effect.match({
          onSuccess: () => ctx.ui.notify(`Opened ${ctx.cwd} in Zed`, "info"),
          onFailure: (error) => ctx.ui.notify(error.message, "error"),
        }),
        Effect.runPromise,
      ),
  });
}
