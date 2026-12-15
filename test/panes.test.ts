/**
 * A window with more than one pane, and the panel that shows it.
 *
 * A pane belongs to the window, and the panel shows the window: a pane that goes leaves another pane of the same
 * window in its place, and the panel goes only when the window has no pane left. These tests drive the page in
 * Chromium, against a real Rex server of the preview's own, with a real keyboard.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import puppeteer, { type Browser, type KeyInput, type Page } from "puppeteer-core";

const ROOT = join(import.meta.dir, "..");
const FIRST_PORT = Number(process.env.REX_PANES_PORT ?? 4731);

/** The Chromium on this machine: the one that Pi Pocket uses for its browser, or one of the usual names. */
function chromePath(): string {
  const named = process.env.CHROME_PATH;

  if (named !== undefined) return named;

  for (const candidate of [
    "/opt/chromium/1731015/chrome-linux/chrome",
    "/opt/chromium/1731004/chrome-linux/chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ]) {
    if (Bun.file(candidate).size > 0) return candidate;
  }

  throw new Error("No Chromium found: set CHROME_PATH to one.");
}

let browser: Browser;
let nextPort = FIRST_PORT;

const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

/** A preview of its own, so that one test's window is not the next test's. */
async function withPreview(run: (page: Page) => Promise<void>): Promise<void> {
  const port = nextPort++;
  const base = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(["bun", "run", join(ROOT, "scripts", "preview.ts")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdout: "ignore",
    stderr: "inherit",
  });

  try {
    for (let attempt = 0; ; attempt++) {
      try {
        if ((await fetch(`${base}/api/x/rex/terminals`)).ok) break;
      } catch {
        // Not up yet.
      }

      if (attempt > 200) throw new Error("The preview server did not start.");
      await Bun.sleep(100);
    }

    const page = await browser.newPage();

    try {
      await page.setViewport({ width: 1000, height: 700, hasTouch: true, deviceScaleFactor: 2 });
      await page.goto(`${base}/?panel=terminal`, { waitUntil: "networkidle2" });
      await page.waitForSelector(".gt-input", { timeout: 20_000 });
      await settle(800);

      await run(page);
    } finally {
      await page.close();
    }
  } finally {
    server.kill();
  }
}

/** What the panel shows: whether it is there at all, and the panes that its drawing holds. */
const shown = (page: Page) =>
  page.evaluate(() => ({
    open: document.querySelector(".gt-panes") !== null,
    leaves: [...document.querySelectorAll(".gt-leaf")].map((leaf) =>
      leaf.classList.contains("is-focused"),
    ),
    strip: [...document.querySelectorAll(".gt-switcher .gt-pane")].map(
      (one) => one.getAttribute("aria-current") === "true",
    ),
    notes: [...document.querySelectorAll(".gt-note")].map((one) => one.textContent?.trim() ?? ""),
  }));

/** The shells that the module watches, and whether each is alive. */
const shells = (page: Page) =>
  page.evaluate(async () => {
    const answer = await fetch("/api/x/rex/terminals").then((each) => each.json());

    return (answer.terminals as Array<{ alive: boolean }>).filter((each) => each.alive).length;
  });

/** Types a line into a pane, through a real keyboard: a tap on its screen, then the keys. */
async function typeAt(page: Page, selector: string, index: number, text: string): Promise<void> {
  const screens = await page.$$(selector);
  const screen = screens[index];

  if (screen === undefined) throw new Error(`No terminal ${index} of ${selector}.`);

  await screen.click();
  await settle(300);
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

/** Splits the pane that is shown, and waits for the split to be drawn. */
async function split(page: Page): Promise<void> {
  await page.click('button[title="Split right"]');
  await settle(2500);
}

/** Taps a key of the row, by the label it carries: its aria-label, or its glyph. */
async function tapRowKey(page: Page, label: string): Promise<void> {
  const box = await page.evaluate((wanted) => {
    const key = [...document.querySelectorAll(".gt-keys .gt-key")].find(
      (each) =>
        (each.textContent ?? "").trim() === wanted || each.getAttribute("aria-label") === wanted,
    );

    if (!key) return null;

    const rect = key.getBoundingClientRect();

    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, label);

  if (box === null) throw new Error(`No key of the row is ${label}.`);

  await page.touchscreen.tap(box.x, box.y);
  await settle(400);
}

/** A Control+Shift chord, held and pressed together. */
async function chord(page: Page, code: KeyInput): Promise<void> {
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press(code);
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
}

beforeAll(async () => {
  browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
  });
}, 40_000);

afterAll(async () => {
  await browser?.close();
});

describe("a pane of a window that holds another", () => {
  test("a shell that a person leaves shows another pane, and keeps the panel", async () => {
    await withPreview(async (page) => {
      await split(page);
      await split(page);

      expect((await shown(page)).leaves.length).toBe(3);

      // The middle pane leaves, as a person's `exit` does.
      await typeAt(page, ".gt-leaf .gt-view", 1, "exit");
      await settle(3000);

      const after = await shown(page);
      expect(after.open).toBe(true);
      expect(after.leaves.length).toBe(2);
      expect(after.leaves.some(Boolean)).toBe(true);
      expect(await shells(page)).toBe(2);
    });
  }, 40_000);

  test("a pane that a person closes shows another pane, and keeps the panel", async () => {
    await withPreview(async (page) => {
      await split(page);
      await split(page);

      const closes = await page.$$(".gt-leaf .gt-leaf-btn:nth-of-type(2)");
      await closes[1]?.click();
      await settle(3000);

      const after = await shown(page);
      expect(after.open).toBe(true);
      expect(after.leaves.length).toBe(2);
      expect(after.leaves.some(Boolean)).toBe(true);
      expect(await shells(page)).toBe(2);
    });
  }, 40_000);

  test("the panel goes with the last pane of the window", async () => {
    await withPreview(async (page) => {
      await split(page);

      // The pane that the split shows leaves: the window is left with one pane, which the panel shows.
      await typeAt(page, ".gt-leaf .gt-view", 1, "exit");
      await settle(3000);

      let after = await shown(page);
      expect(after.open).toBe(true);
      expect(after.leaves.length).toBe(0);
      expect(after.notes.length).toBe(0);
      expect(await shells(page)).toBe(1);

      // The last pane leaves, and takes the window and the panel with it.
      await typeAt(page, ".gt-view", 0, "exit");
      await settle(3000);

      after = await shown(page);
      expect(after.open).toBe(false);
    });
  }, 40_000);

  test("Control+Shift+O and Control+Shift+E split the pane, and Control+Shift+Enter zooms it", async () => {
    await withPreview(async (page) => {
      await page.click(".gt-view");
      await settle(300);

      await chord(page, "KeyO");
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(2);

      await chord(page, "KeyE");
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(3);

      await chord(page, "Enter");
      await settle(2500);

      const zoomed = await shown(page);
      expect(zoomed.leaves.length).toBe(0);
      expect(zoomed.strip.filter(Boolean)).toHaveLength(1);

      await chord(page, "Enter");
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(3);
    });
  }, 40_000);

  test("the row's Control and Shift, held for the next letter, split and zoom as the chords do", async () => {
    await withPreview(async (page) => {
      await page.click(".gt-view");
      await settle(600);

      await tapRowKey(page, "Control");
      await tapRowKey(page, "⇧");
      await page.keyboard.type("o");
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(2);

      // The split pane takes the focus by a tap, as it does after the button split.
      await page.click(".gt-leaf .gt-view");
      await settle(600);

      await tapRowKey(page, "Control");
      await tapRowKey(page, "⇧");
      await page.keyboard.press("Enter");
      await settle(2500);

      const zoomed = await shown(page);
      expect(zoomed.leaves.length).toBe(0);
      expect(zoomed.strip.filter(Boolean)).toHaveLength(1);
    });
  }, 40_000);

  test("the row's Control with the keyboard's Shift splits and zooms as the chords do", async () => {
    await withPreview(async (page) => {
      await page.click(".gt-view");
      await settle(600);

      // Control from the row, Shift held under the hands, then the letter.
      await tapRowKey(page, "Control");
      await page.keyboard.down("Shift");
      await page.keyboard.press("KeyO");
      await page.keyboard.up("Shift");
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(2);

      await page.click(".gt-leaf .gt-view");
      await settle(600);

      // Control from the row, and the glass keyboard's Shift: an uppercase letter with no flag to say so.
      await tapRowKey(page, "Control");
      await page.evaluate(() => {
        const input = document.querySelector(".gt-leaf .gt-input") as HTMLTextAreaElement;

        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "O",
            code: "KeyO",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      await settle(2500);

      expect((await shown(page)).leaves.length).toBe(3);

      await page.click(".gt-leaf .gt-view");
      await settle(600);

      // Control from the row, Shift held under the hands, then Enter.
      await tapRowKey(page, "Control");
      await page.keyboard.down("Shift");
      await page.keyboard.press("Enter");
      await page.keyboard.up("Shift");
      await settle(2500);

      const zoomed = await shown(page);
      expect(zoomed.leaves.length).toBe(0);
      expect(zoomed.strip.filter(Boolean)).toHaveLength(1);
    });
  }, 40_000);

  test("the row stands at the bottom of the page while the terminal has the focus", async () => {
    await withPreview(async (page) => {
      await page.click(".gt-view");
      await settle(900);

      const row = await page.evaluate(() => {
        const pageEl = document.querySelector(".gt-page") as HTMLElement;
        const keys = document.querySelector(".gt-keys");

        if (keys === null) return null;

        return {
          height: pageEl.style.height,
          box: Math.round(pageEl.getBoundingClientRect().bottom),
          keys: Math.round(keys.getBoundingClientRect().bottom),
          // The edge of the box that the app hands the page, which is where a keyboard's own bar stands.
          room: Math.round(window.innerHeight),
        };
      });

      // The row is up because the terminal's own field took the focus. No script sets the page's height: the page takes
      // the box that the app gives it, and the frame that the app keeps under that box, in its own stylesheet.
      expect(row).not.toBeNull();
      expect(row!.height).toBe("");
      expect(row!.keys).toBe(row!.box);
      expect(row!.box).toBeGreaterThanOrEqual(row!.room - 1);
      expect(row!.box).toBeLessThanOrEqual(row!.room);

      // And the space below the row matches the space above it, measured to the edge of that box rather than to the
      // row's own: the app's frame stands under the row, and a page that left it there floated the row above the keys.
      const gaps = await page.evaluate(() => {
        const border = document.querySelector(".rex-term-host")?.getBoundingClientRect();
        const control = document.querySelector(".gt-key.gt-round")?.getBoundingClientRect();

        if (!border || !control) return null;

        return { above: control.top - border.bottom, below: window.innerHeight - control.bottom };
      });

      expect(gaps).not.toBeNull();
      expect(gaps!.above).toBeGreaterThan(0);
      expect(Math.abs(gaps!.below - gaps!.above)).toBeLessThanOrEqual(2);
    });
  }, 40_000);
});
