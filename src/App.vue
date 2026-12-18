<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useWayline3D } from './composables/useWayline3D';
import { CESIUM_ION_TOKEN } from './config';
import { buildRouteKml, parseKml } from './kml';
import { getRoutes, saveRoute, deleteRoute, type SavedRoute } from './routeLibrary';
import type { Waypoint } from './types';

const container = ref<HTMLDivElement | null>(null);
const pipContainer = ref<HTMLDivElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const view = ref<'library' | 'editor'>('library');
const routes = ref<SavedRoute[]>(getRoutes());
const editingRouteId = ref<string | null>(null);
const routeName = ref('');

const {
  waypoints,
  selectedId,
  defaults,
  routeDistanceKm,
  pipActive,
  previewing,
  roamState,
  editable,
  addWaypoint,
  removeWaypoint,
  clearAll,
  selectWaypoint,
  applyDefaultsToAll,
  syncSelectedToDefaults,
  resetSelectedToDefaults,
  previewRoute,
  startRoam,
  toggleRoamPlay,
  seekRoam,
  setRoamSpeed,
  toggleRoamLoop,
  setRoamCameraMode,
  stopRoam,
  clearPreview,
} = useWayline3D(container, {
  cesiumIonToken: CESIUM_ION_TOKEN,
  defaultHeight: 120,
  pipContainer,
});

const selectedWaypoint = computed(
  () => waypoints.value.find((w) => w.id === selectedId.value) ?? null
);

// 只有编辑器页面允许在地图上新增/拖拽航点，航线库页面只能预览与漫游
watch(
  view,
  (v) => {
    editable.value = v === 'editor';
  },
  { immediate: true }
);

function isOverride(wp: Waypoint): boolean {
  return (
    Math.abs(wp.agl - defaults.agl) > 0.01 ||
    Math.abs(wp.speed - defaults.speed) > 0.01 ||
    Math.abs(wp.gimbalPitch - defaults.gimbalPitch) > 0.01
  );
}

// ---------------- 页面切换 ----------------

function startNewRoute() {
  clearAll();
  editingRouteId.value = null;
  routeName.value = '';
  view.value = 'editor';
}

function startEditRoute(route: SavedRoute) {
  importWaypoints(route.waypoints);
  // 预置示例只作为模板：保存时会另存为一条新的用户航线
  editingRouteId.value = route.preset ? null : route.id;
  routeName.value = route.name;
  view.value = 'editor';
}

function backToLibrary() {
  clearAll();
  view.value = 'library';
}

function saveCurrentRoute() {
  if (waypoints.value.length < 2) {
    alert('请先规划至少两个航点');
    return;
  }
  const name = routeName.value.trim() || `航线 ${new Date().toLocaleTimeString('zh-CN')}`;
  routes.value = saveRoute(name, waypoints.value, editingRouteId.value ?? undefined);
  backToLibrary();
}

function removeRouteFromLibrary(id: string) {
  routes.value = deleteRoute(id);
}

// ---------------- 漫游控制 ----------------

function fmtTime(sec: number) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function onSeek(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  seekRoam(v / 1000);
}

function onCamChange(e: Event) {
  setRoamCameraMode((e.target as HTMLSelectElement).value as 'chase' | 'fpv' | 'free');
}

