import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { Tap } from "@/components/latch/chrome";
import type { FileOffer } from "@/lib/transport";

/** More text than this makes a phone browser crawl. */
const TEXT_LIMIT = 1024 * 1024;

/**
 * A file shown from the Mac. It is held in memory only and dropped on close.
 * The file is never loaded as a document: images go through <img>, text through a text node,
 * and PDFs are drawn onto canvases.
 */
export function FileViewer({ file, load, onClose }: {
  file: FileOffer;
  load: (file: FileOffer, signal: AbortSignal) => Promise<ArrayBuffer>;
  onClose: () => void;
}) {
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [error, setError] = useState("");

  // The link works once, so this must not repeat while the same file is open.
  useEffect(() => {
    const abort = new AbortController();
    load(file, abort.signal).then(setData, (reason: unknown) => {
      if (!abort.signal.aborted) setError(reason instanceof Error && reason.name !== "TypeError" ? reason.message : "The file could not be downloaded.");
    });
    return () => abort.abort();
  }, [file, load]);

  return (
    <div role="dialog" aria-modal="true" aria-label={file.name} className="pop-in absolute inset-0 z-40 flex flex-col bg-ink">
      <header className="flex items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-medium">{file.name}</h2>
          <p className="text-xs text-mist">{formatSize(file.size)} · from your Mac</p>
        </div>
        <Tap onClick={onClose} className="h-11 shrink-0 rounded-lg border border-line px-3 text-sm text-amber">Close</Tap>
      </header>
      <div className="dock min-h-0 flex-1 overflow-auto">
        {error ? <p role="alert" className="px-5 py-6 text-sm">{error}</p> :
          !data ? <p className="px-5 py-6 text-sm text-mist">Downloading…</p> :
          file.kind === "image" ? <ImageView data={data} mime={file.mime} name={file.name} onError={setError} /> :
          file.kind === "pdf" ? <PdfView data={data} onError={setError} /> :
          <TextView data={data} />}
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  return bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ImageView({ data, mime, name, onError }: { data: ArrayBuffer; mime: string; name: string; onError: (message: string) => void }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [data, mime]);
  return <img ref={image} alt={name} className="mx-auto h-auto max-w-full" onError={() => onError("This browser cannot display that image.")} />;
}

function TextView({ data }: { data: ArrayBuffer }) {
  const text = new TextDecoder().decode(data.slice(0, TEXT_LIMIT));
  const [status, setStatus] = useState("");
  const copy = () => void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(
    () => setStatus("Copied."), () => setStatus("Press and hold the text to copy it."));
  return (
    <>
      <div className="flex items-center justify-end gap-3 px-4 pt-3">
        <p role="status" className="text-sm text-mist">{status}</p>
        <Tap onClick={copy} disabled={!text} className="h-11 rounded-lg border border-line px-3 text-sm text-amber">Copy text</Tap>
      </div>
      <pre className="select-text whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs leading-relaxed">{text || "(empty file)"}</pre>
      {data.byteLength > TEXT_LIMIT ? <p className="border-t border-line px-4 py-3 text-sm text-mist">Only the first 1 MB is shown.</p> : null}
    </>
  );
}

/** iPhone Safari shows only the first page of an embedded PDF, so pdf.js draws every page. */
function PdfView({ data, onError }: { data: ArrayBuffer; onError: (message: string) => void }) {
  const [pdf, setPdf] = useState<{ document: PDFDocumentProxy; ratio: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    let destroy = () => {};
    void (async () => {
      // Loaded only when needed. The legacy build also runs on older iPhones.
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (cancelled) return;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const assets = new URL("/pdfjs/", window.location.href).href;
      const task = pdfjs.getDocument({
        // pdf.js takes ownership of the bytes it is given.
        data: new Uint8Array(data.slice(0)),
        cMapUrl: `${assets}cmaps/`, cMapPacked: true,
        standardFontDataUrl: `${assets}standard_fonts/`,
        wasmUrl: `${assets}wasm/`, useWasm: false,
      });
      destroy = () => { void task.destroy(); };
      const document = await task.promise;
      const first = (await document.getPage(1)).getViewport({ scale: 1 });
      if (!cancelled) setPdf({ document, ratio: first.width / first.height });
    })().catch((reason: unknown) => {
      if (!cancelled) onError(reason instanceof Error && reason.name === "PasswordException" ?
        "This PDF is password protected." : "This PDF could not be displayed.");
    });
    return () => { cancelled = true; destroy(); };
  }, [data, onError]);

  if (!pdf) return <p className="px-5 py-6 text-sm text-mist">Opening PDF…</p>;
  return (
    <div className="space-y-2 p-2">
      {Array.from({ length: pdf.document.numPages }, (_, index) =>
        <PdfPage key={index} document={pdf.document} number={index + 1} ratio={pdf.ratio} />)}
    </div>
  );
}

/** Draws a page when it comes near the screen and frees it afterwards: iPhones limit canvas memory. */
function PdfPage({ document: pdf, number, ratio }: { document: PDFDocumentProxy; number: number; ratio: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [aspect, setAspect] = useState(ratio);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(entries => setNear(entries.at(-1)!.isIntersecting), { rootMargin: "100% 0px" });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const holder = box.current;
    if (!near || !holder) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    const canvas = window.document.createElement("canvas");
    canvas.className = "block h-full w-full";
    void (async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      setAspect(base.width / base.height);
      // Sharp enough to pinch into, and within the iPhone's per-canvas limit.
      const wanted = holder.clientWidth * Math.min(window.devicePixelRatio || 1, 3) / base.width;
      const scale = Math.min(wanted, Math.sqrt(8_000_000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      holder.replaceChildren(canvas);
      task = page.render({ canvas, viewport });
      await task.promise;
    })().catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      task?.cancel();
      canvas.width = canvas.height = 0;
      canvas.remove();
    };
  }, [near, pdf, number]);

  return (
    <div className="relative w-full bg-paper" style={{ aspectRatio: aspect }}>
      <div ref={box} className="absolute inset-0" role="img" aria-label={`Page ${number} of ${pdf.numPages}`} />
      {failed ? <p className="absolute inset-x-0 top-4 text-center text-sm text-ink">Page {number} could not be drawn.</p> : null}
    </div>
  );
}
