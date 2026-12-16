import type { Waypoint } from './types';
import { DEFAULT_AGL, DEFAULT_PITCH, DEFAULT_SPEED } from './types';

const KML_NS = 'http://www.opengis.net/kml/2.2';

interface Coord {
  lon: number;
  lat: number;
  alt?: number;
}

function num(v: string | undefined, fallback: number): number {
  const n = parseFloat(v ?? '');
  return Number.isFinite(n) ? n : fallback;
}

function parseCoordinates(text: string): Coord[] {
  const out: Coord[] = [];
  const parts = (text ?? '').trim().split(/\s+/).filter(Boolean);
  for (const p of parts) {
    const [lon, lat, alt] = p.split(',');
    if (lon === undefined || lat === undefined) continue;
    out.push({
      lon: num(lon, 0),
      lat: num(lat, 0),
      alt: alt === undefined || alt === '' ? undefined : num(alt, 0),
    });
  }
  return out;
}

function parseExtendedData(el: Element): { speed?: number; gimbalPitch?: number; agl?: number } {
  const res: { speed?: number; gimbalPitch?: number; agl?: number } = {};
  const datas = el.getElementsByTagName('Data');
  for (let i = 0; i < datas.length; i++) {
    const name = datas[i].getAttribute('name');
    const value = datas[i].getElementsByTagName('value')[0]?.textContent;
    if (!name || value === undefined) continue;
    if (name === 'speed') res.speed = num(value, NaN);
    else if (name === 'gimbalPitch') res.gimbalPitch = num(value, NaN);
    else if (name === 'agl') res.agl = num(value, NaN);
  }
  return res;
}

/** 导出航线：一条 LineString + 每个航点一个带 ExtendedData 的 Point */
export function buildRouteKml(waypoints: Waypoint[]): string {
  const routeCoord = waypoints.map((w) => `${w.lon},${w.lat},${w.agl}`).join(' ');

  const waypointPlacemarks = waypoints
    .map((w) => {
      const ext =
        `<ExtendedData>` +
        `<Data name="speed"><value>${w.speed}</value></Data>` +
        `<Data name="gimbalPitch"><value>${w.gimbalPitch}</value></Data>` +
        `<Data name="agl"><value>${w.agl}</value></Data>` +
        `</ExtendedData>`;
      return (
        `    <Placemark>\n` +
        `      <name>WP-${w.id}</name>\n` +
        `      <Point>\n        <altitudeMode>absolute</altitudeMode>\n        <coordinates>${w.lon},${w.lat},${w.agl}</coordinates>\n      </Point>\n` +
        `      ${ext}\n` +
        `    </Placemark>`
      );
    })
    .join('\n');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<kml xmlns="${KML_NS}">\n` +
    `<Document>\n` +
    `  <name>wayline3D Route</name>\n` +
    `  <Placemark>\n    <name>Planned Route</name>\n    <LineString>\n      <tessellate>1</tessellate>\n      <altitudeMode>absolute</altitudeMode>\n      <coordinates>${routeCoord}</coordinates>\n    </LineString>\n  </Placemark>\n` +
    `${waypointPlacemarks}\n` +
    `</Document>\n` +
    `</kml>\n`
  );
}

/** 导入 KML：优先解析 Point 航点（含参数），无 Point 时回退到 LineString 坐标 */
export function parseKml(text: string): Waypoint[] {
  const doc = new DOMParser().parseFromString(text, 'text/xml');

  const points: Waypoint[] = [];
  let lineCoords: Coord[] | null = null;

  const placemarks = doc.getElementsByTagName('Placemark');
  for (let i = 0; i < placemarks.length; i++) {
    const pm = placemarks[i];
    const point = pm.getElementsByTagName('Point')[0];
    const line = pm.getElementsByTagName('LineString')[0];

    if (point) {
      const coordText = point.getElementsByTagName('coordinates')[0]?.textContent ?? '';
      const c = parseCoordinates(coordText)[0];
      if (c) {
        const ext = parseExtendedData(pm);
        points.push({
          id: points.length + 1,
          lon: c.lon,
          lat: c.lat,
          agl: Number.isFinite(ext.agl) ? (ext.agl as number) : c.alt ?? DEFAULT_AGL,
          speed: Number.isFinite(ext.speed) ? (ext.speed as number) : DEFAULT_SPEED,
          gimbalPitch: Number.isFinite(ext.gimbalPitch) ? (ext.gimbalPitch as number) : DEFAULT_PITCH,
        });
      }
    } else if (line && lineCoords === null) {
      const coordText = line.getElementsByTagName('coordinates')[0]?.textContent ?? '';
      lineCoords = parseCoordinates(coordText);
    }
  }

  if (points.length >= 2) return points;

  return (lineCoords ?? []).map((c, i) => ({
    id: i + 1,
    lon: c.lon,
    lat: c.lat,
    agl: c.alt ?? DEFAULT_AGL,
    speed: DEFAULT_SPEED,
    gimbalPitch: DEFAULT_PITCH,
  }));
}
