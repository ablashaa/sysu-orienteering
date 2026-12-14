/**
 * 地理坐标转换 (WGS-84 <-> GCJ-02 高德坐标系)、
 * 平整扫描图 2点/多点物理米级相似变换 (Similarity) + 4点透视单应性变换 (Homography)、
 * 以及真实步行路网距离矩阵 + TSP 最优路线求解
 */

const PI = Math.PI;
const AXIS = 6378245.0;
const OFFSET = 0.00669342162296594323;

// 中山大学南校园基准中心 (用于局部东-北米制平面投影，消除北纬 23.1° 经纬度纵横比差异)
const SYSU_ORIGIN_LNG = 113.2995;
const SYSU_ORIGIN_LAT = 23.0985;
const METERS_PER_DEG_LAT = 110745.0;
const METERS_PER_DEG_LNG = 111319.49 * Math.cos((SYSU_ORIGIN_LAT * PI) / 180.0);

export function gcj02ToLocalMeters(lng, lat) {
  return {
    e: (lng - SYSU_ORIGIN_LNG) * METERS_PER_DEG_LNG,
    n: (lat - SYSU_ORIGIN_LAT) * METERS_PER_DEG_LAT,
  };
}

export function localMetersToGcj02(e, n) {
  return {
    lng: SYSU_ORIGIN_LNG + e / METERS_PER_DEG_LNG,
    lat: SYSU_ORIGIN_LAT + n / METERS_PER_DEG_LAT,
  };
}

function outOfChina(lng, lat) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

