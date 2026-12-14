/**
 * 主程序：扫描图加载 → 紫红点标识别 → 锚点配准(像素→高德GCJ-02) → 个人/团队最优路线 → 高德导出 / 分享给队员
 */
import {
  SYSU_SOUTH_CENTER,
  SYSU_CALIBRATION_PRESETS,
  SYSU_LANDMARKS,
  landmarkById,
  generateDemoSysuMapCanvas,
} from './sysu-presets.js';
import {
  computeSimilarityTransform,
  computeHomography,
  projectPixelToGcj02,
  buildDistanceMatrix,
  solveOptimalRoute,
  solveTeamRoutes,
  wgs84ToGcj02,
} from './geo-tsp.js';
import { detectOrienteeringControls } from './vision-detector.js';
import {
  buildAmapMultiStopUri,
  buildSingleLegAmapLinks,
  buildAmapMultiMarkersWebUrl,
  buildKmlDocument,
  buildCsvText,
} from './amap-export.js';

const $ = (id) => document.getElementById(id);
const UA = navigator.userAgent;
const IS_MOBILE = /Android|iPhone|iPad|iPod|HarmonyOS/i.test(UA);
const IS_WECHAT = /MicroMessenger/i.test(UA);

const ROLE_COLOR = { start: '#f59e0b', control: '#d946ef', finish: '#10b981' };
const ROLE_LABEL = { start: '起点', control: '打卡点', finish: '终点' };
const MUST_COLOR = '#facc15';
const GROUP_COLORS = ['#ef4444', '#ec4899', '#3b82f6', '#22c55e', '#f97316', '#a855f7'];
const DEFAULT_GROUPS = [
  { name: '快腿', members: 1, pace: 4.5, color: GROUP_COLORS[0] },
  { name: '女生组', members: 2, pace: 7.0, color: GROUP_COLORS[1] },
  { name: '男生组', members: 2, pace: 5.5, color: GROUP_COLORS[2] },
];

function loadGroups() {
  try {
    const g = JSON.parse(localStorage.getItem('sysu_groups') || 'null');
    if (Array.isArray(g) && g.length) return g;
  } catch (_) {
    /* ignore */
  }
  return DEFAULT_GROUPS.map((g) => ({ ...g }));
}

const state = {
  img: null,
  maskCanvas: null,
  presetId: 'north_course',
  anchors: [],
  points: [],
  model: null,
  modelError: '',
  tool: 'pan',
  view: { scale: 1, ox: 0, oy: 0 },
  drag: null,
  route: null, // 个人模式结果
  team: null, // 团队模式结果
  groups: loadGroups(),
  amapKey: localStorage.getItem('sysu_amap_key') || '',
  doneLegs: new Set(),
  matrixCache: null,
};
window.__sysu = state; // 调试用

let uid = 0;
const newId = () => `p${Date.now().toString(36)}_${uid++}`;

