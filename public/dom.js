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

/** Glides a caret along its line, but jumps between lines instead of cutting across the text. */
export function moveCaret(mark, x, y) {
  const jump = mark.dataset.y !== String(y);
  if (jump) mark.style.transition = 'none';
  mark.style.transform = `translate(${x}px, ${y}px)`;
  if (!jump) return;
  mark.dataset.y = y;
  mark.getBoundingClientRect(); // apply the jump before transitions come back
  mark.style.transition = '';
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