export function wgs84ToGcj02(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat];
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - OFFSET * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((AXIS * (1 - OFFSET)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((AXIS / sqrtMagic) * Math.cos(radLat) * PI);
  return [lng + dLng, lat + dLat];
}

export function gcj02ToWgs84(lng, lat) {
  if (outOfChina(lng, lat)) return [lng, lat];
  const [gLng, gLat] = wgs84ToGcj02(lng, lat);
  return [lng * 2 - gLng, lat * 2 - gLat];
}

export function haversineMeters(lng1, lat1, lng2, lat2) {
  const R = 6371000;
  const toRad = (d) => (d * PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * 专为平整扫描件设计的 2 点（或多点最小二乘）等比例相似变换 (Similarity Transform)
 * 在局部物理米制平面求解: E = a*u - b*v + tE, N = b*u + a*v + tN (其中 u = x, v = -y)
 * 严格保持 1:4000 地图的直角与长宽等比例，哪怕只截了半个校园也只需 2 个地标即可精准配准！
 */
export function computeSimilarityTransform(srcPts, dstPts) {
  const k = Math.min(srcPts.length, dstPts.length);
  if (k < 2) {
    throw new Error('至少需要 2 对地标校准点');
  }

  const src = srcPts.slice(0, k).map((p) => ({ u: p.x, v: -p.y }));
  const dst = dstPts.slice(0, k).map((p) => gcj02ToLocalMeters(p.lng, p.lat));

  const meanU = src.reduce((s, p) => s + p.u, 0) / k;
  const meanV = src.reduce((s, p) => s + p.v, 0) / k;
  const meanE = dst.reduce((s, p) => s + p.e, 0) / k;
  const meanN = dst.reduce((s, p) => s + p.n, 0) / k;

  let denom = 0;
  let numA = 0;
  let numB = 0;
  for (let i = 0; i < k; i++) {
    const du = src[i].u - meanU;
    const dv = src[i].v - meanV;
    const de = dst[i].e - meanE;
    const dn = dst[i].n - meanN;
    denom += du * du + dv * dv;
    numA += du * de + dv * dn;
    numB += du * dn - dv * de;
  }

  if (denom < 1e-6) {
    throw new Error('两个校准点在图片上重合，请拉开校准点距离');
  }

  const a = numA / denom;
  const b = numB / denom;
  const tE = meanE - (a * meanU - b * meanV);
  const tN = meanN - (b * meanU + a * meanV);

  const metersPerPixel = Math.hypot(a, b);
  const rotationDeg = (Math.atan2(b, a) * 180) / PI;

  return {
    type: 'similarity',
    a,
    b,
    tE,
    tN,
    metersPerPixel,
    rotationDeg,
  };
}

/** 4 点单应性透视变换 (备用：未用扫描软件拉平的原图可使用) */
export function computeHomography(srcPts, dstPts) {
  if (srcPts.length < 4 || dstPts.length < 4) {
    throw new Error('四点透视校准需要 4 对锚点');
  }
  const meanLng = dstPts.reduce((s, p) => s + p.lng, 0) / 4;
  const meanLat = dstPts.reduce((s, p) => s + p.lat, 0) / 4;
  const scaleDst = 10000;

  const meanX = srcPts.reduce((s, p) => s + p.x, 0) / 4;
  const meanY = srcPts.reduce((s, p) => s + p.y, 0) / 4;
  const scaleSrc = Math.max(1e-6, ...srcPts.map((p) => Math.hypot(p.x - meanX, p.y - meanY)));

  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = (srcPts[i].x - meanX) / scaleSrc;
    const y = (srcPts[i].y - meanY) / scaleSrc;
    const u = (dstPts[i].lng - meanLng) * scaleDst;
    const v = (dstPts[i].lat - meanLat) * scaleDst;

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem(A, b);
  return {
    type: 'homography',
    h: [...h, 1],
    meanX,
    meanY,
    scaleSrc,
    meanLng,
    meanLat,
    scaleDst,
  };
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) maxRow = row;
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) {
      throw new Error('校准点共线，请调整锚点位置');
    }
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let i = 0; i < n; i++) {
      if (i !== col) {
        const factor = M[i][col];
        for (let j = col; j <= n; j++) M[i][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/** 统一像素 -> 高德 GCJ-02 经纬度映射 */
export function projectPixelToGcj02(model, px, py) {
  if (!model) return null;
  if (model.type === 'similarity') {
    const u = px;
    const v = -py;
    const e = model.a * u - model.b * v + model.tE;
    const n = model.b * u + model.a * v + model.tN;
    return localMetersToGcj02(e, n);
  }
  const { h, meanX, meanY, scaleSrc, meanLng, meanLat, scaleDst } = model;
  const x = (px - meanX) / scaleSrc;
  const y = (py - meanY) / scaleSrc;
  const w = h[6] * x + h[7] * y + h[8];
  const u = (h[0] * x + h[1] * y + h[2]) / w;
  const v = (h[3] * x + h[4] * y + h[5]) / w;
  return {
    lng: u / scaleDst + meanLng,
    lat: v / scaleDst + meanLat,
  };
}

/**
 * 构建校园步行距离矩阵 (米)
 */
export async function buildDistanceMatrix(points, options = {}) {
  const { amapWebKey = '', detourFactor = 1.2 } = options;
  const n = points.length;
  const matrix = Array.from({ length: n }, () => Array(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      matrix[i][j] = Math.round(
        haversineMeters(points[i].lng, points[i].lat, points[j].lng, points[j].lat) * detourFactor
      );
    }
  }

  // 1. 若填写了高德 Web 服务 Key，优先查高德官方步行路网
  if (amapWebKey && n >= 2 && n <= 15) {
    try {
      const tasks = [];
      let hitCount = 0;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const origin = `${points[i].lng.toFixed(6)},${points[i].lat.toFixed(6)}`;
          const dest = `${points[j].lng.toFixed(6)},${points[j].lat.toFixed(6)}`;
          const url = `https://restapi.amap.com/v3/direction/walking?origin=${origin}&destination=${dest}&key=${encodeURIComponent(amapWebKey)}`;
          tasks.push(
            fetch(url)
              .then((r) => r.json())
              .then((data) => {
                const dist = Number(data?.route?.paths?.[0]?.distance);
                if (Number.isFinite(dist) && dist > 0) {
                  matrix[i][j] = dist;
                  matrix[j][i] = dist;
                  hitCount++;
                }
              })
          );
        }
      }
      await Promise.all(tasks);
      if (hitCount > 0) return { matrix, source: '高德官方步行路网 API' };
    } catch (_) {
      // ignore and fallback
    }
  }

  // 2. OpenStreetMap 中大南校精细步行路网 (自动完成 GCJ-02 <-> WGS-84 纠偏)
  if (n >= 2 && n <= 40) {
    try {
      const coords = points
        .map((p) => {
          const [wLng, wLat] = gcj02ToWgs84(p.lng, p.lat);
          return `${wLng.toFixed(6)},${wLat.toFixed(6)}`;
        })
        .join(';');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(
        `https://routing.openstreetmap.de/routed-foot/table/v1/driving/${coords}?annotations=distance`,
        { signal: controller.signal }
      );
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.distances) && data.distances.length === n) {
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              const d = data.distances[i][j];
              if (Number.isFinite(d) && d > 0) matrix[i][j] = Math.round(d);
            }
          }
          return { matrix, source: 'OpenStreetMap 康乐园精细步道网' };
        }
      }
    } catch (_) {
      // fallback
    }
  }

  return { matrix, source: `球面距离 × ${detourFactor} 校园步道折算` };
}