/* ---------------- 通用工具 ---------------- */
function toast(msg, ms = 2600) {
  const el = document.createElement('div');
  el.textContent = msg;
  el.style.cssText =
    'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#0f172a;color:#f1f5f9;' +
    'border:1px solid #334155;padding:10px 16px;border-radius:8px;font-size:13px;z-index:3000;max-width:90%;' +
    'box-shadow:0 6px 20px rgba(0,0,0,.5)';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(okMsg);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fmtPace = (p) => `${Math.floor(p)}'${String(Math.round((p % 1) * 60)).padStart(2, '0')}"`;
const fmtKm = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  let t = s.replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  const bin = atob(t);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function pointName(p) {
  if (p.role === 'start') return '起点';
  if (p.role === 'finish') return '终点';
  return `${p.seq}号点`;
}

function activeAnchors() {
  const n = $('calibModeSelect').value === '4' ? 4 : 2;
  return state.anchors.slice(0, n);
}

const routeMode = () => $('routeModeSelect').value;

/** 团队结果里：点 id → 分到的组下标（必打点为 'all'） */
function teamAssignment() {
  const map = new Map();
  if (!state.team) return map;
  state.team.res.groups.forEach((g, gi) => {
    for (const i of g.optionalIndices) map.set(state.team.pts[i].id, gi);
  });
  return map;
}

function pointColor(p, assign) {
  if (p.role !== 'control') return ROLE_COLOR[p.role];
  if (p.kind === 'mandatory') return MUST_COLOR;
  if (assign && assign.has(p.id)) return state.groups[assign.get(p.id)]?.color || ROLE_COLOR.control;
  return ROLE_COLOR.control;
}

/* ====================================================================
 * 左侧：扫描图画布（支持鼠标、单指拖动、双指缩放）
 * ================================================================== */
const scanCanvas = $('scanCanvas');
const viewport = $('canvasViewport');

function resizeScanCanvas() {
  const dpr = window.devicePixelRatio || 1;
  scanCanvas.width = Math.round(viewport.clientWidth * dpr);
  scanCanvas.height = Math.round(viewport.clientHeight * dpr);
  drawScan();
}
new ResizeObserver(resizeScanCanvas).observe(viewport);

function fitView() {
  if (!state.img) return;
  const vw = viewport.clientWidth;
  const vh = viewport.clientHeight;
  const s = Math.min(vw / state.img.width, vh / state.img.height) * 0.96;
  state.view = { scale: s, ox: (vw - state.img.width * s) / 2, oy: (vh - state.img.height * s) / 2 };
  drawScan();
}

const toScreen = (x, y) => [x * state.view.scale + state.view.ox, y * state.view.scale + state.view.oy];
const toImage = (sx, sy) => [(sx - state.view.ox) / state.view.scale, (sy - state.view.oy) / state.view.scale];

function drawPolyline(ctx, pts, color, dash) {
  if (pts.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.setLineDash(dash);
  ctx.beginPath();
  pts.forEach((p, i) => {
    const [sx, sy] = toScreen(p.x, p.y);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawScan() {
  const ctx = scanCanvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, scanCanvas.width, scanCanvas.height);
  if (!state.img) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#64748b';
    ctx.font = '14px "Microsoft YaHei", sans-serif';
    ctx.fillText('点上方「📷 上传 / 拍照」选择定向地图', 20, 40);
    ctx.fillText('（图片或 PDF 均可；也可点「🗺️ 示例图」先体验）', 20, 64);
    return;
  }

  const { scale, ox, oy } = state.view;
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
  ctx.imageSmoothingEnabled = scale < 1.5;
  ctx.drawImage(state.img, 0, 0);
  if ($('chkShowPurpleMask').checked && state.maskCanvas) {
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(0, 0, state.img.width, state.img.height);
    ctx.drawImage(state.maskCanvas, 0, 0, state.img.width, state.img.height);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 路线
  if ($('chkShowRouteOnScan').checked) {
    if (state.team) {
      state.team.res.groups.forEach((g, gi) => {
        const pts = g.orderedIndices.map((i) => state.team.pts[i]);
        drawPolyline(ctx, pts, state.groups[gi]?.color || '#06b6d4', [10 - gi * 2, 5]);
      });
    } else if (state.route) {
      drawPolyline(ctx, state.route.ordered, 'rgba(6,182,212,0.9)', [8, 6]);
    }
  }

  // 点位
  const assign = teamAssignment();
  const orderIndex = new Map();
  if (state.route) state.route.ordered.forEach((p, i) => orderIndex.set(p.id, i));
  for (const p of state.points) {
    const [sx, sy] = toScreen(p.x, p.y);
    const r = Math.max(9, (p.radius || 18) * scale);
    const color = pointColor(p, assign);
    ctx.strokeStyle = color;
    ctx.lineWidth = p.kind === 'mandatory' && p.role === 'control' ? 5 : 3;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(sx, sy, 3, 0, Math.PI * 2);
    ctx.fill();

    let label = pointName(p);
    if (p.role === 'control') {
      if (p.kind === 'mandatory') label += '·必';
      else if (assign.has(p.id)) label += `→${state.groups[assign.get(p.id)]?.name || ''}`;
      if (Number.isInteger(p.lockGroup) && p.kind !== 'mandatory') label += '🔒';
    }
    if (orderIndex.has(p.id)) label = `${orderIndex.get(p.id) + 1}·${label}`;
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fillRect(sx + r + 3, sy - r - 4, tw + 8, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, sx + r + 7, sy - r + 9);
  }

  // 校准锚点
  for (const a of activeAnchors()) {
    const [sx, sy] = toScreen(a.x, a.y);
    ctx.strokeStyle = '#06b6d4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sx - 14, sy);
    ctx.lineTo(sx + 14, sy);
    ctx.moveTo(sx, sy - 14);
    ctx.lineTo(sx, sy + 14);
    ctx.stroke();
    ctx.fillStyle = '#06b6d4';
    ctx.fillRect(sx + 4, sy + 4, 24, 16);
    ctx.fillStyle = '#082f49';
    ctx.font = 'bold 11px sans-serif';
    ctx.fillText(a.id, sx + 8, sy + 16);
  }

  // 调半径时在画面中央显示参考圈：把它和图上的打卡圈比一比，大小一致就对了
  if (state.radiusRefUntil && Date.now() < state.radiusRefUntil) {
    const workScale = Math.min(1, 1400 / Math.max(state.img.width, state.img.height));
    const rr = (Number($('circleRadiusInput').value) / workScale) * scale;
    const cx = viewport.clientWidth / 2;
    const cy = viewport.clientHeight / 2;
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, rr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(15,23,42,0.85)';
    ctx.fillRect(cx - 70, cy + rr + 6, 140, 20);
    ctx.fillStyle = '#22d3ee';
    ctx.font = '12px "Microsoft YaHei", sans-serif';
    ctx.fillText('参考圈：调到和打卡圈一样大', cx - 64, cy + rr + 20);
  }
}

function hitAnchor(sx, sy, extra = 0) {
  for (const a of activeAnchors()) {
    const [ax, ay] = toScreen(a.x, a.y);
    if (Math.hypot(ax - sx, ay - sy) < 16 + extra || (sx > ax && sx < ax + 30 && sy > ay && sy < ay + 22)) return a;
  }
  return null;
}

function hitPoint(sx, sy, extra = 0) {
  let best = null;
  let bestD = Infinity;
  for (const p of state.points) {
    const [px, py] = toScreen(p.x, p.y);
    const r = Math.max(12, (p.radius || 18) * state.view.scale);
    const d = Math.hypot(px - sx, py - sy);
    if (d < r + 4 + extra && d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

function localXY(e) {
  const rect = scanCanvas.getBoundingClientRect();
  return [e.clientX - rect.left, e.clientY - rect.top];
}

function nextSeq() {
  return state.points.reduce((m, p) => (p.role === 'control' ? Math.max(m, p.seq || 0) : m), 0) + 1;
}

function medianRadius() {
  const rs = state.points.map((p) => p.radius).filter(Boolean).sort((a, b) => a - b);
  return rs.length ? rs[Math.floor(rs.length / 2)] : 18;
}

function newControl(x, y) {
  return { id: newId(), x, y, radius: medianRadius(), role: 'control', seq: nextSeq(), kind: 'optional', lockGroup: null };
}

function setRole(target, role, ix, iy) {
  for (const p of state.points) {
    if (p !== target && p.role === role) {
      p.role = 'control';
      p.seq = nextSeq();
    }
  }
  if (target) target.role = role;
  else state.points.push({ ...newControl(ix, iy), role, seq: role === 'start' ? 0 : 999 });
}

/** 非"浏览"工具：轻点触发（拖动则平移画面，双指则缩放） */
function applyTapTool(sx, sy, touch) {
  const extra = touch ? 10 : 0;
  const [ix, iy] = toImage(sx, sy);
  const pt = hitPoint(sx, sy, extra);
  switch (state.tool) {
    case 'add_control':
      if (!pt) state.points.push(newControl(ix, iy));
      break;
    case 'toggle_kind':
      if (pt && pt.role === 'control') {
        pt.kind = pt.kind === 'mandatory' ? 'optional' : 'mandatory';
        toast(`${pointName(pt)} → ${pt.kind === 'mandatory' ? '必打（每组都要打）' : '选打（一组打到即可）'}`, 1500);
      } else return;
      break;
    case 'set_start':
      setRole(pt, 'start', ix, iy);
      break;
    case 'set_finish':
      setRole(pt, 'finish', ix, iy);
      break;
    case 'delete_pt':
      if (!pt) return;
      state.points = state.points.filter((p) => p !== pt);
      break;
    default:
      return;
  }
  onPointsChanged(true);
}

const pointers = new Map();
let pinch = null;
let tap = null;

scanCanvas.addEventListener('pointerdown', (e) => {
  if (!state.img) return;
  scanCanvas.setPointerCapture(e.pointerId);
  const [sx, sy] = localXY(e);
  pointers.set(e.pointerId, { x: sx, y: sy });

  if (pointers.size === 2) {
    // 进入双指缩放，取消单指操作
    const [a, b] = [...pointers.values()];
    pinch = {
      d: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      scale: state.view.scale,
      ox: state.view.ox,
      oy: state.view.oy,
    };
    if (state.drag && state.drag.type !== 'pan') endDrag();
    state.drag = null;
    tap = null;
    return;
  }
  if (pointers.size > 2) return;

  const touch = e.pointerType === 'touch';
  if (state.tool !== 'pan') {
    tap = { sx, sy, touch };
    state.drag = { type: 'pan', sx, sy, ox: state.view.ox, oy: state.view.oy };
    return;
  }
  const extra = touch ? 10 : 0;
  const anchor = hitAnchor(sx, sy, extra);
  const pt = anchor ? null : hitPoint(sx, sy, extra);
  if (anchor) state.drag = { type: 'anchor', target: anchor };
  else if (pt) state.drag = { type: 'point', target: pt };
  else state.drag = { type: 'pan', sx, sy, ox: state.view.ox, oy: state.view.oy };
  scanCanvas.style.cursor = 'grabbing';
});

scanCanvas.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  const [sx, sy] = localXY(e);
  pointers.set(e.pointerId, { x: sx, y: sy });

  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const ns = Math.min(12, Math.max(0.05, pinch.scale * (d / pinch.d)));
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const k = ns / pinch.scale;
    state.view.scale = ns;
    state.view.ox = mx - (pinch.mx - pinch.ox) * k;
    state.view.oy = my - (pinch.my - pinch.oy) * k;
    drawScan();
    return;
  }

  if (tap && Math.hypot(sx - tap.sx, sy - tap.sy) > 8) tap = null;
  const d = state.drag;
  if (!d) return;
  if (d.type === 'pan') {
    state.view.ox = d.ox + (sx - d.sx);
    state.view.oy = d.oy + (sy - d.sy);
    drawScan();
    return;
  }
  const [ix, iy] = toImage(sx, sy);
  d.target.x = ix;
  d.target.y = iy;
  if (d.type === 'anchor') onCalibrationChanged(false);
  else onPointsChanged(false);
});

function endDrag() {
  const d = state.drag;
  state.drag = null;
  scanCanvas.style.cursor = '';
  if (!d) return;
  if (d.type === 'anchor') onCalibrationChanged(true);
  else if (d.type === 'point') onPointsChanged(true);
}

function onPointerEnd(e) {
  pointers.delete(e.pointerId);
  if (pinch) {
    if (pointers.size < 2) pinch = null;
    // 剩下的那根手指不触发任何操作
    state.drag = null;
    tap = null;
    return;
  }
  if (tap) {
    const t = tap;
    tap = null;
    state.drag = null;
    applyTapTool(t.sx, t.sy, t.touch);
    return;
  }
  endDrag();
}
scanCanvas.addEventListener('pointerup', onPointerEnd);
scanCanvas.addEventListener('pointercancel', onPointerEnd);

scanCanvas.addEventListener(
  'wheel',
  (e) => {
    if (!state.img) return;
    e.preventDefault();
    const [sx, sy] = localXY(e);
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const ns = Math.min(12, Math.max(0.05, state.view.scale * factor));
    const k = ns / state.view.scale;
    state.view.ox = sx - (sx - state.view.ox) * k;
    state.view.oy = sy - (sy - state.view.oy) * k;
    state.view.scale = ns;
    drawScan();
  },
  { passive: false }
);

viewport.addEventListener('dragover', (e) => e.preventDefault());
viewport.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});

/* ====================================================================
 * 右侧：高德底图 + 叠图
 * ================================================================== */
let map = null;
let tileLayers = {};
let anchorMarkers = [];
let pointLayer = null;
let routeLayer = null;
let ovCanvas = null;

function amapTiles(style) {
  return style === 'satellite'
    ? L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
        subdomains: '1234',
        maxZoom: 20,
        maxNativeZoom: 18,
        attribution: '© 高德卫星影像',
      })
    : L.tileLayer(
        'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
        { subdomains: '1234', maxZoom: 20, maxNativeZoom: 18, attribution: '© 高德地图' }
      );
}

