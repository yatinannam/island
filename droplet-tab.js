// The Control Center tab in island's settings (droplet, activity/droplet.js).
// droplet has its own settings. While it runs, the tab opens them in this very
// place and ours close, so the two feel like one window; the tab's page is only
// for when it is off. Without droplet there is no tab.
//
// No Electron in here; main.js passes what it needs:
//   installed()     asks again whether droplet is installed
//   running()       whether it runs (async)
//   open()          opens its settings where ours are, which starts it (async; false: it failed)
//   changed()       tab or starting changed: redraw our settings
//   hide()          close our settings

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

class DropletTab {
  constructor(ctx) {
    this.ctx = ctx;
    this.tab = 'island';      // or 'droplet'
    this.starting = false;    // switched on here, not up yet
    this.attempt = 0;         // which tab click or start is the current one
  }

  // The tab was clicked.
  async show() {
    if (this.starting) { this.clicked = true; return; } // clicked again: the start goes on, and closes ours when it is up
    if (this.gone()) return;
    const mine = ++this.attempt;
    const running = await this.ctx.running();
    if (mine !== this.attempt) return; // closed, or another tab picked, meanwhile
    if (running && await this.ctx.open()) { setTimeout(this.ctx.hide, 150); return; }
    this.tab = 'droplet';
    this.ctx.changed();
  }

  // The switch: droplet's link starts it and shows its settings here. Ours close
  // when those take the focus, at the latest a moment after droplet is up. If it
  // never comes up, the switch goes back to off.
  async start() {
    if (this.starting || this.gone()) return;
    const mine = ++this.attempt;
    this.starting = true;
    this.clicked = false;     // the tab, meanwhile
    this.ctx.changed();
    let up = false;
    if (await this.ctx.open()) {
      for (let i = 0; i < 20 && !up && mine === this.attempt; i++) {
        await wait(500);
        up = await this.ctx.running();
      }
      if (up) await wait(2500); // its window comes about a second after its process
    }
    if (mine !== this.attempt) return;
    this.starting = false;
    if (up && this.clicked) await this.ctx.open(); // that click kept the focus here: hand it over
    if (up) this.ctx.hide();
    else this.ctx.changed();
  }

  // Removed since the settings opened: its tab goes.
  gone() {
    if (this.ctx.installed()) return false;
    this.reset();
    this.ctx.changed();
    return true;
  }

  // Our own tab, and whatever was going on is forgotten.
  reset() {
    this.attempt++;
    this.starting = false;
    this.tab = 'island';
  }
}

module.exports = { DropletTab };
