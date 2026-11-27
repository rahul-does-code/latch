import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Laptop } from "lucide-react";
import type { SessionInfo } from "../../../daemon/src/protocol";
import { Sheet, Tap } from "@/components/latch/chrome";
import { cn } from "@/lib/cn";
import { useLatch, type FontSize } from "@/lib/latch-store";
import { StopSheet, StoppedPanel } from "@/components/latch/stop-sheet";
import { FileViewer } from "@/components/latch/file-viewer";
import { CopySheet, PasteSheet } from "@/components/latch/clipboard-sheet";
import { terminalText } from "@/lib/terminal-text";
import { touchSelect } from "@/lib/touch-select";
import { decodeOutput, DEVICE_KEY, encodeInputChunks, Transport, type FileOffer, type Status } from "@/lib/transport";

const sizes: Record<FontSize, number> = { sm: 12, md: 14, lg: 17 };
const keys = [["esc", "\x1b"], ["tab", "\t"], ["←", "\x1b[D"], ["↑", "\x1b[A"],
  ["↓", "\x1b[B"], ["→", "\x1b[C"], ["|", "|"], ["~", "~"], ["/", "/"]];
type Tab = { term: Terminal; fit: FitAddon; node: HTMLDivElement };

export function RealTerminalScreen() {
  const host = useRef<HTMLDivElement>(null);
  const cover = useRef<HTMLDivElement>(null);
  const transport = useRef<Transport | null>(null);
  const tabs = useRef(new Map<string, Tab>());
  const activeRef = useRef<string | null>(null);
  const ctrlRef = useRef(false);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState(false);
  const [state, setState] = useState<Status>("connecting");
  const [mac, setMac] = useState({ canDisconnect: false, tailscaleWillStop: false, lid: false });
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [file, setFile] = useState<FileOffer | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [selection, setSelection] = useState("");
  const [menu, setMenu] = useState(false);
  const [tmux, setTmux] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [machine, setMachine] = useState(false);
  const [armForget, setArmForget] = useState(false);
  const [armUnpair, setArmUnpair] = useState(false);
  const unpairTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const font = useLatch(value => value.font);
  const setFont = useLatch(value => value.setFont);
  const forget = useLatch(value => value.forget);
  const fontRef = useRef(font);
  fontRef.current = font;

  const forgetMac = useCallback(() => {
    for (const tab of tabs.current.values()) { tab.term.reset(); tab.term.dispose(); tab.node.remove(); }
    tabs.current.clear();
    localStorage.removeItem(DEVICE_KEY);
    transport.current?.stop();
    forget();
  }, [forget]);

  useEffect(() => {
    const token = localStorage.getItem(DEVICE_KEY);
    if (!host.current || !token) { forget(); return; }
    const container = host.current;
    const resize = () => {
      const sid = activeRef.current;
      const tab = sid && tabs.current.get(sid);
      if (!sid || !tab) return;
      try {
        tab.fit.fit();
        const { cols, rows } = tab.term;
        if ([cols, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 500)) {
          transport.current?.send({ t: "resize", sid, cols, rows });
        }
      } catch { /* Wait for a measurable terminal. */ }
    };
    const client = new Transport(token, message => {
      if (message.t === "ready") {
        setMac({ canDisconnect: message.canDisconnect === true,
          tailscaleWillStop: message.tailscaleWillStop === true, lid: message.lid === true });
      } else if (message.t === "sessions") {
        const ids = new Set(message.sessions.map(session => session.id));
        for (const [sid, tab] of tabs.current) if (!ids.has(sid)) {
          tab.term.reset(); tab.term.dispose(); tab.node.remove(); tabs.current.delete(sid);
        }
        for (const session of message.sessions) if (!tabs.current.has(session.id)) {
          const node = document.createElement("div");
          node.className = "h-full";
          node.style.display = "none";
          container.appendChild(node);
          const term = new Terminal({ fontFamily: "monospace", fontSize: sizes[fontRef.current],
            cursorBlink: true, linkHandler: { activate: () => {} },
            theme: { background: "#100e0c", foreground: "#eee9df", cursor: "#e4ac60" } });
          const fit = new FitAddon();
          term.loadAddon(fit); term.open(node);
          // Disposing the terminal removes its node, so these listeners go with it.
          touchSelect(node, term);
          term.onSelectionChange(() => { if (activeRef.current === session.id) setSelection(term.getSelection()); });
          term.onData(data => {
            let value = data;
            if (ctrlRef.current && data.length === 1) {
              const char = data.toUpperCase().charCodeAt(0);
              if (char >= 64 && char <= 95) value = String.fromCharCode(char - 64);
              ctrlRef.current = false; setCtrl(false);
            }
            for (const data of encodeInputChunks(value)) client.send({ t: "input", sid: session.id, data });
          });
          tabs.current.set(session.id, { term, fit, node });
        }
        const next = activeRef.current && ids.has(activeRef.current) ? activeRef.current :
          message.sessions[0]?.id ?? null;
        activeRef.current = next;
        setActive(next); setSessions(message.sessions);
        for (const [sid, tab] of tabs.current) tab.node.style.display = sid === next ? "block" : "none";
        resize();
      } else if (message.t === "output") {
        try { tabs.current.get(message.sid)?.term.write(decodeOutput(message.data)); }
        catch { setError("Unable to display terminal output."); }
      } else if (message.t === "exit") {
        tabs.current.get(message.sid)?.term.write("\r\n[Session exited]\r\n");
      } else if (message.t === "file") {
        // Put the keyboard away so the file has the whole screen.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        setFile(message);
      } else if (message.t === "tmuxSessions") {
        setTmux(message.names.filter(name => typeof name === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/.test(name)));
      } else if (message.t === "unpaired") { clearTimeout(unpairTimer.current); forgetMac(); }
      else if (message.t === "error") setError(message.msg ?? "The request could not be completed.");
    }, status => setState(status));
    transport.current = client;
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    const visibility = () => { if (cover.current) cover.current.style.display = document.hidden ? "block" : "none"; };
    const pagehide = () => { if (cover.current) cover.current.style.display = "block"; };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("pageshow", visibility);
    visibility();
    client.start();
    const allTabs = tabs.current;
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("pageshow", visibility);
      observer.disconnect(); client.stop();
      for (const tab of allTabs.values()) { tab.term.reset(); tab.term.dispose(); tab.node.remove(); }
      allTabs.clear(); transport.current = null;
    };
  }, [forget, forgetMac]);

  useEffect(() => {
    for (const tab of tabs.current.values()) tab.term.options.fontSize = sizes[font];
    const tab = active && tabs.current.get(active);
    if (!tab || !active) return;
    try {
      tab.fit.fit();
      transport.current?.send({ t: "resize", sid: active, cols: tab.term.cols, rows: tab.term.rows });
      tab.term.focus();
    } catch { /* Wait until visible. */ }
  }, [font, active, sessions]);

  // A selection belongs to the tab it was made in.
  useEffect(() => { setSelection((active && tabs.current.get(active)?.term.getSelection()) || ""); }, [active]);

  const download = useCallback((offer: FileOffer, signal: AbortSignal) =>
    transport.current?.download(offer, signal) ?? Promise.reject(new Error("Not connected to the Mac.")), []);

  function selectTab(sid: string) {
    activeRef.current = sid; setActive(sid); setSelected(null);
    for (const [id, tab] of tabs.current) tab.node.style.display = id === sid ? "block" : "none";
  }
  function send(data: string) {
    if (!active) return;
    for (const chunk of encodeInputChunks(data)) transport.current?.send({ t: "input", sid: active, data: chunk });
    tabs.current.get(active)?.term.focus();
  }
  function copyText() {
    const tab = active && tabs.current.get(active);
    if (!tab) return;
    tab.term.blur();
    setCopying(tab.term.hasSelection() ? tab.term.getSelection() : terminalText(tab.term.buffer.active));
  }
  function copySelection() {
    const text = selection;
    const clear = () => { if (active) tabs.current.get(active)?.term.clearSelection(); };
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(clear, () => { clear(); setCopying(text); });
  }
  /** `term.paste` marks the text as pasted, so the shell does not run it line by line where it can avoid it. */
  function pasteText(text: string) {
    const tab = active && tabs.current.get(active);
    setPasting(false);
    if (!tab || !text) return;
    ctrlRef.current = false; setCtrl(false);
    tab.term.paste(text);
    tab.term.focus();
  }
  function paste() {
    // iPhone Safari asks the user to confirm with its own Paste button.
    Promise.resolve().then(() => navigator.clipboard.readText()).then(
      text => { if (text) pasteText(text); else setPasting(true); }, () => setPasting(true));
  }
  function unpair() {
    if (!armUnpair) { setArmUnpair(true); return; }
    transport.current?.send({ t: "unpair" });
    clearTimeout(unpairTimer.current);
    unpairTimer.current = setTimeout(() => setError("Could not confirm. Not connected to the Mac. Run latch revoke on the Mac."), 4000);
  }
  function rename(session: SessionInfo) {
    const name = window.prompt("Rename session", session.name);
    if (name === null) return;
    if (!/^[\x20-\x7e]{1,40}$/.test(name) || !name.trim()) {
      setError("Use 1–40 printable characters for the name."); return;
    }
    transport.current?.send({ t: "rename", sid: session.id, name }); setSelected(null);
  }
  function close(session: SessionInfo) {
    const message = session.kind === "tmux" ? "Close this tab? This only detaches from the tmux session." :
      "Close this tab and end its shell?";
    if (window.confirm(message)) transport.current?.send({ t: "close", sid: session.id });
    setSelected(null);
  }
  return <div className="relative flex h-full min-h-0 flex-col">
    <header className="flex items-center justify-between border-b border-line px-3 py-2">
      <Tap onClick={() => setMachine(true)} className="inline-flex h-11 items-center gap-2 rounded-lg px-2">
        <Laptop className="size-5 text-amber" aria-hidden="true" />
        <span className="text-left"><span className="block text-sm font-medium">Mac session</span>
          <span className="text-xs text-mist">{state === "connected" ? "Connected" : state === "disconnected" ? "Reconnecting" : state === "revoked" ? "Not paired / revoked" : state === "kept" ? "Staying awake" : state === "dropped" ? "Disconnected" : state}</span></span>
      </Tap>
      {mac.canDisconnect && state === "connected" ? <Tap onClick={() => setStopping(true)} className="h-11 rounded-lg border border-line px-3 text-sm text-amber">Disconnect</Tap> : null}
    </header>
    <div className="flex items-center gap-1 overflow-x-auto border-b border-line px-2" aria-label="Sessions">
      {sessions.map(session => <div key={session.id} className="flex shrink-0 items-center">
        <Tap onClick={() => selectTab(session.id)} aria-pressed={active === session.id} className={cn("h-11 px-3 text-sm", active === session.id && "text-amber")}>{session.name}</Tap>
        <Tap onClick={() => setSelected(selected === session.id ? null : session.id)} aria-label={`Menu for ${session.name}`} className="h-11 px-2">⋯</Tap>
        {selected === session.id ? <div className="flex"><Tap onClick={() => rename(session)} className="px-2">Rename</Tap><Tap onClick={() => close(session)} className="px-2">Close</Tap></div> : null}
      </div>)}
      <button disabled={sessions.length >= 8 || state !== "connected"} onClick={() => { setMenu(!menu); setTmux(null); }} aria-label="Add session" className="h-11 shrink-0 px-3 disabled:opacity-40">+</button>
    </div>
    {menu ? <div className="flex flex-wrap gap-3 border-b border-line p-3">
      <Tap onClick={() => { transport.current?.send({ t: "create" }); setMenu(false); }}>New shell</Tap>
      <Tap onClick={() => { setTmux([]); transport.current?.send({ t: "tmuxList" }); }}>Import tmux session</Tap>
      {tmux?.map(name => <Tap key={name} onClick={() => { transport.current?.send({ t: "import", tmux: name }); setMenu(false); }}>{name}</Tap>)}
      {tmux?.length === 0 ? <span className="text-sm text-mist">No tmux sessions available.</span> : null}
    </div> : null}
    {error ? <div role="alert" className="border-b border-line px-3 py-2 text-sm">{error} <button onClick={() => setError("")}>Dismiss</button></div> : null}
    {state === "disconnected" ? <div className="flex items-center gap-3 border-b border-line px-4 py-2"><p className="text-sm text-mist">Reconnecting</p></div> : null}
    <div className="relative min-h-0 flex-1">
      <div className="h-full px-3 py-3" ref={host} />
      {selection ? <Tap onClick={copySelection} className="absolute right-3 top-3 z-10 h-11 rounded-xl bg-amber px-5 font-medium text-ink shadow-lg">Copy</Tap> : null}
      {sessions.length === 0 && state === "connected" ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3"><p>No sessions yet.</p><Tap onClick={() => transport.current?.send({ t: "create" })} className="min-h-11 rounded-lg border border-line px-4 py-3">New shell</Tap></div> : null}
      {state === "kept" || state === "dropped" ? <StoppedPanel kept={state === "kept"} lid={mac.lid} onReconnect={() => transport.current?.reconnect()} /> : null}
    </div>
    {state === "revoked" ? <p className="border-t border-line px-5 py-4 text-sm">This phone is not paired or its access was revoked. Forget this Mac, then pair again.</p> : null}
    {active ? <div className="dock keys flex gap-2 overflow-x-auto border-t border-line px-3 py-2">
      <Tap onClick={() => { ctrlRef.current = !ctrlRef.current; setCtrl(ctrlRef.current); tabs.current.get(active)?.term.focus(); }} aria-pressed={ctrl} className={cn("h-11 shrink-0 rounded-lg border border-line px-3 font-mono text-sm", ctrl && "bg-amber text-ink")}>ctrl</Tap>
      <Tap onClick={copyText} className="h-11 shrink-0 rounded-lg border border-line bg-panel px-3 font-mono text-sm">copy</Tap>
      <Tap onClick={paste} className="h-11 shrink-0 rounded-lg border border-line bg-panel px-3 font-mono text-sm">paste</Tap>
      {keys.map(([label, value]) => <Tap key={label} onClick={() => send(value)} className="h-11 shrink-0 rounded-lg border border-line bg-panel px-3 font-mono text-sm">{label}</Tap>)}
    </div> : null}
    {stopping && state === "connected" ? <StopSheet lid={mac.lid} tailscaleWillStop={mac.tailscaleWillStop} onClose={() => setStopping(false)}
      onChoose={mode => { transport.current?.send({ t: "disconnect", mode }); setStopping(false); }} /> : null}
    {copying !== null ? <CopySheet text={copying} onClose={() => setCopying(null)} /> : null}
    {pasting ? <PasteSheet onPaste={pasteText} onClose={() => setPasting(false)} /> : null}
    {file && state !== "revoked" ? <FileViewer key={file.id} file={file} load={download} onClose={() => setFile(null)} /> : null}
    <div ref={cover} aria-hidden="true" style={{ display: "none", position: "absolute", inset: 0, background: "#100e0c", zIndex: 50 }} />
    {machine ? <Sheet title="Mac session" onClose={() => setMachine(false)}>
      <p className="text-sm text-mist">Type size</p><div className="mt-2 grid grid-cols-3 gap-2">
        {(["sm", "md", "lg"] as FontSize[]).map(size => <Tap key={size} onClick={() => setFont(size)} aria-pressed={font === size} className={cn("h-11 rounded-lg border border-line", font === size && "bg-amber text-ink")}>{size.toUpperCase()}</Tap>)}
      </div>
      <p className="mt-4 text-sm text-mist">Unpair revokes this phone on the Mac and then forgets it. Forget only clears this phone; the Mac still trusts it until you run <code>latch revoke</code>. Shells already running stay running.</p>
      <Tap onClick={unpair} className="mt-2 h-12 w-full text-sm text-amber">{armUnpair ? "Tap again to unpair and revoke this phone" : "Unpair this phone"}</Tap>
      <Tap onClick={() => armForget ? forgetMac() : setArmForget(true)} className="mt-2 h-12 w-full text-sm text-amber">{armForget ? "Tap again to forget this Mac" : "Forget this Mac"}</Tap>
    </Sheet> : null}
  </div>;
}
