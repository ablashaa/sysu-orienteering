/**
 * 广州中山大学南校园（康乐园）高德 GCJ-02 基准控制点预设与内置仿真测试图生成
 * 校园范围严格锁定：北至珠江滨江东路北门广场，南至新港西路南门，西至下渡路，东至怡乐路
 */

export const SYSU_SOUTH_CENTER = {
  lat: 23.0998,
  lng: 113.2998,
  zoom: 16,
};

export const SYSU_BOUNDS = {
  minLat: 23.0905,
  maxLat: 23.1055,
  minLng: 113.2910,
  maxLng: 113.3065,
};

/**
 * 南校园精确地标库（GCJ-02，可直接用于高德）
 * 来源：OpenStreetMap 要素几何（WGS-84 → GCJ-02）并在高德卫星图上逐个目视核对，误差约 3~5 m。
 * 选「形状中心」作为地标：在定向图上拖到跑道椭圆 / 屋顶 / 泳池的正中心最容易对准。
 */
export const SYSU_LANDMARKS = [
  { id: 'east_track', name: '东区田径场（跑道中心）', lng: 113.301324, lat: 23.095184 },
  { id: 'west_track', name: '西大球场（跑道中心）', lng: 113.295423, lat: 23.095243 },
  { id: 'gym', name: '新体育馆 369（屋顶中心）', lng: 113.302129, lat: 23.100967 },
  { id: 'pool', name: '游泳池 315（两池中间）', lng: 113.302204, lat: 23.098026 },
  { id: 'lake_east', name: '园东湖（湖心）', lng: 113.303066, lat: 23.096068 },
  { id: 'lake_song', name: '松园湖（湖心）', lng: 113.300614, lat: 23.100064 },
  { id: 'lake_north', name: '园北湖（湖心）', lng: 113.2995, lat: 23.10193 },
];

export const landmarkById = (id) => SYSU_LANDMARKS.find((l) => l.id === id);

/**
 * 地图版式预设：每个锚点对应一个地标（landmark），normX/normY 是它在扫描图上的大致初始位置（0~1），
 * 上传后只需在左边把 A1/A2 拖到该地标在定向图上的中心即可，右边高德上的坐标已经是精确值。
 * A3/A4 仅 4 点透视模式使用。
 */
export const SYSU_CALIBRATION_PRESETS = {
  east_part: {
    id: 'east_part',
    name: '东区（东区田径场 / 游泳池 / 园东湖）',
    anchors: [
      { id: 'A1', landmark: 'east_track', normX: 0.634, normY: 0.64 },
      { id: 'A2', landmark: 'pool', normX: 0.8, normY: 0.31 },
      { id: 'A3', landmark: 'lake_east', normX: 0.85, normY: 0.55 },
      { id: 'A4', landmark: 'gym', normX: 0.82, normY: 0.15 },
    ],
  },
  full_campus: {
    id: 'full_campus',
    name: '南校园全图（西大球场 / 新体育馆）',
    anchors: [
      { id: 'A1', landmark: 'west_track', normX: 0.41, normY: 0.67 },
      { id: 'A2', landmark: 'gym', normX: 0.78, normY: 0.24 },
      { id: 'A3', landmark: 'east_track', normX: 0.74, normY: 0.67 },
      { id: 'A4', landmark: 'lake_north', normX: 0.63, normY: 0.13 },
    ],
  },
  north_course: {
    id: 'north_course',
    name: '北半区（园北湖 / 游泳池）',
    anchors: [
      { id: 'A1', landmark: 'lake_north', normX: 0.391, normY: 0.276 },
      { id: 'A2', landmark: 'pool', normX: 0.648, normY: 0.765 },
      { id: 'A3', landmark: 'gym', normX: 0.675, normY: 0.304 },
      { id: 'A4', landmark: 'lake_song', normX: 0.312, normY: 0.815 },
    ],
  },
};

/**
 * 生成一张 1:4000 ISSprOM 风格的中山大学南校园北半区仿真定向越野测试地图 (Canvas DataURL)
 * 包含：绿林、橙黄铺装路、逸仙大道中轴线、蓝色北门水池/中心湖/游泳池、灰色建筑群、
 *      右下角紫红网格禁区、紫红 △ 起点、1~10 号空心紫红打卡圆圈、紫红连接线、◎ 双圆终点
 * 方便用户在未拍照片时一键体验「自动紫红识别 -> 坐标配准 -> TSP/顺序路线 -> 导高德」完整闭环
 */
