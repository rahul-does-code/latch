export type Tone = "paper" | "mist" | "amber";

export type Chunk = { t: string; tone: Tone };

export type Entry =
  | { kind: "cmd"; prompt: string; text: string }
  | { kind: "out"; chunks: Chunk[] };

export type Dir = { kind: "dir"; children: Record<string, Node> };
export type FileNode = { kind: "file"; content: string };
export type Node = Dir | FileNode;

export type RunResult = {
  fs: Dir;
  cwd: string;
  entries: Entry[];
  clear?: boolean;
  ok: boolean;
};

export const HOME = "/Users/studio";

const COMMANDS = [
  "caffeinate",
  "cat",
  "cd",
  "clear",
  "date",
  "echo",
  "exit",
  "git",
  "help",
  "history",
  "hostname",
  "latch",
  "ls",
  "mkdir",
  "open",
  "ps",
  "pwd",
  "rm",
  "sw_vers",
  "touch",
  "uname",
  "uptime",
  "whoami",
];

const GIT = ["branch", "diff", "log", "status"];

const dir = (children: Record<string, Node> = {}): Dir => ({
  kind: "dir",
  children,
});

const file = (content: string): FileNode => ({ kind: "file", content });

export function createFs(): Dir {
  return dir({
    Users: dir({
      studio: dir({
        Desktop: dir(),
        Documents: dir({
          "notes.txt": file(
            "Latch\n\nPhone shell for the Mac on the desk.\nThe session stays up while your Mac is awake.\n\nPairing\n1. Run latch connect on the Mac\n2. Scan the QR in Terminal\n3. Type the 6-digit code\n4. Add the page to the Home Screen\n",
          ),
        }),
        Downloads: dir({
          "latch-pair.log": file("status paired\nmac MacBook-Pro.local\n"),
        }),
        Projects: dir({
          latch: dir({
            ".git": dir(),
            "README.md": file(
              "# Latch\n\nA phone terminal for your Mac.\nStays connected while your Mac is awake.\n\nRun latch connect, scan, enter the code.\n",
            ),
            "package.json": file(
              '{\n  "name": "latch",\n  "private": true,\n  "scripts": {\n    "start": "node bin/latch.js"\n  }\n}\n',
            ),
            src: dir({
              "index.ts": file(
                'export const host = "MacBook-Pro.local";\nexport const port = 8787;\n',
              ),
            }),
          }),
          site: dir({
            "index.html": file("<!doctype html>\n<title>studio</title>\n<p>hello</p>\n"),
          }),
        }),
        ".zshrc": file("export EDITOR=nano\n# Latch phone session uses zsh\n"),
      }),
    }),
  });
}

export function line(text: string, tone: Tone = "paper"): Entry {
  return {
    kind: "out",
    chunks: [{ t: text.endsWith("\n") ? text : `${text}\n`, tone }],
  };
}

export function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

export function resolvePath(cwd: string, input: string): string {
  if (input === "~" || input.startsWith("~/")) {
    return normalize(HOME + input.slice(1));
  }
  if (input.startsWith("/")) return normalize(input);
  return normalize(`${cwd}/${input}`);
}

export function prettyCwd(cwd: string): string {
  if (cwd === HOME) return "~";
  if (cwd.startsWith(`${HOME}/`)) return `~${cwd.slice(HOME.length)}`;
  return cwd;
}

export function promptFor(cwd: string): string {
  return `studio@MacBook-Pro ${prettyCwd(cwd)} %`;
}

export function shortPrompt(cwd: string): string {
  const pretty = prettyCwd(cwd);
  if (pretty === "~") return "~ %";
  const base = pretty.slice(pretty.lastIndexOf("/") + 1);
  return `${base} %`;
}

export function getNode(root: Dir, path: string): Node | null {
  const norm = normalize(path);
  if (norm === "/") return root;
  let cur: Node = root;
  for (const part of norm.split("/").filter(Boolean)) {
    if (cur.kind !== "dir") return null;
    const next: Node | undefined = cur.children[part];
    if (!next) return null;
    cur = next;
  }
  return cur;
}

