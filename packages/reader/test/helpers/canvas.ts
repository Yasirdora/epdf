/**
 * A canvas that draws nothing and writes down what it was asked to draw, so
 * the painter can be tested without a browser.
 */
import { PdfFile } from '../../src/file.js';
import type { Canvas } from '../../src/painter.js';
import { renderPage, type RenderOptions } from '../../src/render.js';

export interface Drawn {
  op: 'fill' | 'stroke' | 'fillText' | 'strokeText' | 'fillRect' | 'drawImage' | 'clip';
  fill: unknown;
  stroke: unknown;
  alpha: number;
  blend: string;
  transform: number[];
  text?: string;
  /** how many segments the path has */
  segments?: number;
  lineWidth?: number;
  canvas?: { width: number; height: number };
}

class FakePath {
  segments = 0;
  constructor(_other?: unknown) {}
  moveTo(): void { this.segments++; }
  lineTo(): void { this.segments++; }
  bezierCurveTo(): void { this.segments++; }
  closePath(): void {}
  rect(): void { this.segments += 4; }
  addPath(other: FakePath): void { this.segments += other.segments; }
}

class FakeMatrix {
  constructor(readonly values: number[] = [1, 0, 0, 1, 0, 0]) {}
}

class FakeImageData {
  constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
}

interface Settings {
  fillStyle: unknown;
  strokeStyle: unknown;
  globalAlpha: number;
  globalCompositeOperation: string;
  transform: number[];
}

class FakeContext {
  fillStyle: unknown = '#000000';
  strokeStyle: unknown = '#000000';
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  font = '';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  miterLimit = 10;
  lineDashOffset = 0;
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
  private transform = [1, 0, 0, 1, 0, 0];
  private readonly saved: Settings[] = [];

  constructor(readonly canvas: FakeCanvas, private readonly log: Drawn[]) {}

  private note(op: Drawn['op'], more: Partial<Drawn> = {}): void {
    this.log.push({ op, fill: this.fillStyle, stroke: this.strokeStyle, alpha: this.globalAlpha, blend: this.globalCompositeOperation, transform: [...this.transform], ...more });
  }
  save(): void {
    this.saved.push({ fillStyle: this.fillStyle, strokeStyle: this.strokeStyle, globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation, transform: [...this.transform] });
  }
  restore(): void {
    const before = this.saved.pop();
    if (before) Object.assign(this, before);
  }
  reset(): void {
    this.saved.length = 0;
    Object.assign(this, { fillStyle: '#000000', strokeStyle: '#000000', globalAlpha: 1, globalCompositeOperation: 'source-over', transform: [1, 0, 0, 1, 0, 0] });
  }
  setTransform(...values: number[]): void { this.transform = values; }
  setLineDash(): void {}
  clip(path?: FakePath): void { this.note('clip', { segments: path?.segments ?? 0 }); }
  fill(path?: FakePath): void { this.note('fill', { segments: path?.segments ?? 0 }); }
  stroke(path?: FakePath): void { this.note('stroke', { segments: path?.segments ?? 0 }); }
  fillRect(): void { this.note('fillRect'); }
  fillText(text: string): void { this.note('fillText', { text }); }
  strokeText(text: string): void { this.note('strokeText', { text, lineWidth: this.lineWidth }); }
  drawImage(): void { this.note('drawImage'); }
  measureText(text: string): { width: number } { return { width: text.length * 50 }; }
  createPattern(): { setTransform(): void } { return { setTransform() {} }; }
  createLinearGradient(): { addColorStop(): void } { return { addColorStop() {} }; }
  createRadialGradient(): { addColorStop(): void } { return { addColorStop() {} }; }
  putImageData(): void {}
  getImageData(_x: number, _y: number, width: number, height: number): FakeImageData {
    return new FakeImageData(new Uint8ClampedArray(width * height * 4), width, height);
  }
}

class FakeCanvas {
  private context: FakeContext | undefined;
  constructor(public width: number, public height: number, private readonly log: Drawn[]) {}
  getContext(): FakeContext {
    return (this.context ??= new FakeContext(this, this.log));
  }
}

Object.assign(globalThis, { Path2D: FakePath, DOMMatrix: FakeMatrix, ImageData: FakeImageData });

/** Draws a page and tells what reached a canvas, in order. Layers write into the same list as the page. */
export async function draw(data: Uint8Array | PdfFile, page = 0, options: RenderOptions = {}) {
  const file = data instanceof PdfFile ? data : new PdfFile(data);
  const drawn: Drawn[] = [];
  const createCanvas = (width: number, height: number) => new FakeCanvas(width, height, drawn) as unknown as Canvas;
  const { text, missing } = await renderPage(file, file.pages[page]!, { createCanvas, ...options });
  return { drawn, text, missing };
}
