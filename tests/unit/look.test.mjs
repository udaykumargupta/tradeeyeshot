// Unit tests for src/look-palette.js (the Pro theme's colour map) and the setting it hangs on in
// src/defaults.js. Run: node look.test.mjs
const EXT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
await import(`${EXT}/src/defaults.js`);
await import(`${EXT}/src/look-palette.js`);
const P = globalThis.TL.lookPalette;
const TL = globalThis.TL;
const results = [];
const check = (name, ok, ev) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev !== undefined ? '  — ' + JSON.stringify(ev).slice(0, 220) : ''}`); };
const m = (v, role) => P.mapValue(v, role);

// the site's most-used colours (measured on its futures page) → the theme's
check('page black and the black-01 panels → the theme\'s panel #101014', m('rgb(0, 0, 0)', 'bg') === 'rgb(16, 16, 20)' && m('rgb(18, 19, 25)', 'bg') === 'rgb(16, 16, 20)');
check('input fill rgb(27,30,45) → the theme\'s input #222227', m('rgb(27, 30, 45)', 'bg') === 'rgb(34, 34, 39)');
check('gold #CDA954 → the theme\'s orange #ff9c2e (text, background, line)', m('#CDA954', 'fg') === '#ff9c2e' && m('#cda954', 'bg') === '#ff9c2e' && m('#CDA954', 'line') === '#ff9c2e');
check('a dark gold background stays dark, turned orange', (() => { const [r, g, b] = m('rgb(57, 35, 0)', 'bg').match(/\d+/g).map(Number); return r < 80 && g < r && b === 0; })(), m('rgb(57, 35, 0)', 'bg'));
check('the site\'s green / red → the theme\'s green #06c167 / red #f63649', m('rgb(14, 203, 129)', 'fg') === 'rgb(6, 193, 103)' && m('rgb(241, 67, 102)', 'fg') === 'rgb(246, 54, 73)' && m('rgb(242, 85, 117)', 'fg') === 'rgb(246, 54, 73)');
check('alpha kept: depth-bar tints', m('rgba(14, 203, 129, 0.15)', 'bg') === 'rgba(6, 193, 103, 0.15)' && m('rgba(241, 67, 102, 0.2)', 'bg') === 'rgba(246, 54, 73, 0.2)');
check('Tailwind space syntax with a var() alpha', m('rgb(205 169 84/var(--tw-text-opacity))', 'fg') === 'rgb(255 156 46/var(--tw-text-opacity))' && m('rgb(18 19 25 / var(--tw-bg-opacity))', 'bg') === 'rgb(16 16 20/var(--tw-bg-opacity))');
check('8-digit hex keeps its alpha byte', m('#CDA95480', 'bg') === '#ff9c2e80');
check('3-digit hex', m('#000', 'bg') === '#101014' && m('#fff', 'fg') === '#ffffff');
check('greys → the theme\'s text ladder: light → white, mid → #6a6e73, dim → #494c4f', m('rgb(199, 210, 224)', 'fg') === 'rgb(255, 255, 255)' && m('rgb(160, 174, 192)', 'fg') === 'rgb(106, 110, 115)' && m('rgb(113, 128, 150)', 'fg') === 'rgb(106, 110, 115)' && m('rgb(74, 85, 104)', 'fg') === 'rgb(73, 76, 79)');
check('dark text (on an accent button) → the theme\'s #17181e', m('rgb(18, 19, 25)', 'fg') === 'rgb(23, 24, 30)');
check('lines: near-black → gutter black, dark greys → #222227 / #404347', m('#000', 'line') === '#000000' && m('rgb(38, 38, 38)', 'line') === 'rgb(34, 34, 39)' && m('#2D3748', 'line') === '#404347');
check('every colour inside a gradient is mapped, the rest kept', m('linear-gradient(90deg,#CDA954 0%,#090A11 100%)', 'bg') === 'linear-gradient(90deg,#ff9c2e 0%,#101014 100%)');
check('blues, light backgrounds and white are left alone', m('rgba(59,130,246,.5)', 'line') === 'rgba(59, 130, 246, .5)' && m('rgb(253, 242, 220)', 'bg') === 'rgb(253, 242, 220)' && m('#ffffff', 'bg') === '#ffffff');
check('no colour → unchanged string', m('var(--x)', 'bg') === 'var(--x)' && m('transparent', 'fg') === 'transparent' && !P.hasColor('none') && P.hasColor('1px solid #222'));
check('roleOf: borders and rings are lines, backgrounds and gradients bg, the rest text', P.roleOf('border-bottom-color') === 'line' && P.roleOf('--tw-ring-color') === 'line' && P.roleOf('--tw-gradient-from') === 'bg' && P.roleOf('background') === 'bg' && P.roleOf('color') === 'fg' && P.roleOf('fill') === 'fg');
check('mapping is stable: the theme\'s colours map to themselves', ['rgb(16, 16, 20)', 'rgb(34, 34, 39)'].every((c) => m(c, 'bg') === c) && ['rgb(255, 156, 46)', 'rgb(6, 193, 103)', 'rgb(246, 54, 73)', 'rgb(106, 110, 115)', 'rgb(255, 255, 255)'].every((c) => m(c, 'fg') === c));

// the settings
check('bookSideBySide defaults to off; only booleans are kept', TL.DEFAULTS.bookSideBySide === false && TL.mergeSettings({ bookSideBySide: true }).bookSideBySide === true && TL.mergeSettings({ bookSideBySide: 1 }).bookSideBySide === false && !('bookSideBySide' in TL.sanitizePatch({ bookSideBySide: 'yes' })));
check('proTheme defaults to on; only booleans are kept', TL.DEFAULTS.proTheme === true && TL.mergeSettings({}).proTheme === true && TL.mergeSettings({ proTheme: false }).proTheme === false && TL.mergeSettings({ proTheme: 'no' }).proTheme === true);
check('sanitizePatch accepts proTheme booleans and drops anything else', TL.sanitizePatch({ proTheme: false }).proTheme === false && !('proTheme' in TL.sanitizePatch({ proTheme: 1 })));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
