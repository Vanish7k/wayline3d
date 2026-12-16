import { ref, computed, reactive, watch, onMounted, onUnmounted, type Ref } from 'vue';
import * as Cesium from 'cesium';
import { lineString, length } from '@turf/turf';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { Waypoint, RouteDefaults } from '../types';
import { DEFAULT_AGL, DEFAULT_SPEED, DEFAULT_PITCH } from '../types';

export interface Wayline3DOptions {
  cesiumIonToken?: string;
  /** 初始相机位置（经纬度 + 高度，米） */
  initialView?: { lon: number; lat: number; height: number };
  /** 新航点的默认离地高度（米） */
  defaultHeight?: number;
}

const ORANGE = Cesium.Color.fromCssColorString('#ff6b35');
const YELLOW = Cesium.Color.YELLOW;

/**
 * wayline3D 核心模块：封装 Cesium 视图初始化、航点绘制、拖拽编辑、
 * 编号标注、自动连线，以及航线参数（速度 / 俯仰角 / 离地高度）的全局默认值。
 * 与具体 UI 解耦，可复用到任意页面。
 */
export function useWayline3D(container: Ref<HTMLElement | null>, options: Wayline3DOptions = {}) {
  const waypoints = ref<Waypoint[]>([]);
  const selectedId = ref<number | null>(null);
  const defaults = reactive<RouteDefaults>({
    agl: options.defaultHeight ?? DEFAULT_AGL,
    speed: DEFAULT_SPEED,
    gimbalPitch: DEFAULT_PITCH,
  });

  let viewer: Cesium.Viewer | null = null;
  let handler: Cesium.ScreenSpaceEventHandler | null = null;
  let polylineEntity: Cesium.Entity | null = null;
  let draggingId: number | null = null;
  let dragStarted = false;
  let mouseDownPos: Cesium.Cartesian2 | null = null;
  let nextId = 1;

  const routeDistanceKm = computed(() => {
    if (waypoints.value.length < 2) return 0;
    const line = lineString(waypoints.value.map((w) => [w.lon, w.lat]));
    return length(line, { units: 'kilometers' });
  });

  onMounted(() => {
    if (options.cesiumIonToken) {
      (Cesium as any).Ion.defaultAccessToken = options.cesiumIonToken;
    }

    viewer = new Cesium.Viewer(container.value as HTMLDivElement, {
      baseLayer: options.cesiumIonToken ? undefined : false,
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
    });

    if (!options.cesiumIonToken) {
      viewer.imageryLayers.addImageryProvider(
        new Cesium.OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' })
      );
    } else {
      viewer.scene.setTerrain(new Cesium.Terrain(Cesium.CesiumTerrainProvider.fromIonAssetId(1)));
    }

    const iv = options.initialView ?? { lon: 104.0668, lat: 30.5728, height: 120000 };
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(iv.lon, iv.lat, iv.height),
      orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_FOUR, roll: 0 },
    });

    initInteraction();
  });

  onUnmounted(() => {
    if (handler) handler.destroy();
    if (viewer) viewer.destroy();
    handler = null;
    viewer = null;
    polylineEntity = null;
  });

  // 航点变化时同步实体位置与选中样式
  watch(
    waypoints,
    () => {
      refreshVisuals();
      if (waypoints.value.length < 2 && polylineEntity && viewer) {
        viewer.entities.remove(polylineEntity);
        polylineEntity = null;
      }
    },
    { deep: true }
  );

  function initInteraction() {
    if (!viewer) return;
    handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);

    // 单击：选中已有航点，或在空白处新增航点
    handler.setInputAction((movement: any) => {
      if (!viewer) return;
      const picked = viewer.scene.pick(movement.position);
      const ent = picked?.id;
      if (ent instanceof Cesium.Entity && typeof ent.id === 'number' && ent.point) {
        selectWaypoint(ent.id);
        return;
      }
      const cartesian = viewer.camera.pickEllipsoid(movement.position, viewer.scene.globe.ellipsoid);
      if (cartesian) {
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        addWaypoint(
          Cesium.Math.toDegrees(carto.longitude),
          Cesium.Math.toDegrees(carto.latitude)
        );
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    // 按下：尝试拾取航点进入拖拽
    handler.setInputAction((movement: any) => {
      if (!viewer) return;
      mouseDownPos = movement.position.clone();
      dragStarted = false;
      const picked = viewer.scene.pick(movement.position);
      const ent = picked?.id;
      if (ent instanceof Cesium.Entity && typeof ent.id === 'number' && ent.point) {
        draggingId = ent.id;
      }
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    // 移动：拖拽航点
    handler.setInputAction((movement: any) => {
      if (draggingId === null || !viewer) return;
      if (mouseDownPos) {
        const dist = Cesium.Cartesian2.distance(mouseDownPos, movement.endPosition);
        if (dist > 5 && !dragStarted) {
          dragStarted = true;
          viewer.scene.screenSpaceCameraController.enableInputs = false;
        }
      }
      const cartesian = viewer.camera.pickEllipsoid(movement.endPosition, viewer.scene.globe.ellipsoid);
      if (cartesian) {
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        const lon = Cesium.Math.toDegrees(carto.longitude);
        const lat = Cesium.Math.toDegrees(carto.latitude);
        const wp = waypoints.value.find((w) => w.id === draggingId);
        if (wp) {
          wp.lon = lon;
          wp.lat = lat;
          const e = viewer.entities.getById(wp.id as any);
          if (e) (e as any).position = Cesium.Cartesian3.fromDegrees(lon, lat, wp.agl);
        }
      }
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    // 松开：结束拖拽
    handler.setInputAction(() => {
      if (draggingId !== null) {
        draggingId = null;
        if (dragStarted && viewer) {
          dragStarted = false;
          viewer.scene.screenSpaceCameraController.enableInputs = true;
        }
      }
    }, Cesium.ScreenSpaceEventType.LEFT_UP);
  }

  function addWaypoint(lon: number, lat: number, agl?: number, speed?: number, gimbalPitch?: number) {
    if (!viewer) return;
    const wp: Waypoint = {
      id: nextId++,
      lon,
      lat,
      agl: agl ?? defaults.agl,
      speed: speed ?? defaults.speed,
      gimbalPitch: gimbalPitch ?? defaults.gimbalPitch,
    };
    waypoints.value.push(wp);
    addWaypointEntity(wp);
    ensurePolyline();
    selectWaypoint(wp.id);
  }

  function addWaypointEntity(wp: Waypoint) {
    if (!viewer) return;
    viewer.entities.add({
      id: wp.id,
      position: Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl),
      point: {
        pixelSize: 10,
        color: ORANGE,
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        heightReference: Cesium.HeightReference.NONE,
      },
      label: {
        text: String(wp.id),
        font: 'bold 13px sans-serif',
        fillColor: Cesium.Color.WHITE,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        outlineColor: Cesium.Color.fromCssColorString('#1a365d'),
        outlineWidth: 3,
        pixelOffset: new Cesium.Cartesian2(0, -22),
      },
    });
  }

  function ensurePolyline() {
    if (!viewer || polylineEntity || waypoints.value.length < 2) return;
    polylineEntity = viewer.entities.add({
      id: 'wayline-polyline',
      polyline: {
        positions: new Cesium.CallbackProperty(() => {
          if (waypoints.value.length < 2) return [];
          return waypoints.value.map((wp) =>
            Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl)
          );
        }, false),
        width: 3,
        material: ORANGE,
      },
    });
  }

  function refreshVisuals() {
    if (!viewer) return;
    for (const wp of waypoints.value) {
      const e = viewer.entities.getById(wp.id as any);
      if (!e) continue;
      (e as any).position = Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl);
      const selected = wp.id === selectedId.value;
      (e.point as any).pixelSize = selected ? 14 : 10;
      (e.point as any).color = selected ? YELLOW : ORANGE;
      (e.point as any).outlineColor = selected ? Cesium.Color.BLACK : Cesium.Color.WHITE;
    }
  }

  function selectWaypoint(id: number) {
    selectedId.value = id;
    refreshVisuals();
  }

  function removeWaypoint(id: number) {
    waypoints.value = waypoints.value.filter((w) => w.id !== id);
    if (viewer) viewer.entities.removeById(id as any);
    if (selectedId.value === id) selectedId.value = null;
  }

  function clearAll() {
    waypoints.value = [];
    selectedId.value = null;
    nextId = 1;
    if (viewer) viewer.entities.removeAll();
    polylineEntity = null;
  }

  /** 全局 → 全部航点 */
  function applyDefaultsToAll() {
    waypoints.value.forEach((wp) => {
      wp.agl = defaults.agl;
      wp.speed = defaults.speed;
      wp.gimbalPitch = defaults.gimbalPitch;
    });
  }

  /** 单航点 → 全局默认（双向联动的另一方向） */
  function syncSelectedToDefaults() {
    const wp = waypoints.value.find((w) => w.id === selectedId.value);
    if (!wp) return;
    defaults.agl = wp.agl;
    defaults.speed = wp.speed;
    defaults.gimbalPitch = wp.gimbalPitch;
  }

  /** 把选中航点恢复为全局默认值 */
  function resetSelectedToDefaults() {
    const wp = waypoints.value.find((w) => w.id === selectedId.value);
    if (!wp) return;
    wp.agl = defaults.agl;
    wp.speed = defaults.speed;
    wp.gimbalPitch = defaults.gimbalPitch;
  }

  return {
    waypoints,
    selectedId,
    defaults,
    routeDistanceKm,
    addWaypoint,
    removeWaypoint,
    clearAll,
    selectWaypoint,
    applyDefaultsToAll,
    syncSelectedToDefaults,
    resetSelectedToDefaults,
  };
}