function onKeydown(e: KeyboardEvent) {
  if (!roamState.active) return;
  if (e.code === 'Space') {
    e.preventDefault();
    toggleRoamPlay();
  } else if (e.key === 'Escape') {
    stopRoam();
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onUnmounted(() => window.removeEventListener('keydown', onKeydown));

// ---------------- KML ----------------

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
</script>

<template>
  <div class="app">
    <div ref="container" class="cesium-container"></div>

    <!-- 航线库页面 -->
    <aside v-if="view === 'library'" class="panel">
      <header class="panel-header">
        <div class="brand">
          <span class="brand-mark">W</span>
          <div class="brand-text">
            <h1 class="panel-title">WAYLINE<span class="brand-accent">3D</span></h1>
            <p class="panel-sub">UAV Route Ops · 航线库</p>
          </div>
        </div>
        <span class="sys"><span class="sys-dot"></span>SYSTEM ONLINE</span>
      </header>

      <button class="btn btn-primary btn-block new-route" @click="startNewRoute">
        <span class="plus">+</span> 新建航线
      </button>

      <section class="section">
        <h2 class="section-title"><span class="sec-idx">01</span>航线库<span class="sec-line"></span></h2>
        <ul class="route-list" v-if="routes.length">
          <li v-for="(r, i) in routes" :key="r.id" class="route-item">
            <span class="route-idx">{{ String(i + 1).padStart(2, '0') }}</span>
            <div class="route-main" @click="startEditRoute(r)">
              <span class="route-name">{{ r.name }}</span>
              <button v-if="!r.preset" class="wp-del" @click.stop="removeRouteFromLibrary(r.id)" title="删除">✕</button>
            </div>
            <div class="route-meta">
              <span v-if="r.preset" class="meta-chip preset">示例</span>
              <span class="meta-chip">{{ r.waypoints.length }} 航点</span>
            </div>
            <div class="route-actions">
              <button class="btn" @click.stop="previewRoute(r.waypoints)">预览</button>
              <button class="btn" @click.stop="startRoam(r.waypoints)">漫游</button>
              <button class="btn btn-primary" @click.stop="startEditRoute(r)">编辑</button>
            </div>
          </li>
        </ul>
        <p v-else class="wp-empty">航线库为空<br />点击「新建航线」开始规划</p>
      </section>

      <div class="keys">
        <p><kbd>点击</kbd> 选择航线进入编辑</p>
        <p><kbd>预览</kbd> 仅在图上查看航线</p>
        <p><kbd>漫游</kbd> 沿航线飞行演示</p>
      </div>
    </aside>

    <!-- 编辑器页面 -->
    <aside v-else class="panel">
      <header class="panel-header">
        <div class="editor-top">
          <button class="btn icon-btn" @click="backToLibrary" title="返回航线库">←</button>
          <input v-model="routeName" class="route-input editor-name" placeholder="航线名称" />
          <button class="btn btn-primary" @click="saveCurrentRoute" :disabled="waypoints.length < 2">保存</button>
        </div>
        <p class="panel-sub">Waypoint Editor · 航点航线编辑</p>
      </header>

      <div class="toolbar">
        <button class="btn" @click="fileInput?.click()" title="导入 KML 航线文件">导入 KML</button>
        <button class="btn" @click="exportKml" :disabled="waypoints.length < 2">导出 KML</button>
        <button class="btn btn-danger" @click="clearAll" :disabled="!waypoints.length">清空</button>
      </div>

      <div class="keys">
        <p><kbd>LMB</kbd> 点击地图添加航点</p>
        <p><kbd>拖拽</kbd> 调整航点位置</p>
      </div>

      <section class="stats">
        <div class="stat">
          <span class="stat-num">{{ waypoints.length }}</span>
          <span class="stat-label">Waypoints 航点</span>
        </div>
        <div class="stat">
          <span class="stat-num">{{ routeDistanceKm.toFixed(2) }}</span>
          <span class="stat-label">Distance 里程 km</span>
        </div>
      </section>

      <section class="section">
        <h2 class="section-title"><span class="sec-idx">01</span>全局航线参数<span class="sec-line"></span></h2>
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
        <h2 class="section-title">
          <span class="sec-idx">02</span>单航点参数<span class="sec-line"></span>
        </h2>
        <div class="wp-head">
          <span class="wp-head-id">WP-{{ String(selectedWaypoint.id).padStart(2, '0') }}</span>
          <span v-if="isOverride(selectedWaypoint)" class="badge">已覆盖全局</span>
          <span v-else class="badge badge-eq">与全局一致</span>
        </div>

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
        <h2 class="section-title"><span class="sec-idx">03</span>航点列表<span class="sec-line"></span></h2>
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
    </aside>

    <!-- 漫游控制台 -->
    <div id="roamingControl" class="roam-control" v-if="roamState.active">
      <div class="rc-head">
        <span class="rc-title">Roaming</span>
        <span class="rc-seg">航段 {{ roamState.segIndex }}/{{ roamState.segCount }}</span>
        <span class="rc-readout">
          ALT {{ roamState.agl.toFixed(0) }}m · SPD {{ roamState.speed.toFixed(1) }}m/s
        </span>
        <button class="rc-exit" title="退出漫游" @click="stopRoam">✕</button>
      </div>

      <input
        class="rc-progress"
        type="range"
        min="0"
        max="1000"
        step="1"
        :value="Math.round(roamState.progress * 1000)"
        @input="onSeek"
      />
      <div class="rc-times">
        <span>{{ fmtTime(roamState.elapsed) }}</span>
        <span>{{ fmtTime(roamState.total) }}</span>
      </div>

      <div class="rc-actions">
        <button class="btn btn-primary rc-play" @click="toggleRoamPlay">
          {{ roamState.playing ? '⏸ 暂停' : '▶ 播放' }}
        </button>
        <button class="btn" @click="stopRoam">⏹ 停止</button>

        <div class="rc-group">
          <button
            v-for="s in [0.5, 1, 2, 4]"
            :key="s"
            class="btn rc-chip"
            :class="{ on: roamState.speedFactor === s }"
            @click="setRoamSpeed(s)"
          >
            {{ s }}x
          </button>
        </div>

        <button class="btn rc-chip" :class="{ on: roamState.loop }" @click="toggleRoamLoop">
          🔁 循环
        </button>

        <select class="rc-select" :value="roamState.cameraMode" @change="onCamChange">
          <option value="chase">跟随视角</option>
          <option value="fpv">第一人称</option>
          <option value="free">自由视角</option>
        </select>
      </div>
    </div>

    <div class="pip" v-show="view === 'editor' || roamState.active">
      <div ref="pipContainer" class="pip-canvas"></div>
      <span class="pip-tag">FPV · CAM</span>
      <div class="pip-cross" v-if="pipActive"></div>
      <div class="pip-overlay" v-if="!pipActive">
        <span>NO FEED<br />选中航点或开始漫游以接入图传</span>
      </div>
    </div>

    <input ref="fileInput" type="file" accept=".kml" class="hidden-file" @change="onFileChange" />
  </div>
</template>
