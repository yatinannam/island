// island ships twice from the same code: the installer on GitHub, and a
// package in the Microsoft Store. This is what differs between them.
//
// Inside a Store package, registry and new %APPDATA% files are private to the
// package, its folder can change with every update, and the Store does the updating.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function isStore() {
  return process.windowsStore === true;
}

// The tray icon's GUID: Windows keeps the "always show" choice under it.
// Unsigned, Windows ties a GUID to one exe path, so the GitHub build derives it
// from the path: the dev copy, a test build and the installed app each get
// their own, and the same one every run. A Store package moves with each
// update; one GUID for all of them keeps the choice (tested: the icon appears
// at the new path, and Windows updates its entry instead of adding one).
function trayGuid(execPath, store = false) {
  const seed = store ? 'store' : execPath.toLowerCase();
  const h = crypto.createHash('sha1').update(`island-tray:${seed}`).digest('hex');
  const variant = (8 | (parseInt(h[16], 16) & 3)).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// The islandctl.exe that Claude Code's hooks run. Programs outside a package
// can't rely on a path inside it; they use its app execution alias
// (store/extensions.xml), which stays the same across updates.
function hookExe(ctlPath, store, localAppData) {
  return store ? path.join(localAppData, 'Microsoft', 'WindowsApps', 'islandctl.exe') : ctlPath;
}

// The user can turn the alias off in Windows' settings. lstat: the alias is a
// reparse point that a plain stat can't follow.
function aliasReady(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

module.exports = { isStore, trayGuid, hookExe, aliasReady };