function initMap() {
  if (typeof L === 'undefined') {
    $('amapContainer').innerHTML = '<div style="padding:20px;color:#334155">地图库加载失败。识别与路线导出功能仍可使用。</div>';
    return;
  }
  map = L.map('amapContainer', { maxZoom: 20, zoomSnap: 0.25 }).setView(
    [SYSU_SOUTH_CENTER.lat, SYSU_SOUTH_CENTER.lng],
    SYSU_SOUTH_CENTER.zoom
  );
  // 高德瓦片本身就是 GCJ-02，直接用 GCJ-02 经纬度叠加即不偏移
  tileLayers = { street: amapTiles('street'), satellite: amapTiles('satellite') };
  tileLayers.street.addTo(map);

  const pane = map.createPane('scanPane');
  pane.style.zIndex = 350;
  pane.style.pointerEvents = 'none';
  ovCanvas = L.DomUtil.create('canvas', '', pane);
  ovCanvas.style.position = 'absolute';

  pointLayer = L.layerGroup().addTo(map);
  routeLayer = L.layerGroup().addTo(map);
  map.on('move zoomend resize viewreset', redrawOverlay);
  map.on('zoomstart', () => ovCanvas && (ovCanvas.style.visibility = 'hidden'));
  map.on('zoomend', () => ovCanvas && (ovCanvas.style.visibility = 'visible'));
}

function redrawOverlay() {
  if (!map || !ovCanvas) return;
  const size = map.getSize();
  L.DomUtil.setPosition(ovCanvas, map.containerPointToLayerPoint([0, 0]));
  ovCanvas.width = size.x;
  ovCanvas.height = size.y;
  ovCanvas.style.width = `${size.x}px`;
  ovCanvas.style.height = `${size.y}px`;
  const ctx = ovCanvas.getContext('2d');
  ctx.clearRect(0, 0, size.x, size.y);
  if (!state.img || !state.model) return;

  const alpha = Number($('overlayOpacityInput').value) / 100;
  if (alpha <= 0) return;
  const img = state.img;
  const proj = (x, y) => {
    const g = projectPixelToGcj02(state.model, x, y);
    return map.latLngToContainerPoint([g.lat, g.lng]);
  };

  const N = state.model.type === 'similarity' ? 1 : 8;
  const cw = img.width / N;
  const ch = img.height / N;
  ctx.globalAlpha = alpha;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const x0 = i * cw;
      const y0 = j * ch;
      const p00 = proj(x0, y0);
      const p10 = proj(x0 + cw, y0);
      const p01 = proj(x0, y0 + ch);
      const p11 = proj(x0 + cw, y0 + ch);
      ctx.save();
      if (N > 1) {
        ctx.beginPath();
        ctx.moveTo(p00.x, p00.y);
        ctx.lineTo(p10.x, p10.y);
        ctx.lineTo(p11.x, p11.y);
        ctx.lineTo(p01.x, p01.y);
        ctx.closePath();
        ctx.clip();
      }
      ctx.setTransform((p10.x - p00.x) / cw, (p10.y - p00.y) / cw, (p01.x - p00.x) / ch, (p01.y - p00.y) / ch, p00.x, p00.y);
      ctx.drawImage(img, x0, y0, cw + 1, ch + 1, 0, 0, cw + 1, ch + 1);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
}

