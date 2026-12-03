/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PreviewCompileControls } from "../src/renderer/features/compile/PreviewCompileControls";
import { PdfViewer } from "../src/renderer/features/pdf/PdfViewer";

const pdf = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ GlobalWorkerOptions: {}, getDocument: pdf.getDocument }));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url", () => ({ default: "worker.js" }));

let intersections: { callback: IntersectionObserverCallback; element: Element; disconnect: ReturnType<typeof vi.fn> }[];
let resize: ResizeObserverCallback;
let destroy: ReturnType<typeof vi.fn>;
let renders: { number: number; cancel: ReturnType<typeof vi.fn>; scale: number }[];
let getPage: ReturnType<typeof vi.fn>;
let holdRenders: boolean;
let finishRenders: (() => void)[];

async function findObservedPage(number: number) {
  const page = await screen.findByRole("img", { name: `Page ${number}` });
  await waitFor(() => expect(intersections.some(({ element }) => element === page)).toBe(true));
  return page;
}

function intersect(number: number, visible = true) {
  const observer = intersections.find(({ element }) => (element as HTMLElement).dataset.pageNumber === String(number));
  if (!observer) throw new Error(`Missing observer for page ${number}`);
  observer.callback([{ isIntersecting: visible, target: observer.element } as IntersectionObserverEntry], {} as IntersectionObserver);
}

async function flushUI(action: () => void) {
  await act(async () => {
    action();
    // Flush the asynchronous PDF page load before checking the canvas render.
    await Promise.resolve();
  });
}

function mockAnimationFrames() {
  let nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
    frames.set(++nextId, callback);
    return nextId;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => frames.delete(id)));
  return () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  };
}

