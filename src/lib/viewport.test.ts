import assert from "node:assert/strict";
import test from "node:test";
import { pinToViewport } from "./viewport.ts";

function fake(standalone: boolean) {
  const styles = new Map<string, string>();
  const scrolls: number[][] = [];
  const viewport = Object.assign(new EventTarget(), { height: 793, scale: 1 });
  const view = {
    matchMedia: () => ({ matches: standalone }),
    visualViewport: viewport,
    scrollTo: (x: number, y: number) => scrolls.push([x, y]),
    document: { documentElement: { style: { setProperty: (name: string, value: string) => styles.set(name, value) } } },
  } as unknown as Window;
  return { view, viewport, styles, scrolls };
}

test("the home screen app follows the visible height and stays at the top", () => {
  const { view, viewport, styles, scrolls } = fake(true);
  pinToViewport(view);
  assert.equal(styles.get("--app-height"), "793px");
  viewport.height = 457;
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(styles.get("--app-height"), "457px");
  viewport.dispatchEvent(new Event("scroll"));
  assert.deepEqual(scrolls.at(-1), [0, 0]);
});

test("pinch zoom does not resize the app", () => {
  const { view, viewport, styles, scrolls } = fake(true);
  pinToViewport(view);
  const before = scrolls.length;
  Object.assign(viewport, { height: 300, scale: 2.5 });
  viewport.dispatchEvent(new Event("resize"));
  assert.equal(styles.get("--app-height"), "793px");
  assert.equal(scrolls.length, before);
});

test("a normal browser tab is left alone", () => {
  const { view, styles, scrolls } = fake(false);
  pinToViewport(view);
  assert.equal(styles.size, 0);
  assert.equal(scrolls.length, 0);
});
