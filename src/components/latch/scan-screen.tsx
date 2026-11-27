import { useEffect, useRef, useState } from "react";
import { BackButton, FlowSteps, Tap } from "@/components/latch/chrome";
import { useLatch } from "@/lib/latch-store";
import { parsePairingLink, setPairingSecret } from "@/lib/pair";
import { startScanner } from "@/lib/scan";
import { cn } from "@/lib/cn";

const WRONG_CODE = {
  "not-latch": "That is not a Latch pairing code. Press p in the Latch window on your Mac and scan the code it shows.",
  "other-mac": "That code is for a different address. Scan the code from the Mac this app was added from.",
};

export function ScanScreen() {
  const go = useLatch((state) => state.go);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!scanning || !video.current) return;
    let done = false;
    let stop: (() => void) | undefined;
    const end = () => {
      done = true;
      stop?.();
    };
    startScanner(video.current, (text) => {
      if (done) return;
      const result = parsePairingLink(text, window.location.origin);
      if ("error" in result) {
        setError(WRONG_CODE[result.error]);
        return;
      }
      end();
      setPairingSecret(result.secret);
      go("code");
    }).then(
      (stopCamera) => {
        stop = stopCamera;
        // The screen may have closed, or the first frame matched, while the camera was starting.
        if (done) stopCamera();
      },
      () => {
        if (done) return;
        setError("The camera could not be opened. Allow camera access for Latch, then try again.");
        setScanning(false);
      },
    );
    // iOS freezes the camera in the background, so turn it off and let a tap start it again.
    const hidden = () => {
      if (document.hidden) setScanning(false);
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      end();
    };
  }, [scanning, go]);

  function open() {
    setError("");
    if (new URLSearchParams(window.location.search).get("demo") === "1") go("code");
    else setScanning(true);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between px-3 pt-3">
        <BackButton onClick={() => go("setup")} />
        <FlowSteps current={1} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5">
        <h1 className="mb-2 text-center text-2xl font-medium">Scan the QR in Terminal</h1>
        <p className="mb-6 max-w-sm text-center leading-relaxed text-mist">
          Point this phone at the code on your Mac. If it has gone, press p in that window for a new one.
        </p>
        <div className="relative aspect-square w-full max-w-xs shrink-0">
          <div className="absolute inset-3 overflow-hidden rounded-2xl bg-panel">
            <video
              ref={video}
              muted
              playsInline
              aria-label="Camera preview"
              className={cn("h-full w-full object-cover", !scanning && "invisible")}
            />
          </div>
          <span className="pointer-events-none absolute top-0 left-0 size-8 border-t-2 border-l-2 border-amber" />
          <span className="pointer-events-none absolute top-0 right-0 size-8 border-t-2 border-r-2 border-amber" />
          <span className="pointer-events-none absolute bottom-0 left-0 size-8 border-b-2 border-l-2 border-amber" />
          <span className="pointer-events-none absolute right-0 bottom-0 size-8 border-r-2 border-b-2 border-amber" />
        </div>
        <p role="status" className="mt-4 min-h-10 max-w-sm text-center text-sm text-amber">{error}</p>
      </div>
      <div className="dock px-5 pt-3">
        <Tap
          onClick={open}
          disabled={scanning}
          className="h-12 w-full rounded-xl bg-amber text-base font-medium text-ink"
        >
          {scanning ? "Looking for the code…" : "Open camera"}
        </Tap>
      </div>
    </div>
  );
}
