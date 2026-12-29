// SPDX-License-Identifier: AGPL-3.0
// Times and sizes in words. For the window (lib.js), and for a terminal (app/main/command.js).

/** 75 -> 1:15, 3675 -> 1:01:15 */
export function clock(s, long = false) {
  s = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0)); const p = (n) => String(n).padStart(2, '0'), hr = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return hr || long ? `${hr}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}
/** "1:15", "75" or "1:01:15.5" -> seconds; NaN when it is not a time. */
export function parseClock(text) {
  const parts = text.trim().split(':'); if (!text.trim() || parts.length > 3 || parts.some((p) => !/^\d*\.?\d*$/.test(p) || p === '' || p === '.')) return NaN;
  return parts.reduce((a, p) => a * 60 + Number(p), 0);
}
/** How long something will take, more or less: "40 s", "12 min", "3 h 20 min". */
export function rough(s) { s = Math.round(s); return s < 60 ? `${Math.max(1, s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`; }
/** How long something is that can be short: "4.2 s", "1:12". */
export const lasts = (s) => (s < 59.95 ? `${+s.toFixed(s < 9.95 ? 1 : 0)} s` : clock(Math.round(s)));
export const bytes = (b) => (b >= 9.95e8 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
