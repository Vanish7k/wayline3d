<script setup lang="ts">
import { ref, computed } from 'vue';
import { useWayline3D } from './composables/useWayline3D';
import { CESIUM_ION_TOKEN } from './config';
import { buildRouteKml, parseKml } from './kml';
import { getRoutes, saveRoute, deleteRoute, type SavedRoute } from './routeLibrary';
import type { Waypoint } from './types';

const container = ref<HTMLDivElement | null>(null);
const pipContainer = ref<HTMLDivElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const routes = ref<SavedRoute[]>(getRoutes());
const newRouteName = ref('');

const {
  waypoints,
  selectedId,
  defaults,
  routeDistanceKm,
  pipActive,
  addWaypoint,
  removeWaypoint,
  clearAll,
  selectWaypoint,
  applyDefaultsToAll,
  syncSelectedToDefaults,
  resetSelectedToDefaults,
} = useWayline3D(container, {
  cesiumIonToken: CESIUM_ION_TOKEN,
  defaultHeight: 120,
  pipContainer,
});

const selectedWaypoint = computed(
  () => waypoints.value.find((w) => w.id === selectedId.value) ?? null
);

function isOverride(wp: Waypoint): boolean {
  return (
    Math.abs(wp.agl - defaults.agl) > 0.01 ||
    Math.abs(wp.speed - defaults.speed) > 0.01 ||
    Math.abs(wp.gimbalPitch - defaults.gimbalPitch) > 0.01
  );
}

// 一键示例航线（含差异化参数，便于演示联动）
function loadDemo() {
  clearAll();
  const demo: Array<[number, number, number, number, number]> = [
    [104.058, 30.585, 110, 10, -60],
    [104.072, 30.58, 130, 12, -45],
    [104.08, 30.57, 120, 8, -70],
    [104.074, 30.56, 140, 15, -50],
    [104.06, 30.562, 115, 11, -60],
  ];
  demo.forEach(([lon, lat, agl, speed, pitch]) => addWaypoint(lon, lat, agl, speed, pitch));
}

async function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  const wps = parseKml(text);
  if (wps.length < 2) {
    alert('未在 KML 中找到足够的航点');
    input.value = '';
    return;
  }
  importWaypoints(wps);
  input.value = '';
}

function importWaypoints(wps: Waypoint[]) {
  clearAll();
  wps.forEach((w) => addWaypoint(w.lon, w.lat, w.agl, w.speed, w.gimbalPitch));
}

