// The Control Center tab in the settings (droplet-tab.js), with a droplet that
// comes up when the test says so and a clock moved by hand.
const { test } = require('node:test');
const assert = require('node:assert');
const { DropletTab } = require('../droplet-tab');

function make(t, { installed = true, running = false, opens = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = { installed, running, opens, opened: 0, hidden: 0, seen: [] };
  const tab = new DropletTab({
    installed: () => d.installed,
    running: async () => d.running,
    open: async () => { d.opened++; return d.opens; },
    changed: () => d.seen.push([tab.tab, tab.starting]),
    hide: () => { d.hidden++; },
  });
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const pass = async (ms) => { for (let left = ms; left > 0; left -= 50) { t.mock.timers.tick(50); await settle(); } };
  return { d, tab, pass, settle };
}

test('running: its own settings open and ours close', async (t) => {
  const { d, tab, pass } = make(t, { running: true });
  await tab.show();
  await pass(200);
  assert.deepStrictEqual([d.opened, d.hidden, tab.tab], [1, 1, 'island']);
});

test('off: the page with the switch, which starts it', async (t) => {
  const { d, tab, pass } = make(t);
  await tab.show();
  assert.deepStrictEqual(d.seen, [['droplet', false]]);
  tab.start();
  await pass(1000);
  assert.deepStrictEqual([d.opened, tab.starting], [1, true]);
  d.running = true;
  await pass(3100);
  assert.deepStrictEqual([d.hidden, tab.starting], [1, false]);
});

test('it never comes up, or its link fails: the switch goes back to off', async (t) => {
  for (const opens of [true, false]) {
    t.mock.timers.reset();
    const { d, tab, pass } = make(t, { opens });
    await tab.show();
    tab.start();
    await pass(10500);
    assert.deepStrictEqual([d.seen.at(-1), d.hidden], [['droplet', false], 0]);
  }
});

test('the tab clicked again while it starts: the start goes on, and never sticks', async (t) => {
  for (const comesUp of [true, false]) {
    t.mock.timers.reset();
    const { d, tab, pass } = make(t);
    await tab.show();
    tab.start();
    await pass(1000);
    await tab.show();
    assert.strictEqual(tab.starting, true);
    d.running = comesUp;
    await pass(10500);
    assert.deepStrictEqual([tab.starting, d.opened, d.hidden], [false, comesUp ? 2 : 1, comesUp ? 1 : 0], `comes up: ${comesUp}`);
  }
});

test('the tab clicked again while it starts took the focus: droplet gets it back', async (t) => {
  const { d, tab, pass } = make(t);
  await tab.show();
  tab.start();
  await pass(1000);
  await tab.show();
  d.running = true;
  await pass(4000);
  assert.deepStrictEqual([d.opened, d.hidden, tab.starting], [2, 1, false]);
  tab.reset();
  d.running = false;
  tab.start(); // the click is forgotten by the next start
  await pass(1000);
  d.running = true;
  await pass(4000);
  assert.strictEqual(d.opened, 3);
});

test('not installed, or removed since: back to our own tab, nothing is opened', async (t) => {
  const { d, tab, pass } = make(t);
  await tab.show();
  d.installed = false;
  tab.start();
  await pass(100);
  assert.deepStrictEqual([tab.tab, tab.starting, d.opened, d.seen.at(-1)], ['island', false, 0, ['island', false]]);
  await tab.show();
  await pass(500);
  assert.deepStrictEqual([tab.tab, d.opened, d.hidden], ['island', 0, 0]);
});

test('back on our own tab, or closed, while it starts: forgotten', async (t) => {
  const { d, tab, pass } = make(t);
  await tab.show();
  tab.start();
  await pass(1000);
  tab.reset();
  d.running = true;
  await pass(10500);
  assert.deepStrictEqual([tab.tab, tab.starting, d.hidden], ['island', false, 0]);
});
