// The guard's promises, checked against fake secrets assembled at runtime (so the
// repo's own gitleaks hook does not flag this file).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REDACTED, commandLines, createLineMasker, excerpt, maskDeep, maskText, riskyBash, WORKTREE_ADD } from "./guard.ts";
import { digest, loadKnown, tokensOf, type ValuesFile } from "./known.ts";
import { envSecrets } from "./learn.ts";
import { draw, firstScroll, press, type State } from "./window.ts";

const githubToken = "ghp" + "_" + "a1B2c3D4e5".repeat(4);
// No known format: only masking by value can catch it.
const password = "horse" + "Battery" + "47staple";

function knownFrom(values: string[], env: NodeJS.ProcessEnv = {}) {
	const salt = "test-salt";
	const tokens = values.flatMap(tokensOf);
	const data: ValuesFile = {
		version: 1,
		salt,
		lengths: [...new Set(tokens.map((t) => t.length))],
		hashes: tokens.map((t) => digest(salt, t)),
		learnedAt: "",
	};
	const file = join(mkdtempSync(join(tmpdir(), "secret-guard-")), "values.json");
	writeFileSync(file, JSON.stringify(data));
	return loadKnown({ file, env });
}

describe("masking", () => {
	test("a known token format is masked without learning anything", () => {
		const m = maskText(`token: ${githubToken}`);
		expect(m.text).not.toContain(githubToken);
		expect(m.count).toBe(1);
	});

	test("a shapeless password is masked once learned, wherever it appears", () => {
		const known = knownFrom([password]);
		for (const text of [`login ${password}`, `"pw":"${password}"`, `it was ${password}.`, `postgres://me:${password}@db`]) {
			const m = maskText(text, { known });
			expect(m.text).not.toContain(password);
			expect(m.count).toBe(1);
		}
		expect(maskText("horseBattery is not the password", { known }).count).toBe(0);
	});

	test("the agent's secret env vars are masked; paths and op:// references are not secrets", () => {
		const known = loadKnown({ file: "/nonexistent", env: { DB_PASSWORD: password, SSH_AUTH_SOCK: "/tmp/agent.sock", API_TOKEN: "op://vault/item/field" } });
		expect(maskText(`using ${password}`, { known }).count).toBe(1);
		expect(known.size).toBe(1);
	});

	test("opaque provider blobs are left byte-for-byte intact", () => {
		const payload = {
			messages: [
				{ type: "thinking", signature: `sig${githubToken}` },
				{ type: "image", source: { type: "base64", media_type: "image/png", data: githubToken } },
				{ type: "text", text: `leaked ${githubToken}` },
			],
		};
		const m = maskDeep(payload);
		expect(m.count).toBe(1);
		expect(m.value.messages[0]).toEqual(payload.messages[0]);
		expect(m.value.messages[1]).toEqual(payload.messages[1]);
		expect(JSON.stringify(m.value.messages[2])).toContain(REDACTED);
	});

	test("class instances and byte arrays survive a masked rebuild", () => {
		class Asset {
			constructor(readonly data: Uint8Array) {}
		}
		const asset = new Asset(new Uint8Array([1, 2, 3]));
		const m = maskDeep({ parts: [{ type: "text", text: `leaked ${githubToken}` }, { type: "media", media: asset }] });
		expect(m.count).toBe(1);
		expect(m.value.parts[1]!.media).toBe(asset);
	});

	test("an unchanged payload comes back as the same object", () => {
		const payload = { a: ["nothing here"] };
		expect(maskDeep(payload).value).toBe(payload);
	});
});

describe("streamed output", () => {
	const stream = (chunks: string[], known = knownFrom([password])) => {
		const masker = createLineMasker({ known });
		const out = chunks.map((c) => masker.push(c)).join("") + masker.flush();
		return { out, count: masker.count };
	};

	test("a secret split across chunks is still masked", () => {
		const half = password.length / 2;
		const r = stream([`pw=${password.slice(0, half)}`, `${password.slice(half)}\nnext line\n`]);
		expect(r.out).not.toContain(password);
		expect(r.out).toContain("next line\n");
		expect(r.count).toBe(1);
	});

	test("a private key spanning chunks is masked as one block", () => {
		const label = "OPENSSH PRIVATE" + " KEY";
		const key = [`-----BEGIN ${label}-----`, "b3Blbn" + "NzaC1rZXktdjEAAAAA", `-----END ${label}-----`].join("\n");
		const r = stream(["before\n", key.slice(0, 50), key.slice(50), "\nafter\n"]);
		expect(r.out).toBe(`before\n${REDACTED}\nafter\n`);
	});

	test("ordinary output passes through unchanged", () => {
		const chunks = ["building…\r", "50%\r100%\n", "done"];
		expect(stream(chunks).out).toBe(chunks.join(""));
	});
});

