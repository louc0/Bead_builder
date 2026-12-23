/*
 * convert.js: toda a "matemática" da conversão
 * ------------------------------------------------------------
 * Nada aqui mexe na tela. As funções recebem pixels e devolvem números,
 * o que permite testá-las separadamente (veja test/convert.test.js).
 *
 * Caminho dos dados:
 *   pixels -> detectLattice -> sampleGrid -> removeBackground
 *          -> groupColors -> buildModel -> choosePalette -> esquema
 */

/* ============ 1. ESPAÇOS DE COR ============ */

// Valor sRGB (0 a 255) para luz linear (0 a 1), pré-calculado para ser rápido.
const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

// Caminho inverso: luz linear para sRGB.
function toSrgb(v) {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}

// RGB para CIELAB (iluminante D65).
// No LAB, a distância entre duas cores se parece com a diferença que o olho vê.
function rgbToLab([r, g, b]) {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const f = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = f(0.2126729 * R + 0.7151522 * G + 0.0721750 * B);
  const z = f((0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// CIEDE2000: a fórmula padrão de diferença perceptual entre cores (ΔE).
// Leitura prática: abaixo de 2 quase não se nota; acima de 10 é bem visível.
function deltaE([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, P7 = 25 ** 7;

  // Ajuste do eixo "a", que melhora o resultado perto dos cinzas.
  const cm7 = ((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(cm7 / (cm7 + P7)));
  const A1 = a1 * (1 + G), A2 = a2 * (1 + G);

  // Croma (C) e matiz (h) de cada cor.
  const C1 = Math.hypot(A1, b1), C2 = Math.hypot(A2, b2);
  const hue = (a, b) => (a || b ? (Math.atan2(b, a) / rad + 360) % 360 : 0);
  const h1 = hue(A1, b1), h2 = hue(A2, b2);

  // Diferenças de luminosidade, croma e matiz.
  const gray = C1 * C2 === 0;
  let dh = gray ? 0 : h2 - h1;
  if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  const dL = L2 - L1, dC = C2 - C1;
  const dH = 2 * Math.sqrt(C1 * C2) * Math.sin(dh / 2 * rad);

  // Médias usadas nos pesos.
  const L = (L1 + L2) / 2, C = (C1 + C2) / 2;
  let h = h1 + h2;
  if (!gray) h = Math.abs(h1 - h2) <= 180 ? h / 2 : (h < 360 ? h + 360 : h - 360) / 2;

  // Pesos que imitam a sensibilidade do olho em cada região de cor.
  const T = 1 - 0.17 * Math.cos((h - 30) * rad) + 0.24 * Math.cos(2 * h * rad)
    + 0.32 * Math.cos((3 * h + 6) * rad) - 0.20 * Math.cos((4 * h - 63) * rad);
  const SL = 1 + 0.015 * (L - 50) ** 2 / Math.sqrt(20 + (L - 50) ** 2);
  const SC = 1 + 0.045 * C, SH = 1 + 0.015 * C * T;
  const C7 = C ** 7;
  const RT = -2 * Math.sqrt(C7 / (C7 + P7))
    * Math.sin(60 * Math.exp(-(((h - 275) / 25) ** 2)) * rad);

  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2
    + RT * (dC / SC) * (dH / SH));
}

/* ============ 2. DESCOBRIR O PIXEL ORIGINAL ============ */

/*
 * Pixel art costuma ser publicada ampliada: um desenho de 16x16 vira um PNG
 * de 512x512, e cada "pixel" do desenho ocupa 32x32 pixels do arquivo.
 *
 * Para achar esse tamanho, contamos em que colunas e linhas a cor muda.
 * Se (quase) todas as mudanças caem em múltiplos de 32, o pixel mede 32.
 *
 * img = { width, height, data } no formato ImageData (RGBA)
 * Devolve { p, ox, oy }: tamanho do pixel e deslocamento da grade.
 */
function detectLattice(img) {
  const { width: W, height: H, data: d } = img;
  const cols = new Float64Array(W), rows = new Float64Array(H);

  // Tamanho da mudança de cor entre dois pixels vizinhos.
  const jump = (i, j) =>
    Math.abs(d[i] - d[j]) + Math.abs(d[i + 1] - d[j + 1])
    + Math.abs(d[i + 2] - d[j + 2]) + Math.abs(d[i + 3] - d[j + 3]);

  // Percorre uma linha (ou coluna) e anota onde há bordas.
  // O JPEG espalha cada borda por 2 ou 3 pixels; por isso só contamos o ponto
  // de maior mudança em cada trecho. Mudanças abaixo de 60 são ruído.
  const scan = (hist, start, stride, length) => {
    let prev = 0, cur = jump(start + stride, start);
    for (let i = 1; i < length; i++) {
      const next = i + 1 < length ? jump(start + (i + 1) * stride, start + i * stride) : 0;
      if (cur > 60 && cur >= prev && cur > next) hist[i]++;
      prev = cur; cur = next;
    }
  };

  // Em imagens grandes, olhar uma amostra das linhas já basta.
  const sy = Math.max(1, Math.floor(H / 700)), sx = Math.max(1, Math.floor(W / 700));
  if (W > 1) for (let y = 0; y < H; y += sy) scan(cols, y * W * 4, 4, W);
  if (H > 1) for (let x = 0; x < W; x += sx) scan(rows, x * 4, W * 4, H);

  // Com poucas bordas, um encaixe pode ser coincidência: melhor não arriscar.
  const sum = hist => hist.reduce((a, b) => a + b, 0);
  const none = { p: 1, ox: 0, oy: 0 };
  const totalX = sum(cols), totalY = sum(rows);
  if (totalX < 24 || totalY < 24) return none;

  // Para um tamanho p: que fração das bordas cai na grade, e com qual desvio?
  // A partir de p = 6, aceitamos bordas deslocadas em 1 pixel (efeito do JPEG).
  const fit = (hist, total, p) => {
    const bins = new Float64Array(p);
    hist.forEach((v, i) => { bins[i % p] += v; });
    let offset = 0;
    bins.forEach((v, i) => { if (v > bins[offset]) offset = i; });
    let hits = bins[offset];
    if (p >= 6) hits += bins[(offset + 1) % p] + bins[(offset + p - 1) % p];
    return { share: hits / total, offset };
  };

  // Do maior para o menor: o primeiro que explica 97% das bordas vence.
  for (let p = Math.min(128, Math.floor(Math.min(W, H) / 4)); p >= 2; p--) {
    const x = fit(cols, totalX, p), y = fit(rows, totalY, p);
    if (x.share >= 0.97 && y.share >= 0.97) return { p, ox: x.offset, oy: y.offset };
  }
  return none;
}

// Parece foto? Sim, se não tem grade e usa muitas cores diferentes.
function looksLikePhoto(img, lattice) {
  if (lattice.p > 1) return false;
  const seen = new Set(), n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / 20000));
  for (let i = 0; i < n; i += step) {
    const k = i * 4;
    seen.add((img.data[k] << 16) | (img.data[k + 1] << 8) | img.data[k + 2]);
  }
  return seen.size > 256;
}

/* ============ 3. IMAGEM -> GRADE DE BEADS ============ */

/*
 * Divide a região em w x h células e escolhe uma cor para cada uma.
 *   mode 'pixel': cor predominante da célula (mantém o contorno nítido)
 *   mode 'photo': média da célula (mantém os degradês suaves)
 * Devolve uma lista com [r,g,b], ou null onde é transparente.
 */
function sampleGrid(img, region, w, h, mode) {
  const { width: W, height: H, data: d } = img;
  const cw = (region.x1 - region.x0) / w, ch = (region.y1 - region.y0) / h;
  // No máximo 12x12 amostras por célula: suficiente e rápido no celular.
  const nx = Math.max(1, Math.min(12, Math.floor(cw)));
  const ny = Math.max(1, Math.min(12, Math.floor(ch)));
  const cells = new Array(w * h);

  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const groups = []; // grupos de cores parecidas: { n, r, g, b }
    let solid = 0, total = 0, R = 0, G = 0, B = 0;

    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      // Centro de cada subdivisão da célula.
      const px = Math.floor(region.x0 + (x + (i + 0.5) / nx) * cw);
      const py = Math.floor(region.y0 + (y + (j + 0.5) / ny) * ch);
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      total++;
      const k = (py * W + px) * 4;
      if (d[k + 3] < 128) continue; // transparente: não vira bead
      solid++;
      const r = d[k], g = d[k + 1], b = d[k + 2];

      if (mode === 'photo') {
        // Média em luz linear: em sRGB direto o resultado sairia escuro.
        R += LINEAR[r]; G += LINEAR[g]; B += LINEAR[b];
      } else {
        // Junta a um grupo parecido ou cria um novo.
        const near = groups.find(q =>
          (q.r / q.n - r) ** 2 + (q.g / q.n - g) ** 2 + (q.b / q.n - b) ** 2 < 600);
        if (near) { near.n++; near.r += r; near.g += g; near.b += b; }
        else groups.push({ n: 1, r, g, b });
      }
    }

    // Se mais da metade é transparente, a célula fica sem bead.
    if (!total || solid * 2 < total) { cells[y * w + x] = null; continue; }
    if (mode === 'photo') {
      cells[y * w + x] = [R, G, B].map(v => toSrgb(v / solid));
    } else {
      const top = groups.reduce((a, b) => (b.n > a.n ? b : a));
      cells[y * w + x] = [top.r, top.g, top.b].map(v => Math.round(v / top.n));
    }
  }
  return cells;
}

