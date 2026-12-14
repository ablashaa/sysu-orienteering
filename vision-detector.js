/**
 * 定向越野地图 (ISSprOM 1:4000 平整扫描图) 紫红色符号视觉识别引擎
 * - 色彩分离：利用 ISSprOM 紫红叠印层 R>G 且 B>G (min(R,B) - G >> 0) 特性，彻底剥离橙/绿/蓝/棕/灰/黑底图
 * - 空心圆环扇区投票 + 积分图空心核校验：精准识别 ○ 检查点 与 ◎ 双圆终点，自动免疫紫红直线与右下角紫红禁区斜线网格
 * - 三角起点检测 + 紫红连线拓扑追踪：自动沿着图上印制的紫红直线推导 起点△ -> 1 -> 2 -> ... -> 终点◎ 编号顺序！
 */

/**
 * 提取紫红色二值掩码及 3x3 膨胀掩码
 */
export function extractPurpleMask(imageData, width, height, threshold = 22, mode = 'purple', darkThreshold = 90) {
  const data = imageData.data;
  const mask = new Uint8Array(width * height);
  const dark = mode === 'dark';

  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];

    if (dark) {
      // 黑色线路（部分教学图/复印图用黑色笔或黑色印刷画圈）：亮度低且接近中性色
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < darkThreshold && mx - mn < 70) mask[i] = 1;
      continue;
    }

    // 紫红/品红核心特征：红蓝双高、绿色显著偏低
    const minRB = r < b ? r : b;
    const purpleDiff = minRB - g;
    if (purpleDiff >= threshold && Math.abs(r - b) < 105 && r + b > 85) {
      mask[i] = 1;
    }
  }

  // 3x3 形态学膨胀，适应 2px 细圆圈线宽与抗锯齿边缘
  const dilated = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (
        mask[idx] ||
        mask[idx - 1] ||
        mask[idx + 1] ||
        mask[idx - width] ||
        mask[idx + width] ||
        mask[idx - width - 1] ||
        mask[idx - width + 1] ||
        mask[idx + width - 1] ||
        mask[idx + width + 1]
      ) {
        dilated[idx] = 1;
      }
    }
  }

  // 构建二维积分图 (用于 O(1) 校验圆心空白区与剔除大片紫红禁区网格)
  const stride = width + 1;
  const integral = new Uint32Array((width + 1) * (height + 1));
  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const srcRow = (y - 1) * width;
    const curRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += mask[srcRow + (x - 1)];
      integral[curRow + x] = integral[prevRow + x] + rowSum;
    }
  }

  return { mask, dilated, integral, stride, width, height };
}

function rectSum(integral, stride, x1, y1, x2, y2, w, h) {
  const xa = Math.max(0, Math.min(w, Math.round(x1)));
  const ya = Math.max(0, Math.min(h, Math.round(y1)));
  const xb = Math.max(0, Math.min(w, Math.round(x2)));
  const yb = Math.max(0, Math.min(h, Math.round(y2)));
  if (xb <= xa || yb <= ya) return 0;
  return (
    integral[yb * stride + xb] -
    integral[ya * stride + xb] -
    integral[yb * stride + xa] +
    integral[ya * stride + xa]
  );
}

/**
 * 自动识别扫描图上的检查点 ○、终点 ◎、起点 △，并追踪紫红连线自动排序
 */
