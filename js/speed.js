// Pure driving maths: no DOM, so it can be unit tested.
export const REACTION_S = 2.5;                 // slow-responding driver
export const DECEL = { wet: 3.43, ice: 1.5 };  // m/s²: 0.35 g on wet road; cautious value for ice
export const UNIT = { kmh: { k: 3.6, label: 'km/h', say: 'kilometres per hour' }, mph: { k: 2.23694, label: 'mph', say: 'miles per hour' } };

/** Highest speed (m/s) whose reaction + braking distance fits in `metres`. */
export const stoppingSpeed = (metres, a) => a * (Math.sqrt(REACTION_S ** 2 + 2 * metres / a) - REACTION_S);

/** The same limit in display units, rounded down to a multiple of 5. */
export const speedLimit = (metres, road, unit) => Math.floor(stoppingSpeed(metres, DECEL[road]) * UNIT[unit].k / 5) * 5;

/** m/s from a geolocation fix. iPhones often give no speed, so fall back to distance over time. null = unknown. */
export function speedFromFixes(prev, cur) {
  const s = cur.coords.speed;
  if (Number.isFinite(s) && s >= 0) return s;
  if (!prev) return null;
  const dt = (cur.timestamp - prev.timestamp) / 1000;
  if (dt <= 0 || dt > 30) return null;
  const r = Math.PI / 180, a = prev.coords, b = cur.coords;
  const x = (b.longitude - a.longitude) * r * Math.cos((a.latitude + b.latitude) / 2 * r);
  const y = (b.latitude - a.latitude) * r;
  const d = Math.hypot(x, y) * 6371000;
  return d < Math.max(a.accuracy, b.accuracy) ? 0 : d / dt;
}

/** Hides the picture unless the car is known to be parked. Fails closed. */
export class MotionLock {
  locked = true; stillSince = null; moved = false;
  update(speed, now) {
    if (speed === null || speed > 2) {
      this.locked = true; this.stillSince = null;
      if (speed !== null) this.moved = true;
    } else {
      this.stillSince ??= now;
      // After movement, wait 10 s so the picture doesn't pop up in stop-and-go traffic.
      if (!this.moved || now - this.stillSince >= 10000) this.locked = false;
    }
    return this.locked;
  }
}

/** Decides what to say. Silence must never hide a dead GPS, and it never says "safe". */
export class DriverAlerts {
  constructor(limit, now) { this.limit = limit; this.start = now; this.lastSlow = -Infinity; this.lastCheck = now; this.lost = false; }
  tick(speed, fixAt, now) {
    const stale = speed === null || now - (fixAt ?? this.start) > 12000;
    if (stale) {
      if (this.lost || now - (fixAt ?? this.start) <= 12000) return null;
      this.lost = true; return 'gps-lost';
    }
    if (this.lost) { this.lost = false; return 'gps-back'; }
    if (speed > this.limit && now - this.lastSlow >= 10000) { this.lastSlow = now; return 'slow'; }
    if (now - this.lastCheck >= 300000) { this.lastCheck = now; return 'recheck'; }
    return null;
  }
}