/*
 * Apaga o fundo: descobre a cor mais comum na borda e "derrama" a partir
 * das bordas, como o balde de tinta. Áreas internas da mesma cor (o branco
 * dos olhos, por exemplo) ficam intactas porque não tocam a borda.
 */
function removeBackground(cells, w, h) {
  const border = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);

  // Voto: qual cor aparece mais na borda? (tons próximos votam juntos)
  const votes = new Map();
  for (const i of border) if (cells[i]) {
    const key = cells[i].map(v => v >> 4).join();
    const v = votes.get(key) || { n: 0, rgb: cells[i] };
    v.n++; votes.set(key, v);
  }
  if (!votes.size) return cells;
  const bg = rgbToLab([...votes.values()].reduce((a, b) => (b.n > a.n ? b : a)).rgb);

  const out = cells.slice(), stack = border.slice(), seen = new Uint8Array(w * h);
  while (stack.length) {
    const i = stack.pop();
    if (seen[i]) continue;
    seen[i] = 1;
    // Para em qualquer cor que não seja a do fundo.
    if (cells[i] && deltaE(rgbToLab(cells[i]), bg) > 6) continue;
    out[i] = null;
    const x = i % w;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (i >= w) stack.push(i - w);
    if (i < w * (h - 1)) stack.push(i + w);
  }
  return out;
}