function rebuildAnchorMarkers() {
  if (!map) return;
  anchorMarkers.forEach((m) => m.remove());
  anchorMarkers = activeAnchors().map((a) => {
    const icon = L.divIcon({
      className: '',
      html:
        `<div style="position:relative;width:30px;height:30px">` +
        `<div style="position:absolute;left:14px;top:0;width:2px;height:30px;background:#06b6d4"></div>` +
        `<div style="position:absolute;top:14px;left:0;height:2px;width:30px;background:#06b6d4"></div>` +
        `<div class="anchor-marker-icon" style="position:absolute;left:18px;top:18px;width:24px;height:16px">${a.id}</div></div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    const m = L.marker([a.lat, a.lng], { draggable: true, icon, zIndexOffset: 1000 })
      .bindTooltip(`${a.label}<br>拖动十字中心到高德图上的同一地标`, { direction: 'top' })
      .addTo(map);
    m.on('drag', (e) => {
      const ll = e.target.getLatLng();
      a.lng = ll.lng;
      a.lat = ll.lat;
      if (a.landmark !== 'custom') {
        a.landmark = 'custom';
        a.label = `${a.id} 自定义位置`;
        renderAnchorSelects();
      }
      onCalibrationChanged(false);
    });
    m.on('dragend', () => onCalibrationChanged(true));
    return m;
  });
}

function numberIcon(label, bg, fg = '#fff') {
  return L.divIcon({
    className: '',
    html: `<div class="cp-marker-icon" style="width:24px;height:24px;background:${bg};color:${fg}">${label}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

function updateMapPoints() {
  if (!map) return;
  pointLayer.clearLayers();
  routeLayer.clearLayers();
  const assign = teamAssignment();
  const orderIndex = new Map();
  if (state.route) state.route.ordered.forEach((p, i) => orderIndex.set(p.id, i));
  for (const p of state.points) {
    if (p.lng == null) continue;
    let label = p.role === 'start' ? '起' : p.role === 'finish' ? '终' : p.seq;
    if (orderIndex.has(p.id)) label = orderIndex.get(p.id) + 1;
    const color = pointColor(p, assign);
    L.marker([p.lat, p.lng], { icon: numberIcon(label, color, color === MUST_COLOR ? '#1f2937' : '#fff') })
      .bindTooltip(`${pointName(p)}${p.kind === 'mandatory' && p.role === 'control' ? '（必打）' : ''}<br>${p.lng.toFixed(6)}, ${p.lat.toFixed(6)}`)
      .addTo(pointLayer);
  }
  if (state.team) {
    state.team.res.groups.forEach((g, gi) => {
      L.polyline(
        g.orderedIndices.map((i) => [state.team.pts[i].lat, state.team.pts[i].lng]),
        { color: state.groups[gi]?.color || '#2563eb', weight: 4, opacity: 0.85, dashArray: `${10 - gi * 2} 6` }
      ).addTo(routeLayer);
    });
  } else if (state.route && state.route.ordered.length > 1) {
    L.polyline(
      state.route.ordered.map((p) => [p.lat, p.lng]),
      { color: '#2563eb', weight: 4, opacity: 0.85, dashArray: '8 6' }
    ).addTo(routeLayer);
  }
}

/* ====================================================================
 * 配准 / 点位 / 路线 联动
 * ================================================================== */
function computeModel() {
  const act = activeAnchors();
  try {
    const src = act.map((a) => ({ x: a.x, y: a.y }));
    state.model = act.length >= 4 ? computeHomography(src, act) : computeSimilarityTransform(src, act);
    state.modelError = '';
  } catch (err) {
    state.model = null;
    state.modelError = err.message;
  }
  const info = $('calibInfoText');
  if (!state.model) {
    info.textContent = `⚠️ ${state.modelError || '尚未配准'}`;
  } else if (state.model.type === 'similarity') {
    const mpp = state.model.metersPerPixel;
    const dpi = (101.6 / mpp).toFixed(0); // 1:4000：图上 1mm = 实地 4m
    info.textContent = `1px=${mpp.toFixed(3)}m · 旋转${state.model.rotationDeg.toFixed(1)}° · 1:4000≈${dpi}dpi`;
  } else {
    info.textContent = '4点透视配准已生效';
  }
}

function projectPoints() {
  for (const p of state.points) {
    if (state.model) {
      const g = projectPixelToGcj02(state.model, p.x, p.y);
      p.lng = g.lng;
      p.lat = g.lat;
    } else {
      p.lng = p.lat = null;
    }
    p.name = pointName(p);
  }
}

function onCalibrationChanged(final) {
  computeModel();
  projectPoints();
  drawScan();
  redrawOverlay();
  updateMapPoints();
  if (final) {
    renderPointsTable();
    scheduleRoute();
  }
}

function onPointsChanged(final) {
  projectPoints();
  drawScan();
  if (final) {
    renderPointsTable();
    updateMapPoints();
    scheduleRoute();
  }
}

let routeTimer = null;
let routeToken = 0;
function scheduleRoute() {
  clearTimeout(routeTimer);
  routeTimer = setTimeout(recalcRoute, 300);
}

async function getMatrix(pts) {
  const key = pts.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';') + '|' + state.amapKey;
  if (state.matrixCache && state.matrixCache.key === key) return state.matrixCache;
  const { matrix, source } = await buildDistanceMatrix(pts, { amapWebKey: state.amapKey });
  state.matrixCache = { key, matrix, source };
  return state.matrixCache;
}

async function recalcRoute() {
  const pts = state.points.filter((p) => p.lng != null);
  const mode = routeMode();
  if (pts.length < 2) {
    state.route = null;
    state.team = null;
    renderAllRoutes();
    return;
  }
  const token = ++routeToken;
  $('statMatrixSource').textContent = '计算中…';
  $('teamStatSource').textContent = '计算中…';
  const { matrix, source } = await getMatrix(pts);
  if (token !== routeToken) return;

  if (mode === 'team') {
    const t0 = performance.now();
    const res = solveTeamRoutes(pts, matrix, state.groups);
    state.team = { res, pts, source, ms: Math.round(performance.now() - t0) };
    state.route = null;
  } else {
    const res = solveOptimalRoute(pts, matrix, mode);
    state.route = { ...res, ordered: res.orderedIndices.map((i) => pts[i]), source, mode };
    state.team = null;
  }
  state.doneLegs.clear();
  renderAllRoutes();
}

function renderAllRoutes() {
  const team = routeMode() === 'team';
  $('teamPanel').hidden = !team;
  $('singlePanel').hidden = team;
  renderGroupEditor();
  renderTeamResults();
  renderRoute();
  updateMapPoints();
  drawScan();
}

/* ====================================================================
 * 点位清单
 * ================================================================== */
function renderPointsTable() {
  const box = $('pointsListContainer');
  $('ptCountBadge').textContent = state.points.length;
  if (!state.points.length) {
    box.innerHTML = '<div style="color:#64748b;font-size:12px;padding:10px">暂无点位。上传地图后会自动识别，也可用「＋ 补点」手动添加。</div>';
    return;
  }
  const order = { start: 0, control: 1, finish: 2 };
  const sorted = [...state.points].sort((a, b) => order[a.role] - order[b.role] || a.seq - b.seq);
  const groupOpts = (p) =>
    `<option value="">自动分配</option>` +
    state.groups.map((g, gi) => `<option value="${gi}" ${p.lockGroup === gi ? 'selected' : ''}>给 ${esc(g.name)}</option>`).join('');
  box.innerHTML = sorted
    .map((p) => {
      const ctrl = p.role === 'control';
      return `
    <div class="pt-row" data-id="${p.id}">
      <span class="role-tag role-${p.role}">${ROLE_LABEL[p.role]}</span>
      <span class="${p.kind === 'mandatory' && ctrl ? 'kind-mandatory' : ''}">${pointName(p)}</span>
      <span>${
        ctrl
          ? `<select data-act="kind"><option value="optional" ${p.kind !== 'mandatory' ? 'selected' : ''}>选打</option><option value="mandatory" ${p.kind === 'mandatory' ? 'selected' : ''}>必打</option></select>`
          : ''
      }</span>
      <span>${ctrl ? `<select data-act="lock" ${p.kind === 'mandatory' ? 'disabled' : ''}>${groupOpts(p)}</select>` : ''}</span>
      <span class="pt-seq">${ctrl ? `序号 <input type="number" min="1" max="99" value="${p.seq}" data-act="seq" style="width:46px">` : ''}</span>
      <span class="coord-mono">${p.lng != null ? `${p.lng.toFixed(6)}, ${p.lat.toFixed(6)}` : '未配准'}</span>
      <button class="btn btn-sm btn-outline" data-act="del" title="删除">✕</button>
    </div>`;
    })
    .join('');
}

$('pointsListContainer').addEventListener('change', (e) => {
  const act = e.target.dataset.act;
  const row = e.target.closest('.pt-row');
  if (!row) return;
  const p = state.points.find((q) => q.id === row.dataset.id);
  if (!p) return;
  if (act === 'seq') p.seq = Math.max(1, parseInt(e.target.value, 10) || 1);
  else if (act === 'kind') p.kind = e.target.value;
  else if (act === 'lock') p.lockGroup = e.target.value === '' ? null : Number(e.target.value);
  else return;
  onPointsChanged(true);
});
$('pointsListContainer').addEventListener('click', (e) => {
  const row = e.target.closest('.pt-row');
  if (!row) return;
  const p = state.points.find((q) => q.id === row.dataset.id);
  if (!p) return;
  if (e.target.dataset.act === 'del') {
    state.points = state.points.filter((q) => q !== p);
    onPointsChanged(true);
  } else if (!['INPUT', 'SELECT', 'OPTION'].includes(e.target.tagName) && map && p.lng != null) {
    map.setView([p.lat, p.lng], Math.max(map.getZoom(), 18));
  }
});

/* ====================================================================
 * 团队模式：小组设置 + 结果
 * ================================================================== */
function saveGroups() {
  localStorage.setItem('sysu_groups', JSON.stringify(state.groups));
}

function renderGroupEditor() {
  $('groupEditor').innerHTML = state.groups
    .map(
      (g, gi) => `
    <div class="group-row" data-gi="${gi}">
      <span class="color-dot" style="background:${g.color}"></span>
      <input type="text" value="${esc(g.name)}" data-f="name" placeholder="组名" />
      <label class="slider-label"><input type="number" min="1" max="10" value="${g.members}" data-f="members" style="width:44px" />人</label>
      <label class="slider-label">配速<input type="number" min="3" max="15" step="0.5" value="${g.pace}" data-f="pace" style="width:54px" /></label>
      <button class="btn btn-sm btn-outline" data-f="del" type="button" ${state.groups.length <= 1 ? 'disabled' : ''}>✕</button>
    </div>`
    )
    .join('');
}

$('groupEditor').addEventListener('change', (e) => {
  const row = e.target.closest('.group-row');
  if (!row) return;
  const g = state.groups[Number(row.dataset.gi)];
  const f = e.target.dataset.f;
  if (f === 'name') g.name = e.target.value.trim() || g.name;
  else if (f === 'members') g.members = Math.max(1, parseInt(e.target.value, 10) || 1);
  else if (f === 'pace') g.pace = Math.min(15, Math.max(3, parseFloat(e.target.value) || 6));
  saveGroups();
  renderPointsTable();
  scheduleRoute();
});
$('groupEditor').addEventListener('click', (e) => {
  if (e.target.dataset.f !== 'del') return;
  const gi = Number(e.target.closest('.group-row').dataset.gi);
  state.groups.splice(gi, 1);
  for (const p of state.points) {
    if (p.lockGroup === gi) p.lockGroup = null;
    else if (Number.isInteger(p.lockGroup) && p.lockGroup > gi) p.lockGroup--;
  }
  saveGroups();
  renderGroupEditor();
  renderPointsTable();
  scheduleRoute();
});
$('btnAddGroup').addEventListener('click', () => {
  if (state.groups.length >= 6) return toast('最多 6 组');
  const used = new Set(state.groups.map((g) => g.color));
  const color = GROUP_COLORS.find((c) => !used.has(c)) || GROUP_COLORS[state.groups.length % 6];
  state.groups.push({ name: `第${state.groups.length + 1}组`, members: 1, pace: 6, color });
  saveGroups();
  renderGroupEditor();
  renderPointsTable();
  scheduleRoute();
});

function groupAmapPoints(gres) {
  let k = 0;
  return gres.orderedIndices.map((i) => {
    const p = state.team.pts[i];
    if (p.role !== 'control') return { ...p, name: pointName(p) };
    k++;
    return { ...p, name: `第${k}站-${pointName(p)}${p.kind === 'mandatory' ? '(必)' : ''}` };
  });
}

function buildShareUrl(payload) {
  const base = `${location.origin}${location.pathname}`;
  return `${base}#r=${b64urlEncode(JSON.stringify(payload))}`;
}

function sharePayloadForGroup(gi) {
  const g = state.groups[gi];
  const gres = state.team.res.groups[gi];
  return {
    v: 1,
    g: g.name,
    m: g.members,
    p: g.pace,
    c: g.color,
    d: Math.round(gres.totalDistance),
    t: Math.round(gres.minutes),
    pts: groupAmapPoints(gres).map((p) => [p.name, +p.lng.toFixed(6), +p.lat.toFixed(6), p.role[0], p.kind === 'mandatory' ? 1 : 0]),
  };
}

async function shareUrl(url, title) {
  if (navigator.share && IS_MOBILE) {
    try {
      await navigator.share({ title, text: `${title}（用浏览器打开，可一键跳转高德导航）`, url });
      return;
    } catch (_) {
      /* 用户取消则退回复制 */
    }
  }
  copyText(url, '链接已复制，发给队友即可（让对方用浏览器打开）');
}

function showQr(url, title) {
  if (typeof qrcode === 'undefined') return copyText(url, '二维码库未加载，已改为复制链接');
  const qr = qrcode(0, 'L');
  qr.addData(url);
  qr.make();
  $('qrImg').src = qr.createDataURL(6, 2);
  $('qrTitle').textContent = title;
  $('qrModal').dataset.url = url;
  $('qrModal').classList.add('open');
}
$('qrClose').addEventListener('click', () => $('qrModal').classList.remove('open'));
$('qrCopy').addEventListener('click', () => copyText($('qrModal').dataset.url, '链接已复制'));

function renderTeamResults() {
  const box = $('teamResults');
  const nMust = state.points.filter((p) => p.role === 'control' && p.kind === 'mandatory').length;
  const nOpt = state.points.filter((p) => p.role === 'control' && p.kind !== 'mandatory').length;
  $('teamStatPoints').textContent = `必打 ${nMust} · 选打 ${nOpt}`;
  $('shareHostWarn').hidden = !/^(localhost|127\.|192\.168\.|10\.)/.test(location.hostname) && location.protocol !== 'file:';

  if (!state.team) {
    $('teamStatTime').textContent = '--';
    $('teamStatSlowest').textContent = state.points.length < 2 ? '至少需要 2 个已配准点位' : '--';
    $('teamStatSource').textContent = '待计算';
    $('teamStatAlgo').textContent = '--';
    box.innerHTML = '';
    return;
  }
  const { res, source, ms } = state.team;
  const slowIdx = res.groups.reduce((bi, g, i, arr) => (g.minutes > arr[bi].minutes ? i : bi), 0);
  $('teamStatTime').textContent = `${Math.round(res.teamMinutes)} 分钟`;
  $('teamStatSlowest').textContent = `最慢：${state.groups[slowIdx]?.name || ''}`;
  $('teamStatSource').textContent = source;
  $('teamStatAlgo').textContent = `分配优化 ${ms}ms · ${res.iterations} 轮`;

  box.innerHTML = res.groups
    .map((gres, gi) => {
      const g = state.groups[gi];
      const pts = groupAmapPoints(gres);
      const chips = pts
        .map((p) => {
          const label = p.role === 'control' ? pointName(p) : pointName(p);
          return `<span class="seq-chip ${p.kind === 'mandatory' && p.role === 'control' ? 'must' : ''}">${label}</span>`;
        })
        .join(' → ');
      const legs = gres.legs
        .map((leg, k) => {
          const { appUri, webUri } = buildSingleLegAmapLinks(pts[k], pts[k + 1], false);
          return `<div class="leg-item"><span>${k + 1}. ${esc(pts[k].name)} → <b style="color:#f0abfc">${esc(pts[k + 1].name)}</b> <span class="coord-mono">${Math.round(leg.distance)} m</span></span>
            <span style="display:flex;gap:6px"><a class="btn btn-sm btn-amap" href="${appUri}">高德App</a><a class="btn btn-sm btn-outline" href="${webUri}" target="_blank" rel="noopener">网页版</a></span></div>`;
        })
        .join('');
      const optCount = gres.optionalIndices.length;
      return `
      <div class="group-card" data-gi="${gi}" style="border-left-color:${g.color}">
        <div class="group-card-head">
          <div class="group-card-name"><span class="color-dot" style="background:${g.color}"></span>${esc(g.name)}
            <span style="font-size:12px;color:#94a3b8;font-weight:400">${g.members}人 · ${fmtPace(g.pace)}/km</span>
            ${gi === slowIdx && res.groups.length > 1 ? '<span class="slow-badge">最慢</span>' : ''}
          </div>
          <div class="group-card-metric">${fmtKm(gres.totalDistance)} · ${Math.round(gres.minutes)} 分钟</div>
        </div>
        <div class="group-card-seq">必打 ${gres.mandatoryCount} + 选打 ${optCount}：${chips}</div>
        <div class="export-actions">
          <a class="btn btn-sm btn-amap" data-act="amap" href="${buildAmapMultiStopUri(pts)}">🧭 高德全程导航</a>
          <button class="btn btn-sm btn-outline" data-act="share" type="button">📤 分享给队员</button>
          <button class="btn btn-sm btn-outline" data-act="qr" type="button">▦ 二维码</button>
          <button class="btn btn-sm btn-outline" data-act="legs" type="button">分站 ▾</button>
        </div>
        <div class="legs-list" data-legs hidden>${legs}</div>
      </div>`;
    })
    .join('');
}

$('teamResults').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = btn.closest('.group-card');
  const gi = Number(card.dataset.gi);
  const act = btn.dataset.act;
  if (act === 'amap') {
    if (!IS_MOBILE) {
      e.preventDefault();
      toast('电脑无法唤起高德 App：请用「分享给队员 / 二维码」发到手机上打开', 4000);
    }
    return;
  }
  const g = state.groups[gi];
  const url = buildShareUrl(sharePayloadForGroup(gi));
  if (act === 'share') shareUrl(url, `${g.name} 的定向路线`);
  else if (act === 'qr') showQr(url, `${g.name} 的定向路线`);
  else if (act === 'legs') {
    const legs = card.querySelector('[data-legs]');
    legs.hidden = !legs.hidden;
    btn.textContent = legs.hidden ? '分站 ▾' : '分站 ▴';
  }
});

/* ====================================================================
 * 个人模式：路线与导出
 * ================================================================== */
function amapOrderedPoints() {
  if (!state.route) return [];
  return state.route.ordered.map((p, i) => ({
    ...p,
    name: p.role === 'control' ? `第${i}站-${pointName(p)}` : pointName(p),
  }));
}

function renderRoute() {
  const r = state.route;
  const legsBox = $('legsListContainer');
  if (!r) {
    $('statTotalDist').textContent = '0 m';
    $('statEstTime').textContent = '0 分钟';
    $('statSavingText').textContent = '至少需要 2 个已配准点位';
    $('statMatrixSource').textContent = '待计算';
    $('amapUriPreview').value = '';
    $('btnOpenAmapWalk').href = '#';
    $('btnOpenAmapMarkers').href = '#';
    legsBox.innerHTML = '';
    return;
  }
  $('statTotalDist').textContent = `${Math.round(r.totalDistance)} m`;
  $('statEstTime').textContent = `${Math.max(1, Math.round((r.totalDistance / 1000) * 6))} 分钟`;
  const saving = Math.round(r.baselineDistance - r.totalDistance);
  $('statSavingText').textContent =
    r.mode === 'free' ? (saving > 0 ? `比按编号顺序少跑 ${saving} m` : '编号顺序已是最优') : '按地图编号顺序';
  $('statMatrixSource').textContent = r.source;

  const pts = amapOrderedPoints();
  const uri = buildAmapMultiStopUri(pts, { useCurrentLocationAsOrigin: $('chkUseLiveGpsOrigin').checked });
  $('amapUriPreview').value = uri;
  $('btnOpenAmapWalk').href = uri;
  $('btnOpenAmapMarkers').href = buildAmapMultiMarkersWebUrl(pts);

  legsBox.innerHTML = r.legs
    .map((leg, k) => {
      const from = pts[k];
      const to = pts[k + 1];
      const { appUri, webUri } = buildSingleLegAmapLinks(from, to, false);
      const done = state.doneLegs.has(k);
      return `
      <div class="leg-item ${done ? 'done' : ''}" data-leg="${k}">
        <span><b>第 ${k + 1} 段</b>　${esc(from.name)} → <b style="color:#f0abfc">${esc(to.name)}</b>　<span class="coord-mono">${Math.round(leg.distance)} m</span></span>
        <span style="display:flex;gap:6px">
          <a class="btn btn-sm btn-amap" href="${appUri}">高德App</a>
          <a class="btn btn-sm btn-outline" href="${webUri}" target="_blank" rel="noopener">网页版</a>
          <button class="btn btn-sm btn-outline" data-act="done" type="button">${done ? '↺ 撤销' : '✓ 已到达'}</button>
        </span>
      </div>`;
    })
    .join('');
}

$('legsListContainer').addEventListener('click', (e) => {
  if (e.target.dataset.act !== 'done') return;
  const k = Number(e.target.closest('.leg-item').dataset.leg);
  if (state.doneLegs.has(k)) state.doneLegs.delete(k);
  else state.doneLegs.add(k);
  renderRoute();
});

/* ====================================================================
 * 加载图片 & 识别
 * ================================================================== */
function applyPreset(presetId) {
  state.presetId = presetId;
  const preset = SYSU_CALIBRATION_PRESETS[presetId];
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(`sysu_calib_${presetId}`) || 'null');
  } catch (_) {
    saved = null;
  }
  state.anchors = preset.anchors.map((a) => {
    const s = saved && saved.find((x) => x.id === a.id);
    const lmId = s ? s.landmark || 'custom' : a.landmark;
    const lm = landmarkById(lmId);
    return {
      id: a.id,
      landmark: lm ? lmId : 'custom',
      label: lm ? `${a.id} ${lm.name}` : `${a.id} 自定义位置`,
      x: (s ? s.normX : a.normX) * (state.img ? state.img.width : 1000),
      y: (s ? s.normY : a.normY) * (state.img ? state.img.height : 1000),
      lng: lm ? lm.lng : s.lng,
      lat: lm ? lm.lat : s.lat,
    };
  });
  renderAnchorSelects();
  rebuildAnchorMarkers();
  onCalibrationChanged(true);
  if (map) {
    const act = activeAnchors();
    map.fitBounds(L.latLngBounds(act.map((a) => [a.lat, a.lng])).pad(0.6));
  }
}

