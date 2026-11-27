import { useState } from "react";
import { FlowSteps, MacTerminal, Tap, Wordmark } from "@/components/latch/chrome";
import { MAC_COMMANDS, pairingSecret } from "@/lib/pair";
import { useLatch } from "@/lib/latch-store";

export function SetupScreen() {
  const go = useLatch((state) => state.go);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(MAC_COMMANDS);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
    window.setTimeout(() => setCopied(null), 1600);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pt-6 pb-4">
        <div className="rise flex items-center justify-between gap-3">
          <Wordmark />
          <FlowSteps current={0} />
        </div>
        <div className="rise rise-2 relative space-y-3">
          <h1 className="text-3xl font-medium leading-tight">
            Pair this phone
          </h1>
          <p className="leading-relaxed text-mist">
            Run Latch on your Mac, scan the QR code it shows, then type the 6-digit code.
            Your Mac needs to stay awake.
          </p>
        </div>
        <section className="rise rise-3 space-y-3 rounded-2xl border border-line bg-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-medium">On your Mac</h2>
            <Tap onClick={copy} className="h-11 rounded-lg px-2 text-sm font-medium text-amber">
              {copied === "yes" ? "Copied" : "Copy"}
            </Tap>
          </div>
          <pre className="overflow-x-auto font-mono text-sm leading-relaxed text-paper select-text">
            {MAC_COMMANDS}
          </pre>
          {copied === "no" ? (
            <p className="text-sm text-amber">Select the commands and copy them.</p>
          ) : (
            <p className="text-sm text-mist">Already running? Press p in that window to pair this phone.</p>
          )}
        </section>
        <MacTerminal />
        <p className="text-sm leading-relaxed text-mist">
          Added Latch to your Home Screen? It pairs separately from your browser, so scan the QR from here.
        </p>
      </div>
      <div className="dock space-y-2 border-t border-line px-5 pt-3">
        <Tap
          onClick={() => go("scan")}
          className="h-12 w-full rounded-xl bg-amber text-base font-medium text-ink"
        >
          Scan the QR
        </Tap>
        {pairingSecret ? (
          <Tap
            onClick={() => go("code")}
            className="h-12 w-full rounded-xl text-base text-mist"
          >
            I already have the code
          </Tap>
        ) : null}
      </div>
    </div>
  );
}
