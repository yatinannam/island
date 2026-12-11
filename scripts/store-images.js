// Writes the Microsoft Store package's tiles to build/appx (electron-builder
// picks them up by name), from the same drawing as the app icon.

const fs = require('fs');
const path = require('path');
const { renderApp } = require('../icon');
const { png } = require('./png');

// The icon centered on a transparent canvas.
function tile(width, height, icon) {
  const out = Buffer.alloc(width * height * 4);
  const src = renderApp(icon);
  const x = Math.round((width - icon) / 2);
  const y = Math.round((height - icon) / 2);
  for (let row = 0; row < icon; row++) src.copy(out, ((y + row) * width + x) * 4, row * icon * 4, (row + 1) * icon * 4);
  return png(width, height, out);
}

const dir = path.join(__dirname, '..', 'build', 'appx');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const write = (name, ...size) => fs.writeFileSync(path.join(dir, `${name}.png`), tile(...size));

// name, width, height, icon size at 100 %
for (const [name, w, h, icon] of [
  ['StoreLogo', 50, 50, 50],
  ['Square44x44Logo', 44, 44, 44],
  ['Square150x150Logo', 150, 150, 72],
  ['Wide310x150Logo', 310, 150, 72],
]) {
  write(name, w, h, icon);
  write(`${name}.scale-200`, w * 2, h * 2, icon * 2);
}
// Taskbar, Start and lists: exact sizes, without Windows' colored plate behind them.
for (const s of [16, 20, 24, 32, 40, 48, 64, 256]) {
  write(`Square44x44Logo.targetsize-${s}`, s, s, s);
  write(`Square44x44Logo.targetsize-${s}_altform-unplated`, s, s, s);
}
console.log(`wrote ${fs.readdirSync(dir).length} images to build/appx`);
