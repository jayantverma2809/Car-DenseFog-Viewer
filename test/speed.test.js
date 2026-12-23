import test from 'node:test';
import assert from 'node:assert/strict';
import { stoppingSpeed, speedLimit, speedFromFixes, MotionLock, DriverAlerts } from '../js/speed.js';

test('stopping speed actually stops inside the visible distance', () => {
  for (const d of [30, 50, 100]) for (const a of [3.43, 1.5]) {
    const v = stoppingSpeed(d, a);
    assert.ok(Math.abs(v * 2.5 + v * v / (2 * a) - d) < 1e-6);
  }
});
test('limits round down, and ice is slower than wet', () => {
  assert.equal(speedLimit(50, 'wet', 'kmh'), 40);
  assert.equal(speedLimit(50, 'wet', 'mph'), 25);
  assert.ok(speedLimit(50, 'ice', 'kmh') < speedLimit(50, 'wet', 'kmh'));
});
const fix = (t, lat, speed = null, accuracy = 5) => ({ timestamp: t, coords: { latitude: lat, longitude: 0, accuracy, speed } });
test('speed uses the sensor value, else distance between fixes', () => {
  assert.equal(speedFromFixes(null, fix(0, 0, 12)), 12);
  assert.equal(speedFromFixes(null, fix(0, 0)), null);
  assert.equal(speedFromFixes(null, fix(0, 0, -1)), null);
  const v = speedFromFixes(fix(0, 0), fix(2000, 0.00027)); // 30 m in 2 s
  assert.ok(v > 14 && v < 16);
  assert.equal(speedFromFixes(fix(0, 0), fix(2000, 0.00003)), 0); // GPS jitter
});
test('motion lock is closed until stationary is known, and reopens slowly', () => {
  const m = new MotionLock();
  assert.equal(m.locked, true);
  m.update(0, 0); assert.equal(m.locked, false);
  m.update(5, 1000); assert.equal(m.locked, true);
  m.update(0, 2000); assert.equal(m.locked, true);
  m.update(0, 13000); assert.equal(m.locked, false);
  m.update(null, 14000); assert.equal(m.locked, true);
});
test('alerts: over limit, repeat, no all-clear, GPS loss and return', () => {
  const a = new DriverAlerts(10, 0);
  assert.equal(a.tick(9, 0, 1000), null);
  assert.equal(a.tick(12, 2000, 2000), 'slow');
  assert.equal(a.tick(12, 5000, 5000), null);
  assert.equal(a.tick(12, 15000, 15000), 'slow');
  assert.equal(a.tick(9, 16000, 16000), null);
  assert.equal(a.tick(9, 16000, 30000), 'gps-lost');
  assert.equal(a.tick(9, 16000, 32000), null);
  assert.equal(a.tick(9, 33000, 33000), 'gps-back');
});
test('alerts: never having a fix is announced, and fog is re-checked', () => {
  assert.equal(new DriverAlerts(10, 0).tick(null, null, 16000), 'gps-lost');
  const a = new DriverAlerts(10, 0);
  assert.equal(a.tick(5, 300000, 300000), 'recheck');
});
