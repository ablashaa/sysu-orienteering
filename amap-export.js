/**
 * 高德地图导航导入协议生成器
 * 1. amapuri://route/plan/ 客户端原生多途经点步行路线唤起 (dev=0 高德 GCJ-02 零偏移, t=2 步行)
 * 2. https://uri.amap.com/navigation 分站式 Web/App 通用步行导航唤起 (桌面可预览、手机自动拉起高德 App)
 * 3. KML 地图文件与 CSV 坐标清单导出 (支持高德网页版自定义地图批量导入 / 两步路导入)
 */

import { gcj02ToWgs84 } from './geo-tsp.js';

/**
 * 生成高德 App 原生全程多途经点路线规划 URI Scheme
 * @param {Array} orderedPoints 按最优顺序排列好的点数组 [{name, lng, lat, role}, ...]
 * @param {Object} options { useCurrentLocationAsOrigin: boolean, travelType: 2(步行) | 3(骑行) | 0(驾车多点视图) }
 */
export function buildAmapMultiStopUri(orderedPoints, options = {}) {
  if (!orderedPoints || orderedPoints.length === 0) return '';

  const { useCurrentLocationAsOrigin = false, travelType = 2 } = options;

  if (orderedPoints.length === 1) {
    const p = orderedPoints[0];
    return (
      `amapuri://route/plan/?sid=&slat=&slon=&sname=` +
      `&did=&dlat=${p.lat.toFixed(6)}&dlon=${p.lng.toFixed(6)}&dname=${encodeURIComponent(p.name)}` +
      `&dev=0&t=${travelType}&sourceApplication=SYSUOrienteering`
    );
  }

  const first = orderedPoints[0];
  const last = orderedPoints[orderedPoints.length - 1];
  const waypoints = useCurrentLocationAsOrigin
    ? orderedPoints.slice(0, orderedPoints.length - 1)
    : orderedPoints.slice(1, orderedPoints.length - 1);

  let uri = 'amapuri://route/plan/?';

  if (useCurrentLocationAsOrigin) {
    // 起点留空，高德自动取手机实时 GPS 位置作为起点
    uri += 'sid=&slat=&slon=&sname=&';
  } else {
    uri +=
      `sid=&slat=${first.lat.toFixed(6)}&slon=${first.lng.toFixed(6)}` +
      `&sname=${encodeURIComponent(first.name)}&`;
  }

  uri +=
    `did=&dlat=${last.lat.toFixed(6)}&dlon=${last.lng.toFixed(6)}` +
    `&dname=${encodeURIComponent(last.name)}&`;

  if (waypoints.length > 0) {
    const vialons = waypoints.map((p) => p.lng.toFixed(6)).join('|');
    const vialats = waypoints.map((p) => p.lat.toFixed(6)).join('|');
    const vianames = waypoints.map((p) => encodeURIComponent(p.name)).join('|');
    uri += `vian=${waypoints.length}&vialons=${vialons}&vialats=${vialats}&vianames=${vianames}&`;
  }

  uri += `dev=0&t=${travelType}&sourceApplication=SYSUOrienteering`;
  return uri;
}

/**
 * 生成单段（点 A -> 点 B）高德步行导航链接
 * - appUri: 手机原生直跳高德 App
 * - webUri: 高德官方 H5 导航页（电脑可直接打开看步行路线，手机打开带 callnative=1 自动唤起 App）
 */
export function buildSingleLegAmapLinks(fromPt, toPt, fromCurrentGps = false) {
  const toParam = `${toPt.lng.toFixed(6)},${toPt.lat.toFixed(6)},${encodeURIComponent(toPt.name)}`;
  const fromParam = fromCurrentGps
    ? ''
    : `${fromPt.lng.toFixed(6)},${fromPt.lat.toFixed(6)},${encodeURIComponent(fromPt.name)}`;

  const webUri =
    `https://uri.amap.com/navigation?` +
    (fromParam ? `from=${fromParam}&` : '') +
    `to=${toParam}&mode=walk&policy=0&src=SYSUOrienteering&coordinate=gaode&callnative=1`;

  const appUri =
    `amapuri://route/plan/?` +
    (fromCurrentGps
      ? `sid=&slat=&slon=&sname=&`
      : `sid=&slat=${fromPt.lat.toFixed(6)}&slon=${fromPt.lng.toFixed(6)}&sname=${encodeURIComponent(fromPt.name)}&`) +
    `did=&dlat=${toPt.lat.toFixed(6)}&dlon=${toPt.lng.toFixed(6)}&dname=${encodeURIComponent(toPt.name)}` +
    `&dev=0&t=2&sourceApplication=SYSUOrienteering`;

  return { appUri, webUri };
}

/**
 * 生成高德多点标记查看链接（在一张高德地图上同时插上所有打卡点旗帜）
 */
export function buildAmapMultiMarkersWebUrl(orderedPoints) {
  if (!orderedPoints || orderedPoints.length === 0) return '';
  const markers = orderedPoints
    .slice(0, 20)
    .map((p, idx) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)},${encodeURIComponent(`${idx + 1}.${p.name}`)}`)
    .join('|');
  return `https://uri.amap.com/marker?markers=${markers}&src=SYSUOrienteering&coordinate=gaode&callnative=1`;
}

/**
 * 导出标准 KML 文件内容 (可导入高德自定义地图 wia.amap.com 或户外轨迹软件)
 * @param {'gcj02' | 'wgs84'} coordSys 默认 gcj02 适配高德，可选 wgs84 适配两步路/Google Earth
 */
export function buildKmlDocument(orderedPoints, totalDistance, coordSys = 'gcj02') {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const conv = (p) => {
    if (coordSys === 'wgs84') {
      const [lng, lat] = gcj02ToWgs84(p.lng, p.lat);
      return { lng, lat };
    }
    return { lng: p.lng, lat: p.lat };
  };

  const placemarks = orderedPoints
    .map((p, idx) => {
      const c = conv(p);
      return `    <Placemark>
      <name>${esc(`${idx + 1}. ${p.name}`)}</name>
      <description>打卡顺序 #${idx + 1} (${coordSys.toUpperCase()}: ${c.lng.toFixed(6)}, ${c.lat.toFixed(6)})</description>
      <Point>
        <coordinates>${c.lng.toFixed(6)},${c.lat.toFixed(6)},0</coordinates>
      </Point>
    </Placemark>`;
    })
    .join('\n');

  const lineCoords = orderedPoints
    .map((p) => {
      const c = conv(p);
      return `${c.lng.toFixed(6)},${c.lat.toFixed(6)},0`;
    })
    .join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>中山大学南校园定向越野最优路线 (${totalDistance}m)</name>
    <description>坐标系: ${coordSys.toUpperCase()}，共 ${orderedPoints.length} 个点位</description>
${placemarks}
    <Placemark>
      <name>最优串联路线 (${totalDistance}m)</name>
      <LineString>
        <tessellate>1</tessellate>
        <coordinates>${lineCoords}</coordinates>
      </LineString>
    </Placemark>
  </Document>
</kml>`;
}

/**
 * 导出高德批量导入表格 CSV (名称, 经度, 纬度, 顺序, 类型)
 */
export function buildCsvText(orderedPoints) {
  const header = '打卡顺序,点位名称,角色类型,高德经度(GCJ-02),高德纬度(GCJ-02)';
  const rows = orderedPoints.map(
    (p, idx) =>
      `${idx + 1},"${p.name.replace(/"/g, '""')}",${p.role},${p.lng.toFixed(6)},${p.lat.toFixed(6)}`
  );
  return [header, ...rows].join('\n');
}
