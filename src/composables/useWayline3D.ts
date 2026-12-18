import { ref, computed, reactive, watch, onMounted, onUnmounted, type Ref } from 'vue';
import * as Cesium from 'cesium';
import { lineString, length, bearing } from '@turf/turf';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { Waypoint, RouteDefaults } from '../types';
import { DEFAULT_AGL, DEFAULT_SPEED, DEFAULT_PITCH } from '../types';
import { routeTimeSeconds, sampleRoute } from '../simulate';

export interface Wayline3DOptions {
  cesiumIonToken?: string;
  /** 初始相机位置（经纬度 + 高度，米） */
  initialView?: { lon: number; lat: number; height: number };
  /** 新航点的默认离地高度（米） */
  defaultHeight?: number;
  /** 画中画（无人机 FPV）容器，传入后启用第二视图 */
  pipContainer?: Ref<HTMLElement | null>;
  /** 相机视场角（度） */
  fov?: { horizontal: number; vertical: number };
}

const ORANGE = Cesium.Color.fromCssColorString('#ff6b35');
const YELLOW = Cesium.Color.YELLOW;
const FRUSTUM = Cesium.Color.fromCssColorString('#22d3ee');
const PREVIEW = Cesium.Color.fromCssColorString('#4ade80');

/**
 * wayline3D 核心模块：封装 Cesium 视图初始化、航点绘制、拖拽编辑、
 * 编号标注、自动连线、航线参数（速度 / 俯仰角 / 离地高度），以及
 * 无人机相机视锥体可视化与画中画（FPV）视图。
 */
