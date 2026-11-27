import { useState } from "react";
import { Sheet, Tap } from "@/components/latch/chrome";
import type { StopMode } from "../../../daemon/src/protocol";

export function StopSheet({ lid, tailscaleWillStop, onChoose, onClose }: {
  lid: boolean;
  tailscaleWillStop: boolean;
  onChoose: (mode: StopMode) => void;
  onClose: () => void;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <Sheet title="Disconnect" onClose={onClose}>
      <Tap onClick={() => onChoose("keep")} className="w-full rounded-xl bg-amber px-4 py-3 text-left text-ink">
        <span className="block font-medium">Keep Mac awake</span>
        <span className="block text-sm">
          Your shells keep running and you can reconnect later.{" "}
          {lid ? "The lid can be closed." : "Leave the lid open, or the Mac will sleep."}
        </span>
      </Tap>
      <Tap
        onClick={() => (armed ? onChoose("drop") : setArmed(true))}
        className="mt-3 w-full rounded-xl border border-line px-4 py-3 text-left"
      >
        <span className="block font-medium text-amber">{armed ? "Tap again to drop the connection" : "Drop the connection"}</span>
        <span className="block text-sm text-mist">
          Quits Latch on the Mac and ends its shells.
          {tailscaleWillStop ? " Tailscale on the Mac turns off too." : ""} You cannot reconnect until someone runs latch
          connect on the Mac.
        </span>
      </Tap>
    </Sheet>
  );
}

export function StoppedPanel({ kept, lid, onReconnect }: { kept: boolean; lid: boolean; onReconnect: () => void }) {
  return (
    <div className="absolute inset-0 z-[5] flex flex-col items-center justify-center gap-4 bg-ink px-6 text-center">
      <h2 className="text-2xl font-medium">{kept ? "Your Mac is staying awake" : "Disconnected"}</h2>
      <p className="max-w-sm leading-relaxed text-mist">
        {kept
          ? `Your shells are still running. ${lid ? "The lid can be closed." : "Leave the lid open, or the Mac will sleep."}`
          : "Latch has quit on your Mac. To use it again, run latch connect on the Mac, then reconnect."}
      </p>
      <Tap onClick={onReconnect} className="h-12 w-full max-w-xs rounded-xl bg-amber text-base font-medium text-ink">
        Reconnect
      </Tap>
    </div>
  );
}
