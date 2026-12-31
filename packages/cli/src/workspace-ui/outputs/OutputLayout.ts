export interface OutputRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Pack intact previews into balanced rows. Compare a bounded set of row counts,
 * keeping large collections readable by extending the canvas vertically. */
export function arrangeOutputs(width: number, height: number, aspects: number[]) {
  const gap = 14;
  const ratios = aspects.map(a => Number.isFinite(a) && a > 0 ? Math.min(4, Math.max(.3, a)) : 1);
  const count = ratios.length;
  const maxAcross = Math.max(1, Math.floor((width + gap) / 154));
  const minRows = Math.ceil(count / maxAcross);
  const usable = Math.max(height, minRows * 114 - gap);
  let score = -1;
  let boxes: OutputRect[] = [];
  const total = ratios.reduce((a, b) => a + b, 0);
  const last = Math.min(count, Math.max(minRows, Math.floor((height + gap) / 94)));
  for (let lines = minRows; lines <= last && count; lines++) {
    let remaining = total, start = 0;
    const rows = [];
    for (let left = lines; left > 0; left--) {
      const target = remaining / left;
      let end = start, sum = 0;
      while (end < count - left + 1 && end - start < maxAcross) {
        if (end > start && count - end <= (left - 1) * maxAcross && sum + ratios[end] / 2 >= target)
          break;
        sum += ratios[end++];
      }
      rows.push({ start, end, sum, h: (width - gap * (end - start - 1)) / sum });
      remaining -= sum;
      start = end;
    }
    const available = usable - (lines - 1) * gap;
    const ideal = rows.reduce((n, row) => n + row.h, 0);
    const scale = Math.min(1, available / ideal);
    let y = (available - ideal * scale) / 2;
    const candidate: OutputRect[] = [];
    let quality = 0;
    for (const row of rows) {
      const h = row.h * scale;
      let x = (width - row.sum * h - (row.end - row.start - 1) * gap) / 2;
      for (let i = row.start; i < row.end; i++) {
        const w = h * ratios[i];
        candidate.push({ x, y, w, h });
        quality += (Math.sqrt(w * h) + (w * h) / Math.max(width, height))
          * Math.min(1, w / 115, h / 78);
        x += w + gap;
      }
      y += h + gap;
    }
    if (quality > score) {
      boxes = candidate;
      score = quality;
    }
  }
  return { boxes, height: usable };
}

/** Limit preview size without constraining placement to the initial page. */
export function fitOutput(
  box: OutputRect,
  width: number,
  height: number,
  aspect: number,
): OutputRect {
  const w = Math.min(width, height * aspect, Math.max(Math.min(124, 100 * aspect), box.w));
  const h = w / aspect;
  return {
    x: box.x,
    y: box.y,
    w,
    h,
  };
}

/** Project pointer movement onto a diagonal, keeping the opposite corner fixed. */
export function resizeOutput(
  box: OutputRect,
  corner: string,
  dx: number,
  dy: number,
  width: number,
  height: number,
): OutputRect {
  const west = corner.endsWith("w"), north = corner.startsWith("n");
  const x = west ? box.x + box.w : box.x;
  const y = north ? box.y + box.h : box.y;
  const ratio = box.w / box.h;
  const delta = ((west ? -dx : dx) + (north ? -dy : dy) / ratio) / (1 + 1 / (ratio * ratio));
  const min = Math.min(box.w, 124, 100 * ratio);
  const w = Math.min(
    width,
    height * ratio,
    Math.max(min, box.w + delta),
  );
  const h = w / ratio;
  return { x: west ? x - w : x, y: north ? y - h : y, w, h };
}

/** Use the same centered frame for a wipe. For separate images prefer the
 * orientation that shows more image area without cropping either version. */
export function compareOutputs(
  width: number,
  height: number,
  first: number,
  second: number,
  curtain: boolean,
) {
  if (curtain) {
    const w = Math.min(width, height * Math.max(first, second));
    const h = Math.min(height, width / Math.min(first, second));
    const box = { x: (width - w) / 2, y: (height - h) / 2, w, h };
    return { height, boxes: [box, box] };
  }
  const area = (w: number, h: number, ratio: number) => Math.min(w, h * ratio) ** 2 / ratio;
  const score = (w: number, h: number) => area(w, h, first) + area(w, h, second);
  const gap = Math.min(10, width / 4, height / 4);
  const halfWidth = (width - gap) / 2, halfHeight = (height - gap) / 2;
  const side = score(halfWidth, height) >= score(width, halfHeight);
  const w = side ? halfWidth : width, h = side ? height : halfHeight;
  return {
    height,
    boxes: [{ x: 0, y: 0, w, h }, { x: side ? w + gap : 0, y: side ? 0 : h + gap, w, h }],
  };
}