export function useWayline3D(container: Ref<HTMLElement | null>, options: Wayline3DOptions = {}) {
  const waypoints = ref<Waypoint[]>([]);
  const selectedId = ref<number | null>(null);
  const defaults = reactive<RouteDefaults>({
    agl: options.defaultHeight ?? DEFAULT_AGL,
    speed: DEFAULT_SPEED,
    gimbalPitch: DEFAULT_PITCH,
  });

  const fovH = Cesium.Math.toRadians(options.fov?.horizontal ?? 70);
  const fovV = Cesium.Math.toRadians(options.fov?.vertical ?? 50);

  let viewer: Cesium.Viewer | null = null;
  let pipViewer: Cesium.Viewer | null = null;
  let handler: Cesium.ScreenSpaceEventHandler | null = null;
  let polylineEntity: Cesium.Entity | null = null;
  let frustumPolygon: Cesium.Entity | null = null;
  let frustumEdges: Cesium.Entity | null = null;
  let previewPointEntities: Cesium.Entity[] = [];
  let previewPolylineEntity: Cesium.Entity | null = null;
  let droneEntity: Cesium.Entity | null = null;
  let roamAnimId: number | null = null;
  let draggingId: number | null = null;
  let dragStarted = false;
  let mouseDownPos: Cesium.Cartesian2 | null = null;
  let nextId = 1;

  const routeDistanceKm = computed(() => {
    if (waypoints.value.length < 2) return 0;
    const line = lineString(waypoints.value.map((w) => [w.lon, w.lat]));
    return length(line, { units: 'kilometers' });
  });

  /** 漫游期间画中画用的无人机实时位姿 */
  const roamPip = ref<{ lon: number; lat: number; agl: number; heading: number; pitch: number } | null>(null);
  const pipActive = computed(() => selectedId.value !== null || roamPip.value !== null);
  const previewing = ref(false);

  /** 是否允许在地图上新增/拖拽航点（航线库预览、漫游时必须关闭） */
  const editable = ref(true);

  /** 漫游相机模式：跟随 / 第一人称 / 自由 */
  type RoamCameraMode = 'chase' | 'fpv' | 'free';

  const roamState = reactive({
    active: false,
    playing: false,
    /** 播放进度 0~1 */
    progress: 0,
    /** 已播时长（秒） */
    elapsed: 0,
    /** 总时长（秒） */
    total: 0,
    speedFactor: 1,
    loop: false,
    cameraMode: 'chase' as RoamCameraMode,
    segIndex: 1,
    segCount: 0,
    agl: 0,
    speed: 0,
  });
  const roaming = computed(() => roamState.active);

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
        new Cesium.UrlTemplateImageryProvider({
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          credit: 'Esri, Maxar, Earthstar Geographics',
          // 低空第一视角需要的层级很深，超出影像覆盖层级会 404 导致整屏空白，
          // 这里限制最大层级让 Cesium 复用低层级瓦片放大显示
          maximumLevel: 18,
        })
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
    ensureFrustumEntities();
    initPipViewer();
  });

  onUnmounted(() => {
    stopRoam();
    if (handler) handler.destroy();
    if (viewer) viewer.destroy();
    if (pipViewer) pipViewer.destroy();
    handler = null;
    viewer = null;
    pipViewer = null;
    polylineEntity = null;
    frustumPolygon = null;
    frustumEdges = null;
    droneEntity = null;
  });

  // 航点变化时同步实体位置、选中样式与画中画相机
  watch(
    waypoints,
    () => {
      refreshVisuals();
      if (waypoints.value.length < 2 && polylineEntity && viewer) {
        viewer.entities.remove(polylineEntity);
        polylineEntity = null;
      }
      updatePipCamera();
    },
    { deep: true }
  );

  watch(selectedId, () => updatePipCamera());

  function getSelectedWaypoint(): Waypoint | null {
    return waypoints.value.find((w) => w.id === selectedId.value) ?? null;
  }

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
      // 航线库预览 / 漫游状态下不允许新增航点
      if (!editable.value) return;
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
      if (!editable.value) return;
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
    clearPreview();
    waypoints.value = [];
    selectedId.value = null;
    nextId = 1;
    if (viewer) viewer.entities.removeAll();
    polylineEntity = null;
    frustumPolygon = null;
    frustumEdges = null;
    droneEntity = null;
    ensureFrustumEntities();
    updatePipCamera();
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
    const wp = getSelectedWaypoint();
    if (!wp) return;
    defaults.agl = wp.agl;
    defaults.speed = wp.speed;
    defaults.gimbalPitch = wp.gimbalPitch;
  }

  /** 把选中航点恢复为全局默认值 */
  function resetSelectedToDefaults() {
    const wp = getSelectedWaypoint();
    if (!wp) return;
    wp.agl = defaults.agl;
    wp.speed = defaults.speed;
    wp.gimbalPitch = defaults.gimbalPitch;
  }

  // ---------------- 视锥体 ----------------

  function ensureFrustumEntities() {
    if (!viewer || frustumPolygon) return;
    frustumPolygon = viewer.entities.add({
      id: 'frustum-polygon',
      polygon: {
        hierarchy: new Cesium.CallbackProperty(() => {
          const wp = getSelectedWaypoint();
          if (!wp) return new Cesium.PolygonHierarchy([]);
          return new Cesium.PolygonHierarchy(computeFrustum(wp).corners);
        }, false),
        material: FRUSTUM.withAlpha(0.22),
        outline: true,
        outlineColor: FRUSTUM.withAlpha(0.7),
        outlineWidth: 1,
      },
    });
    frustumEdges = viewer.entities.add({
      id: 'frustum-edges',
      polyline: {
        positions: new Cesium.CallbackProperty(() => {
          const wp = getSelectedWaypoint();
          if (!wp) return [];
          const { camera, corners } = computeFrustum(wp);
          const pos: Cesium.Cartesian3[] = [];
          for (const c of corners) pos.push(camera, c);
          return pos;
        }, false),
        width: 1.5,
        material: FRUSTUM.withAlpha(0.55),
      },
    });
  }

  /** 计算某航点无人机相机视锥：朝向下一航点，俯仰角取 gimbalPitch */
  function computeFrustum(wp: Waypoint): { camera: Cesium.Cartesian3; corners: Cesium.Cartesian3[] } {
    const camera = Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl);

    const idx = waypoints.value.findIndex((w) => w.id === wp.id);
    let target: Waypoint | null = null;
    if (idx >= 0 && idx < waypoints.value.length - 1) target = waypoints.value[idx + 1];
    else if (idx > 0) target = waypoints.value[idx - 1];

    const headingDeg = target ? bearing([wp.lon, wp.lat], [target.lon, target.lat]) : 0;
    const theta = Cesium.Math.toRadians(headingDeg);
    const phi = Cesium.Math.toRadians(wp.gimbalPitch);

    // 相机局部坐标系（ENU）：前向 L、右向 R、上向 up = R × L
    const forward = new Cesium.Cartesian3(
      Math.cos(phi) * Math.sin(theta),
      Math.cos(phi) * Math.cos(theta),
      Math.sin(phi)
    );
    const right = new Cesium.Cartesian3(Math.cos(theta), -Math.sin(theta), 0);
    const up = Cesium.Cartesian3.cross(right, forward, new Cesium.Cartesian3());

    const tanH = Math.tan(fovH / 2);
    const tanV = Math.tan(fovV / 2);

    const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(camera);

    const toFixed = (v: Cesium.Cartesian3) =>
      Cesium.Matrix4.multiplyByPointAsVector(enuToFixed, v, new Cesium.Cartesian3());

    // 按影像四角顺序：左上、右上、右下、左下
    const offsets: Array<[number, number]> = [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ];

    const corners = offsets.map(([dx, dy]) => {
      const dir = Cesium.Cartesian3.normalize(
        Cesium.Cartesian3.add(
          Cesium.Cartesian3.add(
            forward,
            Cesium.Cartesian3.multiplyByScalar(right, dx * tanH, new Cesium.Cartesian3()),
            new Cesium.Cartesian3()
          ),
          Cesium.Cartesian3.multiplyByScalar(up, dy * tanV, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        ),
        new Cesium.Cartesian3()
      );
      return intersectGround(camera, toFixed(dir));
    });

    return { camera, corners };
  }

  function intersectGround(camera: Cesium.Cartesian3, dir: Cesium.Cartesian3): Cesium.Cartesian3 {
    if (!viewer) return camera;
    const ray = new Cesium.Ray(camera, dir);
    const hit = viewer.scene.globe.pick(ray, viewer.scene);
    if (Cesium.defined(hit)) return hit as Cesium.Cartesian3;
    return Cesium.IntersectionTests.grazingAltitudeLocation(ray, viewer.scene.globe.ellipsoid);
  }

  // ---------------- 画中画（FPV） ----------------

  function initPipViewer() {
    const pipEl = options.pipContainer?.value;
    if (!pipEl) return;
    pipViewer = new Cesium.Viewer(pipEl, {
      baseLayer: false,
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
      skyBox: false,
      skyAtmosphere: false,
    });

    if (!options.cesiumIonToken) {
      pipViewer.imageryLayers.addImageryProvider(
        new Cesium.UrlTemplateImageryProvider({
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          credit: 'Esri, Maxar, Earthstar Geographics',
          // 低空第一视角需要的层级很深，超出影像覆盖层级会 404 导致整屏空白，
          // 这里限制最大层级让 Cesium 复用低层级瓦片放大显示
          maximumLevel: 18,
        })
      );
    }

    // 固定 FPV 视场角，禁用在画中画中的交互
    pipViewer.camera.frustum.fov = fovV;
    pipViewer.scene.screenSpaceCameraController.enableInputs = false;
  }

  /** 画中画容器由隐藏变为可见后，需要重新计算画布尺寸 */
  function refreshPipSize() {
    requestAnimationFrame(() => {
      if (pipViewer) pipViewer.resize();
    });
  }

  function updatePipCamera() {
    if (!pipViewer) return;

    // 漫游中：画中画跟随无人机（机头朝向 + 云台俯仰）
    if (roamPip.value) {
      const r = roamPip.value;
      pipViewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(r.lon, r.lat, Math.max(r.agl, 2)),
        orientation: {
          heading: Cesium.Math.toRadians(r.heading),
          pitch: Cesium.Math.toRadians(r.pitch),
          roll: 0,
        },
      });
      return;
    }

    const wp = getSelectedWaypoint();
    if (!wp) return;

    const idx = waypoints.value.findIndex((w) => w.id === wp.id);
    let target: Waypoint | null = null;
    if (idx >= 0 && idx < waypoints.value.length - 1) target = waypoints.value[idx + 1];
    else if (idx > 0) target = waypoints.value[idx - 1];
    const headingDeg = target ? bearing([wp.lon, wp.lat], [target.lon, target.lat]) : 0;

    pipViewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl),
      orientation: {
        heading: Cesium.Math.toRadians(headingDeg),
        pitch: Cesium.Math.toRadians(wp.gimbalPitch),
        roll: 0,
      },
    });
  }

  // ---------------- 预览 / 漫游 ----------------

  function previewRoute(wps: Waypoint[]) {
    if (!viewer || wps.length === 0) return;
    clearPreview();
    previewPointEntities = wps.map((wp, i) =>
      viewer!.entities.add({
        id: `preview-wp-${i}`,
        position: Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl),
        point: {
          pixelSize: 8,
          color: PREVIEW,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          heightReference: Cesium.HeightReference.NONE,
        },
        label: {
          text: String(i + 1),
          font: 'bold 12px sans-serif',
          fillColor: Cesium.Color.WHITE,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          outlineColor: Cesium.Color.fromCssColorString('#14532d'),
          outlineWidth: 3,
          pixelOffset: new Cesium.Cartesian2(0, -18),
        },
      })
    );
    if (wps.length >= 2) {
      previewPolylineEntity = viewer.entities.add({
        id: 'preview-polyline',
        polyline: {
          positions: wps.map((wp) => Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl)),
          width: 3,
          material: PREVIEW,
        },
      });
    }
    previewing.value = true;
    flyToRoute(wps);
  }

  function clearPreview() {
    stopRoam();
    if (viewer) {
      for (const e of previewPointEntities) viewer.entities.remove(e);
      if (previewPolylineEntity) viewer.entities.remove(previewPolylineEntity);
    }
    previewPointEntities = [];
    previewPolylineEntity = null;
    previewing.value = false;
  }

  function flyToRoute(wps: Waypoint[]) {
    if (!viewer || wps.length === 0) return;
    const positions = wps.map((wp) => Cesium.Cartesian3.fromDegrees(wp.lon, wp.lat, wp.agl));
    const sphere = Cesium.BoundingSphere.fromPoints(positions);
    viewer.camera.flyToBoundingSphere(sphere, {
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-40), Math.max(sphere.radius * 2, 800) + 400),
      duration: 1.5,
    });
  }

  function ensureDroneEntity() {
    if (droneEntity || !viewer) return;
    droneEntity = viewer.entities.add({
      id: 'roam-drone',
      point: {
        pixelSize: 10,
        color: YELLOW,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 1,
        heightReference: Cesium.HeightReference.NONE,
      },
      label: {
        text: 'DRONE',
        font: 'bold 12px sans-serif',
        fillColor: YELLOW,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        pixelOffset: new Cesium.Cartesian2(0, -18),
      },
    });
  }

  // ---------------- 漫游引擎（播放 / 暂停 / 拖动 / 倍速 / 循环 / 相机模式） ----------------

  let roamWps: Waypoint[] = [];
  let lastFrameTs = 0;

  function startRoam(wps: Waypoint[]) {
    if (!viewer || wps.length < 2) return;
    const total = routeTimeSeconds(wps);
    if (!Number.isFinite(total) || total <= 0) return;

    previewRoute(wps);
    roamWps = wps;
    roamState.total = total;
    roamState.elapsed = 0;
    roamState.progress = 0;
    roamState.segCount = wps.length - 1;
    roamState.active = true;
    roamState.playing = true;

    ensureDroneEntity();
    droneEntity!.show = true;

    // 中断 flyToRoute 的相机飞行，避免和漫游相机抢同一帧
    viewer.camera.cancelFlight();
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);

    applyRoamFrame(0);
    refreshPipSize();
    lastFrameTs = performance.now();
    scheduleRoam();
  }

  function scheduleRoam() {
    if (roamAnimId !== null) return;
    roamAnimId = requestAnimationFrame(roamTick);
  }

  function roamTick(now: number) {
    roamAnimId = null;
    if (!roamState.active) return;

    const dt = Math.min((now - lastFrameTs) / 1000, 0.25);
    lastFrameTs = now;

    if (roamState.playing) {
      let e = roamState.elapsed + dt * roamState.speedFactor;
      if (e >= roamState.total) {
        if (roamState.loop) {
          e = roamState.total > 0 ? e % roamState.total : 0;
        } else {
          e = roamState.total;
          roamState.playing = false;
        }
      }
      roamState.elapsed = e;
      roamState.progress = roamState.total > 0 ? e / roamState.total : 0;
      applyRoamFrame(e);
    }

    if (roamState.active && roamState.playing) scheduleRoam();
  }

  /** 把无人机放到 t 时刻（秒）的位置，并按相机模式更新主视图 */
  function applyRoamFrame(t: number) {
    if (!viewer || !droneEntity || roamWps.length < 2) return;
    const s = sampleRoute(roamWps, t);
    const agl = Number.isFinite(s.agl) ? s.agl : 100;
    const pos = Cesium.Cartesian3.fromDegrees(s.lon, s.lat, agl);
    if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) {
      stopRoam();
      return;
    }

    droneEntity.position = new Cesium.ConstantPositionProperty(pos);
    roamState.agl = s.agl;
    roamState.speed = s.speed;
    roamState.segIndex = s.index + 1;

    const heading = Cesium.Math.toRadians(s.heading);
    const pitchDeg = s.index < roamWps.length - 1 ? roamWps[s.index].gimbalPitch : -45;
    const pitch = Cesium.Math.toRadians(Number.isFinite(pitchDeg) ? pitchDeg : -45);

    // 画中画（右上角飞机视角）跟随无人机
    roamPip.value = {
      lon: s.lon,
      lat: s.lat,
      agl: Math.max(s.agl, 2),
      heading: s.heading,
      pitch: Number.isFinite(pitchDeg) ? pitchDeg : -45,
    };
    updatePipCamera();

    if (roamState.cameraMode === 'chase') {
      viewer.camera.lookAt(pos, new Cesium.HeadingPitchRange(heading, Cesium.Math.toRadians(-35), 500));
    } else if (roamState.cameraMode === 'fpv') {
      // 主视图进入机头视角；高度过低时抬高，避免贴地导致瓦片无法加载
      const eye = Cesium.Cartesian3.fromDegrees(s.lon, s.lat, Math.max(agl, 8));
      viewer.camera.setView({ destination: eye, orientation: { heading, pitch, roll: 0 } });
    }
    // free：不接管相机，由用户自由操作
  }

  function toggleRoamPlay() {
    if (!roamState.active) return;
    if (roamState.playing) {
      roamState.playing = false;
      if (roamAnimId !== null) {
        cancelAnimationFrame(roamAnimId);
        roamAnimId = null;
      }
      return;
    }
    // 播完再点播放 → 从头开始
    if (roamState.elapsed >= roamState.total) {
      roamState.elapsed = 0;
      roamState.progress = 0;
      applyRoamFrame(0);
    }
    roamState.playing = true;
    lastFrameTs = performance.now();
    scheduleRoam();
  }

  /** 拖动进度条跳转（p: 0~1） */
  function seekRoam(p: number) {
    if (!roamState.active) return;
    const ratio = Math.min(Math.max(p, 0), 1);
    roamState.progress = ratio;
    roamState.elapsed = ratio * roamState.total;
    applyRoamFrame(roamState.elapsed);
  }

  function setRoamSpeed(factor: number) {
    roamState.speedFactor = factor;
  }

  function toggleRoamLoop() {
    roamState.loop = !roamState.loop;
  }

  function setRoamCameraMode(mode: RoamCameraMode) {
    roamState.cameraMode = mode;
    // 从跟随切走时解除 lookAt 的参考系锁定
    if (mode !== 'chase' && viewer) viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    applyRoamFrame(roamState.elapsed);
  }

  function stopRoam() {
    if (roamAnimId !== null) {
      cancelAnimationFrame(roamAnimId);
      roamAnimId = null;
    }
    roamState.active = false;
    roamState.playing = false;
    roamState.elapsed = 0;
    roamState.progress = 0;
    roamWps = [];
    roamPip.value = null;
    if (droneEntity) droneEntity.show = false;
    // 解除 lookAt 锁定的相机参考系，恢复正常自由视角
    if (viewer) viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    updatePipCamera();
  }

  return {
    waypoints,
    selectedId,
    defaults,
    routeDistanceKm,
    pipActive,
    previewing,
    roaming,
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
  };
}
