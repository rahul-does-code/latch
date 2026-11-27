import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  HOME,
  createFs,
  line,
  promptFor,
  runLine,
  type Dir,
  type Entry,
} from "@/lib/shell";

export type Phase = "setup" | "scan" | "code" | "shell";
export type FontSize = "sm" | "md" | "lg";

const CAP = 200;

function cap(entries: Entry[]): Entry[] {
  return entries.length > CAP ? entries.slice(entries.length - CAP) : entries;
}

function banner(): Entry[] {
  return [
    {
      kind: "out",
      chunks: [
        { t: "Last login: Sun Nov 15 19:18:22 on latch\n", tone: "mist" },
        { t: "MacBook Pro", tone: "paper" },
        { t: "  ·  lid open  ·  zsh\n", tone: "mist" },
        { t: "Type ", tone: "mist" },
        { t: "help", tone: "amber" },
        { t: " for commands. This session stays up while your Mac is awake.\n", tone: "mist" },
      ],
    },
  ];
}

type LatchState = {
  phase: Phase;
  paired: boolean;
  macOpen: boolean;
  homeSheet: boolean;
  font: FontSize;
  cwd: string;
  fs: Dir;
  entries: Entry[];
  history: string[];
  go: (phase: Phase) => void;
  pair: () => void;
  forget: () => void;
  setMacOpen: (open: boolean) => void;
  setHomeSheet: (open: boolean) => void;
  setFont: (font: FontSize) => void;
  run: (raw: string) => void;
  clearOutput: () => void;
  note: (text: string) => void;
  cancelLine: (partial: string) => void;
};

const memory = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

export const useLatch = create<LatchState>()(
  persist(
    (set, get) => ({
      phase: "setup",
      paired: false,
      macOpen: true,
      homeSheet: false,
      font: "md",
      cwd: HOME,
      fs: createFs(),
      entries: [],
      history: [],
      go: (phase) => set({ phase }),
      pair: () =>
        set({
          phase: "shell",
          paired: true,
          macOpen: true,
          homeSheet: true,
          cwd: HOME,
          entries: banner(),
          history: [],
        }),
      forget: () =>
        set({
          phase: "setup",
          paired: false,
          macOpen: true,
          homeSheet: false,
          cwd: HOME,
          fs: createFs(),
          entries: [],
          history: [],
          font: "md",
        }),
      setMacOpen: (open) => {
        const state = get();
        if (state.macOpen === open) return;
        const note = open
          ? line("lid opened — session resumed", "mist")
          : line("lid closed — Latch is waiting", "mist");
        set({ macOpen: open, entries: cap([...state.entries, note]) });
      },
      setHomeSheet: (open) => set({ homeSheet: open }),
      setFont: (font) => set({ font }),
      run: (raw) => {
        const state = get();
        const prompt = promptFor(state.cwd);
        if (!raw.trim()) {
          set({ entries: cap([...state.entries, { kind: "cmd", prompt, text: "" }]) });
          return;
        }
        const result = runLine(raw, state.fs, state.cwd, state.history);
        if (result.clear) {
          set({ fs: result.fs, cwd: result.cwd, history: result.history, entries: [] });
          return;
        }
        set({
          fs: result.fs,
          cwd: result.cwd,
          history: result.history,
          entries: cap([
            ...state.entries,
            { kind: "cmd", prompt, text: raw },
            ...result.entries,
          ]),
        });
      },
      clearOutput: () => set({ entries: [] }),
      note: (text) => set({ entries: cap([...get().entries, line(text, "mist")]) }),
      cancelLine: (partial) => {
        const state = get();
        set({
          entries: cap([
            ...state.entries,
            { kind: "cmd", prompt: promptFor(state.cwd), text: `${partial}^C` },
          ]),
        });
      },
    }),
    {
      name: "latch-session",
      version: 1,
      skipHydration: true,
      storage: createJSONStorage(() =>
        typeof window === "undefined" || new URLSearchParams(window.location.search).get("demo") !== "1"
          ? memory : localStorage,
      ),
      partialize: (state) => ({
        phase: state.phase,
        paired: state.paired,
        macOpen: state.macOpen,
        homeSheet: state.homeSheet,
        font: state.font,
        cwd: state.cwd,
        fs: state.fs,
        entries: state.entries,
        history: state.history,
      }),
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== "object") return current;
        const saved = persisted as Partial<LatchState>;
        if (current.phase !== "setup") return current;
        return { ...current, ...saved };
      },
    },
  ),
);