describe("commands", () => {
	const verdict = (cmd: string) => riskyBash(cmd, "/tmp")?.action;

	test("printing a 1Password secret is blocked; injecting one is allowed", () => {
		expect(verdict("op read op://vault/item/password")).toBe("block");
		expect(verdict("op run -- ./deploy.sh")).toBeUndefined();
		expect(verdict("op read -o /tmp/x op://vault/item/password")).toBeUndefined();
	});

	test("secret managers and other terminals' screens ask first", () => {
		expect(verdict("aws secretsmanager get-secret-value --secret-id prod")).toBe("ask");
		expect(verdict("kubectl get secret db -o yaml")).toBe("ask");
		expect(verdict("kubectl describe secret db")).toBeUndefined();
		expect(verdict("rex capture -b block:123")).toBe("ask");
		expect(verdict("rex session rename x")).toBeUndefined();
	});
});

describe("1Password: flagged only when the value is printed", () => {
	const REF = "op://vault/item/password";
	const verdict = (cmd: string) => riskyBash(cmd, "/tmp")?.action;

	test.each([
		"X=$(op read REF)",
		'export API_TOKEN="$(op read REF)"; wrangler deploy',
		'curl -H "Authorization: Bearer $(op read REF)" example.com',
		'T=$(op read REF); H="Bearer $T"; curl -H "$H" example.com',
		"op read REF | docker login -u me --password-stdin",
		'T=$(op read REF); echo "$T" | docker login -u me --password-stdin',
		"op read REF > key.txt; ssh-add key.txt",
		"op read -o key.txt REF",
		"op read REF | ssh host 'cat > key.txt'",
		'ssh host "login $(op read REF)"',
		"op inject -i app.tpl | kubectl apply -f -",
		'[ -n "$(op read REF)" ] && echo present',
		"op read REF | grep -q '^sk' && echo ok",
		"op environment read abc | cut -d= -f1",
		"op environment read abc | awk -F= 'NF >= 2 {print $1}' | sort",
		"op run -- bash -c 'curl example.com | jq --arg id \"$API_TOKEN\" .name'",
		"op item get db --format json >/dev/null",
		"op run -- bash -c 'curl -H \"Bearer $API_TOKEN\" example.com'",
		"op run -- bash -c 'h=\"Bearer $API_TOKEN\"; curl -H \"$h\" example.com | jq .name'",
	])("runs: %s", (cmd) => expect(verdict(cmd.replaceAll("REF", REF))).toBeUndefined());

	test.each([
		"op read REF",
		"/opt/homebrew/bin/op read REF",
		"timeout 5 op read REF",
		"op read REF | cat",
		"op read REF | base64 | head -c 8",
		"op read REF > /dev/stderr",
		"op read -o /dev/stdout REF",
		'echo "key: $(op read REF)"',
		'cat <<< "$(op read REF)"',
		"cat <<EOF\n$(op read REF)\nEOF",
		'X=$(op read REF); echo "$X"',
		'X=$(op read REF); Y="a$X"; printf %s "$Y"',
		'X=$(op read REF); Y=$(printf %s "$X" | base64); echo "$Y"',
		'read -r X < <(op read REF); echo "$X"',
		'op read REF | while read -r l; do echo "$l"; done',
		"op read REF > key.txt; cat key.txt",
		"op read REF | tee key.txt",
		"bash -c 'op read REF'",
		'ssh host "echo $(op read REF)"',
		"op read REF | ssh host cat",
		'set -x; curl -H "$(op read REF)" example.com',
		'curl -v -H "$(op read REF)" example.com',
		"op environment read abc",
		"op environment read abc | awk -F= '{print $1, $2}'",
		"op run -- bash -c 'op read REF | sed s/a/b/'",
		"op environment secret list abc --reveal",
		"op item get db --format json",
		"OP_FORMAT=json op item get db",
		"op item get db --otp",
		"op run --no-masking -- ./deploy.sh",
	])("blocked: %s", (cmd) => expect(verdict(cmd.replaceAll("REF", REF))).toBe("block"));

	test.each([
		"op run -- env",
		"op run -- bash -c 'echo $API_TOKEN'",
		"op run -- bash -c 'echo $API_TOKEN | base64'",
		"op run -- bash -c 'h=\"Bearer $API_TOKEN\"; echo \"$h\"'",
		"op item create --category login --generate-password",
	])("asks: %s", (cmd) => expect(verdict(cmd)).toBe("ask"));

	test("a variable filled inside bash -c stays inside its own output", () => {
		expect(verdict("X=$(bash -c 'op read " + REF + "')")).toBeUndefined();
	});
});

