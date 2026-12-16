import type { Waypoint } from './types';

export interface SavedRoute {
  id: string;
  name: string;
  waypoints: Waypoint[];
  createdAt: number;
  /** 预置示例航线（不可删除） */
  preset?: boolean;
}

const STORAGE_KEY = 'wayline3d.routeLibrary.v1';

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

const PRESET_ROUTES: SavedRoute[] = [
  {
    id: 'preset-rect',
    name: '矩形航测（示例）',
    preset: true,
    createdAt: 0,
    waypoints: [
      { id: 1, lon: 104.05, lat: 30.585, agl: 110, speed: 10, gimbalPitch: -60 },
      { id: 2, lon: 104.082, lat: 30.585, agl: 110, speed: 10, gimbalPitch: -60 },
      { id: 3, lon: 104.082, lat: 30.56, agl: 110, speed: 10, gimbalPitch: -60 },
      { id: 4, lon: 104.05, lat: 30.56, agl: 110, speed: 10, gimbalPitch: -60 },
    ],
  },
  {
    id: 'preset-strip',
    name: '条带巡检（示例）',
    preset: true,
    createdAt: 0,
    waypoints: [
      { id: 1, lon: 104.055, lat: 30.59, agl: 100, speed: 12, gimbalPitch: -70 },
      { id: 2, lon: 104.063, lat: 30.578, agl: 100, speed: 12, gimbalPitch: -70 },
      { id: 3, lon: 104.071, lat: 30.588, agl: 100, speed: 12, gimbalPitch: -70 },
      { id: 4, lon: 104.079, lat: 30.576, agl: 100, speed: 12, gimbalPitch: -70 },
      { id: 5, lon: 104.087, lat: 30.586, agl: 100, speed: 12, gimbalPitch: -70 },
    ],
  },
];

function loadUserRoutes(): SavedRoute[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistUserRoutes(routes: SavedRoute[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(routes));
  } catch {
    /* 忽略存储配额等异常 */
  }
}

export function getRoutes(): SavedRoute[] {
  return [...PRESET_ROUTES, ...loadUserRoutes()];
}

export function saveRoute(name: string, waypoints: Waypoint[], existingId?: string): SavedRoute[] {
  const userRoutes = loadUserRoutes();
  const existing = existingId ? userRoutes.find((r) => r.id === existingId) : undefined;
  if (existing) {
    existing.name = name;
    existing.waypoints = waypoints.map((w) => ({ ...w }));
    existing.createdAt = Date.now();
  } else {
    const route: SavedRoute = {
      id: uid(),
      name,
      waypoints: waypoints.map((w) => ({ ...w })),
      createdAt: Date.now(),
    };
    userRoutes.unshift(route);
  }
  persistUserRoutes(userRoutes);
  return [...PRESET_ROUTES, ...userRoutes];
}

export function deleteRoute(id: string): SavedRoute[] {
  const userRoutes = loadUserRoutes().filter((r) => r.id !== id);
  persistUserRoutes(userRoutes);
  return [...PRESET_ROUTES, ...userRoutes];
}