function exportKml() {
  if (waypoints.value.length < 2) {
    alert('请先规划至少两个航点');
    return;
  }
  const kml = buildRouteKml(waypoints.value);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  download(`wayline3d-${stamp}.kml`, kml, 'application/vnd.google-earth.kml+xml');
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function formatCoord(v: number) {
  return v.toFixed(5);
}

// ---------------- 航线库 ----------------

function saveToLibrary() {
  if (waypoints.value.length < 2) {
    alert('请先规划至少两个航点');
    return;
  }
  const name = newRouteName.value.trim() || `航线 ${new Date().toLocaleTimeString('zh-CN')}`;
  routes.value = saveRoute(name, waypoints.value);
  newRouteName.value = '';
}

function loadRoute(route: SavedRoute) {
  importWaypoints(route.waypoints);
}

function removeRouteFromLibrary(id: string) {
  routes.value = deleteRoute(id);
}
</script>

<template>
  <div class="app">
    <div ref="container" class="cesium-container"></div>

    <aside class="panel">
      <header class="panel-header">
        <h1 class="panel-title">wayline3D</h1>
        <p class="panel-sub">航点航线绘制 + 航线参数 · Vue 3 + Cesium</p>
      </header>

      <div class="toolbar">
        <button class="btn" @click="fileInput?.click()" title="导入 KML 航线文件">导入 KML</button>
        <button class="btn" @click="exportKml" :disabled="waypoints.length < 2">导出 KML</button>
        <button class="btn" @click="loadDemo">示例航线</button>
        <button class="btn btn-danger" @click="clearAll" :disabled="!waypoints.length">清空</button>
      </div>

      <div class="hint">
        <p>🖱️ 点击地图添加航点，自动连线</p>
        <p>✋ 拖拽航点调整位置，点击航点选中</p>
      </div>

      <section class="stats">
        <div class="stat">
          <span class="stat-num">{{ waypoints.length }}</span>
          <span class="stat-label">航点</span>
        </div>
        <div class="stat">
          <span class="stat-num">{{ routeDistanceKm.toFixed(2) }}</span>
          <span class="stat-label">里程 (km)</span>
        </div>
      </section>

      <section class="section">
        <h2 class="section-title">全局航线参数</h2>
        <div class="row">
          <label class="row-label">
            离地拍摄高度 <span class="val">{{ defaults.agl }}m</span>
          </label>
          <input v-model.number="defaults.agl" type="range" min="20" max="500" step="5" />
        </div>
        <div class="row">
          <label class="row-label">
            航段速度 <span class="val">{{ defaults.speed }}m/s</span>
          </label>
          <input v-model.number="defaults.speed" type="range" min="1" max="30" step="0.5" />
        </div>
        <div class="row">
          <label class="row-label">
            镜头俯仰角 <span class="val">{{ defaults.gimbalPitch }}°</span>
          </label>
          <input v-model.number="defaults.gimbalPitch" type="range" min="-90" max="0" step="1" />
        </div>
        <button class="btn btn-primary btn-block" @click="applyDefaultsToAll" :disabled="!waypoints.length">
          应用到全部航点
        </button>
      </section>

      <section class="section" v-if="selectedWaypoint">
        <h2 class="section-title">单航点参数 · WP-{{ selectedWaypoint.id }}</h2>
        <span v-if="isOverride(selectedWaypoint)" class="badge">已覆盖全局</span>
        <span v-else class="badge badge-eq">与全局一致</span>

        <div class="row">
          <label class="row-label">
            离地拍摄高度 <span class="val">{{ selectedWaypoint.agl }}m</span>
          </label>
          <input v-model.number="selectedWaypoint.agl" type="range" min="20" max="500" step="5" />
        </div>
        <div class="row">
          <label class="row-label">
            航段速度 <span class="val">{{ selectedWaypoint.speed }}m/s</span>
          </label>
          <input v-model.number="selectedWaypoint.speed" type="range" min="1" max="30" step="0.5" />
        </div>
        <div class="row">
          <label class="row-label">
            镜头俯仰角 <span class="val">{{ selectedWaypoint.gimbalPitch }}°</span>
          </label>
          <input v-model.number="selectedWaypoint.gimbalPitch" type="range" min="-90" max="0" step="1" />
        </div>

        <div class="actions">
          <button class="btn" @click="syncSelectedToDefaults">设为全局默认</button>
          <button class="btn" @click="resetSelectedToDefaults">恢复全局值</button>
          <button class="btn btn-danger" @click="removeWaypoint(selectedWaypoint.id)">删除</button>
        </div>
      </section>

      <section class="section">
        <h2 class="section-title">航点列表</h2>
        <ul class="wp-list" v-if="waypoints.length">
          <li
            v-for="wp in waypoints"
            :key="wp.id"
            class="wp-item"
            :class="{ active: wp.id === selectedId }"
            @click="selectWaypoint(wp.id)"
          >
            <span class="wp-id">{{ wp.id }}</span>
            <span class="wp-coord">{{ formatCoord(wp.lon) }}, {{ formatCoord(wp.lat) }}</span>
            <span class="wp-tag">{{ wp.speed }}m/s</span>
            <span v-if="isOverride(wp)" class="wp-dot" title="参数已覆盖全局"></span>
            <button class="wp-del" @click.stop="removeWaypoint(wp.id)" title="删除">✕</button>
          </li>
        </ul>
        <p v-else class="wp-empty">还没有航点，点击地图开始绘制</p>
      </section>

      <section class="section">
        <h2 class="section-title">航线库</h2>
        <div class="route-save">
          <input
            v-model="newRouteName"
            class="route-input"
            placeholder="航线名称（可留空）"
            @keyup.enter="saveToLibrary"
          />
          <button class="btn btn-primary" @click="saveToLibrary" :disabled="waypoints.length < 2">保存</button>
        </div>
        <ul class="route-list" v-if="routes.length">
          <li v-for="r in routes" :key="r.id" class="route-item">
            <div class="route-info">
              <span class="route-name">{{ r.name }}</span>
              <span class="route-meta">
                <span v-if="r.preset" class="route-preset">示例</span>
                {{ r.waypoints.length }} 航点
              </span>
            </div>
            <button class="btn route-load" @click="loadRoute(r)">加载</button>
            <button v-if="!r.preset" class="wp-del" @click="removeRouteFromLibrary(r.id)" title="删除">✕</button>
          </li>
        </ul>
        <p v-else class="wp-empty">航线库为空</p>
      </section>
    </aside>

    <div class="pip">
      <div ref="pipContainer" class="pip-canvas"></div>
      <div class="pip-overlay" v-if="!pipActive">
        <span>👁️ 点击航点查看无人机视角</span>
      </div>
    </div>

    <input ref="fileInput" type="file" accept=".kml" class="hidden-file" @change="onFileChange" />
  </div>
</template>