/**
 * 求解最佳定向路线 (支持自由顺序 TSP 与 固定顺序 1->2->...->N)
 */
export function solveOptimalRoute(points, distMatrix, mode = 'free') {
  const n = points.length;
  if (n === 0) return { orderedIndices: [], legs: [], totalDistance: 0, baselineDistance: 0 };
  if (n === 1) return { orderedIndices: [0], legs: [], totalDistance: 0, baselineDistance: 0 };

  const startIdx = points.findIndex((p) => p.role === 'start');
  const finishIdx = points.findIndex((p) => p.role === 'finish');

  // 计算按编号顺序走的基准距离 (用于对比 TSP 省了多少米)
  const fixedIndices = buildFixedOrderIndices(points, startIdx, finishIdx);
  const baselineDistance = calcRouteDistance(fixedIndices, distMatrix);

  let orderedIndices = [];
  if (mode === 'fixed') {
    orderedIndices = fixedIndices;
  } else {
    const midIndices = [];
    for (let i = 0; i < n; i++) {
      if (i !== startIdx && i !== finishIdx) midIndices.push(i);
    }
    if (midIndices.length <= 15) {
      orderedIndices = solveHeldKarpPath(midIndices, startIdx, finishIdx, distMatrix);
    } else {
      orderedIndices = solveTwoOptPath(midIndices, startIdx, finishIdx, distMatrix);
    }
  }

  let totalDistance = 0;
  const legs = [];
  for (let k = 0; k < orderedIndices.length - 1; k++) {
    const from = orderedIndices[k];
    const to = orderedIndices[k + 1];
    const dist = distMatrix[from][to];
    totalDistance += dist;
    legs.push({
      step: k + 1,
      fromIndex: from,
      toIndex: to,
      fromPoint: points[from],
      toPoint: points[to],
      distance: dist,
    });
  }

  return { orderedIndices, legs, totalDistance, baselineDistance };
}

function buildFixedOrderIndices(points, startIdx, finishIdx) {
  const controls = points
    .map((p, idx) => ({ p, idx }))
    .filter(({ idx }) => idx !== startIdx && idx !== finishIdx)
    .sort((a, b) => (a.p.seq ?? 999) - (b.p.seq ?? 999));

  const arr = [];
  if (startIdx !== -1) arr.push(startIdx);
  arr.push(...controls.map((c) => c.idx));
  if (finishIdx !== -1 && finishIdx !== startIdx) arr.push(finishIdx);
  return arr;
}

function calcRouteDistance(indices, distMatrix) {
  let sum = 0;
  for (let i = 0; i < indices.length - 1; i++) {
    sum += distMatrix[indices[i]][indices[i + 1]] || 0;
  }
  return sum;
}

function solveHeldKarpPath(midIndices, startIdx, finishIdx, dist) {
  const m = midIndices.length;
  if (m === 0) {
    const res = [];
    if (startIdx !== -1) res.push(startIdx);
    if (finishIdx !== -1 && finishIdx !== startIdx) res.push(finishIdx);
    return res;
  }

  const size = 1 << m;
  const dp = Array.from({ length: size }, () => Array(m).fill(Infinity));
  const parent = Array.from({ length: size }, () => Array(m).fill(-1));

  for (let i = 0; i < m; i++) {
    const realI = midIndices[i];
    dp[1 << i][i] = startIdx !== -1 ? dist[startIdx][realI] : 0;
  }

  for (let mask = 1; mask < size; mask++) {
    for (let last = 0; last < m; last++) {
      if (!(mask & (1 << last))) continue;
      const curCost = dp[mask][last];
      if (curCost === Infinity) continue;

      for (let next = 0; next < m; next++) {
        if (mask & (1 << next)) continue;
        const nextMask = mask | (1 << next);
        const newCost = curCost + dist[midIndices[last]][midIndices[next]];
        if (newCost < dp[nextMask][next]) {
          dp[nextMask][next] = newCost;
          parent[nextMask][next] = last;
        }
      }
    }
  }

  const fullMask = size - 1;
  let bestLast = 0;
  let bestTotal = Infinity;
  for (let last = 0; last < m; last++) {
    const endCost =
      finishIdx !== -1 && finishIdx !== startIdx ? dist[midIndices[last]][finishIdx] : 0;
    const cand = dp[fullMask][last] + endCost;
    if (cand < bestTotal) {
      bestTotal = cand;
      bestLast = last;
    }
  }

  const revMid = [];
  let curMask = fullMask;
  let cur = bestLast;
  while (cur !== -1) {
    revMid.push(midIndices[cur]);
    const prev = parent[curMask][cur];
    curMask ^= 1 << cur;
    cur = prev;
  }
  revMid.reverse();

  const route = [];
  if (startIdx !== -1) route.push(startIdx);
  route.push(...revMid);
  if (finishIdx !== -1 && finishIdx !== startIdx) route.push(finishIdx);
  return route;
}