export function generateDemoSysuMapCanvas() {
  const W = 1400;
  const H = 980;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 白底纸张
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // 顶部标题栏 (仿中大南校定向课图式)
  ctx.fillStyle = '#a84b18';
  ctx.fillRect(0, 0, W, 52);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 20px "Microsoft YaHei", sans-serif';
  ctx.fillText('中山大学（南校园）  1:4000 定向越野仿真测试图（康乐园北半区）', 28, 33);

  // 指北针
  ctx.strokeStyle = '#0b6b43';
  ctx.fillStyle = '#0b6b43';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(110, 480);
  ctx.lineTo(110, 340);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(110, 325);
  ctx.lineTo(98, 355);
  ctx.lineTo(122, 355);
  ctx.closePath();
  ctx.fill();
  ctx.font = 'bold 24px "Microsoft YaHei", sans-serif';
  ctx.fillText('北', 98, 312);

  // 校园底图绘制区 (多边形轮廓)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(510, 235);
  ctx.lineTo(1060, 290);
  ctx.lineTo(1020, 930);
  ctx.lineTo(240, 930);
  ctx.lineTo(295, 560);
  ctx.lineTo(445, 560);
  ctx.closePath();
  ctx.fillStyle = '#f9d278'; // ISSprOM 开阔铺装浅橙黄
  ctx.fill();
  ctx.clip();

  // 绿色林地与草坪块
  const greens = [
    [540, 330, 190, 220, '#8ed06c'],
    [520, 560, 240, 250, '#72c053'],
    [760, 560, 180, 130, '#9fdb7b'],
    [340, 620, 120, 230, '#a8df89'],
    [810, 320, 170, 140, '#b5e597'],
  ];
  for (const [x, y, w, h, c] of greens) {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  }

  // 逸仙大道主轴线及校园道路
  ctx.strokeStyle = '#e8a850';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.moveTo(548, 240);
  ctx.lineTo(425, 930); // 逸仙大道
  ctx.moveTo(475, 580);
  ctx.lineTo(990, 620); // 东西横路
  ctx.moveTo(810, 275);
  ctx.lineTo(760, 920); // 东区纵向路
  ctx.stroke();

  // 蓝色水体：A1北门水池、中心湖、A3东区双泳池
  ctx.fillStyle = '#00a2e8';
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 2;
  // 北门广场水池
  ctx.fillRect(525, 248, 46, 44);
  ctx.strokeRect(525, 248, 46, 44);
  // 东湖水塘
  ctx.beginPath();
  ctx.ellipse(690, 435, 52, 34, 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // 东区双泳池
  ctx.fillRect(855, 710, 52, 75);
  ctx.strokeRect(855, 710, 52, 75);
  ctx.fillRect(915, 715, 45, 75);
  ctx.strokeRect(915, 715, 45, 75);

  // 灰色建筑群 (红砖楼群、球场看台、梁銶琚堂等)
  const buildings = [
    [840, 298, 105, 130], // 东区球场区域
    [795, 470, 125, 72],  // 大礼堂建筑
    [585, 310, 75, 44],
    [560, 415, 62, 48],
    [530, 585, 58, 42],
    [615, 610, 68, 46],
    [545, 680, 74, 42],
    [650, 720, 82, 48],
    [335, 645, 75, 55],
    [935, 510, 58, 95],
  ];
  ctx.fillStyle = '#8b8d91';
  ctx.strokeStyle = '#181818';
  ctx.lineWidth = 2;
  for (const [x, y, w, h] of buildings) {
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }

  // 右下角紫红色斜线网格禁区 (测试算法抗禁区干扰能力！)
  const PURPLE = '#982692';
  ctx.save();
  ctx.beginPath();
  ctx.rect(895, 805, 105, 110);
  ctx.clip();
  ctx.strokeStyle = PURPLE;
  ctx.lineWidth = 2;
  for (let d = -120; d < 220; d += 16) {
    ctx.beginPath();
    ctx.moveTo(895 + d, 805);
    ctx.lineTo(895 + d + 110, 915);
    ctx.moveTo(895 + d + 110, 805);
    ctx.lineTo(895 + d, 915);
    ctx.stroke();
  }
  ctx.restore();
  ctx.restore();

  // 外框线
  ctx.strokeStyle = '#222222';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(510, 235);
  ctx.lineTo(1060, 290);
  ctx.lineTo(1020, 930);
  ctx.lineTo(240, 930);
  ctx.lineTo(295, 560);
  ctx.lineTo(445, 560);
  ctx.closePath();
  ctx.stroke();

  // 右上角点标说明表
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 1.8;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(1110, 170, 250, 380);
  ctx.strokeRect(1110, 170, 250, 380);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 16px "Microsoft YaHei", sans-serif';
  ctx.fillText('2026中大南校定向测试线', 1142, 196);
  ctx.font = '14px "Microsoft YaHei", sans-serif';
  ctx.fillText('线路 1 (共 8 个检查点)', 1155, 222);

  // 定义课程点位：起点 △ -> 1..8 -> 终点 ◎
  const PURPLE_COURSE = '#9c2295';
  const R = 21; // 标准检查点圆半径
  const startPt = { x: 542, y: 655 };
  const controls = [
    { num: 1, code: '33', x: 595, y: 545 },
    { num: 2, code: '32', x: 688, y: 435 }, // 压在蓝水塘上！
    { num: 3, code: '31', x: 582, y: 365 },
    { num: 4, code: '41', x: 842, y: 302 }, // 东区球场西北角
    { num: 5, code: '39', x: 952, y: 392 },
    { num: 6, code: '37', x: 926, y: 612 },
    { num: 7, code: '36', x: 762, y: 682 },
    { num: 8, code: '42', x: 646, y: 785 },
  ];
  const finishPt = { x: 575, y: 860 };

  for (let i = 0; i < controls.length; i++) {
    const yRow = 252 + i * 34;
    ctx.strokeStyle = '#cccccc';
    ctx.strokeRect(1110, yRow - 22, 250, 34);
    ctx.fillStyle = '#111111';
    ctx.fillText(`${controls[i].num}    代号 ${controls[i].code}    教学区特征点`, 1126, yRow);
  }

  // 绘制紫红色课程连线（遵循 ISSprOM 规范：连线在圆圈外沿截断，不穿过圆心！）
  const allSeq = [startPt, ...controls, finishPt];
  ctx.strokeStyle = PURPLE_COURSE;
  ctx.lineWidth = 2.6;
  for (let i = 0; i < allSeq.length - 1; i++) {
    const p1 = allSeq[i];
    const p2 = allSeq[i + 1];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    const trim1 = i === 0 ? 18 : R + 3;
    const trim2 = R + 3;
    if (len > trim1 + trim2) {
      ctx.beginPath();
      ctx.moveTo(p1.x + (dx / len) * trim1, p1.y + (dy / len) * trim1);
      ctx.lineTo(p2.x - (dx / len) * trim2, p2.y - (dy / len) * trim2);
      ctx.stroke();
    }
  }

  // 绘制起点正三角形 △
  const triR = 21;
  ctx.strokeStyle = PURPLE_COURSE;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  for (let k = 0; k < 3; k++) {
    const ang = -Math.PI / 2 + (k * 2 * Math.PI) / 3;
    const tx = startPt.x + Math.cos(ang) * triR;
    const ty = startPt.y + Math.sin(ang) * triR;
    if (k === 0) ctx.moveTo(tx, ty);
    else ctx.lineTo(tx, ty);
  }
  ctx.closePath();
  ctx.stroke();

  // 绘制 1~8 空心圆圈检查点 + 序号
  ctx.font = 'bold 24px Arial, sans-serif';
  ctx.fillStyle = PURPLE_COURSE;
  for (const c of controls) {
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillText(String(c.num), c.x + R + 5, c.y - R + 12);
  }

  // 绘制终点双同心圆 ◎
  ctx.lineWidth = 3.0;
  ctx.beginPath();
  ctx.arc(finishPt.x, finishPt.y, R * 1.18, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(finishPt.x, finishPt.y, R * 0.72, 0, Math.PI * 2);
  ctx.stroke();

  return canvas;
}
