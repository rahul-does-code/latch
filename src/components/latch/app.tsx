import { useEffect, useState } from "react";
import { CodeScreen } from "@/components/latch/code-screen";
import { LatchMark } from "@/components/latch/logo";
import { ScanScreen } from "@/components/latch/scan-screen";
import { SetupScreen } from "@/components/latch/setup-screen";
import { RealTerminalScreen } from "@/components/latch/real-terminal-screen";
import { pairingSecret } from "@/lib/pair";
import { DEVICE_KEY } from "@/lib/transport";
import { TerminalScreen } from "@/components/latch/terminal-screen";
import { useLatch } from "@/lib/latch-store";

export function LatchApp() {
  const phase = useLatch((state) => state.phase);
  const [prevPhase, setPrevPhase] = useState(phase);
  const [cheer, setCheer] = useState(false);

  if (phase !== prevPhase) {
    setPrevPhase(phase);
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prevPhase === "code" && phase === "shell" && !reduce) setCheer(true);
  }

  useEffect(() => {
    if (!cheer) return;
    const timer = window.setTimeout(() => setCheer(false), 600);
    return () => window.clearTimeout(timer);
  }, [cheer]);

  useEffect(() => {
    const demo = new URLSearchParams(window.location.search).get("demo") === "1";
    if (demo) {
      void useLatch.persist.rehydrate();
    } else if (pairingSecret) {
      useLatch.getState().go("code");
    } else if (localStorage.getItem(DEVICE_KEY)) {
      useLatch.getState().go("shell");
    }

  }, []);

  return (
    <div className="app-frame relative mx-auto h-dvh w-full max-w-lg overflow-hidden border-line md:border-x">
      {phase === "setup" ? <SetupScreen /> : null}
      {phase === "scan" ? <ScanScreen /> : null}
      {phase === "code" ? <CodeScreen /> : null}
      {phase === "shell" ? (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("demo") === "1" ? <TerminalScreen /> : <RealTerminalScreen />) : null}
      {cheer ? (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-ink" aria-hidden="true">
          <LatchMark className="mark-cheer size-32" />
        </div>
      ) : null}
    </div>
  );
}