beforeEach(() => {
  intersections = [];
  renders = [];
  holdRenders = false;
  finishRenders = [];
  destroy = vi.fn().mockResolvedValue(undefined);
  getPage = vi.fn((number: number) => Promise.resolve({
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
      scale,
      convertToViewportRectangle: (rect: number[]) => [(rect[0] ?? 0) * scale, (rect[1] ?? 0) * scale, (rect[2] ?? 0) * scale, (rect[3] ?? 0) * scale]
    }),
    getTextContent: () => Promise.resolve({
      items: [
        { str: "Test paragraph", transform: [12, 0, 0, 12, 100, 150], width: 200, height: 14 }
      ]
    }),
    render: ({ viewport }: { viewport: { scale: number } }) => {
      const cancel = vi.fn();
      renders.push({ number, cancel, scale: viewport.scale });
      return { promise: holdRenders ? new Promise<void>((resolve) => finishRenders.push(resolve)) : Promise.resolve(), cancel };
    }
  }));
  pdf.getDocument.mockReset().mockReturnValue({ promise: Promise.resolve({ numPages: 3, getPage }), destroy });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(element: Element) { intersections.push({ callback: this.callback, element, disconnect: this.disconnect }); }
    disconnect = vi.fn();
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe = vi.fn();
    disconnect = vi.fn();
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("continuous PDF preview", () => {
  it("puts Recompile, Cancel, and the Auto Compile menu at the start of the preview toolbar", () => {
    const build = vi.fn();
    const cancel = vi.fn();
    const setAutoCompile = vi.fn();
    const preview = (phase: "idle" | "running", autoCompile = false, hasRoot = true) => React.createElement(PdfViewer, {
      stale: false,
      onClose: vi.fn(),
      toolbarAction: React.createElement(PreviewCompileControls, {
        event: { phase, message: phase === "idle" ? "Ready to compile" : "Compiling…" },
        hasRoot, autoCompile, onCompile: build, onCancel: cancel, onSetAutoCompile: setAutoCompile
      })
    });
    const view = render(preview("idle", false));
    const recompileButton = screen.getByRole("button", { name: "Recompile" });
    expect(recompileButton.closest("header")?.querySelector("button")).toBe(recompileButton);
    expect(screen.queryByText("PDF", { exact: true })).toBeNull();
    fireEvent.click(recompileButton);
    expect(build).toHaveBeenCalledOnce();

    // Open Auto Compile dropdown and switch from Off -> On
    const optionsButton = screen.getByRole("button", { name: "Compile options" });
    expect(optionsButton.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(optionsButton);
    expect(optionsButton.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: "Auto Compile" });
    const onItem = screen.getByRole("menuitemradio", { name: "On" });
    const offItem = screen.getByRole("menuitemradio", { name: "Off" });
    expect(menu).toBeTruthy();
    expect(onItem.getAttribute("aria-checked")).toBe("false");
    expect(offItem.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(onItem);
    expect(setAutoCompile).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole("menu", { name: "Auto Compile" })).toBeNull();

    // Rerender with autoCompile enabled, verify On is checked and switching back to Off works
    view.rerender(preview("idle", true));
    fireEvent.click(screen.getByRole("button", { name: "Compile options" }));
    expect(screen.getByRole("menuitemradio", { name: "On" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Off" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "On" }));
    expect(setAutoCompile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Compile options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Off" }));
    expect(setAutoCompile).toHaveBeenLastCalledWith(false);

    // Escape closes the dropdown and returns focus to the trigger
    fireEvent.click(screen.getByRole("button", { name: "Compile options" }));
    fireEvent.keyDown(screen.getByRole("menu", { name: "Auto Compile" }), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Auto Compile" })).toBeNull();

    // Running state shows Cancel while keeping Compile options clickable
    view.rerender(preview("running", true));
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    expect(cancelButton.closest("header")?.querySelector("button")).toBe(cancelButton);
    fireEvent.click(cancelButton);
    expect(cancel).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Compile options" })).not.toHaveProperty("disabled", true);

    // Without a root document, Recompile is disabled while Compile options stays interactive
    view.rerender(preview("idle", false, false));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Recompile" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Compile options" }).disabled).toBe(false);
  });

  it("lists every page but renders only nearby pages and releases offscreen canvases", async () => {
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    await findObservedPage(3);
    expect(screen.getAllByRole("img")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    expect(renders).toHaveLength(0);
    await flushUI(() => intersect(1));
    expect(renders.map(({ number }) => number)).toEqual([1]);
    expect(getPage).not.toHaveBeenCalledWith(3);
    await flushUI(() => { intersect(1, false); intersect(2); });
    expect(renders[0]?.cancel).toHaveBeenCalled();
    expect(renders.map(({ number }) => number)).toEqual([1, 2]);
    expect(view.container.querySelectorAll("canvas")).toHaveLength(1);
    view.unmount();
    expect(destroy).toHaveBeenCalledOnce();
    expect(intersections.every(({ disconnect }) => disconnect.mock.calls.length > 0)).toBe(true);
  });

  it("fits to resized width, preserves explicit zoom, and cancels superseded renders", async () => {
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: true, onClose: vi.fn() }));
    await findObservedPage(1);
    await flushUI(() => intersect(1));
    await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(renders.at(-1)?.scale).toBe(1);
    expect(renders[0]?.cancel).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(renders.at(-1)?.scale).toBeCloseTo(1.1));
    await flushUI(() => resize([{ contentRect: { width: 332 } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(renders.at(-1)?.scale).toBeCloseTo(1.1);
    fireEvent.click(screen.getByRole("button", { name: "Fit PDF to width" }));
    await waitFor(() => expect(renders.at(-1)?.scale).toBe(0.5));
    expect(screen.getByText("Out of date")).toBeTruthy();
  });

  it("shows a fresh preview with compilation errors", async () => {
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, hasCompileErrors: true, onClose: vi.fn() }));
    await screen.findByRole("img", { name: "Page 1" });
    expect(screen.getByText("With errors")).toBeTruthy();
    expect(screen.queryByText("Out of date")).toBeNull();
  });

  it("batches pinch deltas per frame and keeps the canvas until the gesture settles", async () => {
    const flushFrame = mockAnimationFrames();
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    const page = await findObservedPage(1);
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    await flushUI(() => { intersect(1); resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver); });
    const canvas = view.container.querySelector("canvas");
    const initialRenderCount = renders.length;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const wheel = new WheelEvent("wheel", { ctrlKey: true, deltaY: -10, bubbles: true, cancelable: true });
    fireEvent(viewport, wheel);
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -10 });
    expect(wheel.defaultPrevented).toBe(true);
    expect(requestAnimationFrame).toHaveBeenCalledOnce();
    expect(page.style.width).toBe("600px");
    await flushUI(flushFrame);
    expect(Number.parseFloat(page.style.width)).toBeCloseTo(600 * Math.exp(0.2));
    expect(view.container.querySelector("canvas")).toBe(canvas);
    expect(renders).toHaveLength(initialRenderCount);
    await flushUI(() => vi.advanceTimersByTime(149));
    expect(renders).toHaveLength(initialRenderCount);
    await flushUI(() => vi.advanceTimersByTime(1));
    expect(renders).toHaveLength(initialRenderCount + 1);
    expect(renders.at(-1)?.scale).toBeCloseTo(Math.exp(0.2));
    expect(view.container.querySelector("canvas")).not.toBe(canvas);
    expect(canvas?.width).toBe(0);
    // A panel resize must preserve the explicit zoom chosen by the gesture.
    await flushUI(() => resize([{ contentRect: { width: 332 } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(Number.parseFloat(page.style.width)).toBeCloseTo(600 * Math.exp(0.2));
  });

  it("anchors pinch zoom to the pointer on both axes without repeating a source jump", async () => {
    const flushFrame = mockAnimationFrames();
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    const page2 = await screen.findByRole("img", { name: "Page 2" });
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 100, left: 100, width: 400, height: 500 } as DOMRect);
    screen.getAllByRole<HTMLElement>("img").forEach((frame, index) => {
      vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => {
        const width = Number.parseFloat(frame.style.width);
        const height = width * 800 / 600;
        const top = 100 + 16 + index * (height + 16) - viewport.scrollTop;
        const left = 100 + Math.max(16, (400 - width) / 2) - viewport.scrollLeft;
        return { top, left, width, height, bottom: top + height } as DOMRect;
      });
    });
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo;
    view.rerender(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn(),
      jumpTarget: { page: 2, x: 200, y: 300, nonce: 1 } }));
    scrollTo.mockClear();
    viewport.scrollTop = 1000;
    viewport.scrollLeft = 70;
    const before = page2.getBoundingClientRect();
    const x = (260 - before.left) / before.width;
    const y = (300 - before.top) / before.height;
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -20, clientX: 260, clientY: 300 });
    await flushUI(flushFrame);
    const after = page2.getBoundingClientRect();
    expect(after.left + after.width * x).toBeCloseTo(260);
    expect(after.top + after.height * y).toBeCloseTo(300);
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: 20, clientX: 260, clientY: 300 });
    await flushUI(flushFrame);
    expect(page2.getBoundingClientRect().left + 600 * x).toBeCloseTo(260);
    expect(page2.getBoundingClientRect().top + 800 * y).toBeCloseTo(300);
    expect(viewport.scrollTop).toBeCloseTo(1000);
    expect(viewport.scrollLeft).toBeCloseTo(70);
  });

  it("keeps the last complete canvas visible while rendering and ignores canceled render completions", async () => {
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    await findObservedPage(1);
    await flushUI(() => intersect(1));
    const canvas = view.container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    holdRenders = true;
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(renders.at(-2)?.cancel).toHaveBeenCalledOnce();
    expect(view.container.querySelector("canvas")).toBe(canvas);
    await flushUI(() => finishRenders[0]?.());
    expect(view.container.querySelector("canvas")).toBe(canvas);
    await flushUI(() => finishRenders[1]?.());
    expect(view.container.querySelector("canvas")).not.toBe(canvas);
    expect(view.container.querySelectorAll("canvas")).toHaveLength(1);
    expect(canvas?.width).toBe(0);
  });

  it("leaves ordinary trackpad scrolling native and limits Ctrl+wheel zoom", async () => {
    const flushFrame = mockAnimationFrames();
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    const page = await screen.findByRole("img", { name: "Page 1" });
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    const scroll = new WheelEvent("wheel", { deltaX: 12, deltaY: 24, bubbles: true, cancelable: true });
    fireEvent(viewport, scroll);
    expect(scroll.defaultPrevented).toBe(false);
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -10000 });
    await flushUI(flushFrame);
    expect(page.style.width).toBe("1800px");
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: 10000 });
    await flushUI(flushFrame);
    expect(page.style.width).toBe("150px");
    fireEvent.click(screen.getByRole("button", { name: "Fit PDF to width" }));
    expect(screen.getByRole("button", { name: "Fit PDF to width" }).getAttribute("aria-pressed")).toBe("true");
  });

  it.each([{ deltaMode: 0, deltaY: -16 }, { deltaMode: 1, deltaY: -1 }, { deltaMode: 2, deltaY: -0.032 }])(
    "normalizes wheel units for zoom ($deltaMode)", async ({ deltaMode, deltaY }) => {
      const flushFrame = mockAnimationFrames();
      render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
      const page = await screen.findByRole("img", { name: "Page 1" });
      const viewport = screen.getByRole("region", { name: /PDF pages/ });
      Object.defineProperty(viewport, "clientHeight", { value: 500 });
      await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
      fireEvent.wheel(viewport, { ctrlKey: true, deltaMode, deltaY });
      await flushUI(flushFrame);
      expect(Number.parseFloat(page.style.width)).toBeCloseTo(600 * Math.exp(0.16));
    }
  );

  it("cancels pending pinch frames and timers when replacing the document or unmounting", async () => {
    const flushFrame = mockAnimationFrames();
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    await screen.findByRole("img", { name: "Page 1" });
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -20 });
    view.rerender(React.createElement(PdfViewer, { url: "artifact:second", stale: false, onClose: vi.fn() }));
    expect(cancelAnimationFrame).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await flushUI(flushFrame);
    fireEvent.wheel(viewport, { ctrlKey: true, deltaY: -20 });
    view.unmount();
    expect(cancelAnimationFrame).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tracks the reading page while scrolling and offers validated direct navigation", async () => {
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    const last = await screen.findByRole("img", { name: "Page 3" });
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 0, height: 600 } as DOMRect);
    screen.getAllByRole("img").forEach((frame, index) => {
      vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ bottom: -100 + index * 800 } as DOMRect);
    });
    fireEvent.scroll(viewport);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Go to page" });
    expect(input.value).toBe("2");
    last.scrollIntoView = vi.fn();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(last.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(input.value).toBe("3");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("3");
    expect(last.scrollIntoView).toHaveBeenCalledOnce();
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("3");
  });

  it("keeps the same reading position when fitting a resized panel", async () => {
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    await screen.findByRole("img", { name: "Page 3" });
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 0, height: 600 } as DOMRect);
    const pages = screen.getAllByRole<HTMLElement>("img");
    pages.forEach((frame, index) => {
      vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => {
        const width = Number.parseFloat(frame.style.width);
        const height = width * 800 / 600;
        const top = index * (height + 16) + 16 - viewport.scrollTop;
        return { top, bottom: top + height, height } as DOMRect;
      });
    });
    // Read one quarter down page 2 at scale 1.
    await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
    viewport.scrollTop = 16 + 816 + 200;
    fireEvent.scroll(viewport);
    await flushUI(() => resize([{ contentRect: { width: 332 } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(viewport.scrollTop).toBeCloseTo(16 + 416 + 100);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Go to page" }).value).toBe("2");
  });

  it.each([
    { numPages: 4, expectedPage: 3, hidden: false },
    { numPages: 2, expectedPage: 2, hidden: false },
    { numPages: 4, expectedPage: 3, hidden: true }
  ])("restores the reading position after recompiling to $numPages pages (hidden: $hidden)", async ({ numPages, expectedPage, hidden }) => {
    let finish!: (document: PDFDocumentProxy) => void;
    const firstDestroy = vi.fn().mockResolvedValue(undefined);
    pdf.getDocument
      .mockReturnValueOnce({ promise: Promise.resolve({ numPages: 3, getPage }), destroy: firstDestroy })
      .mockReturnValueOnce({ promise: new Promise<PDFDocumentProxy>((resolve) => { finish = resolve; }), destroy });
    const props = { stale: false, onClose: vi.fn(), jumpTarget: { page: 1, x: 150, y: 250, nonce: 1 } };
    const view = render(React.createElement(PdfViewer, { ...props, url: "artifact:first" }));
    const oldPage = await screen.findByRole("img", { name: "Page 3" });
    await waitFor(() => expect(view.container.querySelector(".pdf-synctex-highlight")).not.toBeNull());
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    let visible = true;
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 0, height: 500 } as DOMRect);
    const getBounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (!this.dataset.pageNumber) return getBounds.call(this);
      if (!visible) return { top: 0, bottom: 0, height: 0 } as DOMRect;
      const [width = 600, height = 800] = this.style.aspectRatio.split("/").map(Number);
      const scaledHeight = Number.parseFloat(this.style.width) * height / width;
      const top = 16 + (Number(this.dataset.pageNumber) - 1) * (scaledHeight + 16) - viewport.scrollTop;
      return { top, bottom: top + scaledHeight, height: scaledHeight } as DOMRect;
    });
    await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
    fireEvent.pointerDown(viewport);
    viewport.scrollTop = 16 + 816 + 100;
    fireEvent.scroll(viewport);

    view.rerender(React.createElement(PdfViewer, { ...props, url: "artifact:second" }));
    expect(screen.getByRole("img", { name: "Page 3" })).toBe(oldPage);
    expect(viewport.scrollTop).toBe(932);
    expect(firstDestroy).not.toHaveBeenCalled();
    viewport.scrollTop = 16 + 2 * 816 + 200;
    fireEvent.scroll(viewport);

    const nextPage = { getViewport: () => ({ width: 500, height: 1000 }) };
    visible = !hidden;
    await flushUI(() => finish({ numPages, getPage: () => Promise.resolve(nextPage) } as unknown as PDFDocumentProxy));
    expect(screen.getAllByRole("img")).toHaveLength(numPages);
    expect(screen.getByRole("img", { name: `Page ${expectedPage}` })).not.toBe(oldPage);
    if (hidden) {
      viewport.scrollTop = 0;
      visible = true;
      await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));
    }
    // The new page is 1200px tall at fit-to-width. Keep one quarter of it above the viewport.
    expect(viewport.scrollTop).toBeCloseTo(16 + (expectedPage - 1) * 1216 + 300);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Go to page" }).value).toBe(String(expectedPage));
    expect(view.container.querySelector(".pdf-synctex-highlight")).toBeNull();
    expect(firstDestroy).toHaveBeenCalledOnce();
    view.rerender(React.createElement(PdfViewer, { stale: false, onClose: props.onClose }));
    expect(viewport.scrollTop).toBe(0);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("ignores a late document load after a newer artifact replaces it", async () => {
    let finish!: (document: PDFDocumentProxy) => void;
    const firstDestroy = vi.fn().mockResolvedValue(undefined);
    pdf.getDocument.mockReturnValueOnce({ promise: new Promise<PDFDocumentProxy>((resolve) => { finish = resolve; }), destroy: firstDestroy });
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn() }));
    view.rerender(React.createElement(PdfViewer, { url: "artifact:second", stale: false, onClose: vi.fn() }));
    await screen.findByRole("img", { name: "Page 3" });
    await flushUI(() => finish({ numPages: 99, getPage } as unknown as PDFDocumentProxy));
    expect(screen.getAllByRole("img")).toHaveLength(3);
    expect(firstDestroy).toHaveBeenCalledOnce();
    view.rerender(React.createElement(PdfViewer, { stale: false, onClose: vi.fn() }));
    expect(screen.getByText("No PDF yet")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows actionable PDF load errors", async () => {
    pdf.getDocument.mockReturnValueOnce({ promise: Promise.reject(new Error("Invalid PDF")), destroy });
    render(React.createElement(PdfViewer, { url: "artifact:broken", stale: false, onClose: vi.fn() }));
    expect(await screen.findByText("Invalid PDF")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("triggers inverse SyncTeX on double click or Cmd-click", async () => {
    const onInverseSync = vi.fn<(input: { page: number; x: number; y: number }) => void>();
    render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose: vi.fn(), onInverseSync }));
    const page2 = await screen.findByRole("img", { name: "Page 2" });
    vi.spyOn(page2, "getBoundingClientRect").mockReturnValue({
      left: 10,
      top: 20,
      width: 600,
      height: 800
    } as DOMRect);

    // Double click at (110, 220) relative to viewport -> (100, 200) on page
    fireEvent.doubleClick(page2, { clientX: 110, clientY: 220 });
    expect(onInverseSync).toHaveBeenCalledTimes(1);
    const firstCall = onInverseSync.mock.calls[0]?.[0];
    expect(firstCall?.page).toBe(2);
    expect(firstCall?.x).toBeCloseTo(133.93, 1);
    expect(firstCall?.y).toBeCloseTo(267.86, 1);

    // Cmd-click
    fireEvent.click(page2, { metaKey: true, clientX: 110, clientY: 220 });
    expect(onInverseSync).toHaveBeenCalledTimes(2);
  });

  it("handles jumpTarget by rendering highlight marker", async () => {
    const view = render(React.createElement(PdfViewer, {
      url: "artifact:first",
      stale: false,
      onClose: vi.fn(),
      jumpTarget: { page: 1, x: 150, y: 250, nonce: 12345 }
    }));
    await screen.findByRole("img", { name: "Page 1" });
    await waitFor(() => expect(view.container.querySelector(".pdf-synctex-highlight")).not.toBeNull());
    const lineHighlight = view.container.querySelector(".pdf-synctex-line-highlight");
    expect(lineHighlight).not.toBeNull();
  });

  it("centers a source target inside the PDF scroll viewport, including horizontal zoom overflow", async () => {
    const onClose = vi.fn();
    const view = render(React.createElement(PdfViewer, {url: "artifact:first", stale: false, onClose}));
    const frame = await screen.findByRole("img", {name: "Page 3"});
    const viewport = screen.getByRole("region", {name: /PDF pages/});
    await flushUI(() => resize([{contentRect: {width: 632}} as ResizeObserverEntry], {} as ResizeObserver));
    Object.defineProperties(viewport, {clientHeight: {value: 500}, clientWidth: {value: 400}});
    viewport.scrollTop = 300; viewport.scrollLeft = 50;
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({top: 100, left: 100} as DOMRect);
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({top: 700, left: 80} as DOMRect);
    const scrollTo = vi.fn(); viewport.scrollTo = scrollTo;
    view.rerender(React.createElement(PdfViewer, {url: "artifact:first", stale: false, onClose,
      jumpTarget: {page: 3, x: 550, y: 250, nonce: 1}}));
    expect(scrollTo).toHaveBeenCalledWith({top: 900, left: 380, behavior: "smooth"});
    expect(screen.getByRole<HTMLInputElement>('textbox', {name: 'Go to page'}).value).toBe('3');
  });

  it("clears the old source highlight when another PDF replaces the preview", async () => {
    const onClose = vi.fn();
    const view = render(React.createElement(PdfViewer, {url: "artifact:first", stale: false, onClose,
      jumpTarget: {page: 1, x: 150, y: 250, nonce: 1}}));
    await screen.findByRole("img", {name: "Page 1"});
    await waitFor(() => expect(view.container.querySelector('.pdf-synctex-highlight')).not.toBeNull());
    view.rerender(React.createElement(PdfViewer, {url: "artifact:second", stale: false, onClose, jumpTarget: null}));
    await screen.findByRole("img", {name: "Page 1"});
    expect(view.container.querySelector('.pdf-synctex-highlight')).toBeNull();
  });

  it("renders light yellow hover highlight when mouse hovers over jumpable text region and removes on mouse leave", async () => {
    const view = render(React.createElement(PdfViewer, {
      url: "artifact:first",
      stale: false,
      onClose: vi.fn()
    }));
    await findObservedPage(1);
    await flushUI(() => intersect(1));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const page1 = screen.getByRole("img", { name: "Page 1" });

    // Moving over blank margin (e.g. x: 10, y: 10) -> no hover highlight
    fireEvent.mouseMove(page1, { clientX: 10, clientY: 10 });
    expect(view.container.querySelector(".pdf-hover-highlight")).toBeNull();

    // Moving over text region (mapped to unscaled 154, 154) -> light yellow hover highlight on that region
    await waitFor(() => {
      fireEvent.mouseMove(page1, { clientX: 115, clientY: 115 });
      const hover = view.container.querySelector(".pdf-hover-highlight");
      expect(hover).not.toBeNull();
    });
    expect(page1.classList.contains("is-hovering-jumpable")).toBe(true);

    // Leaving page -> highlight removed
    fireEvent.mouseLeave(page1);
    expect(view.container.querySelector(".pdf-hover-highlight")).toBeNull();
    expect(page1.classList.contains("is-hovering-jumpable")).toBe(false);
  });

  it("keeps the jumped PDF target centered when ResizeObserver fires immediately after opening", async () => {
    const onClose = vi.fn();
    const view = render(React.createElement(PdfViewer, { url: "artifact:first", stale: false, onClose }));
    const viewport = screen.getByRole("region", { name: /PDF pages/ });
    const pages = await screen.findAllByRole<HTMLElement>("img");
    Object.defineProperties(viewport, { clientHeight: { value: 500 }, clientWidth: { value: 600 } });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 0, left: 0, width: 600, height: 500 } as DOMRect);
    pages.forEach((frame, index) => {
      vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => {
        const width = Number.parseFloat(frame.style.width);
        const height = width * 800 / 600;
        const top = 16 + index * (height + 16) - viewport.scrollTop;
        const left = Math.max(16, (600 - width) / 2) - viewport.scrollLeft;
        return { top, left, width, height, bottom: top + height } as DOMRect;
      });
    });

    // Jump to Page 3 while viewport width is still initial 480, then ResizeObserver fires with 632 (scale = 1)
    view.rerender(React.createElement(PdfViewer, {
      url: "artifact:first", stale: false, onClose,
      jumpTarget: { page: 3, x: 120, y: 300, nonce: 1 }
    }));
    // Simulate smooth scroll still near top when ResizeObserver fires (e.g. panel unhidden or scrollbar appeared)
    viewport.scrollTop = 0;
    await flushUI(() => resize([{ contentRect: { width: 632 } } as ResizeObserverEntry], {} as ResizeObserver));

    // Must re-center on Page 3 y=300 at scale=1 (16 + 2 * 816 + 300 - 250 = 1698), NOT snap back to Page 1!
    expect(viewport.scrollTop).toBeCloseTo(16 + 2 * 816 + 300 - 250);
  });

  it("remounts highlight nodes on consecutive jumps to the same page so the pulse replays", async () => {
    const onClose = vi.fn();
    const view = render(React.createElement(PdfViewer, {
      url: "artifact:first", stale: false, onClose,
      jumpTarget: { page: 1, x: 120, y: 200, nonce: 1 }
    }));
    await screen.findByRole("img", { name: "Page 1" });
    const firstDot = await waitFor(() => {
      const el = view.container.querySelector(".pdf-synctex-highlight");
      expect(el).not.toBeNull();
      return el!;
    });

    view.rerender(React.createElement(PdfViewer, {
      url: "artifact:first", stale: false, onClose,
      jumpTarget: { page: 1, x: 200, y: 350, nonce: 2 }
    }));
    const secondDot = view.container.querySelector(".pdf-synctex-highlight");
    expect(secondDot).not.toBeNull();
    expect(secondDot).not.toBe(firstDot);
  });
});