describe("telling commands from text", () => {
	const verdict = (cmd: string) => riskyBash(cmd, "/tmp")?.action;

	test.each([
		"set -e",
		"set -euo pipefail\nnode --version",
		"env | cut -d= -f1 | sort",
		'[ -n "$GH_TOKEN" ] && echo present',
		"pwsh -Command '$tokens = $null; $password'",
		"git commit -m 'never run env; or cat .env'",
		"cat > notes.md <<'EOF'\ndon't print credentials\nenv\n$API_TOKEN\nEOF",
		"# don't stop here\necho ok",
		"grep -rn '.env' src",
		"echo .env >> .gitignore",
		"openssl x509 -in device-certificate.pem",
	])("runs without asking: %s", (cmd) => expect(verdict(cmd)).toBeUndefined());

	test.each([
		"set",
		"set | grep FOO",
		"export",
		"env 2>/dev/null",
		"set -e; env",
		"# don't stop here\nenv",
		"git commit -m \"it's $(cat .env)\"",
		"if true; then env; fi",
		"(cd /srv && printenv)",
		"bash -lc 'cd /srv; env'",
		"timeout 5 bash -c 'env'",
		"op run -- bash -c 'cd /srv; env'",
		"ssh -p 22 host 'cd /srv; cat .env'",
		"bash <<'EOF'\nenv\nEOF",
		"cat <<'EOF' | sh\nenv\nEOF",
		"cat <<EOF\n$API_TOKEN\nEOF",
		"cat <<EOF\n$(cat .env)\nEOF",
		"cat <<'EOF' > notes\ntext\nEOF\nenv",
		"cat < .env",
		"echo x > .env",
		"echo $((1 << 2)); cat .env",
		'h="Bearer $API_TOKEN"; curl -H "$h" example.com',
		"grep -e KEY .env",
		"find . -name .env -exec cat {} +",
		"cat device-private-key.pem",
	])("still asks: %s", (cmd) => expect(verdict(cmd)).toBe("ask"));
});

describe("worktrees", () => {
	test("git worktree add is refused however it is reached, git wt and text are not", () => {
		for (const command of ["git worktree add /tmp/x main", 'cd a && git -C "$R" worktree add -q --detach "$D" origin/main', "git -c a.b=c worktree add ../x", "bash -c 'git worktree add /tmp/x'"]) {
			expect(riskyBash(command, "/tmp")).toMatchObject({ action: "block", reason: WORKTREE_ADD });
		}
		for (const command of ["git wt add fix/login", "git worktree list", "git worktree remove x", "git commit -m 'git worktree add'", "rg 'git worktree add' docs"]) {
			expect(riskyBash(command, "/tmp")).toBeUndefined();
		}
	});
});

describe("administrator commands", () => {
	const reasons = (cmd: string) => riskyBash(cmd, "/tmp")?.findings?.map((f) => f.reason) ?? [];
	const ADMIN = "runs as administrator";

	test.each([
		"sudo true",
		"sudo -n sfltool dumpbtm",
		"/usr/bin/sudo -u root id",
		"env A=1 sudo id",
		"echo x | sudo tee /etc/hosts",
		"timeout 5 sudo id",
		"perl -e 'alarm 5; exec @ARGV' sudo id",
		"find . -exec sudo rm {} +",
		"bash -c 'sudo id'",
		"ssh host sudo reboot",
		"echo $(sudo id)",
		"cat <<EOF\n$(sudo id)\nEOF",
		"osascript -e 'do shell script \"id\" with administrator privileges'",
	])("asks once: %s", (cmd) => expect(reasons(cmd)).toEqual([ADMIN]));

	test.each(["sudo -k", "which sudo", "command -v sudo", "grep -rn sudo src", "git commit -m 'use sudo'", "man sudo", "ls /etc/sudoers.d"])(
		"runs without asking: %s",
		(cmd) => expect(reasons(cmd)).toEqual([]),
	);

	test("sudo's own flags do not hide what it runs", () => {
		expect(reasons("sudo -n -u root rm -rf /")).toEqual([ADMIN, "recursively deletes a home, root, parent or .git directory"]);
		expect(riskyBash("sudo -n op read op://v/i/p", "/tmp")?.action).toBe("block");
	});
});