export function detectOrienteeringControls(canvas, options = {}) {
  const origW = canvas.width;
  const origH = canvas.height;

  // 统一缩放到最大边 ~1400px 进行高速精准检测
  const MAX_DIM = 1400;
  const scale = Math.min(1, MAX_DIM / Math.max(origW, origH));
  const workW = Math.round(origW * scale);
  const workH = Math.round(origH * scale);

  const workCanvas = document.createElement('canvas');
  workCanvas.width = workW;
  workCanvas.height = workH;
  const wCtx = workCanvas.getContext('2d');
  wCtx.drawImage(canvas, 0, 0, workW, workH);
  const imgData = wCtx.getImageData(0, 0, workW, workH);

  // 线路颜色：'purple' 紫红（标准）| 'dark' 黑色 | 'auto' 先紫红、识别不到再试黑色
  const pref = options.courseColor || 'auto';
  const modes = pref === 'auto' ? ['purple', 'dark'] : [pref];
  let best = null;
  for (const mode of modes) {
    const res = detectCore(imgData, workW, workH, scale, mode, options);
    res.mode = mode;
    res.count = res.points.filter((p) => p.role !== 'start').length;
    if (!best || res.count > best.count) best = res;
    if (res.count >= 4) break;
  }
  return best;
}

function detectCore(imgData, workW, workH, scale, mode, options) {
  const isDark = mode === 'dark';
  const purpleThreshold = options.purpleThreshold ?? 22;
  const darkThreshold = options.darkThreshold ?? 60;
  let minR = Math.max(6, Math.round((options.minRadius ?? 14)));
  let maxR = Math.max(minR + 4, Math.round((options.maxRadius ?? 29)));
  // 黑色模式：地图上的黑色小符号（数字、房角、小圆点）很多，只在用户设定半径 -15%~+18% 内搜索
  if (isDark && options.radius) {
    minR = Math.max(6, Math.round(options.radius * 0.85));
    maxR = Math.max(minR + 2, Math.round(options.radius * 1.18));
  }

  const pm = extractPurpleMask(imgData, workW, workH, purpleThreshold, mode, darkThreshold);
  const { mask, dilated, integral, stride } = pm;

  // 预计算 36 个角度方向单位向量 (分为 12 个 30° 扇区，每扇区 3 个采样角)
  const NUM_ANGLES = 36;
  const cosT = new Float32Array(NUM_ANGLES);
  const sinT = new Float32Array(NUM_ANGLES);
  for (let a = 0; a < NUM_ANGLES; a++) {
    const rad = (a * 2 * Math.PI) / NUM_ANGLES;
    cosT[a] = Math.cos(rad);
    sinT[a] = Math.sin(rad);
  }

  const candidates = [];

  // 多尺度扫描圆环
  for (let r = minR; r <= maxR; r += 2) {
    const margin = Math.ceil(r * 1.35) + 2;
    const coreHalf = Math.max(3, Math.floor(r * 0.36));
    const coreArea = (2 * coreHalf) * (2 * coreHalf);
    const maxCorePurple = Math.max(2, Math.floor(coreArea * (isDark ? 0.3 : 0.045)));

    const boxHalf = Math.ceil(r * 1.25);
    const boxArea = (2 * boxHalf) * (2 * boxHalf);
    const maxBoxPurple = Math.floor(boxArea * (isDark ? 0.36 : 0.28)); // 过滤高密度禁区网格/色块

    for (let cy = margin; cy < workH - margin; cy += 2) {
      for (let cx = margin; cx < workW - margin; cx += 2) {
        // 1. O(1) 核心空白校验：ISSprOM 圆心内部绝无紫红线穿过
        const coreHits = rectSum(
          integral,
          stride,
          cx - coreHalf,
          cy - coreHalf,
          cx + coreHalf,
          cy + coreHalf,
          workW,
          workH
        );
        if (coreHits > maxCorePurple) continue;

        // 2. 快速 8 方向初筛：至少命中 3 个方向才进入 36 角精检
        let quickHits = 0;
        for (let q = 0; q < 36; q += 5) {
          const px = Math.round(cx + cosT[q] * r);
          const py = Math.round(cy + sinT[q] * r);
          if (dilated[py * workW + px]) quickHits++;
        }
        if (quickHits < 3) continue;

        // 3. O(1) 邻域总密度上限校验（排除密集紫红网格禁区）
        const boxHits = rectSum(
          integral,
          stride,
          cx - boxHalf,
          cy - boxHalf,
          cx + boxHalf,
          cy + boxHalf,
          workW,
          workH
        );
        if (boxHits > maxBoxPurple) continue;

        // 4. 12 扇区 × 3 角度圆周覆盖度评分
        let angleHits = 0;
        let sectorMask = 0;
        for (let a = 0; a < NUM_ANGLES; a++) {
          const c = cosT[a];
          const s = sinT[a];
          const x0 = Math.round(cx + c * r);
          const y0 = Math.round(cy + s * r);
          const xm = Math.round(cx + c * (r - 1.3));
          const ym = Math.round(cy + s * (r - 1.3));
          const xp = Math.round(cx + c * (r + 1.3));
          const yp = Math.round(cy + s * (r + 1.3));
          if (
            dilated[y0 * workW + x0] ||
            mask[ym * workW + xm] ||
            mask[yp * workW + xp]
          ) {
            angleHits++;
            sectorMask |= 1 << Math.floor(a / 3);
          }
        }

        let sectorCount = 0;
        for (let s = 0; s < 12; s++) {
          if (sectorMask & (1 << s)) sectorCount++;
        }

        // 至少覆盖 12 个扇区中的 8 个（即使圆圈一侧压在蓝色湖面或黑色房墙上也能检出！）
        if (sectorCount < 8 || angleHits < 21) continue;

        // 5. 内部中环 (0.62*r) 检查：区分普通单圈 ○ 与 终点双同心圆 ◎！
        const innerR = r * 0.62;
        let innerAngleHits = 0;
        let innerSectorMask = 0;
        for (let a = 0; a < NUM_ANGLES; a++) {
          const ix = Math.round(cx + cosT[a] * innerR);
          const iy = Math.round(cy + sinT[a] * innerR);
          if (dilated[iy * workW + ix]) {
            innerAngleHits++;
            innerSectorMask |= 1 << Math.floor(a / 3);
          }
        }
        let innerSectors = 0;
        for (let s = 0; s < 12; s++) {
          if (innerSectorMask & (1 << s)) innerSectors++;
        }

        // 6. 圈外侧空白校验 (1.5r)：ISSprOM 打卡圈周围只会有 1~2 条连线和编号数字，
        //    而紫红禁区网格/密集线条在外圈到处都有紫红 → 直接剔除
        const outerR = r * 1.5;
        let outerHits = 0;
        for (let a = 0; a < NUM_ANGLES; a++) {
          const ox = Math.round(cx + cosT[a] * outerR);
          const oy = Math.round(cy + sinT[a] * outerR);
          if (ox < 0 || oy < 0 || ox >= workW || oy >= workH) continue;
          if (mask[oy * workW + ox]) outerHits++;
        }
        if (outerHits > (isDark ? 18 : 9)) continue;
        let thinScore = 0;

        // 7. 黑色模式专用「细线环」校验：圆周上的黑点，内侧和外侧 4.5px 处都必须是浅色
        //    （建筑物、阴影是实心色块，道路边线只会在 2~4 个角度与圆周相交 → 都过不了）
        if (isDark) {
          let thinHits = 0;
          let thinMask = 0;
          for (let a = 0; a < NUM_ANGLES; a++) {
            const c = cosT[a];
            const s = sinT[a];
            let onRing = false;
            for (const dr of [-1.5, 0, 1.5]) {
              const x = Math.round(cx + c * (r + dr));
              const y = Math.round(cy + s * (r + dr));
              if (mask[y * workW + x]) {
                onRing = true;
                break;
              }
            }
            if (!onRing) continue;
            const xi = Math.round(cx + c * (r - 4.5));
            const yi = Math.round(cy + s * (r - 4.5));
            const xo = Math.round(cx + c * (r + 4.5));
            const yo = Math.round(cy + s * (r + 4.5));
            if (xo < 0 || yo < 0 || xo >= workW || yo >= workH) continue;
            if (!mask[yi * workW + xi] && !mask[yo * workW + xo]) {
              thinHits++;
              thinMask |= 1 << Math.floor(a / 3);
            }
          }
          let thinSectors = 0;
          for (let s = 0; s < 12; s++) if (thinMask & (1 << s)) thinSectors++;
          if (thinHits < 24 || thinSectors < 9) continue;
          thinScore = thinHits;
        }

        let role = 'control';
        let score = isDark ? thinScore * 3 + sectorCount * 2 - outerHits : angleHits + sectorCount * 2 - coreHits * 2 - outerHits;

        if (!isDark && innerSectors >= 8 && innerAngleHits >= 19) {
          // 典型的双同心圆 ◎ 终点！
          role = 'finish';
          score += 18;
        } else if (!isDark && innerAngleHits > 8) {
          // 内部杂线过多（可能是数字或斜线禁区边缘伪影），丢弃
          // （黑色模式下圈内本来就有黑色地图细节，不做此校验）
          continue;
        }

        candidates.push({ cx, cy, r, role, score, thin: thinScore });
      }
    }
  }

  // 非极大值抑制 (NMS)：合并同一个圆圈附近的重复响应
  candidates.sort((a, b) => b.score - a.score);
  const accepted = [];
  for (const cand of candidates) {
    let duplicate = false;
    for (const acc of accepted) {
      const dist = Math.hypot(cand.cx - acc.cx, cand.cy - acc.cy);
      if (dist < Math.max(cand.r, acc.r) * 1.8) {
        // 若新候选是双圆 finish 的外圈而之前录入了它的内圈，升级为 finish
        if (cand.role === 'finish' && dist < cand.r * 0.5) {
          acc.role = 'finish';
          acc.r = cand.r;
        }
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      // 伪圆剔除：去掉"落在更强圆圈圆周上"的角度后，候选自己的圆周扇区覆盖仍需 ≥ 8/12
      // （"相邻圈的圈弧 + 编号数字 + 连线"拼成的假圈会被剔除；真实相互重叠的两个圈仍能保留）
      const near = accepted.filter(
        (acc) => Math.hypot(cand.cx - acc.cx, cand.cy - acc.cy) <= cand.r + acc.r + 3
      );
      if (near.length) {
        let ownSectors = 0;
        let sectorMaskOwn = 0;
        for (let a = 0; a < NUM_ANGLES; a++) {
          const px = cand.cx + cosT[a] * cand.r;
          const py = cand.cy + sinT[a] * cand.r;
          const xi = Math.round(px);
          const yi = Math.round(py);
          if (xi < 0 || yi < 0 || xi >= workW || yi >= workH || !dilated[yi * workW + xi]) continue;
          const explained = near.some((acc) => Math.abs(Math.hypot(px - acc.cx, py - acc.cy) - acc.r) < 3.5);
          if (!explained) sectorMaskOwn |= 1 << Math.floor(a / 3);
        }
        for (let s = 0; s < 12; s++) if (sectorMaskOwn & (1 << s)) ownSectors++;
        if (ownSectors < 8) continue;
      }
      accepted.push({ ...cand });
    }
  }

  // ISSprOM 规定同一张图所有打卡圈尺寸相同 → 按得分加权求主半径，剔除尺寸不符的伪圈
  const rVotes = new Map();
  for (const c of accepted) {
    if (c.role !== 'control') continue;
    for (let dr = -2; dr <= 2; dr += 2) rVotes.set(c.r + dr, (rVotes.get(c.r + dr) || 0) + c.score * (dr === 0 ? 1 : 0.5));
  }
  let medianR = Math.round((minR + maxR) / 2);
  let bestVote = -1;
  for (const [rr, v] of rVotes) {
    if (v > bestVote) {
      bestVote = v;
      medianR = rr;
    }
  }
  const tol = Math.max(2.5, medianR * 0.2);
  for (let i = accepted.length - 1; i >= 0; i--) {
    const c = accepted[i];
    const ok =
      c.role === 'finish'
        ? c.r >= medianR * 0.85 && c.r <= medianR * 1.5
        : Math.abs(c.r - medianR) <= tol;
    if (!ok) accepted.splice(i, 1);
  }

  // 相对得分门槛：真实打卡圈圆周几乎完整，零碎拼凑出的伪圈得分明显偏低
  const ctrlScores = accepted.filter((c) => c.role === 'control').map((c) => c.score).sort((a, b) => a - b);
  if (ctrlScores.length >= 3) {
    const medScore = ctrlScores[Math.floor(ctrlScores.length / 2)];
    for (let i = accepted.length - 1; i >= 0; i--) {
      if (accepted[i].role === 'control' && accepted[i].score < medScore * 0.7) accepted.splice(i, 1);
    }
  }

  // 起点正三角形 △ 检测：沿每个圈射出的紫红连线追踪到尽头，尽头处不是圆圈的空心符号即为起点
  // 黑色模式下地图本身的黑色线条太多，自动找起点不可靠 → 交给用户手动点「△ 起点」
  const startTri = isDark ? null : detectStartTriangle(pm, accepted, medianR);
  if (startTri) {
    accepted.unshift(startTri);
  }

  // 只保留最多 1 个 finish (选得分最高的双圆)
  const finishes = accepted.filter((p) => p.role === 'finish');
  if (finishes.length > 1) {
    finishes.sort((a, b) => b.score - a.score);
    for (let i = 1; i < finishes.length; i++) finishes[i].role = 'control';
  }

  // 沿着图上印制的紫红色连接直线自动追踪课程顺序 (起点 -> 1 -> 2 -> ... -> 终点)
  assignSequenceByPurpleLines(pm, accepted, medianR);

  // 映射回原图像素坐标
  const invScale = 1 / scale;
  const points = accepted.map((p, idx) => ({
    id: `pt_${Date.now()}_${idx}`,
    x: Math.round(p.cx * invScale),
    y: Math.round(p.cy * invScale),
    radius: Math.round(p.r * invScale),
    role: p.role, // 'start' | 'control' | 'finish'
    score: p.score,
    thin: p.thin,
    seq: p.seq ?? idx + 1,
    name:
      p.role === 'start'
        ? '起点 △'
        : p.role === 'finish'
        ? '终点 ◎'
        : `${p.seq ?? idx + 1}号点`,
  }));

  return {
    points,
    purpleMaskCanvas: renderPurpleMaskOverlay(mask, workW, workH),
  };
}

/**
 * 检测紫红色正三角形起点 △：
 * 方法：从每个已识别圆圈向外扫描紫红直线射线；若某条紫红射线指向一个未被识别为圆圈的空心紫红几何图形（等边三角形），即定位为起点 △！
 * 若为无连线的积分赛地图，则回退扫描全图空心三角形特征。
 */
function detectStartTriangle(pm, circles, r) {
  const { mask, dilated, integral, stride, width, height } = pm;
  const inside = (x, y, m = 2) => x >= m && y >= m && x < width - m && y < height - m;
  const isP = (x, y) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    return inside(xi, yi, 1) && dilated[yi * width + xi] === 1;
  };

  let best = null;

  for (const c of circles) {
    // 1. 以 1° 精度找出从圆圈射出的紫红连线方向（1.3r~2.6r 段连续为紫红）
    const rayScore = new Float32Array(360);
    for (let deg = 0; deg < 360; deg++) {
      const rad = (deg * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dy = Math.sin(rad);
      let hits = 0;
      let total = 0;
      for (let d = r * 1.3; d <= r * 2.6; d += 1.5) {
        total++;
        if (isP(c.cx + dx * d, c.cy + dy * d)) hits++;
      }
      rayScore[deg] = total ? hits / total : 0;
    }

    // 取局部极大值方向（每条连线一个方向）
    const dirs = [];
    for (let deg = 0; deg < 360; deg++) {
      const s = rayScore[deg];
      if (s < 0.85) continue;
      let isMax = true;
      for (let k = -6; k <= 6; k++) {
        if (k !== 0 && rayScore[(deg + k + 360) % 360] > s) {
          isMax = false;
          break;
        }
      }
      if (isMax && !dirs.some((d) => Math.min(Math.abs(d - deg), 360 - Math.abs(d - deg)) < 10)) dirs.push(deg);
    }

    for (const deg of dirs) {
      // 2. 自适应追踪：沿线前进，每步在法向 ±2px 内重新居中，直到连线断开
      let ux = Math.cos((deg * Math.PI) / 180);
      let uy = Math.sin((deg * Math.PI) / 180);
      let x = c.cx + ux * r * 1.3;
      let y = c.cy + uy * r * 1.3;
      const sx = x;
      const sy = y;
      let gap = 0;
      let endX = x;
      let endY = y;
      for (let step = 0; step < 3000; step++) {
        const nx = x + ux * 1.5;
        const ny = y + uy * 1.5;
        if (!inside(Math.round(nx), Math.round(ny), r)) break;
        let found = false;
        for (const off of [0, 1, -1, 2, -2]) {
          const px = nx - uy * off;
          const py = ny + ux * off;
          if (isP(px, py)) {
            x = px;
            y = py;
            found = true;
            break;
          }
        }
        if (!found) {
          x = nx;
          y = ny;
          gap++;
          if (gap > 3) break;
        } else {
          gap = 0;
          endX = x;
          endY = y;
          // 用累计方向平滑修正，避免被线宽抖动带偏
          const len = Math.hypot(x - sx, y - sy);
          if (len > 20) {
            ux = (x - sx) / len;
            uy = (y - sy) / len;
          }
        }
      }

      // 线尽头附近已有圆圈 → 普通点间连线
      const guessX = endX + ux * r;
      const guessY = endY + uy * r;
      if (circles.some((o) => o !== c && Math.hypot(o.cx - guessX, o.cy - guessY) < o.r * 1.6)) continue;
      if (Math.hypot(guessX - c.cx, guessY - c.cy) < r * 2) continue;

      // 3. 在线尽头之外求紫红像素质心（排除连线本身），迭代 3 次收敛到三角形中心
      let tx = guessX;
      let ty = guessY;
      let count = 0;
      for (let it = 0; it < 3; it++) {
        let sumX = 0;
        let sumY = 0;
        count = 0;
        const R = r * 1.25;
        for (let yy = Math.floor(ty - R); yy <= Math.ceil(ty + R); yy++) {
          for (let xx = Math.floor(tx - R); xx <= Math.ceil(tx + R); xx++) {
            if (!inside(xx, yy, 0) || !mask[yy * width + xx]) continue;
            if (Math.hypot(xx - tx, yy - ty) > R) continue;
            // 排除连线：在线尽头之前、且离线很近的像素
            const along = (xx - endX) * ux + (yy - endY) * uy;
            const perp = Math.abs(-(xx - endX) * uy + (yy - endY) * ux);
            if (along < 1 && perp < 3) continue;
            sumX += xx;
            sumY += yy;
            count++;
          }
        }
        if (count < r) break;
        tx = sumX / count;
        ty = sumY / count;
      }
      if (count < r * 1.5) continue;

      // 4. 校验：中心空白、周边紫红像素量适中（非禁区网格）、在 6 个方向上分布（闭合轮廓）
      const coreHalf = Math.max(2, Math.floor(r * 0.25));
      const corePurple = rectSum(integral, stride, tx - coreHalf, ty - coreHalf, tx + coreHalf, ty + coreHalf, width, height);
      const half = Math.ceil(r * 1.1);
      const boxPurple = rectSum(integral, stride, tx - half, ty - half, tx + half, ty + half, width, height);
      if (corePurple > 3 || boxPurple > half * half * 4 * 0.3) continue;

      let sectorMask = 0;
      for (let a = 0; a < 36; a++) {
        const rad = (a * Math.PI) / 18;
        for (let d = r * 0.4; d <= r * 1.15; d += 1) {
          if (isP(tx + Math.cos(rad) * d, ty + Math.sin(rad) * d)) {
            sectorMask |= 1 << Math.floor(a / 6);
            break;
          }
        }
      }
      let sectors = 0;
      for (let s = 0; s < 6; s++) if (sectorMask & (1 << s)) sectors++;
      if (sectors < 5) continue;

      const score = count + sectors * 10 - corePurple * 5;
      if (!best || score > best.score) {
        best = { cx: Math.round(tx), cy: Math.round(ty), r, role: 'start', score };
      }
    }
  }
  return best;
}

/**
 * 追踪两个符号之间是否存在印制的紫红色直线段，自动还原 1 -> 2 -> ... -> N 固定顺序
 */
function assignSequenceByPurpleLines(pm, points, r) {
  const n = points.length;
  if (n === 0) return;

  const { dilated, width, height } = pm;
  const adj = Array.from({ length: n }, () => []);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const p1 = points[i];
      const p2 = points[j];
      const dx = p2.cx - p1.cx;
      const dy = p2.cy - p1.cy;
      const dist = Math.hypot(dx, dy);
      const trim = r * 1.25;
      if (dist <= trim * 2 + 8) continue;

      let hits = 0;
      let samples = 0;
      const ux = dx / dist;
      const uy = dy / dist;
      const nx = -uy;
      const ny = ux;

      for (let d = trim; d <= dist - trim; d += 2.5) {
        const px = Math.round(p1.cx + ux * d);
        const py = Math.round(p1.cy + uy * d);
        if (px < 2 || px >= width - 2 || py < 2 || py >= height - 2) continue;
        samples++;
        // 允许 ±1.5px 法向容差
        if (
          dilated[py * width + px] ||
          dilated[Math.round(py + ny) * width + Math.round(px + nx)] ||
          dilated[Math.round(py - ny) * width + Math.round(px - nx)]
        ) {
          hits++;
        }
      }

      const ratio = samples > 0 ? hits / samples : 0;
      if (ratio >= 0.68) {
        adj[i].push({ to: j, ratio, dist });
        adj[j].push({ to: i, ratio, dist });
      }
    }
  }

  for (const list of adj) {
    list.sort((a, b) => b.ratio - a.ratio || a.dist - b.dist);
  }

  // 从 start（或度为 1 的端点）开始串联路径
  let head = points.findIndex((p) => p.role === 'start');
  if (head === -1) {
    head = adj.findIndex(( neighbors, idx) => neighbors.length === 1 && points[idx].role !== 'finish');
  }

  const visited = new Set();
  const order = [];
  if (head !== -1) {
    let cur = head;
    while (cur !== -1 && !visited.has(cur)) {
      visited.add(cur);
      order.push(cur);
      const nextEdge = adj[cur].find((e) => !visited.has(e.to));
      cur = nextEdge ? nextEdge.to : -1;
    }
  }

  // 未被连线串上的点按从上到下排序补齐
  const remaining = points
    .map((p, idx) => ({ p, idx }))
    .filter(({ idx }) => !visited.has(idx))
    .sort((a, b) => a.p.cy - b.p.cy || a.p.cx - b.p.cx)
    .map((item) => item.idx);

  const fullOrder = [...order, ...remaining];
  let seqCounter = 1;
  for (const idx of fullOrder) {
    const pt = points[idx];
    if (pt.role === 'start') {
      pt.seq = 0;
    } else if (pt.role === 'finish') {
      pt.seq = 999;
    } else {
      pt.seq = seqCounter++;
    }
  }
}

function renderPurpleMaskOverlay(mask, w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (mask[i]) {
      img.data[p] = 235;
      img.data[p + 1] = 0;
      img.data[p + 2] = 255;
      img.data[p + 3] = 215;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
