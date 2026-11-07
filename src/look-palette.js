// The Pro theme: the trading site's colours → the Pro theme's. Pure functions on colour strings, shared by the
// content script (src/look.js) and the unit tests. Classic script: everything hangs off
// globalThis.TL.lookPalette.
//
// The Pro theme's palette below, for its dark page:
// black gutters between #101014 panels, a #17181e header, #222227 inputs, white / #6a6e73 / #494c4f
// text, #ff9c2e accent, #06c167 green and #f63649 red. The site's palette has ~600 colours, so
// colours are mapped by role rather than one by one: a gold becomes the theme's orange, a green its green,
// a red its red, and a grey or near-black moves to the theme's shade for the same lightness. What a
// colour paints (text, a background, a line) picks the ladder. Alpha is always kept.
(function () {
  const TL = (globalThis.TL = globalThis.TL || {});

  const THEME = Object.freeze({
    gutter: [0, 0, 0],
    panel: [16, 16, 20],
    header: [23, 24, 30],
    footer: [19, 20, 21],
    input: [34, 34, 39],
    raised: [51, 53, 55],
    line: [64, 67, 71],
    lineLight: [89, 93, 97],
    text: [255, 255, 255],
    text2: [106, 110, 115],
    text3: [73, 76, 79],
    text4: [51, 53, 55],
    onAccent: [23, 24, 30],
    accent: [255, 156, 46],
    green: [6, 193, 103],
    red: [246, 54, 73],
  });

  function toHsl(r, g, b) {
    const R = r / 255;
    const G = g / 255;
    const B = b / 255;
    const max = Math.max(R, G, B);
    const min = Math.min(R, G, B);
    const l = (max + min) / 2;
    const d = max - min;
    if (!d) return [0, 0, l, 0];
    const s = d / (1 - Math.abs(2 * l - 1));
    let h;
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return [h, s, l, d];
  }

  function fromHsl(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [r, g, b].map((v) => Math.round((v + m) * 255));
  }

  // A hue family's colour at lightness `l`: the theme's colour itself in the family's usual range, else
  // the theme's hue at the original lightness (a dark gold background stays dark, but orange).
  function family(target, l, lo, hi) {
    if (l >= lo && l <= hi) return target.slice();
    const [h, s] = toHsl(...target);
    return fromHsl(h, s, l);
  }

  // role: 'fg' (text, icons), 'bg' (backgrounds, shadows, gradients) or 'line' (borders, rings).
  function mapRgb(r, g, b, role) {
    const [h, s, l, d] = toHsl(r, g, b);
    if (d >= 0.18 && s >= 0.3 && l > 0.06 && l < 0.96) {
      if (h >= 20 && h <= 65) return family(THEME.accent, l, 0.45, 0.72); // gold, amber, yellow
      if (h >= 85 && h <= 175) return family(THEME.green, l, 0.3, 0.62);
      if (h >= 330 || h <= 15) return family(THEME.red, l, 0.4, 0.75);
      return [r, g, b]; // blues and purples: the theme has no counterpart, leave them
    }
    // greys, blue-greys and near-blacks
    if (role === 'fg') {
      if (l >= 0.78) return THEME.text.slice();
      if (l >= 0.42) return THEME.text2.slice();
      if (l >= 0.28) return THEME.text3.slice();
      if (l >= 0.13) return THEME.text4.slice();
      return THEME.onAccent.slice(); // dark text, as on an accent button
    }
    if (role === 'line') {
      if (l <= 0.03) return THEME.gutter.slice();
      if (l <= 0.18) return THEME.input.slice();
      if (l <= 0.32) return THEME.line.slice();
      if (l <= 0.5) return THEME.lineLight.slice();
      return [r, g, b];
    }
    if (l <= 0.11) return THEME.panel.slice();
    if (l <= 0.17) return THEME.input.slice();
    if (l <= 0.26) return THEME.raised.slice();
    if (l <= 0.4) return THEME.line.slice();
    if (l <= 0.6) return THEME.lineLight.slice();
    return [r, g, b]; // light backgrounds (a white button) stay
  }

  // What a CSS property's colour paints.
  function roleOf(prop, selector) {
    const p = String(prop).toLowerCase();
    if (/border|outline|ring|divide|column-rule/.test(p)) return 'line';
    if (/^(background|--tw-gradient|box-shadow|--tw-shadow|--tw-ring-offset)/.test(p)) return 'bg';
    if (selector && /::?placeholder/.test(selector)) return 'fg';
    return 'fg'; // color, fill, stroke, caret-color, text-decoration-color, …
  }

  const hex2 = (n) => n.toString(16).padStart(2, '0');
  const HEX = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b/gi;
  // rgb()/rgba() in comma or space syntax; the alpha may be a number, a percentage or a var() (Tailwind:
  // rgb(205 169 84/var(--tw-text-opacity))), and is kept as written.
  const RGB = /rgba?\(\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*(?:([,/])\s*(var\([^)]*\)|[\d.]+%?)\s*)?\)/gi;

  // `value` with each colour in it replaced by its Pro theme counterpart for `role`.
  function mapValue(value, role) {
    let out = String(value).replace(RGB, (m, r, g, b, sep, a) => {
      const [R, G, B] = mapRgb(Math.round(+r), Math.round(+g), Math.round(+b), role);
      if (sep === undefined) return `rgb(${R}, ${G}, ${B})`;
      return sep === '/' ? `rgb(${R} ${G} ${B}/${a})` : `rgba(${R}, ${G}, ${B}, ${a})`;
    });
    out = out.replace(HEX, (m, h) => {
      const full = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
      const [R, G, B] = mapRgb(parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16), role);
      return `#${hex2(R)}${hex2(G)}${hex2(B)}${full.length === 8 ? full.slice(6) : ''}`;
    });
    return out;
  }

  const HAS_COLOR = /#[0-9a-f]{3,8}\b|rgba?\(/i;
  function hasColor(value) {
    return HAS_COLOR.test(String(value));
  }

  TL.lookPalette = Object.freeze({ THEME, mapRgb, mapValue, roleOf, hasColor, toHsl });
})();