describe("showing a command", () => {
	const lines = (cmd: string) => commandLines(cmd, riskyBash(cmd, "/tmp")?.findings);
	const risky = (cmd: string) => lines(cmd).filter((l) => l.risky).map((l) => l.number);

	test("marks the lines that ask, and only those", () => {
		expect(risky("cd /srv\nsudo id; ls\necho done\ncat .env")).toEqual([2, 4]);
		expect(risky("ls\nsudo cp a \\\n  b\nls")).toEqual([2, 3]);
		expect(risky("cat <<EOF\nhello\n$(sudo id)\nEOF\nls")).toEqual([3]);
	});

	test("a long command is cut down to them, and says how much is missing", () => {
		const cmd = [...Array(10).fill("ls"), "sudo id", ...Array(5).fill("ls")].join("\n");
		expect(excerpt(lines(cmd)).map((l) => (typeof l === "number" ? -l : l.number))).toEqual([-9, 10, 11, 12, -4]);
	});

	test("control characters cannot rewrite the prompt", () => {
		expect(lines("sudo id \x1b[2K\r# \u202eharmless")[0]!.text).toBe("sudo id \\u{1b}[2K\\u{d}# \\u{202e}harmless");
	});
});

describe("the approval window", () => {
	const request = (cmd: string) => ({ agent: "pi", cwd: "/srv", reasons: ["runs as administrator"], lines: commandLines(cmd, riskyBash(cmd, "/tmp")?.findings) });
	const start: State = { choice: "block", scroll: 0 };
	const plain = (rows: string[]) => rows.map((r) => Bun.stripANSI(r));

	test("only moving to Allow, or clicking it, approves", () => {
		const screen = draw(request("sudo id"), start, 80, 24);
		const allow = screen.buttons.find((b) => b.answer === "allow")!;
		const click = (x: number, y: number) => press(`\x1b[<0;${x};${y}M`, start, screen);
		expect(press("\r", start, screen)).toBe("block");
		expect(press("yes allow a", start, screen)).toEqual(start);
		expect(press("\x1b", start, screen)).toBe("block");
		expect(press("\x1b[C\r", start, screen)).toBe("allow");
		expect(click(allow.from, screen.buttonRow)).toBe("allow");
		expect(click(allow.from, screen.buttonRow - 1)).toEqual(start);
		expect(plain(screen.rows)[screen.buttonRow - 1]!.slice(allow.from - 1, allow.to)).toContain("Allow once");
	});

	test("the whole command can be read, and it fits the window", () => {
		const cmd = [...Array(40).keys()].map((i) => `echo ${i} ${"x".repeat(i * 4)}`).join("\n") + "\nsudo id";
		const seen = new Map<number, string>();
		const { maxScroll } = draw(request(cmd), start, 60, 20);
		for (let scroll = 0; scroll <= maxScroll; scroll++) {
			const { rows } = draw(request(cmd), { ...start, scroll }, 60, 20);
			expect(rows.length).toBeLessThanOrEqual(20);
			for (const row of plain(rows)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(60);
			plain(rows).filter((row) => row.startsWith("  │")).forEach((row, i) => seen.set(scroll + i, row));
		}
		const text = [...seen.values()].join("").replace(/[^x]/g, "").length;
		expect(text).toBe(cmd.replace(/[^x]/g, "").length);
	});

	test("it opens with the risky line in view", () => {
		const long = request("ls\n".repeat(50) + "sudo id");
		const { rows } = draw(long, { ...start, scroll: firstScroll(long, 80) }, 80, 24);
		expect(plain(rows).some((r) => r.includes("▶ 51 │ sudo id"))).toBe(true);
	});
});

describe("learning from .env files", () => {
	test("takes secret-named values and URL passwords, skips config and references", () => {
		const text = [
			"NODE_ENV=production",
			`DB_PASSWORD="${password}"`,
			`DATABASE_URL=postgres://app:${password}x@db:5432/app`,
			"API_KEY=op://vault/item/key",
			"export SHORT_TOKEN=abc",
		].join("\n");
		expect(envSecrets(text)).toEqual([password, `${password}x`]);
	});
});