function runDetection() {
  if (!state.img) return;
  const R = Number($('circleRadiusInput').value);
  const t0 = performance.now();
  const { points, purpleMaskCanvas, mode } = detectOrienteeringControls(state.img, {
    courseColor: $('courseColorSelect').value,
    radius: R,
    purpleThreshold: Number($('purpleThreshInput').value),
    minRadius: Math.max(6, Math.round(R * 0.6)),
    maxRadius: Math.round(R * 1.5),
  });
  state.maskCanvas = purpleMaskCanvas;
  state.points = points.map((p) => ({ ...p, id: newId(), kind: 'optional', lockGroup: null }));
  const ms = Math.round(performance.now() - t0);
  const nS = points.filter((p) => p.role === 'start').length;
  const nF = points.filter((p) => p.role === 'finish').length;
  const modeName = mode === 'dark' ? '黑色线路' : '紫红线路';
  toast(
    `识别完成（${modeName}，${ms}ms）：${points.length - nS - nF} 个打卡点${nS ? ' + 起点' : ''}${nF ? ' + 终点' : ''}` +
      (mode === 'dark' && !nS ? '。请用「△ 起点」点一下起点三角形' : '，请核对'),
    4500
  );
  onPointsChanged(true);
}

function setImage(canvas) {
  state.img = canvas;
  state.route = null;
  state.team = null;
  fitView();
  applyPreset($('presetSelect').value);
  runDetection();
}

