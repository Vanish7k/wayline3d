import { lineString, length } from '@turf/turf';
import type { Waypoint } from './types';

interface Segment {
  dist: number; // 米
  time: number; // 秒
  from: Waypoint;
  to: Waypoint;
}

function buildSegments(wps: Waypoint[]): Segment[] {
  const segs: Segment[] = [];
  for (let i = 0; i < wps.length - 1; i++) {
    const a = wps[i];
    const b = wps[i + 1];
    const dist = length(
      lineString([
        [a.lon, a.lat],
        [b.lon, b.lat],
      ]),
      { units: 'meters' }
    );
    const speed = Math.max(a.speed, 0.5);
    segs.push({ dist, time: dist / speed, from: a, to: b });
  }
  return segs;
}

export function routeTimeSeconds(wps: Waypoint[]): number {
  return buildSegments(wps).reduce((s, g) => s + g.time, 0);
}

/** 按航段速度插值，返回 t 时刻（秒）航线上的位置 */
export function plannedPosAtTime(wps: Waypoint[], t: number): { lon: number; lat: number; agl: number } {
  const segs = buildSegments(wps);
  if (segs.length === 0) {
    const first = wps[0];
    return first ? { lon: first.lon, lat: first.lat, agl: first.agl } : { lon: 0, lat: 0, agl: 0 };
  }
  let remaining = Math.max(0, t);
  for (const s of segs) {
    if (remaining <= s.time) {
      const f = s.time > 0 ? remaining / s.time : 0;
      return {
        lon: s.from.lon + (s.to.lon - s.from.lon) * f,
        lat: s.from.lat + (s.to.lat - s.from.lat) * f,
        agl: s.from.agl + (s.to.agl - s.from.agl) * f,
      };
    }
    remaining -= s.time;
  }
  const last = wps[wps.length - 1];
  return { lon: last.lon, lat: last.lat, agl: last.agl };
}