function solveTwoOptPath(midIndices, startIdx, finishIdx, dist) {
  const unused = new Set(midIndices);
  const midOrder = [];
  let cur = startIdx !== -1 ? startIdx : midIndices[0];
  if (startIdx === -1) {
    midOrder.push(cur);
    unused.delete(cur);
  }
  while (unused.size > 0) {
    let best = -1;
    let bestD = Infinity;
    for (const cand of unused) {
      if (dist[cur][cand] < bestD) {
        bestD = dist[cur][cand];
        best = cand;
      }
    }
    midOrder.push(best);
    unused.delete(best);
    cur = best;
  }

  const route = [];
  if (startIdx !== -1) route.push(startIdx);
  route.push(...midOrder);
  const hasFixedEnd = finishIdx !== -1 && finishIdx !== startIdx;
  if (hasFixedEnd) route.push(finishIdx);

  const lockStart = startIdx !== -1 ? 1 : 0;
  const lockEnd = hasFixedEnd ? route.length - 2 : route.length - 1;

  let improved = true;
  while (improved) {
    improved = false;
    for (let i = lockStart; i < lockEnd; i++) {
      for (let j = i + 1; j <= lockEnd; j++) {
        const before =
          (i > 0 ? dist[route[i - 1]][route[i]] : 0) +
          (j + 1 < route.length ? dist[route[j]][route[j + 1]] : 0);
        const after =
          (i > 0 ? dist[route[i - 1]][route[j]] : 0) +
          (j + 1 < route.length ? dist[route[i]][route[j + 1]] : 0);
        if (after + 1e-6 < before) {
          let l = i,
            r = j;
          while (l < r) {
            [route[l], route[r]] = [route[r], route[l]];
            l++;
            r--;
          }
          improved = true;
        }
      }
    }
  }
  return route;
}

/* ======================================================================
 * 团队定向：多组最优分配（Min-Max 多旅行商）
 * - 必打点 (kind='mandatory')：每个组都要打
 * - 选打点 (kind='optional')：全队只要有一个组打到即可 → 分给某一个组
 * - 每组有自己的配速 pace (分钟/公里)，团队成绩 = 最慢那组回到终点的时间
 * - 目标：最小化 max(各组用时)，并列时再最小化总用时
 * - 支持锁定：point.lockGroup = 组下标，则该选打点固定分给该组
 * 算法：贪心构造 + 局部搜索（单点转移 / 两点互换），每组内部用 Held-Karp 精确解或 2-opt
 * ==================================================================== */
