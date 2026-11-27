import { useEffect, useRef, useState } from "react";
import { Sheet, Tap } from "@/components/latch/chrome";

/** Terminal text to select or copy. A touch screen cannot select inside the terminal itself. */
export function CopySheet({ text, onClose }: { text: string; onClose: () => void }) {
  const [status, setStatus] = useState("");
  const box = useRef<HTMLPreElement>(null);
  // The newest output is at the bottom.
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, []);
  function copy() {
    // A highlighted part wins over the whole text.
    const selection = window.getSelection();
    const part = selection && box.current?.contains(selection.anchorNode) ? selection.toString() : "";
    Promise.resolve().then(() => navigator.clipboard.writeText(part || text)).then(
      () => setStatus(part ? "Copied the selection." : "Copied everything."),
      () => setStatus("This browser blocked copying. Press and hold the text to copy it."));
  }
  return (
    <Sheet title="Copy" onClose={onClose}>
      <p className="text-sm text-mist">Press and hold to select part of it, or copy everything.</p>
      <pre ref={box} className="mt-2 max-h-[45vh] select-text overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-ink p-3 font-mono text-xs">{text || "(nothing yet)"}</pre>
      <p role="status" className="mt-2 min-h-5 text-sm text-mist">{status}</p>
      <Tap onClick={copy} disabled={!text} className="mt-2 h-12 w-full rounded-xl bg-amber font-medium text-ink">Copy</Tap>
    </Sheet>
  );
}

/** Used when the browser will not hand over the clipboard: paste into the box by hand. */
export function PasteSheet({ onPaste, onClose }: { onPaste: (text: string) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  return (
    <Sheet title="Paste" onClose={onClose}>
      <textarea autoFocus value={text} onChange={event => setText(event.target.value)} rows={4} aria-label="Text to paste"
        autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="Press and hold, then tap Paste"
        className="w-full rounded-lg border border-line bg-ink p-3 font-mono text-base" />
      <Tap onClick={() => onPaste(text)} disabled={!text} className="mt-3 h-12 w-full rounded-xl bg-amber font-medium text-ink">Send to terminal</Tap>
    </Sheet>
  );
}
