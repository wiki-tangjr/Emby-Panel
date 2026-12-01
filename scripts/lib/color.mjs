/**
 * Shared colour normalisation for the browser checks.
 *
 * Why this exists: Chrome serialises a computed colour as `oklch(...)` or
 * `oklab(...)` whenever the value travelled through `color-mix()`, and every
 * Tailwind opacity modifier does exactly that (`bg-popover/92`,
 * `border-foreground/5`, `bg-foreground/5`). Parsing such a string with
 * `/[\d.]+/g` reads L, C, h as if they were R, G, B, so a near-white surface
 * scores a luminance of ~0 and every "no near-white body text in light mode"
 * assertion passes vacuously. The checks were green while blind.
 *
 * The fix normalises through a 1x1 canvas: `fillStyle` accepts any CSS colour
 * the engine accepts, and `getImageData` hands back real sRGB bytes, so oklch,
 * oklab, color(), hex and rgba all collapse to one scale.
 */

/** Source for `context.addInitScript`; defines `window.__px.rgba(css)`. */
export const COLOR_PROBE_INIT = `(() => {
  const cv = document.createElement('canvas');
  cv.width = 1; cv.height = 1;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const cache = new Map();
  const rgba = (css) => {
    if (!css || typeof css !== 'string') return null;
    const key = css.trim();
    if (cache.has(key)) return cache.get(key);
    let out = null;
    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = key;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      out = [d[0], d[1], d[2], Number((d[3] / 255).toFixed(3))];
    } catch { out = null; }
    cache.set(key, out);
    return out;
  };
  window.__px = { rgba };
})();`;

/**
 * Node-side parse for `rgb()/rgba()` and hex only. Deliberately narrow: a
 * generic "take the first three numbers" parse is precisely what mis-reads
 * `oklch(0.96 0.01 88)` as rgb(0.96, 0.01, 88). Anything this cannot handle
 * returns null so a caller can tell "unknown" apart from "dark".
 */
export function parseRgba(css) {
  if (!css || typeof css !== 'string') return null;
  const value = css.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value);
  if (hex) {
    const h = hex[1];
    const full = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
    const n = parseInt(full, 16);
    const bytes = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    const alpha = full.length === 8 ? ((n >>> 0) & 255) / 255 : 1;
    return [...bytes, Number(alpha.toFixed(3))];
  }
  const fn = /^rgba?\(/i.exec(value);
  if (!fn) return null;
  const m = value.match(/-?[\d.]+/g);
  if (!m || m.length < 3) return null;
  const [r, g, b] = m.slice(0, 3).map(Number);
  if ([r, g, b].some((v) => Number.isNaN(v) || v > 255)) return null;
  const a = m[3] === undefined ? 1 : Number(m[3]);
  return [r, g, b, Number.isNaN(a) ? 1 : a];
}

/** Relative luminance (WCAG) from 0-255 sRGB. */
export function luminance([r, g, b]) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Page-context helper source: normalise `css` to [r,g,b,a] via window.__px. */
export const PAGE_RGBA_CALL = 'window.__px && window.__px.rgba';

/**
 * Alpha-composite `fg` over `bg`, both [r,g,b,a]. Computed colours keep their
 * alpha (`oklch(... / 0.88)`), so comparing them raw would credit a faded
 * white label with its un-faded brightness.
 */
