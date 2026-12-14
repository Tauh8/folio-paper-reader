import { test } from "node:test";
import assert from "node:assert/strict";
import { followTail } from "../app/desk/answerScroll.ts";

// Simulate a native scroll event delivered one frame after a rounded write.
function conversation(t, reduced = false) {
  let resize, away;
  const frames = new Map();
  let sequence = 0;
  const globals = {
    window: { matchMedia: () => ({ matches: reduced }) },
    ResizeObserver: class {
      constructor(cb) {
        resize = cb;
      }
      observe() {}
      disconnect() {
        resize = null;
      }
    },
    requestAnimationFrame(cb) {
      frames.set(++sequence, cb);
      return sequence;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  const el = new EventTarget();
  let y = 0;
  Object.defineProperties(el, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 700, writable: true },
    scrollTop: {
      get: () => y,
      set: (v) => {
        y = Math.max(
          0,
          Math.min(Math.round(v), el.scrollHeight - el.clientHeight),
        );
      },
    },
  });
  let time = performance.now();
  const frame = () => {
    time += 16;
    for (const [id, cb] of Array.from(frames)) {
      frames.delete(id);
      cb(time);
    }
    el.dispatchEvent(new Event("scroll"));
  };
  const tail = followTail(el, {}, (v) => {
    away = v;
  });
  return {
    el,
    tail,
    frame,
    away: () => away,
    pending: () => frames.size,
    grow(h) {
      el.scrollHeight += h;
      resize();
    },
  };
}

test("one follower tracks a changing diagram target without jumping or moving backwards", (t) => {
  const c = conversation(t);
  assert.equal(c.el.scrollTop, 200);
  c.grow(280);
  c.tail.newTurn();
  for (let i = 0; i < 80; i++) {
    if (i === 3) c.grow(-83);
    if (i % 6 === 0 && i < 26) c.grow(24);
    assert.ok(c.pending() <= 1);
    const prev = c.el.scrollTop;
    c.frame();
    assert.ok(c.el.scrollTop >= prev && c.el.scrollTop - prev <= 30);
    assert.equal(c.away(), false);
  }
  assert.equal(c.pending(), 0);
  assert.equal(c.el.scrollTop, c.el.scrollHeight - c.el.clientHeight);
});

test("a scroll gesture interrupts following immediately and return to latest reattaches", (t) => {
  const c = conversation(t);
  c.grow(310);
  c.frame();
  c.el.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: -20 }));
  assert.equal(c.pending(), 0);
  c.el.scrollTop = 40;
  c.frame();
  c.grow(85);
  c.frame();
  assert.equal(c.el.scrollTop, 40);
  assert.equal(c.away(), true);
  c.tail.bottom();
  assert.equal(c.el.scrollTop, 595);
  assert.equal(c.away(), false);
  c.grow(90);
  c.tail.disconnect();
  assert.equal(c.pending(), 0);
});

test("keyboard or thumb scrolling takes priority even before the scroll event", (t) => {
  const c = conversation(t);
  c.grow(302);
  c.el.scrollTop = 74;
  c.frame();
  assert.equal(c.el.scrollTop, 74);
  c.grow(120);
  assert.equal(c.pending(), 0);
  c.tail.newTurn();
  assert.equal(c.el.scrollTop, 622);
});
test("reduced motion reaches the latest answer in a single frame", (t) => {
  const c = conversation(t, true);
  c.grow(185);
  c.frame();
  assert.equal(c.el.scrollTop, 385);
  assert.equal(c.pending(), 0);
});