// Menor retângulo que contém todos os beads (null se não há nenhum).
function contentBox(cells, w, h) {
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  cells.forEach((c, i) => {
    if (!c) return;
    const x = i % w, y = (i - x) / w;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
  });
  return x1 ? { x0, y0, x1, y1 } : null;
}

// Maior tamanho que cabe nos limites sem distorcer o desenho.
function fitSize(natW, natH, maxW, maxH) {
  const s = Math.min(maxW / natW, maxH / natH);
  return {
    w: Math.max(1, Math.min(maxW, Math.round(natW * s))),
    h: Math.max(1, Math.min(maxH, Math.round(natH * s))),
    scale: s,
  };
}

/* ============ 4. CORES DA IMAGEM -> CORES MARD ============ */

/*
 * Junta células de mesma cor, para não repetir contas.
 * Se houver cores demais (fotos), arredonda aos poucos até caber em `limit`.
 */
function groupColors(cells, limit = 2048) {
  for (let shift = 0; ; shift++) {
    const map = new Map(), index = new Int32Array(cells.length).fill(-1), points = [];
    cells.forEach((c, i) => {
      if (!c) return;
      const key = ((c[0] >> shift) << 16) | ((c[1] >> shift) << 8) | (c[2] >> shift);
      let id = map.get(key);
      if (id === undefined) { id = points.length; map.set(key, id); points.push({ n: 0, sum: [0, 0, 0] }); }
      const p = points[id];
      p.n++; c.forEach((v, k) => { p.sum[k] += v; });
      index[i] = id;
    });
    if (points.length <= limit || shift === 5) {
      points.forEach(p => { p.lab = rgbToLab(p.sum.map(v => Math.round(v / p.n))); });
      return { points, index };
    }
  }
}