export function composite(fg, bg) {
  const a = fg[3] === undefined ? 1 : fg[3];
  const out = [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
  out.push(1);
  return out;
}

/** WCAG contrast ratio between two 0-255 sRGB triplets. Range 1..21. */
export function contrastRatio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Page-context collector: every visible text run with its own colour plus the
 * composited backdrop behind it. Passed to `page.evaluate`, so it must stay
 * self-contained (browser globals only) and depends on COLOR_PROBE_INIT having
 * installed `window.__px`.
 *
 * The backdrop is captured alongside the colour on purpose: a run whose
 * foreground stays identical across themes while its backdrop clearly moves is
 * the "text that never switched" bug, whereas a run on a constant coloured chip
 * (a primary button) legitimately keeps its ink.
 *
 * @param rootArg Optional scope for the walk: a plain CSS selector string (via
 *   `page.evaluate(collectRuns, '#dialog')`) or the element itself (via
 *   `locator.evaluate(collectRuns)`). Omit it to walk the whole body. Scoping
 *   matters because a page-scoped walk silently reports page copy as if it were
 *   dialog copy. Playwright-only syntax such as `:text-is()` is not valid CSS,
 *   so pass a locator when the scope needs it.
 *
 * Returns runs whose `crgba`/`bgrgba` are real sRGB channels, which is what
 * makes contrastRatio() meaningful for oklch-authored colours.
 * `backdrops` is an additive field used by callers that need pixel-accurate
 * checks on gradient buttons: it contains every colour stop in the nearest
 * gradient, composited over the surface underneath it. `bgrgba` remains the
 * flat background for backwards compatibility with existing checks.
 *
 * Each run also carries `cls`: the nearest ancestor's non-empty className
 * (empty for SVG). Callers use it to exempt a run whose faintness is verbatim
 * upstream design rather than a theme-mapping gap, so an exemption can be
 * anchored to the exact utility class instead of to copy text. Text matching is
 * brittle here: upstream renders one label as three text nodes
 * (`"最低 "`, the number, `" GB"`), so no single run holds the whole string.
 */
export const collectRuns = (rootArg) => {
  const root =
    typeof rootArg === 'string'
      ? document.querySelector(rootArg) || document.body
      : rootArg && typeof rootArg.querySelectorAll === 'function'
        ? rootArg
        : document.body;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out = [];
  const parse = (value) => {
    const px = window.__px && window.__px.rgba(value);
    return px || [0, 0, 0, 0];
  };
  // Stack every translucent layer instead of returning the first one above
  // some alpha: a 0.88-white dialog panel sits over cream in light mode and
  // over near-black in dark mode, and those are genuinely different backdrops.
  const over = (fg, bg) => {
    const a = fg[3];
    return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1);
  };
  // Split only at top-level commas so `rgb(0, 0, 0, 0)` and `oklch(...)`
  // colour functions stay intact.
  const splitTopLevel = (value) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < value.length; i += 1) {
      const char = value[i];
      if (char === '(') depth += 1;
      else if (char === ')') depth = Math.max(0, depth - 1);
      else if (char === ',' && depth === 0) {
        parts.push(value.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(value.slice(start));
    return parts;
  };
  const leadingColor = (value) => {
    const text = value.trim();
    if (!text) return null;
    const hex = /^#[0-9a-f]{3,8}/i.exec(text);
    if (hex) return hex[0];
    const fn = /^[a-z-]+\(/i.exec(text);
    if (fn) {
      let depth = 0;
      for (let i = fn[0].length - 1; i < text.length; i += 1) {
        if (text[i] === '(') depth += 1;
        else if (text[i] === ')') {
          depth -= 1;
          if (depth === 0) return text.slice(0, i + 1);
        }
      }
      return null;
    }
    const word = /^[a-z]+/i.exec(text);
    return word ? word[0] : null;
  };
  const backdrop = (el) => {
    const layers = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg[3] > 0.01) layers.push(bg);
      if (bg[3] > 0.98) break;
    }
    const page = parse(getComputedStyle(document.body).backgroundColor);
    let acc = page[3] > 0 ? page : [0, 0, 0, 1];
    for (let i = layers.length - 1; i >= 0; i -= 1) acc = over(layers[i], acc);
    return acc;
  };
  const gradientBackdrops = (el) => {
    // Only inspect the text's own painted control. Walking up to the page
    // shell would mistake `bg-page-glow` for the ink surface and report every
    // label in the dialog as if it sat directly on the decorative gradient.
    let imageNode = el;
    const ownImage = getComputedStyle(imageNode).backgroundImage;
    if (!ownImage || ownImage === 'none') imageNode = null;
    if (!imageNode) return null;

    const base = backdrop(imageNode);
    const image = getComputedStyle(imageNode).backgroundImage;
    const stops = [];
    const gradientStart = /(?:linear|radial|conic)-gradient\(/ig;
    let match;
    while ((match = gradientStart.exec(image))) {
      const open = image.indexOf('(', match.index);
      let depth = 0;
      let close = open;
      for (; close < image.length; close += 1) {
        if (image[close] === '(') depth += 1;
        else if (image[close] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      const body = image.slice(open + 1, close);
      for (const part of splitTopLevel(body)) {
        const color = leadingColor(part);
        const rgba = color ? parse(color) : null;
        if (rgba && rgba[3] > 0.01) stops.push(rgba);
      }
      gradientStart.lastIndex = close + 1;
    }
    if (!stops.length) return null;
    return stops.map((stop) => over(stop, base));
  };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const el = node.parentElement;
    if (!el) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (rect.bottom < 0 || rect.top > window.innerHeight * 3) continue;
    const bd = backdrop(el);
    const gradients = gradientBackdrops(el);
    // Walk up for the first element that actually declares classes: the text
    // node's own parent is often a bare <span> with the utility on its wrapper.
    let cls = '';
    for (let n2 = el; n2 && n2 !== root && !cls; n2 = n2.parentElement) {
      const v = typeof n2.className === 'string' ? n2.className : '';
      if (v.trim()) cls = v.trim();
    }
    out.push({
      text,
      cls,
      color: cs.color,
      crgba: parse(cs.color),
      bg: bd.join(','),
      bgrgba: bd,
      backdrops: gradients || [bd],
      x: Math.round(rect.x),
      y: Math.round(rect.y),
    });
  }
  return out;
};
