/**
 * The home screen app is one page that never scrolls: its height follows what is
 * actually visible, so the keyboard shrinks it instead of pushing it under the status bar.
 */
export function pinToViewport(view: Window = window): void {
  const viewport = view.visualViewport;
  if (!viewport || !view.matchMedia("(display-mode: standalone)").matches) return;
  const fit = () => {
    // A pinch zoom into a file also changes the visible height. Leave that alone.
    if (viewport.scale > 1.01) return;
    view.document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
    // iOS moves the page to reveal a focused field even when it cannot scroll.
    view.scrollTo(0, 0);
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  fit();
}
