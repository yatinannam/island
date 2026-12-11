// Writes build/icon.ico (installer and exe icon) and build/icon.png from
// the same drawing as the tray icon. Plain Node: a tiny PNG encoder (png.js) and an
// ICO container with PNG entries (supported since Windows Vista).

const fs = require('fs');
const path = require('path');
const { renderApp } = require('../icon');
const { png } = require('./png');

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header[e] = size >= 256 ? 0 : size;
    header[e + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, e + 4);   // planes
    header.writeUInt16LE(32, e + 6);  // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

const out = path.join(__dirname, '..', 'build');
fs.mkdirSync(out, { recursive: true });
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map((size) => ({ size, data: png(size, size, renderApp(size)) }));
fs.writeFileSync(path.join(out, 'icon.ico'), ico(images));
fs.writeFileSync(path.join(out, 'icon.png'), images[images.length - 1].data);
console.log(`wrote build/icon.ico (${sizes.join(', ')}) and build/icon.png`);
