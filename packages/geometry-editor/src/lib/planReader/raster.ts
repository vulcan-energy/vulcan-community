// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A floor plan as pixels, and the masks its reading works on. Free of the DOM and Node.

/** A plan's picture: RGBA, rows from the top. Best at about 0.012 m a pixel. */
export interface PlanRaster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  metresPerPixel: number;
}

/** One value a pixel: 1 in the mask, 0 out of it. */
export type Mask = Uint8Array;

/** Pixels from (x0, y0) up to, not including, (x1, y1). */
export interface Box { x0: number; y0: number; x1: number; y1: number }

export interface Component extends Box { id: number; pixels: number }

/** The thinnest wall that is read, in metres. */
const THINNEST_WALL_M = 0.06;
/** The thickest wall that is read, in metres. */
export const THICKEST_WALL_M = 0.55;
const GREY_SPREAD = 45;

/** Length of the run of set pixels through each pixel, along x or y. */
export function runLengths(mask: Mask, width: number, height: number, alongX: boolean): Uint16Array {
  const out = new Uint16Array(width * height);
  const [lines, length, lineStep, step] = alongX ? [height, width, width, 1] : [width, height, 1, width];
  for (let line = 0; line < lines; line++) for (let i = 0; i < length;) {
    if (!mask[line * lineStep + i * step]) { i++; continue; }
    let end = i;
    while (end < length && mask[line * lineStep + end * step]) end++;
    for (let k = i; k < end; k++) out[line * lineStep + k * step] = end - i;
    i = end;
  }
  return out;
}

/** Shrinks the mask (value 0) or grows it (value 1) by a square of side 2 × radius + 1. Off the picture is paper. */
function spread(mask: Mask, width: number, height: number, radius: number, value: 0 | 1): Mask {
  let current = mask;
  for (const [lineStep, step, lines, length] of [[width, 1, height, width], [1, width, width, height]]) {
    const next = new Uint8Array(width * height);
    for (let line = 0; line < lines; line++) {
      const at = (i: number) => ((i < 0 || i >= length ? 0 : current[line * lineStep + i * step]) === value ? 1 : 0);
      let count = 0;
      for (let i = -radius; i < radius; i++) count += at(i);
      for (let i = 0; i < length; i++) {
        count += at(i + radius);
        next[line * lineStep + i * step] = count > 0 ? value : 1 - value;
        count -= at(i - radius);
      }
    }
    current = next;
  }
  return current;
}
export const shrink = (mask: Mask, width: number, height: number, radius: number) => spread(mask, width, height, radius, 0);
export const grow = (mask: Mask, width: number, height: number, radius: number) => spread(mask, width, height, radius, 1);

/** The connected parts of a mask. `label` holds each pixel's part, 0 for none; part `id` is `list[id - 1]`. */
export function components(mask: Mask, width: number, height: number): { label: Int32Array; list: Component[] } {
  const label = new Int32Array(width * height);
  const list: Component[] = [];
  const stack: number[] = [];
  for (let seed = 0; seed < width * height; seed++) {
    if (!mask[seed] || label[seed]) continue;
    const part: Component = { id: list.length + 1, pixels: 0, x0: width, y0: height, x1: 0, y1: 0 };
    label[seed] = part.id;
    stack.push(seed);
    while (stack.length) {
      const pixel = stack.pop()!;
      const x = pixel % width;
      const y = (pixel - x) / width;
      part.pixels++;
      part.x0 = Math.min(part.x0, x);
      part.x1 = Math.max(part.x1, x + 1);
      part.y0 = Math.min(part.y0, y);
      part.y1 = Math.max(part.y1, y + 1);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nextX = x + dx;
        const nextY = y + dy;
        const next = nextY * width + nextX;
        if (nextX >= 0 && nextY >= 0 && nextX < width && nextY < height && mask[next] && !label[next]) {
          label[next] = part.id;
          stack.push(next);
        }
      }
    }
    list.push(part);
  }
  return { label, list };
}

const luminance = (data: Uint8ClampedArray, pixel: number) => 0.3 * data[4 * pixel] + 0.59 * data[4 * pixel + 1] + 0.11 * data[4 * pixel + 2];
/** How far the pixel is from grey. */
const colourSpread = (data: Uint8ClampedArray, pixel: number) => {
  const [red, green, blue] = [data[4 * pixel], data[4 * pixel + 1], data[4 * pixel + 2]];
  return Math.max(red, green, blue) - Math.min(red, green, blue);
};

/** The picture in grey. */
export function withoutColour(raster: PlanRaster): PlanRaster {
  const data = new Uint8ClampedArray(raster.data.length);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : luminance(raster.data, i >> 2);
  return { ...raster, data };
}

/** Dark or mid grey pixels: the drawing's lines and fills, without colour washes. */
export function inkMask({ width, height, data }: PlanRaster): Mask {
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) ink[i] = luminance(data, i) < 215 && colourSpread(data, i) < GREY_SPREAD ? 1 : 0;
  return ink;
}

