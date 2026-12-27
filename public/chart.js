import { h, svg } from './dom.js';

const HEIGHT = 200;
const PAD = { top: 12, bottom: 26, left: 34 };

function niceStep(span, target) {
  const rough = span / target;
  const unit = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= rough);
}

const wpmAt = (row, t) => {
  const point = row.history.findLast(([x]) => x <= t + 0.01);
  return point && t <= row.history.at(-1)[0] + 0.99 ? Math.round(point[1]) : null;
};

/** Speed over the race, one line per player. The results table above it is the legend. */
export function speedChart(rows) {
  const box = h('div', {
    class: 'chart', tabindex: '0', role: 'img',
    'aria-label': `Speed over time. ${rows.map((r) => `${r.name} ended at ${Math.round(r.wpm)} wpm`).join(', ')}.`,
  });
  const tip = h('div', { class: 'tip', role: 'status', hidden: true });

  const points = rows.flatMap((r) => r.history);
  const maxT = Math.max(...points.map((p) => p[0]));
  const values = points.map((p) => p[1]);
  const step = Math.max(5, niceStep(Math.max(20, Math.max(...values) - Math.min(...values)), 4));
  const lo = Math.floor(Math.min(...values) / step) * step;
  const hi = Math.max(lo + step, Math.ceil(Math.max(...values) / step) * step);
  const xStep = Math.max(1, niceStep(maxT, 6));

  function draw() {
    const width = box.clientWidth;
    if (!width) return;
    const longest = Math.max(...rows.map((r) => r.name.length));
    const right = width > 480 ? Math.min(150, longest * 8 + 18) : 12;
    const x = (t) => PAD.left + ((t - 1) / Math.max(1, maxT - 1)) * (width - PAD.left - right);
    const y = (v) => HEIGHT - PAD.bottom - ((v - lo) / (hi - lo)) * (HEIGHT - PAD.top - PAD.bottom);

    const parts = [];
    for (let v = lo; v <= hi; v += step) {
      parts.push(
        svg('line', { class: 'grid', x1: PAD.left, x2: width - right, y1: y(v), y2: y(v) }),
        svg('text', { class: 'axis', x: PAD.left - 10, y: y(v) + 4, 'text-anchor': 'end' }, String(v)),
      );
    }
    for (let t = xStep; t <= maxT + 0.01; t += xStep) {
      parts.push(svg('text', { class: 'axis', x: x(t), y: HEIGHT - 4, 'text-anchor': 'middle' }, `${t}s`));
    }
    const cross = svg('line', { class: 'cross', y1: PAD.top, y2: HEIGHT - PAD.bottom, visibility: 'hidden' });
    parts.push(cross);

    // Drawn last to first, so the winner's line ends up on top.
    for (const r of [...rows].reverse()) {
      const line = r.history.map(([t, v]) => `${x(Math.max(1, t)).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      const [t, v] = r.history.at(-1);
      parts.push(
        svg('polyline', { class: 'line', points: line, color: r.color }),
        svg('circle', { class: 'dot', cx: x(Math.max(1, t)), cy: y(v), r: 4, color: r.color }),
      );
    }

    // Name each line where it stops, but only if no label would land on another line or label.
    const ends = rows.map((r) => {
      const [t, v] = r.history.at(-1);
      return { r, x: x(Math.max(1, t)) + 10, y: y(v), width: r.name.length * 8 };
    });
    const blocked = (end) => rows.some((r) => r !== end.r && r.history.some(([t, v]) =>
      x(t) >= end.x - 20 && x(t) <= end.x + end.width + 10 && Math.abs(y(v) - end.y) < 14));
    if (rows.length > 1 && rows.length <= 4 && right > 12 && !ends.some(blocked)) {
      for (const e of ends) parts.push(svg('text', { class: 'end', x: e.x, y: e.y + 4 }, e.r.name));
    }

    const plot = svg('svg', { width, height: HEIGHT, 'aria-hidden': 'true' }, ...parts);
    box.replaceChildren(plot, tip);
    box.show = (t) => {
      const at = Math.max(1, Math.min(Math.round(maxT), t));
      box.at = at;
      const px = x(Math.min(at, maxT));
      cross.setAttribute('x1', px);
      cross.setAttribute('x2', px);
      cross.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.replaceChildren(
        h('b', {}, `${at} s`),
        ...rows.map((r) => [r, wpmAt(r, at)]).filter(([, v]) => v != null).map(([r, v]) =>
          h('span', { color: r.color }, h('i', { class: 'key' }), h('strong', {}, String(v)), ` ${r.name}`)),
      );
      const flip = px > width / 2;
      tip.style.transform = `translateX(${flip ? px - tip.offsetWidth - 12 : px + 12}px)`;
    };
    box.hide = () => {
      cross.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    };
    box.toTime = (px) => 1 + Math.round(((px - PAD.left) / (width - PAD.left - right)) * Math.max(1, maxT - 1));
  }

  box.addEventListener('pointermove', (e) => box.show?.(box.toTime(e.clientX - box.getBoundingClientRect().left)));
  box.addEventListener('pointerleave', () => box.hide?.());
  box.addEventListener('blur', () => box.hide?.());
  box.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    box.show?.((box.at ?? 0) + by);
  });
  new ResizeObserver(draw).observe(box);
  return box;
}
