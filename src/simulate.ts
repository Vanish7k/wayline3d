import { lineString, length, bearing } from '@turf/turf';
import type { Waypoint } from './types';

interface Segment {
  dist: number; // 米
  time: number; // 秒
  from: Waypoint;
  to: Waypoint;
  heading: number; // 度，正北为 0，顺时针
}

export interface RouteSample {
  lon: number;
  lat: number;
  agl: number;
  /** 航向（度） */
  heading: number;
  /** 当前航段速度（m/s） */
  speed: number;
  /** 当前所在航段序号（从 0 开始） */
  index: number;
}

function buildSegments(wps: Waypoint[]): Segment[] {
  const segs: Segment[] = [];
  for (let i = 0; i < wps.length - 1; i++) {
    const a = wps[i];
    const b = wps[i + 1];
    const line = lineString([
      [a.lon, a.lat],
      [b.lon, b.lat],
    ]);
    const dist = length(line, { units: 'meters' });
    const speed = Math.max(a.speed, 0.5);
    segs.push({ dist, time: dist / speed, from: a, to: b, heading: bearing([a.lon, a.lat], [b.lon, b.lat]) });
  }
  return segs;
}

/** 整条航线的预计飞行时长（秒），按各航段速度累加 */
export function routeTimeSeconds(wps: Waypoint[]): number {
  return buildSegments(wps).reduce((s, g) => s + g.time, 0);
}

/** 航线总里程（米） */
export function routeLengthMeters(wps: Waypoint[]): number {
  return buildSegments(wps).reduce((s, g) => s + g.dist, 0);
}

/** 按航段速度插值，返回 t 时刻（秒）航线上的位置 */
export function plannedPosAtTime(wps: Waypoint[], t: number): { lon: number; lat: number; agl: number } {
  const s = sampleRoute(wps, t);
  return { lon: s.lon, lat: s.lat, agl: s.agl };
}

/** 返回 t 时刻的位置、航向、速度等完整采样 */
export function sampleRoute(wps: Waypoint[], t: number): RouteSample {
  const segs = buildSegments(wps);
  if (segs.length === 0) {
    const first = wps[0];
    return first
      ? { lon: first.lon, lat: first.lat, agl: first.agl, heading: 0, speed: 0, index: 0 }
      : { lon: 0, lat: 0, agl: 0, heading: 0, speed: 0, index: 0 };
  }

  let remaining = Math.max(0, t);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const isLast = i === segs.length - 1;
    if (remaining <= s.time || isLast) {
      const f = s.time > 0 ? Math.min(remaining / s.time, 1) : 0;
      return {
        lon: s.from.lon + (s.to.lon - s.from.lon) * f,
        lat: s.from.lat + (s.to.lat - s.from.lat) * f,
        agl: s.from.agl + (s.to.agl - s.from.agl) * f,
        heading: s.heading,
        speed: s.from.speed,
        index: i,
      };
    }
    remaining -= s.time;
  }

  const last = segs[segs.length - 1];
  return {
    lon: last.to.lon,
    lat: last.to.lat,
    agl: last.to.agl,
    heading: last.heading,
    speed: last.from.speed,
    index: segs.length - 1,
  };
}