export function tokenize(input: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (const c of input) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === " " || c === "\t") {
      if (cur) {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

export function splitSteps(input: string): { cmd: string; stopOnFail: boolean }[] {
  const steps: { cmd: string; stopOnFail: boolean }[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (c === "&" && input[i + 1] === "&") {
      if (cur.trim()) steps.push({ cmd: cur.trim(), stopOnFail: true });
      cur = "";
      i += 1;
      continue;
    }
    if (c === ";") {
      if (cur.trim()) steps.push({ cmd: cur.trim(), stopOnFail: false });
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) steps.push({ cmd: cur.trim(), stopOnFail: true });
  return steps;
}

function metaError(cmd: string): string | null {
  let quote: string | null = null;
  for (const c of cmd) {
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "|") return "Pipes aren't in the phone session. Run one command at a time.";
    if (c === ">" || c === "<") {
      return "Redirection stays on the Mac. This phone session only runs commands.";
    }
  }
  return null;
}

function flagsOf(args: string[]) {
  const flags = new Set<string>();
  const rest: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("-") && arg !== "-" && !arg.startsWith("--")) {
      for (const ch of arg.slice(1)) flags.add(ch);
    } else if (arg.startsWith("--")) {
      flags.add(arg.slice(2));
    } else rest.push(arg);
  }
  return { flags, rest };
}

function gitRoot(root: Dir, cwd: string): string | null {
  let cur = normalize(cwd);
  for (;;) {
    const node = getNode(root, `${cur}/.git`);
    if (node?.kind === "dir") return cur;
    if (cur === "/") return null;
    const parent = cur.slice(0, cur.lastIndexOf("/")) || "/";
    if (parent === cur) return null;
    cur = parent;
  }
}

function listChunks(entries: { name: string; dir: boolean }[], long: boolean): Entry | null {
  if (!entries.length) return null;
  const chunks: Chunk[] = [];
  for (const entry of entries) {
    if (long) {
      chunks.push({
        t: entry.dir ? "drwxr-xr-x  " : "-rw-r--r--  ",
        tone: "mist",
      });
    }
    chunks.push({
      t: `${entry.name}${entry.dir ? "/" : ""}`,
      tone: entry.dir ? "amber" : "paper",
    });
    chunks.push({ t: "\n", tone: "paper" });
  }
  return { kind: "out", chunks };
}

