import { Fragment, useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { BackButton, FlowSteps, MacTerminal, Sheet, Tap } from "@/components/latch/chrome";
import { pairingSecret } from "@/lib/pair";
import { pairDevice } from "@/lib/transport";
import { useLatch } from "@/lib/latch-store";
import { cn } from "@/lib/cn";

const EMPTY = ["", "", "", "", "", ""];

export function CodeScreen() {
  const go = useLatch((state) => state.go);
  const pair = useLatch((state) => state.pair);
  const [digits, setDigits] = useState(EMPTY);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(false);
  const [showMac, setShowMac] = useState(false);
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const submitting = useRef(false);

  useEffect(() => {
    refs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (!shake) return;
    const timer = window.setTimeout(() => setShake(false), 400);
    return () => window.clearTimeout(timer);
  }, [shake]);

  async function submit(code: string) {
    if (code.length !== 6) {
      setError("Enter all 6 digits from Terminal.");
      return;
    }
    if (new URLSearchParams(window.location.search).get("demo") === "1") {
      pair();
      return;
    }
    if (!pairingSecret) {
      setError("Go back and scan the QR code first.");
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    try {
      await pairDevice(pairingSecret, code);
      setError("");
      pair();
    } catch {
      setError("Pairing failed. Press p in the Latch window on your Mac, then go back and scan the new code.");
      setShake(true);
      setDigits(EMPTY);
      window.setTimeout(() => refs.current[0]?.focus(), 30);
    } finally {
      submitting.current = false;
    }
  }

  function write(index: number, value: string) {
    const digit = value.replace(/\D/g, "").slice(-1);
    const next = digits.slice();
    next[index] = digit;
    setDigits(next);
    setError("");
    if (digit && index < 5) refs.current[index + 1]?.focus();
    if (digit && next.every(Boolean)) void submit(next.join(""));
  }

  function onKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      const next = digits.slice();
      next[index - 1] = "";
      setDigits(next);
      refs.current[index - 1]?.focus();
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!text) return;
    event.preventDefault();
    const next = EMPTY.slice();
    for (let i = 0; i < text.length; i++) next[i] = text[i] ?? "";
    setDigits(next);
    refs.current[Math.min(text.length, 5)]?.focus();
    if (text.length === 6) void submit(text);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(digits.join(""));
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-3 pt-3">
        <BackButton onClick={() => go("scan")} />
        <FlowSteps current={2} />
      </div>
      <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col px-5 pt-6">
        <div className="flex items-end justify-between gap-3">
          <h1 className="text-3xl font-medium leading-tight">Enter the code</h1>
        </div>
        <p className="mt-3 leading-relaxed text-mist">
          Six digits, printed under the QR. That code authorizes this phone until access is revoked on the Mac.
        </p>
        <div className={cn("mt-8 flex items-center gap-2", shake && "shake")}>
          {digits.map((digit, index) => (
            <Fragment key={index}>
              {index === 3 ? <span className="h-0.5 w-3 shrink-0 rounded-full bg-mist" aria-hidden="true" /> : null}
              <input
                ref={(node) => {
                  refs.current[index] = node;
                }}
                value={digit}
                onChange={(event) => write(index, event.target.value)}
                onKeyDown={(event) => onKeyDown(index, event)}
                onPaste={onPaste}
                inputMode="numeric"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-label={`Digit ${index + 1} of 6`}
                className="h-16 w-full min-w-0 flex-1 rounded-xl border border-line bg-panel text-center font-mono text-2xl text-paper tabular-nums outline-none focus:border-amber"
              />
            </Fragment>
          ))}
        </div>
        {error ? <p className="mt-4 text-sm text-amber">{error}</p> : null}
        <Tap
          type="button"
          onClick={() => setShowMac(true)}
          className="mt-6 h-11 self-start text-sm font-medium text-amber"
        >
          See the code in Terminal
        </Tap>
        <div className="mt-auto dock pt-6">
          <Tap
            type="submit"
            className="h-12 w-full rounded-xl bg-amber text-base font-medium text-ink"
          >
            Connect
          </Tap>
        </div>
      </form>
      {showMac ? (
        <Sheet title="On the Mac" onClose={() => setShowMac(false)}>
          <MacTerminal />
        </Sheet>
      ) : null}
    </div>
  );
}
