/** Tiny element builder. Text always goes in as text, never as HTML. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'color') el.style.setProperty('--c', `var(--p${value})`);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

export function svg(tag, props, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === 'color') el.style.setProperty('--c', `var(--p${value})`);
    else el.setAttribute(key, value);
  }
  el.append(...children);
  return el;
}

/** A player's mark: the same caret they race with. */
export const caret = (color, extra = '') => h('i', { class: `caret ${extra}`, color, 'aria-hidden': 'true' });

// How tightly a caret follows its letter. Higher is snappier, lower is smoother.
const PULL_MINE = 28; // about half a letter behind at 100 wpm
const PULL_THEIRS = 12; // looser, to even out updates that only arrive ten times a second

const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
const glides = new WeakMap(); // caret -> where it is, how fast it is going, where it should be
const moving = new Set();
let lastFrame = 0;

/**
 * Glides a caret to the start of a letter, or to its end if `after`. A caret still on its way
 * keeps its speed when the target changes, so steady typing looks like one movement.
 * It jumps between lines instead of cutting across the text.
 */
export function moveCaret(mark, letter, after = false) {
  if (!mark.offsetParent) return; // not on the page, so there is nothing to measure
  // Measured from the edges, since offsetLeft rounds to whole pixels and spaces letters unevenly.
  const box = letter.getBoundingClientRect();
  const to = (after ? box.right : box.left) - mark.offsetParent.getBoundingClientRect().left;
  const y = letter.offsetTop;

  const glide = glides.get(mark);
  if (!glide || glide.y !== y || lessMotion.matches) {
    glides.set(mark, { x: to, y, to, speed: 0, pull: mark.classList.contains('mine') ? PULL_MINE : PULL_THEIRS });
    moving.delete(mark);
    drawCaret(mark);
    return;
  }
  if (glide.to === to) return;
  glide.to = to;
  if (!moving.size) {
    lastFrame = 0;
    requestAnimationFrame(stepCarets);
  }
  moving.add(mark);
}

function drawCaret(mark) {
  const { x, y } = glides.get(mark);
  mark.style.transform = `translate(${x}px, ${y}px)`;
}

/** Moves every caret one frame along a critically damped spring, which never overshoots. */
function stepCarets(time) {
  const dt = lastFrame ? (time - lastFrame) / 1000 : 1 / 60;
  lastFrame = time;
  for (const mark of moving) {
    const glide = glides.get(mark);
    const gap = glide.x - glide.to;
    const push = glide.speed + glide.pull * gap;
    const fade = Math.exp(-glide.pull * dt);
    glide.x = glide.to + (gap + push * dt) * fade;
    glide.speed = (glide.speed - glide.pull * push * dt) * fade;
    if (!mark.isConnected || (Math.abs(glide.x - glide.to) < 0.05 && Math.abs(glide.speed) < 1)) {
      glide.x = glide.to;
      glide.speed = 0;
      moving.delete(mark);
    }
    drawCaret(mark);
  }
  if (moving.size) requestAnimationFrame(stepCarets);
}

/** Web storage that shrugs when the browser blocks it. */
const safe = (area) => ({
  get(key) {
    try { return window[area].getItem(`typoff.${key}`); } catch { return null; }
  },
  set(key, value) {
    try {
      if (value == null) window[area].removeItem(`typoff.${key}`);
      else window[area].setItem(`typoff.${key}`, value);
    } catch { /* private mode */ }
  },
});
export const local = safe('localStorage');
export const session = safe('sessionStorage');

/** Clipboard access is blocked on plain-http LAN addresses, so fall back to the old way. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = h('textarea', { readonly: true, style: 'position:fixed;opacity:0' });
    box.value = text;
    document.body.append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    return ok;
  }
}