function commonPrefix(words: string[]): string {
  if (!words.length) return "";
  let prefix = words[0] ?? "";
  for (const word of words) {
    while (!word.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix;
}

export function completeLine(
  lineText: string,
  cwd: string,
  root: Dir,
): { line: string; hint: string } {
  if (/['"]/.test(lineText)) return { line: lineText, hint: "" };
  const endsSpace = /\s$/.test(lineText);
  const tokens = lineText.trim().length ? lineText.trim().split(/\s+/) : [];
  const join = (parts: string[]) => parts.join(" ");

  if (!endsSpace && tokens.length <= 1) {
    const prefix = tokens[0] ?? "";
    if (!prefix) return { line: lineText, hint: "" };
    const matches = COMMANDS.filter((cmd) => cmd.startsWith(prefix));
    if (!matches.length) return { line: lineText, hint: "" };
    if (matches.length === 1) return { line: `${matches[0]} `, hint: "" };
    const shared = commonPrefix(matches);
    const hint = matches.join("  ");
    if (shared.length > prefix.length) return { line: shared, hint };
    return { line: lineText, hint };
  }

  const completingGit =
    tokens[0] === "git" && (endsSpace ? tokens.length === 1 : tokens.length === 2);
  if (completingGit) {
    const prefix = endsSpace ? "" : (tokens[1] ?? "");
    const matches = GIT.filter((cmd) => cmd.startsWith(prefix));
    if (!matches.length) return { line: lineText, hint: "" };
    if (matches.length === 1) return { line: `git ${matches[0]} `, hint: "" };
    const shared = commonPrefix(matches);
    const hint = matches.join("  ");
    if (shared.length > prefix.length) return { line: `git ${shared}`, hint };
    return { line: lineText, hint };
  }

  const prefix = endsSpace ? "" : (tokens[tokens.length - 1] ?? "");
  const head = endsSpace ? tokens : tokens.slice(0, -1);
  const slash = prefix.lastIndexOf("/");
  const dirPart = slash >= 0 ? prefix.slice(0, slash + 1) : "";
  const namePrefix = slash >= 0 ? prefix.slice(slash + 1) : prefix;
  const dirPath = dirPart ? resolvePath(cwd, dirPart) : cwd;
  const node = getNode(root, dirPath);
  if (!node || node.kind !== "dir") return { line: lineText, hint: "" };

  const names = Object.keys(node.children)
    .filter(
      (name) =>
        (namePrefix.startsWith(".") || !name.startsWith(".")) && name.startsWith(namePrefix),
    )
    .sort();
  if (!names.length) return { line: lineText, hint: "" };

  const format = (name: string) => {
    const child = node.children[name];
    const full = `${dirPart}${name}`;
    return child?.kind === "dir" ? `${full}/` : `${full} `;
  };

  if (names.length === 1) {
    return { line: join([...head, format(names[0] ?? "")]), hint: "" };
  }

  const shared = commonPrefix(names);
  const completed = shared.length > namePrefix.length ? `${dirPart}${shared}` : prefix;
  const hint = names
    .map((name) => (node.children[name]?.kind === "dir" ? `${name}/` : name))
    .join("  ");
  return { line: completed ? join([...head, completed]) : join(head) || lineText, hint };
}

function fail(fs: Dir, cwd: string, text: string): RunResult {
  return { fs, cwd, entries: [line(text, "amber")], ok: false };
}

export function runOne(cmd: string, fs: Dir, cwd: string, history: string[]): RunResult {
  const blocked = metaError(cmd);
  if (blocked) return fail(fs, cwd, blocked);
  const argv = tokenize(cmd);
  const bin = argv[0];
  if (!bin) return { fs, cwd, entries: [], ok: true };
  const args = argv.slice(1);

  switch (bin) {
    case "help":
      return {
        fs,
        cwd,
        ok: true,
        entries: [
          {
            kind: "out",
            chunks: [
              { t: "Phone session for MacBook Pro. Live while the lid is open.\n\n", tone: "mist" },
              { t: "ls", tone: "amber" },
              { t: " cd", tone: "amber" },
              { t: " cat", tone: "amber" },
              { t: " pwd", tone: "amber" },
              { t: " echo\n", tone: "amber" },
              { t: "mkdir", tone: "amber" },
              { t: " touch", tone: "amber" },
              { t: " rm", tone: "amber" },
              { t: " open", tone: "amber" },
              { t: " git\n", tone: "amber" },
              { t: "clear", tone: "amber" },
              { t: " history", tone: "amber" },
              { t: " date", tone: "amber" },
              { t: " uptime\n", tone: "amber" },
              { t: "whoami", tone: "amber" },
              { t: " hostname", tone: "amber" },
              { t: " uname", tone: "amber" },
              { t: " sw_vers\n", tone: "amber" },
              { t: "caffeinate", tone: "amber" },
              { t: " latch", tone: "amber" },
              { t: " help\n\n", tone: "amber" },
              { t: "Tab completes. Ctrl then C cancels the line.\n", tone: "mist" },
            ],
          },
        ],
      };
    case "clear":
      return { fs, cwd, entries: [], clear: true, ok: true };
    case "pwd":
      return { fs, cwd, entries: [line(cwd)], ok: true };
    case "whoami":
      return { fs, cwd, entries: [line("studio")], ok: true };
    case "hostname":
      return { fs, cwd, entries: [line("MacBook-Pro.local")], ok: true };
    case "date":
      return { fs, cwd, entries: [line(new Date().toString())], ok: true };
    case "uname": {
      const full = args.includes("-a");
      const text = full
        ? "Darwin MacBook-Pro.local 24.6.0 Darwin Kernel Version 24.6.0 arm64"
        : "Darwin";
      return { fs, cwd, entries: [line(text)], ok: true };
    }
    case "sw_vers":
      return {
        fs,
        cwd,
        ok: true,
        entries: [line("ProductName:    macOS\nProductVersion: 15.6\nBuildVersion:   24G84")],
      };
    case "uptime":
      return {
        fs,
        cwd,
        ok: true,
        entries: [line("up 4 days, 1 user, load 0.42 0.31 0.28\nlid: open")],
      };
    case "ps":
      return {
        fs,
        cwd,
        ok: true,
        entries: [line("PID   COMMAND\n412   WindowServer\n880   Terminal\n1204  latch")],
      };
    case "history": {
      const rows = history.map((item, index) => `${String(index + 1).padStart(4, " ")}  ${item}`);
      return { fs, cwd, entries: [line(rows.join("\n") || "history: empty")], ok: true };
    }
    case "caffeinate":
      return {
        fs,
        cwd,
        ok: true,
        entries: [line("Already awake. Latch holds the session while the lid is open.")],
      };
    case "latch":
      return {
        fs,
        cwd,
        ok: true,
        entries: [
          line("Latch 0.9\nhost   MacBook Pro\nuser   studio\nlid    open\nphone  paired"),
        ],
      };
    case "exit":
      return {
        fs,
        cwd,
        ok: true,
        entries: [
          line(
            "This phone session stays up while the Mac is open. Close the lid from the session menu, or forget the Mac to unpair.",
            "mist",
          ),
        ],
      };
    case "echo": {
      const { flags, rest } = flagsOf(args);
      const text = rest.join(" ");
      return { fs, cwd, entries: [line(flags.has("n") ? text : text)], ok: true };
    }
    case "cd": {
      const target = args[0] && args[0] !== "~" ? args[0] : "~";
      if (target === "-") return fail(fs, cwd, "cd: no previous directory in this session");
      const next = resolvePath(cwd, target);
      const node = getNode(fs, next);
      if (!node) return fail(fs, cwd, `cd: no such file or directory: ${args[0] ?? "~"}`);
      if (node.kind !== "dir") return fail(fs, cwd, `cd: not a directory: ${args[0]}`);
      return { fs, cwd: next, entries: [], ok: true };
    }
    case "ls": {
      const { flags, rest } = flagsOf(args);
      const paths = rest.length ? rest : ["."];
      const entries: Entry[] = [];
      let ok = true;
      for (const path of paths) {
        const full = resolvePath(cwd, path);
        const node = getNode(fs, full);
        if (!node) {
          ok = false;
          entries.push(line(`ls: ${path}: no such file or directory`, "amber"));
          continue;
        }
        if (node.kind === "file") {
          entries.push(line(path));
          continue;
        }
        if (paths.length > 1) entries.push(line(`${path}:`, "mist"));
        const names = Object.entries(node.children)
          .filter(([name]) => flags.has("a") || !name.startsWith("."))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, child]) => ({ name, dir: child.kind === "dir" }));
        const listed = listChunks(names, flags.has("l"));
        if (listed) entries.push(listed);
      }
      return { fs, cwd, entries, ok };
    }
    case "cat": {
      if (!args.length) return fail(fs, cwd, "cat: missing file");
      const entries: Entry[] = [];
      let ok = true;
      for (const path of args) {
        const node = getNode(fs, resolvePath(cwd, path));
        if (!node) {
          ok = false;
          entries.push(line(`cat: ${path}: no such file or directory`, "amber"));
        } else if (node.kind === "dir") {
          ok = false;
          entries.push(line(`cat: ${path}: is a directory`, "amber"));
        } else entries.push(line(node.content.replace(/\n$/, "")));
      }
      return { fs, cwd, entries, ok };
    }
    case "mkdir":
    case "touch":
    case "rm": {
      const { flags, rest } = flagsOf(args);
      if (!rest.length) return fail(fs, cwd, `${bin}: missing operand`);
      const next = structuredClone(fs);
      const entries: Entry[] = [];
      let ok = true;
      for (const path of rest) {
        const full = resolvePath(cwd, path);
        if (bin === "mkdir") {
          if (getNode(next, full)) {
            ok = false;
            entries.push(line(`mkdir: ${path}: file exists`, "amber"));
            continue;
          }
          const parentPath = full.slice(0, full.lastIndexOf("/")) || "/";
          const parent = getNode(next, parentPath);
          if (!parent || parent.kind !== "dir") {
            if (!flags.has("p")) {
              ok = false;
              entries.push(line(`mkdir: ${path}: no such file or directory`, "amber"));
              continue;
            }
          }
          const parts = full.split("/").filter(Boolean);
          let cur = next;
          let bad = false;
          for (const part of parts) {
            const child = cur.children[part];
            if (!child) {
              const created = dir();
              cur.children[part] = created;
              cur = created;
            } else if (child.kind === "dir") cur = child;
            else {
              bad = true;
              ok = false;
              entries.push(line(`mkdir: ${path}: not a directory`, "amber"));
              break;
            }
          }
          if (bad) continue;
        } else if (bin === "touch") {
          const existing = getNode(next, full);
          if (existing?.kind === "dir") {
            ok = false;
            entries.push(line(`touch: ${path}: is a directory`, "amber"));
            continue;
          }
          if (existing?.kind === "file") continue;
          const parentPath = full.slice(0, full.lastIndexOf("/")) || "/";
          const parent = getNode(next, parentPath);
          const name = full.slice(full.lastIndexOf("/") + 1);
          if (!parent || parent.kind !== "dir" || !name) {
            ok = false;
            entries.push(line(`touch: ${path}: no such file or directory`, "amber"));
            continue;
          }
          parent.children[name] = file("");
        } else {
          const existing = getNode(next, full);
          if (!existing) {
            ok = false;
            entries.push(line(`rm: ${path}: no such file or directory`, "amber"));
            continue;
          }
          if (existing.kind === "dir") {
            ok = false;
            entries.push(line(`rm: ${path}: is a directory`, "amber"));
            continue;
          }
          const parentPath = full.slice(0, full.lastIndexOf("/")) || "/";
          const parent = getNode(next, parentPath);
          const name = full.slice(full.lastIndexOf("/") + 1);
          if (parent?.kind === "dir") delete parent.children[name];
        }
      }
      return { fs: ok || entries.length ? next : fs, cwd, entries, ok };
    }
    case "open": {
      const target = args[0] ?? ".";
      const full = resolvePath(cwd, target);
      const node = getNode(fs, full);
      if (!node) return fail(fs, cwd, `open: ${target}: no such file or directory`);
      const label = target === "." ? "Finder" : target;
      return {
        fs,
        cwd,
        ok: true,
        entries: [line(`Sent to the Mac display: ${label}`)],
      };
    }
    case "git": {
      const sub = args[0] ?? "";
      const repo = gitRoot(fs, cwd);
      if (!repo) return fail(fs, cwd, "fatal: not a git repository");
      if (sub === "status") {
        return {
          fs,
          cwd,
          ok: true,
          entries: [
            line(
              "On branch main\nChanges not staged for commit:\n  modified:   README.md\n\nno changes added to commit",
            ),
          ],
        };
      }
      if (sub === "diff") {
        return {
          fs,
          cwd,
          ok: true,
          entries: [
            line(
              "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,3 +1,4 @@\n # Latch\n \n A phone terminal for your Mac.\n+Stays connected while the lid is open.",
            ),
          ],
        };
      }
      if (sub === "log") {
        return {
          fs,
          cwd,
          ok: true,
          entries: [line("a1c0ff  Phone shell notes\n3b19aa  Start Latch")],
        };
      }
      if (sub === "branch") {
        return { fs, cwd, entries: [line("* main")], ok: true };
      }
      return fail(
        fs,
        cwd,
        "git: try status, diff, log, or branch",
      );
    }
    default:
      return fail(fs, cwd, `zsh: command not found: ${bin}`);
  }
}

export function runLine(raw: string, fs: Dir, cwd: string, history: string[]): RunResult & { history: string[] } {
  const steps = splitSteps(raw);
  const withCurrent = [...history, raw].slice(-50);
  let nextFs = fs;
  let nextCwd = cwd;
  const entries: Entry[] = [];
  let cleared = false;
  let ok = true;
  for (const step of steps) {
    const result = runOne(step.cmd, nextFs, nextCwd, withCurrent);
    nextFs = result.fs;
    nextCwd = result.cwd;
    ok = result.ok;
    if (result.clear) {
      cleared = true;
      break;
    }
    entries.push(...result.entries);
    if (!result.ok && step.stopOnFail) break;
  }
  return {
    fs: nextFs,
    cwd: nextCwd,
    entries,
    clear: cleared,
    ok,
    history: withCurrent,
  };
}
