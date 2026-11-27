import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Laptop, Share } from "lucide-react";
import { Sheet, Tap } from "@/components/latch/chrome";
import { cn } from "@/lib/cn";
import { useLatch, type FontSize } from "@/lib/latch-store";
import { completeLine, shortPrompt, type Chunk } from "@/lib/shell";

const TONES: Record<Chunk["tone"], string> = {
  paper: "text-paper",
  mist: "text-mist",
  amber: "text-amber",
};

const FONTS: FontSize[] = ["sm", "md", "lg"];

export function TerminalScreen() {
  const entries = useLatch((state) => state.entries);
  const cwd = useLatch((state) => state.cwd);
  const fs = useLatch((state) => state.fs);
  const history = useLatch((state) => state.history);
  const macOpen = useLatch((state) => state.macOpen);
  const homeSheet = useLatch((state) => state.homeSheet);
  const font = useLatch((state) => state.font);
  const run = useLatch((state) => state.run);
  const clearOutput = useLatch((state) => state.clearOutput);
  const note = useLatch((state) => state.note);
  const cancelLine = useLatch((state) => state.cancelLine);
  const setMacOpen = useLatch((state) => state.setMacOpen);
  const setHomeSheet = useLatch((state) => state.setHomeSheet);
  const setFont = useLatch((state) => state.setFont);
  const forget = useLatch((state) => state.forget);

  const [draft, setDraft] = useState("");
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const [ctrl, setCtrl] = useState(false);
  const [hint, setHint] = useState("");
  const [machine, setMachine] = useState(false);
  const [armForget, setArmForget] = useState(false);
  const [standalone, setStandalone] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const ios = "standalone" in navigator && Boolean((navigator as { standalone?: boolean }).standalone);
    setStandalone(media.matches || ios);
    if (media.matches || ios) setHomeSheet(false);
  }, [setHomeSheet]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries, hint]);

  useEffect(() => {
    if (!macOpen || homeSheet || machine) return;
    inputRef.current?.focus();
  }, [macOpen, homeSheet, machine]);

  function place(pos: number) {
    requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(pos, pos);
    });
  }

  function insert(text: string) {
    const node = inputRef.current;
    const start = node?.selectionStart ?? draft.length;
    const end = node?.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + text + draft.slice(end);
    setDraft(next);
    setHistIdx(null);
    place(start + text.length);
  }

  function backspace() {
    const node = inputRef.current;
    const start = node?.selectionStart ?? draft.length;
    const end = node?.selectionEnd ?? draft.length;
    if (start !== end) {
      setDraft(draft.slice(0, start) + draft.slice(end));
      place(start);
      return;
    }
    if (start === 0) return;
    setDraft(draft.slice(0, start - 1) + draft.slice(start));
    place(start - 1);
  }

  function nudge(dir: number) {
    const node = inputRef.current;
    const pos = (node?.selectionStart ?? draft.length) + dir;
    place(Math.max(0, Math.min(draft.length, pos)));
  }

  function earlier() {
    if (!history.length) return;
    const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1);
    setHistIdx(next);
    setDraft(history[next] ?? "");
  }

  function later() {
    if (histIdx === null) return;
    if (histIdx >= history.length - 1) {
      setHistIdx(null);
      setDraft("");
      return;
    }
    const next = histIdx + 1;
    setHistIdx(next);
    setDraft(history[next] ?? "");
  }

  function submit(raw = draft) {
    run(raw);
    setDraft("");
    setHint("");
    setHistIdx(null);
    setCtrl(false);
  }

  function doComplete() {
    const result = completeLine(draft, cwd, fs);
    setDraft(result.line);
    setHint(result.hint);
    place(result.line.length);
  }

  function doCtrl(key: string) {
    setCtrl(false);
    if (key === "c") {
      cancelLine(draft);
      setDraft("");
      setHistIdx(null);
      return;
    }
    if (key === "l") {
      clearOutput();
      return;
    }
    if (key === "u") {
      setDraft("");
      return;
    }
    if (key === "w") {
      setDraft((value) => value.replace(/\s*\S+\s*$/, ""));
      return;
    }
    if (key === "a") {
      place(0);
      return;
    }
    if (key === "e") {
      place(draft.length);
      return;
    }
    if (key === "d" && draft === "") {
      note("Forget this Mac removes the local session; revoke access on the Mac.");
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      earlier();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      later();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      doComplete();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setCtrl(false);
      setDraft("");
      return;
    }
    if ((event.ctrlKey || ctrl) && event.key.length === 1) {
      const key = event.key.toLowerCase();
      if ("cluwaed".includes(key)) {
        event.preventDefault();
        doCtrl(key);
      } else if (ctrl) setCtrl(false);
    }
  }

  const editKeys = ctrl
    ? [
        { id: "c", label: "^C", labelText: "Cancel line", run: () => doCtrl("c") },
        { id: "l", label: "^L", labelText: "Clear screen", run: () => doCtrl("l") },
        { id: "u", label: "^U", labelText: "Clear line", run: () => doCtrl("u") },
        { id: "w", label: "^W", labelText: "Delete word", run: () => doCtrl("w") },
        { id: "a", label: "^A", labelText: "Start of line", run: () => doCtrl("a") },
        { id: "e", label: "^E", labelText: "End of line", run: () => doCtrl("e") },
      ]
    : [
        { id: "esc", label: "esc", labelText: "Escape", run: () => { setCtrl(false); setDraft(""); } },
        { id: "tab", label: "tab", labelText: "Complete", run: doComplete },
        { id: "ctrl", label: "ctrl", labelText: "Control", run: () => setCtrl((value) => !value) },
        { id: "left", label: "←", labelText: "Left", run: () => nudge(-1) },
        { id: "up", label: "↑", labelText: "Previous command", run: earlier },
        { id: "down", label: "↓", labelText: "Next command", run: later },
        { id: "right", label: "→", labelText: "Right", run: () => nudge(1) },
        { id: "bs", label: "⌫", labelText: "Backspace", run: backspace },
        { id: "slash", label: "/", labelText: "Slash", run: () => insert("/") },
        { id: "tilde", label: "~", labelText: "Home", run: () => insert("~") },
        { id: "pipe", label: "|", labelText: "Pipe", run: () => insert("|") },
        { id: "dash", label: "-", labelText: "Dash", run: () => insert("-") },
        { id: "dot", label: "..", labelText: "Parent directory", run: () => insert("..") },
        { id: "and", label: "&&", labelText: "And", run: () => insert(" && ") },
      ];

  return (
    <div className="pop-in relative flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Tap
          onClick={() => {
            setHomeSheet(false);
            setMachine(true);
            setArmForget(false);
          }}
          className="inline-flex h-11 items-center gap-2 rounded-lg px-2"
          aria-label="Mac session"
        >
          <Laptop className="size-5 text-amber" aria-hidden="true" />
          <span className="text-left">
            <span className="block text-sm font-medium leading-tight">MacBook Pro</span>
            <span className="flex items-center gap-1.5 text-xs text-mist">
              <span className={cn("live-dot", !macOpen && "opacity-30")} aria-hidden="true" />
              {macOpen ? "Lid open" : "Lid closed"}
            </span>
          </span>
        </Tap>
        <Tap
          onClick={() => {
            setMachine(false);
            setHomeSheet(true);
          }}
          className="ml-auto inline-flex size-11 items-center justify-center rounded-lg"
          aria-label="Add to Home Screen"
        >
          <Share className="size-5" aria-hidden="true" />
        </Tap>
      </header>

      <div className="term-log min-h-0 flex-1 overflow-y-auto px-4 py-3 font-mono" data-size={font}>
        {entries.map((entry, index) =>
          entry.kind === "cmd" ? (
            <p key={index} className="whitespace-pre-wrap break-words">
              <span className="text-amber">{entry.prompt}</span>{" "}
              <span className="text-paper">{entry.text}</span>
            </p>
          ) : (
            <p key={index} className="whitespace-pre-wrap break-words">
              {entry.chunks.map((chunk, chunkIndex) => (
                <span key={chunkIndex} className={TONES[chunk.tone]}>
                  {chunk.t}
                </span>
              ))}
            </p>
          ),
        )}
        {hint ? <p className="text-mist">{hint}</p> : null}
        <div ref={endRef} />
      </div>

      {macOpen ? (
        <div className="dock border-t border-line bg-ink">
          <div className="keys flex gap-2 overflow-x-auto px-3 py-2">
            {editKeys.map((key) => (
              <Tap
                key={key.id}
                onClick={key.run}
                aria-label={key.labelText}
                aria-pressed={key.id === "ctrl" ? ctrl : undefined}
                className={cn(
                  "h-11 shrink-0 rounded-lg border border-line bg-panel px-3 font-mono text-sm text-paper",
                  key.id === "ctrl" && ctrl && "border-amber bg-amber text-ink",
                )}
              >
                {key.label}
              </Tap>
            ))}
            <Tap
              onClick={() => submit("ls")}
              className="h-11 shrink-0 rounded-lg border border-line px-3 font-mono text-sm text-amber"
            >
              ls
            </Tap>
            <Tap
              onClick={() => submit("pwd")}
              className="h-11 shrink-0 rounded-lg border border-line px-3 font-mono text-sm text-amber"
            >
              pwd
            </Tap>
            <Tap
              onClick={() => submit("git status")}
              className="h-11 shrink-0 rounded-lg border border-line px-3 font-mono text-sm text-amber"
            >
              git status
            </Tap>
          </div>
          <form
            className="flex items-center gap-2 px-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <span className="shrink-0 font-mono text-sm text-amber">{shortPrompt(cwd)}</span>
            <input
              ref={inputRef}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setHint("");
                setHistIdx(null);
              }}
              onKeyDown={onKeyDown}
              aria-label="Command"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="send"
              className="term-input h-12 min-w-0 flex-1 bg-transparent font-mono text-base text-paper outline-none"
            />
            <Tap
              type="submit"
              aria-label="Run command"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg bg-amber text-sm font-medium text-ink"
            >
              Run
            </Tap>
          </form>
        </div>
      ) : (
        <div className="dock border-t border-line px-5 pt-4">
          <div className="flex items-start gap-3">
            <div>
              <h2 className="text-lg font-medium">Lid closed</h2>
              <p className="mt-2 leading-relaxed text-mist">
                Latch waits. Open the Mac and the same shell comes back. It is still on this phone.
              </p>
            </div>
          </div>
          <Tap
            onClick={() => setMacOpen(true)}
            className="mt-4 h-12 w-full rounded-xl bg-amber text-base font-medium text-ink"
          >
            Open the lid
          </Tap>
        </div>
      )}

      {homeSheet && !standalone ? (
        <Sheet title="Add to Home Screen" onClose={() => setHomeSheet(false)} scrim={false}>
          <ol className="space-y-3 text-sm leading-relaxed">
            <li className="flex gap-3">
              <span className="font-mono text-amber">1</span>
              <span>Open this page in Safari.</span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-amber">2</span>
              <span>Tap Share, then Add to Home Screen.</span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-amber">3</span>
              <span>Tap Add. Latch opens full screen and stays ready while the Mac is open.</span>
            </li>
          </ol>
          <Tap
            onClick={() => setHomeSheet(false)}
            className="mt-5 h-12 w-full rounded-xl bg-amber font-medium text-ink"
          >
            Not now
          </Tap>
        </Sheet>
      ) : null}

      {machine ? (
        <Sheet
          title="MacBook Pro"
          onClose={() => {
            setMachine(false);
            setArmForget(false);
          }}
        >
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-mist">User</dt>
              <dd className="font-mono">studio</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mist">Shell</dt>
              <dd className="font-mono">zsh</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mist">Lid</dt>
              <dd>{macOpen ? "Open" : "Closed"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mist">Paired</dt>
              <dd>6-digit code</dd>
            </div>
          </dl>
          <p className="mt-4 text-sm text-mist">Type size</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {FONTS.map((size) => (
              <Tap
                key={size}
                aria-pressed={font === size}
                onClick={() => setFont(size)}
                className={cn(
                  "h-11 rounded-lg border border-line font-medium",
                  font === size ? "bg-amber text-ink" : "bg-panel-2 text-paper",
                )}
              >
                {size === "sm" ? "S" : size === "md" ? "M" : "L"}
              </Tap>
            ))}
          </div>
          <Tap
            onClick={() => setMacOpen(!macOpen)}
            className="mt-4 h-12 w-full rounded-xl border border-line bg-panel-2 font-medium"
          >
            {macOpen ? "Close the lid" : "Open the lid"}
          </Tap>
          <p className="mt-4 text-sm text-mist">Forget removes local data; it does not revoke access. Run latch revoke on the Mac to revoke access.</p>
          <Tap
            onClick={() => {
              if (!armForget) {
                setArmForget(true);
                return;
              }
              forget();
            }}
            className="mt-2 h-12 w-full rounded-xl text-sm text-amber"
          >
            {armForget ? "Tap again to forget this Mac" : "Forget this Mac"}
          </Tap>
        </Sheet>
      ) : null}
    </div>
  );
}