/*
 * Prepara a escolha de cores para uma imagem.
 *
 * É um problema de k-medoides: escolher k cores da paleta que minimizem
 *     soma( quantidade de beads x ΔE² )
 * com a restrição de que os "centros" sejam cores MARD que existem.
 *
 * Aqui fazemos a eliminação para trás (backward elimination): começamos com
 * a melhor cor para cada ponto e retiramos, uma a uma, a cor cuja saída
 * menos piora o total. Guardamos a ordem, e o slider responde na hora.
 */
function buildModel(points, palette) {
  const n = points.length, m = palette.length;
  const labs = palette.map(c => rgbToLab(c.rgb));

  // cost[i*m + j] = custo de pintar o ponto i com a cor j.
  const cost = new Float64Array(n * m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++)
    cost[i * m + j] = points[i].n * deltaE(points[i].lab, labs[j]) ** 2;

  // Sem limite de cores: cada ponto fica com a cor mais próxima.
  const start = new Set();
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let j = 1; j < m; j++) if (cost[i * m + j] < cost[i * m + best]) best = j;
    start.add(best);
  }

  // Eliminação para trás.
  let alive = [...start];
  const removed = [];
  while (alive.length > 1) {
    const loss = new Float64Array(m);
    for (let i = 0; i < n; i++) {
      // Melhor e segunda melhor opção: a diferença é o que se perde
      // se a melhor for retirada.
      let b1 = Infinity, b2 = Infinity, who = -1;
      for (const j of alive) {
        const c = cost[i * m + j];
        if (c < b1) { b2 = b1; b1 = c; who = j; } else if (c < b2) b2 = c;
      }
      loss[who] += b2 - b1;
    }
    const out = alive.reduce((a, b) => (loss[b] < loss[a] ? b : a));
    removed.push(out);
    alive = alive.filter(j => j !== out);
  }
  // Da cor mais importante para a menos importante.
  const ranking = [...alive, ...removed.reverse()];
  return { n, m, cost, ranking, maxColors: ranking.length };
}

/*
 * Escolhe até k cores e diz qual cor cada ponto recebe.
 * Depois da eliminação, um refinamento troca cada cor escolhida por outra da
 * paleta inteira, se essa outra representar melhor o grupo de pontos dela.
 */
function choosePalette(model, k) {
  const { n, m, cost, ranking } = model;
  const chosen = ranking.slice(0, Math.max(1, k));
  const assign = new Int32Array(n);

  const reassign = () => {
    for (let i = 0; i < n; i++) {
      let best = chosen[0];
      for (const j of chosen) if (cost[i * m + j] < cost[i * m + best]) best = j;
      assign[i] = best;
    }
  };
  reassign();

  // Só faz sentido refinar quando alguma cor foi cortada.
  for (let round = 0; round < 8 && k < ranking.length; round++) {
    // sums[c*m + j] = custo do grupo c se ele usasse a cor j.
    const sums = new Float64Array(chosen.length * m);
    const slot = new Map(chosen.map((j, c) => [j, c]));
    for (let i = 0; i < n; i++) {
      const c = slot.get(assign[i]) * m;
      for (let j = 0; j < m; j++) sums[c + j] += cost[i * m + j];
    }
    let changed = false;
    for (let c = 0; c < chosen.length; c++) {
      let best = chosen[c];
      for (let j = 0; j < m; j++)
        if (sums[c * m + j] < sums[c * m + best] - 1e-9 && !chosen.includes(j)) best = j;
      if (best !== chosen[c]) { chosen[c] = best; changed = true; }
    }
    if (!changed) break;
    reassign();
  }
  return assign;
}

if (typeof module !== 'undefined') {
  module.exports = {
    rgbToLab, deltaE, detectLattice, looksLikePhoto, sampleGrid,
    removeBackground, contentBox, fitSize, groupColors, buildModel, choosePalette,
  };
}
