export interface Waypoint {
  id: number;
  lon: number;
  lat: number;
  /** 离地拍摄高度（米），即航点飞行高度 */
  agl: number;
  /** 航段速度（米/秒），作用于该航点到下一航点 */
  speed: number;
  /** 镜头俯仰角（度），-90 为垂直向下，0 为水平 */
  gimbalPitch: number;
}

export interface RouteDefaults {
  agl: number;
  speed: number;
  gimbalPitch: number;
}

export const DEFAULT_AGL = 120;
export const DEFAULT_SPEED = 12;
export const DEFAULT_PITCH = -60;