async function loadFile(file) {
  try {
    let canvas;
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (typeof pdfjsLib === 'undefined') throw new Error('PDF 库未加载，请先将 PDF 导出为图片');
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.js', import.meta.url).href;
      toast('正在渲染 PDF 第 1 页…');
      const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const page = await pdf.getPage(1);
      const vp0 = page.getViewport({ scale: 1 });
      // 手机内存有限，限制最长边
      const maxDim = IS_MOBILE ? 3000 : 4200;
      const s = Math.min(5, maxDim / Math.max(vp0.width, vp0.height));
      const vp = page.getViewport({ scale: s });
      canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    } else {
      const bmp = await createImageBitmap(file);
      const maxDim = IS_MOBILE ? 3600 : 6000;
      const s = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * s);
      canvas.height = Math.round(bmp.height * s);
      canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    }
    setImage(canvas);
  } catch (err) {
    toast(`加载失败：${err.message}`, 4000);
  }
}

/* ====================================================================
 * 控件绑定
 * ================================================================== */
$('fileInput').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) loadFile(f);
  e.target.value = '';
});
$('btnLoadDemo').addEventListener('click', () => {
  $('presetSelect').value = 'north_course';
  setImage(generateDemoSysuMapCanvas());
});
$('btnRedetect').addEventListener('click', runDetection);
$('btnResetView').addEventListener('click', fitView);