export function solveTeamRoutes(points, distMatrix, groups, options = {}) {
  const { maxIterations = 300, timeBudgetMs = 2500 } = options;
  const G = groups.length;
  const startIdx = points.findIndex((p) => p.role === 'start');
  const finishIdx = points.findIndex((p) => p.role === 'finish');

  const mandatory = [];
  const optional = [];
  points.forEach((p, i) => {
    if (i === startIdx || i === finishIdx) return;
    if (p.kind === 'mandatory') mandatory.push(i);
    else optional.push(i);
  });

  // 同一个点集的最短路线只算一次（与组无关）
  const cache = new Map();
  const routeOf = (optSet) => {
    const key = optSet.slice().sort((a, b) => a - b).join(',');
    let hit = cache.get(key);
    if (!hit) {
      const mids = mandatory.concat(optSet);
      const order =
        mids.length <= 11
          ? solveHeldKarpPath(mids, startIdx, finishIdx, distMatrix)
          : solveTwoOptPath(mids, startIdx, finishIdx, distMatrix);
      hit = { order, distance: calcRouteDistance(order, distMatrix) };
      cache.set(key, hit);
    }
    return hit;
  };
  const minutes = (g, d) => (d / 1000) * (groups[g].pace || 6);

  // 组 → 选打点集合
  const sets = Array.from({ length: G }, () => []);
  const free = [];
  for (const i of optional) {
    const lg = points[i].lockGroup;
    if (Number.isInteger(lg) && lg >= 0 && lg < G) sets[lg].push(i);
    else free.push(i);
  }

  const times = () => sets.map((s, g) => minutes(g, routeOf(s).distance));
  const objective = (ts) => {
    let mx = 0;
    let sum = 0;
    for (const t of ts) {
      if (t > mx) mx = t;
      sum += t;
    }
    return mx * 1000 + sum; // 先比最慢组，再比总和
  };

  // 1) 贪心构造：离起点远的点先分，每次分给"分完以后团队最慢用时最小"的组
  const ref = startIdx !== -1 ? startIdx : finishIdx;
  free.sort((a, b) => (ref === -1 ? 0 : distMatrix[ref][b] - distMatrix[ref][a]));
  for (const i of free) {
    let bestG = 0;
    let bestObj = Infinity;
    for (let g = 0; g < G; g++) {
      sets[g].push(i);
      const obj = objective(times());
      sets[g].pop();
      if (obj < bestObj) {
        bestObj = obj;
        bestG = g;
      }
    }
    sets[bestG].push(i);
  }

  // 2) 局部搜索：首次改进策略
  const freeSet = new Set(free);
  const t0 = Date.now();
  let curTimes = times();
  let curObj = objective(curTimes);
  let iter = 0;
  let improved = true;
  while (improved && iter < maxIterations && Date.now() - t0 < timeBudgetMs) {
    improved = false;
    iter++;

    // 单点转移
    outerMove: for (let g1 = 0; g1 < G; g1++) {
      for (let k = 0; k < sets[g1].length; k++) {
        const i = sets[g1][k];
        if (!freeSet.has(i)) continue;
        for (let g2 = 0; g2 < G; g2++) {
          if (g2 === g1) continue;
          sets[g1].splice(k, 1);
          sets[g2].push(i);
          const ts = curTimes.slice();
          ts[g1] = minutes(g1, routeOf(sets[g1]).distance);
          ts[g2] = minutes(g2, routeOf(sets[g2]).distance);
          const obj = objective(ts);
          if (obj < curObj - 1e-6) {
            curObj = obj;
            curTimes = ts;
            improved = true;
            break outerMove;
          }
          sets[g2].pop();
          sets[g1].splice(k, 0, i);
        }
      }
    }
    if (improved) continue;

    // 两点互换
    outerSwap: for (let g1 = 0; g1 < G; g1++) {
      for (let g2 = g1 + 1; g2 < G; g2++) {
        for (let a = 0; a < sets[g1].length; a++) {
          if (!freeSet.has(sets[g1][a])) continue;
          for (let b = 0; b < sets[g2].length; b++) {
            if (!freeSet.has(sets[g2][b])) continue;
            const ia = sets[g1][a];
            const ib = sets[g2][b];
            sets[g1][a] = ib;
            sets[g2][b] = ia;
            const ts = curTimes.slice();
            ts[g1] = minutes(g1, routeOf(sets[g1]).distance);
            ts[g2] = minutes(g2, routeOf(sets[g2]).distance);
            const obj = objective(ts);
            if (obj < curObj - 1e-6) {
              curObj = obj;
              curTimes = ts;
              improved = true;
              break outerSwap;
            }
            sets[g1][a] = ia;
            sets[g2][b] = ib;
          }
        }
      }
    }
  }

  const results = groups.map((grp, g) => {
    const r = routeOf(sets[g]);
    const legs = [];
    for (let k = 0; k < r.order.length - 1; k++) {
      legs.push({ fromIndex: r.order[k], toIndex: r.order[k + 1], distance: distMatrix[r.order[k]][r.order[k + 1]] });
    }
    return {
      groupIndex: g,
      orderedIndices: r.order,
      legs,
      totalDistance: r.distance,
      minutes: minutes(g, r.distance),
      optionalIndices: sets[g].slice(),
      mandatoryCount: mandatory.length,
    };
  });

  const teamMinutes = Math.max(...results.map((r) => r.minutes));
  return { groups: results, teamMinutes, iterations: iter, evaluated: cache.size };
}