/** The plan's walls where they are filled with one tone. Hollow, hatched and cavity walls are not found. */
export function filledWalls(raster: PlanRaster): Mask {
  const { width, height, data, metresPerPixel } = raster;
  const size = width * height;
  const halfWall = Math.max(1, Math.round((THINNEST_WALL_M / metresPerPixel - 1) / 2));
  const ink = inkMask(raster);
  const grey = (i: number) => Math.round(luminance(data, i));
  // Walls share one fill: the commonest tone deep inside thick ink. Text and furniture in another tone fall away.
  const deep = shrink(ink, width, height, Math.max(halfWall, Math.round(0.05 / metresPerPixel)));
  const tones = new Float64Array(256);
  for (let i = 0; i < size; i++) if (deep[i]) tones[grey(i)]++;
  let wallTone = 0;
  let most = -1;
  for (let tone = 0; tone < 256; tone++) {
    let count = 0;
    for (let k = Math.max(0, tone - 12); k <= Math.min(255, tone + 12); k++) count += tones[k];
    if (count > most) { most = count; wallTone = tone; }
  }
  const fill = new Uint8Array(size);
  for (let i = 0; i < size; i++) fill[i] = ink[i] && Math.abs(grey(i) - wallTone) <= 35 ? 1 : 0;
  // A coloured mark drawn over a wall (a dimension line, its arrowhead) does not cut it.
  const close = (mask: Mask, metres: number) => {
    const radius = Math.max(1, Math.round(metres / metresPerPixel));
    return shrink(grow(mask, width, height, radius), width, height, radius);
  };
  // An arrowhead is wide, so only a thick wall is patched that far: thin walls are too like the mark's own blur.
  const thickRadius = Math.round(0.08 / metresPerPixel);
  const closed = close(fill, 0.03);
  const patchedThick = close(grow(shrink(closed, width, height, thickRadius), width, height, thickRadius), 0.15);
  for (let i = 0; i < size; i++) {
    if ((closed[i] || patchedThick[i]) && colourSpread(data, i) >= GREY_SPREAD) { fill[i] = 1; ink[i] = 1; }
  }
  // The fill stops at the outline drawn round it, so grow back one pixel more, onto ink only.
  const body = grow(shrink(fill, width, height, Math.max(1, halfWall - 1)), width, height, halfWall);
  for (let i = 0; i < size; i++) body[i] &= ink[i];
  const walls = grow(shrink(body, width, height, halfWall), width, height, halfWall);
  // The outline of one wall, drawn across the end of another, does not cut them apart.
  // A longer line is the side of something that stands against the wall.
  const joints = close(walls, 0.012);
  for (let i = 0; i < size; i++) joints[i] &= ink[i] & (1 - walls[i]);
  const { label, list } = components(joints, width, height);
  for (let i = 0; i < size; i++) {
    const joint = label[i] ? list[label[i] - 1] : undefined;
    if (joint && Math.max(joint.x1 - joint.x0, joint.y1 - joint.y0) * metresPerPixel <= THICKEST_WALL_M) walls[i] = 1;
  }
  // A mark smaller than a pier is a letter, an arrowhead or a window's post.
  const parts = components(walls, width, height);
  return walls.map((_, i) => {
    const part = parts.label[i] ? parts.list[parts.label[i] - 1] : undefined;
    return part && Math.max(part.x1 - part.x0, part.y1 - part.y0) * metresPerPixel >= 0.15 ? 1 : 0;
  });
}

/** The tilt of a scan in degrees: the turn that packs the walls into the fewest rows and columns. */
export function tiltOf(walls: Mask, width: number, height: number): number {
  const points: Array<[number, number]> = [];
  for (let i = 0; i < width * height; i++) if (walls[i]) points.push([i % width - width / 2, Math.floor(i / width) - height / 2]);
  const sharpness = (degrees: number) => {
    const cos = Math.cos(degrees * Math.PI / 180);
    const sin = Math.sin(degrees * Math.PI / 180);
    const reach = width + height;
    const rows = new Float64Array(2 * reach);
    const columns = new Float64Array(2 * reach);
    for (const [x, y] of points) {
      rows[Math.round(-x * sin + y * cos) + reach]++;
      columns[Math.round(x * cos + y * sin) + reach]++;
    }
    let sum = 0;
    for (let k = 1; k < 2 * reach; k++) sum += (rows[k] - rows[k - 1]) ** 2 + (columns[k] - columns[k - 1]) ** 2;
    return sum;
  };
  let best = 0;
  let sharpest = sharpness(0);
  for (let step = -50; step <= 50; step++) {
    const value = sharpness(step / 10);
    if (value > sharpest * 1.02) { sharpest = value; best = step / 10; }
  }
  return best;
}

/** The raster turned straight from a tilt of `degrees`, about its centre, white where it has no picture. */
export function straighten(raster: PlanRaster, degrees: number): PlanRaster {
  const { width, height, data } = raster;
  const out = new Uint8ClampedArray(4 * width * height).fill(255);
  const cos = Math.cos(degrees * Math.PI / 180);
  const sin = Math.sin(degrees * Math.PI / 180);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const fromX = cos * (x - width / 2) - sin * (y - height / 2) + width / 2;
    const fromY = sin * (x - width / 2) + cos * (y - height / 2) + height / 2;
    const left = Math.floor(fromX);
    const top = Math.floor(fromY);
    const u = fromX - left;
    const v = fromY - top;
    if (left < 0 || top < 0 || left >= width - 1 || top >= height - 1) continue;
    const above = 4 * (top * width + left);
    const below = above + 4 * width;
    const at = 4 * (y * width + x);
    for (let k = 0; k < 3; k++) {
      out[at + k] = (data[above + k] * (1 - u) + data[above + 4 + k] * u) * (1 - v) + (data[below + k] * (1 - u) + data[below + 4 + k] * u) * v;
    }
  }
  return { ...raster, data: out };
}