$('toolModeGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tool]');
  if (!btn) return;
  state.tool = btn.dataset.tool;
  document.querySelectorAll('#toolModeGroup [data-tool]').forEach((b) => b.classList.toggle('btn-active', b === btn));
  scanCanvas.classList.toggle('mode-add', state.tool !== 'pan');
});

$('purpleThreshInput').addEventListener('input', (e) => ($('purpleThreshVal').textContent = e.target.value));
$('circleRadiusInput').addEventListener('input', (e) => {
  $('circleRadiusVal').textContent = `${e.target.value}px`;
  state.radiusRefUntil = Date.now() + 2500;
  drawScan();
  clearTimeout(state.radiusRefTimer);
  state.radiusRefTimer = setTimeout(drawScan, 2600);
});
$('courseColorSelect').addEventListener('change', runDetection);
$('purpleThreshInput').addEventListener('change', runDetection);
$('circleRadiusInput').addEventListener('change', runDetection);
$('chkShowPurpleMask').addEventListener('change', drawScan);
$('chkShowRouteOnScan').addEventListener('change', drawScan);

$('presetSelect').addEventListener('change', (e) => applyPreset(e.target.value));
$('calibModeSelect').addEventListener('change', () => {
  renderAnchorSelects();
  rebuildAnchorMarkers();
  onCalibrationChanged(true);
});

/** 锚点地标下拉：选定地标后右侧高德坐标自动就位，只需在左侧定向图上拖到同一地标中心 */
function renderAnchorSelects() {
  const box = $('anchorSelects');
  if (!box) return;
  box.innerHTML = activeAnchors()
    .map(
      (a, i) => `<label class="slider-label"><b style="color:#06b6d4">${a.id}</b>
        <select data-ai="${i}">${SYSU_LANDMARKS.map(
          (l) => `<option value="${l.id}" ${a.landmark === l.id ? 'selected' : ''}>${l.name}</option>`
        ).join('')}<option value="custom" ${a.landmark === 'custom' ? 'selected' : ''}>自定义（在高德图上拖）</option></select></label>`
    )
    .join('');
}
$('anchorSelects').addEventListener('change', (e) => {
  const i = Number(e.target.dataset.ai);
  const a = state.anchors[i];
  if (!a) return;
  a.landmark = e.target.value;
  const lm = landmarkById(a.landmark);
  if (lm) {
    a.lng = lm.lng;
    a.lat = lm.lat;
    a.label = `${a.id} ${lm.name}`;
    toast(`把左边的 ${a.id} 拖到定向图上「${lm.name}」的位置`, 3500);
  } else {
    a.label = `${a.id} 自定义位置`;
    toast(`在右边高德图上把 ${a.id} 拖到实际位置`, 3000);
  }
  rebuildAnchorMarkers();
  onCalibrationChanged(true);
  if (map && lm) map.panTo([lm.lat, lm.lng]);
});
$('btnSaveCalib').addEventListener('click', () => {
  if (!state.img) return toast('请先加载地图');
  const data = state.anchors.map((a) => ({
    id: a.id,
    landmark: a.landmark,
    normX: a.x / state.img.width,
    normY: a.y / state.img.height,
    lng: a.lng,
    lat: a.lat,
  }));
  localStorage.setItem(`sysu_calib_${state.presetId}`, JSON.stringify(data));
  toast('校准已保存，下次加载同版式地图将自动套用');
});

$('tileStyleSelect').addEventListener('change', (e) => {
  if (!map) return;
  Object.values(tileLayers).forEach((l) => l.remove());
  tileLayers[e.target.value].addTo(map);
});
$('overlayOpacityInput').addEventListener('input', (e) => {
  $('overlayOpacityVal').textContent = `${e.target.value}%`;
  redrawOverlay();
});
$('btnFitCampus').addEventListener('click', () => {
  if (map) map.setView([SYSU_SOUTH_CENTER.lat, SYSU_SOUTH_CENTER.lng], SYSU_SOUTH_CENTER.zoom);
});

$('btnClearPoints').addEventListener('click', () => {
  state.points = [];
  onPointsChanged(true);
});
$('btnAllOptional').addEventListener('click', () => {
  state.points.forEach((p) => p.role === 'control' && (p.kind = 'optional'));
  onPointsChanged(true);
});
$('btnAllMandatory').addEventListener('click', () => {
  state.points.forEach((p) => p.role === 'control' && (p.kind = 'mandatory'));
  onPointsChanged(true);
});
$('routeModeSelect').addEventListener('change', () => {
  renderAllRoutes();
  scheduleRoute();
});
$('btnRecalcRoute').addEventListener('click', recalcRoute);
$('chkUseLiveGpsOrigin').addEventListener('change', renderRoute);

