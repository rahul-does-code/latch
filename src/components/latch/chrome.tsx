import { ChevronLeft } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";
import { LatchMark } from "@/components/latch/logo";
import { QrMark } from "@/components/latch/qr-mark";

export function Tap({
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      className={cn(
        "transition-transform duration-150 ease-out active:not-disabled:scale-[0.96] disabled:opacity-40",
        className,
      )}
      {...props}
    />
  );
}

export function Wordmark() {
  return (
    <div className="flex items-center gap-3">
      <LatchMark className="size-8 rounded-lg" />
      <p className="text-lg font-medium tracking-tight">Latch</p>
    </div>
  );
}

const FLOW = ["Mac", "Scan", "Code"] as const;

export function FlowSteps({ current }: { current: 0 | 1 | 2 }) {
  return (
    <ol className="flex items-center gap-3 text-sm" aria-label="Pairing steps">
      {FLOW.map((label, index) => (
        <li key={label} className="flex items-center gap-3">
          <span
            className={cn(
              "font-medium",
              index === current ? "text-amber" : index < current ? "text-paper" : "text-mist",
            )}
            aria-current={index === current ? "step" : undefined}
          >
            {label}
          </span>
          {index < FLOW.length - 1 ? <span className="h-px w-6 bg-line" aria-hidden="true" /> : null}
        </li>
      ))}
    </ol>
  );
}

export function BackButton({ onClick, label = "Back" }: { onClick: () => void; label?: string }) {
  return (
    <Tap
      onClick={onClick}
      className="inline-flex h-11 items-center gap-1 rounded-lg px-2 text-mist"
      aria-label={label}
    >
      <ChevronLeft className="size-5" aria-hidden="true" />
      {label}
    </Tap>
  );
}

export function MacTerminal() {
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-panel" aria-label="Mac terminal">
      <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <p className="font-mono text-sm text-mist">Terminal — zsh</p>
        <p className="flex items-center gap-2 text-sm text-paper">
          <span className="live-dot" aria-hidden="true" />
          Running
        </p>
      </header>
      <div className="space-y-4 px-4 py-4">
        <p className="font-mono text-sm">
          <span className="text-amber">~/latch %</span> <span className="text-paper">latch connect</span>
        </p>
        <div className="font-mono text-sm">
          <p className="text-paper">Latch is ready.</p>
          <p className="text-mist">Leave this window open.</p>
        </div>
        <div className="mx-auto w-40 bg-paper p-3">
          <QrMark className="h-full w-full" />
        </div>
        <div>
          <p className="font-mono text-sm text-mist">Authorization code</p>
          <p className="mt-1 font-mono text-3xl text-paper tabular-nums">
            •••-•••
          </p>
        </div>
      </div>
    </section>
  );
}

export function Sheet({
  title,
  onClose,
  children,
  scrim = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  scrim?: boolean;
}) {
  return (
    <div className="absolute inset-0 z-30 flex flex-col justify-end">
      {scrim ? (
        <Tap className="absolute inset-0 bg-ink/70" aria-label="Close" onClick={onClose} />
      ) : (
        <div className="absolute inset-x-0 top-0 h-1/3" />
      )}
      <div className="pop-in relative border-t border-line bg-panel px-5 pt-4 dock">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-medium">{title}</h2>
          <Tap onClick={onClose} className="h-11 rounded-lg px-3 text-sm text-mist">
            Close
          </Tap>
        </div>
        {children}
      </div>
    </div>
  );
}