$('btnOpenAmapWalk').addEventListener('click', (e) => {
  if (!state.route) {
    e.preventDefault();
    toast('请先识别点位并完成路线计算');
  } else if (!IS_MOBILE) {
    e.preventDefault();
    toast('电脑无法唤起高德 App：请在手机浏览器打开，或用「分享」发到手机', 4500);
  }
});
$('btnOpenAmapMarkers').addEventListener('click', (e) => {
  if (!state.route) e.preventDefault();
});
$('btnShareSingle').addEventListener('click', () => {
  if (!state.route) return toast('暂无路线');
  const pts = amapOrderedPoints();
  const url = buildShareUrl({
    v: 1,
    g: '个人路线',
    m: 1,
    p: 6,
    c: '#2563eb',
    d: Math.round(state.route.totalDistance),
    t: Math.round((state.route.totalDistance / 1000) * 6),
    pts: pts.map((p) => [p.name, +p.lng.toFixed(6), +p.lat.toFixed(6), p.role[0], 0]),
  });
  showQr(url, '个人路线');
});
$('btnCopyUri').addEventListener('click', () => {
  if (!state.route) return toast('暂无路线');
  copyText($('amapUriPreview').value, '高德唤起链接已复制');
});
$('btnCopyCsv').addEventListener('click', () => {
  if (!state.route) return toast('暂无路线');
  copyText(buildCsvText(amapOrderedPoints()), '经纬度表格已复制');
});
$('btnDownloadKml').addEventListener('click', () => {
  if (!state.route) return toast('暂无路线');
  const kml = buildKmlDocument(amapOrderedPoints(), Math.round(state.route.totalDistance), 'gcj02');
  const blob = new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `中大南校定向路线_${Math.round(state.route.totalDistance)}m.kml`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

$('btnApiKey').addEventListener('click', () => {
  $('amapKeyInput').value = state.amapKey;
  $('apiKeyModal').classList.add('open');
});
$('btnCloseModal').addEventListener('click', () => $('apiKeyModal').classList.remove('open'));
$('btnSaveApiKey').addEventListener('click', () => {
  state.amapKey = $('amapKeyInput').value.trim();
  localStorage.setItem('sysu_amap_key', state.amapKey);
  $('apiKeyModal').classList.remove('open');
  scheduleRoute();
});

/* ====================================================================
 * 队员查看页：#r=<base64url(JSON)>
 * ================================================================== */
function initShareView(raw) {
  let data;
  try {
    data = JSON.parse(b64urlDecode(raw));
  } catch (_) {
    $('shareHead').innerHTML = '<h2>链接已损坏</h2><p>请让队长重新分享。</p>';
    return;
  }
  const pts = data.pts.map(([name, lng, lat, r, must]) => ({
    name,
    lng,
    lat,
    must: !!must,
    role: r === 's' ? 'start' : r === 'f' ? 'finish' : 'control',
  }));
  document.title = `${data.g} · 定向路线`;
  $('shareHead').style.borderLeftColor = data.c || '#2563eb';
  $('shareHead').innerHTML = `
    <h2><span class="color-dot" style="background:${data.c}"></span> ${esc(data.g)}</h2>
    <div style="font-size:13px;color:#94a3b8">${data.m} 人 · 配速 ${fmtPace(data.p)}/km · 中大南校园</div>
    <div class="metrics">
      <span><b>${pts.filter((p) => p.role === 'control').length}</b> 个打卡点</span>
      <span><b>${fmtKm(data.d)}</b></span>
      <span>约 <b>${data.t}</b> 分钟</span>
    </div>`;

  const updateAmap = () => {
    $('shareBtnAmap').href = buildAmapMultiStopUri(pts, { useCurrentLocationAsOrigin: $('shareChkGps').checked });
  };
  updateAmap();
  $('shareChkGps').addEventListener('change', updateAmap);
  $('shareBtnAmap').addEventListener('click', (e) => {
    if (IS_WECHAT) {
      e.preventDefault();
      toast('微信里无法跳转：请点右上角「···」→「在浏览器打开」', 4500);
    } else if (!IS_MOBILE) {
      e.preventDefault();
      toast('请在手机浏览器中打开本页面再点击', 3500);
    }
  });

  // 地图
  let smap = null;
  let bounds = null;
  if (typeof L !== 'undefined') {
    smap = L.map('shareMap', { maxZoom: 20, zoomSnap: 0.25 });
    amapTiles('street').addTo(smap);
    const latlngs = pts.map((p) => [p.lat, p.lng]);
    L.polyline(latlngs, { color: data.c || '#2563eb', weight: 5, opacity: 0.85 }).addTo(smap);
    let k = 0;
    pts.forEach((p) => {
      const label = p.role === 'start' ? '起' : p.role === 'finish' ? '终' : ++k;
      const bg = p.role === 'start' ? ROLE_COLOR.start : p.role === 'finish' ? ROLE_COLOR.finish : p.must ? MUST_COLOR : data.c;
      L.marker([p.lat, p.lng], { icon: numberIcon(label, bg, bg === MUST_COLOR ? '#1f2937' : '#fff') })
        .bindTooltip(esc(p.name))
        .addTo(smap);
    });
    bounds = L.latLngBounds(latlngs).pad(0.15);
    smap.fitBounds(bounds);
  }
  $('shareBtnFit').addEventListener('click', () => smap && bounds && smap.fitBounds(bounds));

  let meMarker = null;
  let watchId = null;
  $('shareBtnLocate').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('此浏览器不支持定位');
    if (watchId != null) return meMarker && smap.setView(meMarker.getLatLng(), 18);
    toast('正在定位…（需允许浏览器定位权限）');
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        // 手机 GPS 是 WGS-84，高德底图是 GCJ-02，需转换后再显示
        const [lng, lat] = wgs84ToGcj02(pos.coords.longitude, pos.coords.latitude);
        if (!smap) return;
        if (!meMarker) {
          meMarker = L.circleMarker([lat, lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(smap);
          smap.setView([lat, lng], 18);
        } else meMarker.setLatLng([lat, lng]);
      },
      (err) => toast(`定位失败：${err.message}`),
      { enableHighAccuracy: true, maximumAge: 3000 }
    );
  });

  // 分站
  const doneKey = `sysu_share_done_${raw.slice(-24)}`;
  const done = new Set(JSON.parse(localStorage.getItem(doneKey) || '[]'));
  const renderLegs = () => {
    $('shareLegs').innerHTML = pts
      .slice(0, -1)
      .map((from, k) => {
        const to = pts[k + 1];
        const { appUri, webUri } = buildSingleLegAmapLinks(from, to, true);
        const isDone = done.has(k);
        const isNext = !isDone && [...Array(k).keys()].every((j) => done.has(j));
        return `
        <div class="leg-item ${isDone ? 'done' : ''}" data-k="${k}" style="${isNext ? 'border-color:#38bdf8' : ''}">
          <span><b>${k + 1}.</b> ${esc(from.name)} → <b style="color:#f0abfc">${esc(to.name)}</b>${to.must ? ' <span class="kind-mandatory">必打</span>' : ''}</span>
          <span style="display:flex;gap:6px">
            <a class="btn btn-sm btn-amap" href="${appUri}">高德导航</a>
            <a class="btn btn-sm btn-outline" href="${webUri}" target="_blank" rel="noopener">网页</a>
            <button class="btn btn-sm btn-outline" data-act="done" type="button">${isDone ? '↺' : '✓ 已到达'}</button>
          </span>
        </div>`;
      })
      .join('');
  };
  renderLegs();
  $('shareLegs').addEventListener('click', (e) => {
    if (e.target.dataset.act !== 'done') return;
    const k = Number(e.target.closest('.leg-item').dataset.k);
    if (done.has(k)) done.delete(k);
    else done.add(k);
    localStorage.setItem(doneKey, JSON.stringify([...done]));
    renderLegs();
  });
}

/* ====================================================================
 * 启动
 * ================================================================== */
if (IS_WECHAT) $('wxBanner').hidden = false;

const shareMatch = location.hash.match(/^#r=([A-Za-z0-9_-]+)/);
if (shareMatch) {
  $('plannerView').hidden = true;
  $('shareView').hidden = false;
  initShareView(shareMatch[1]);
} else {
  initMap();
  renderPointsTable();
  renderAllRoutes();
  resizeScanCanvas();
  if (location.hash === '#demo') setTimeout(() => $('btnLoadDemo').click(), 50);
  const imgMatch = location.hash.match(/^#img=(.+)$/);
  if (imgMatch) {
    // 通过网址加载地图：#img=<图片地址>[&r=半径][&c=dark|purple|auto]
    const [url, ...rest] = decodeURIComponent(imgMatch[1]).split('&');
    for (const kv of rest) {
      const [k, v] = kv.split('=');
      if (k === 'r') {
        $('circleRadiusInput').value = v;
        $('circleRadiusVal').textContent = `${v}px`;
      }
      if (k === 'c') $('courseColorSelect').value = v;
    }
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      c.getContext('2d').drawImage(im, 0, 0);
      setImage(c);
    };
    im.onerror = () => toast('图片加载失败');
    im.src = url;
  }
}
