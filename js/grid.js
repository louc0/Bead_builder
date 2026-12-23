/*
 * grid.js: reconhece imagens que já são um esquema com linhas de grade
 * ------------------------------------------------------------
 * Exemplo: um esquema de beads baixado da internet, com linhas separando as
 * células e talvez códigos escritos dentro delas. Nesse caso, cada célula da
 * imagem deve virar exatamente um bead.
 *
 * Etapas:
 *   1. lineProfile: em cada coluna (ou linha), quanto dela parece um traço?
 *   2. fitLines: quais traços estão igualmente espaçados?
 *   3. detectGrid: junta os dois eixos, descarta réguas e lê as cores
 */
// No navegador, estas funções já existem (convert.js). No Node, importamos.
const gridDeps = typeof require !== 'undefined' ? require('./convert.js') : { sampleGrid, rgbToLab, deltaE };

/*
 * Um traço de grade é uma faixa fina mais escura (ou mais clara) que os DOIS
 * lados. A borda entre duas cores não conta: ela só difere de um dos lados.
 * Contamos escuros e claros juntos, porque a mesma linha cinza é "escura" ao
 * lado de células brancas e "clara" ao lado de células pretas.
 * Devolve, por posição, a fração das amostras em que há um traço.
 */
function lineProfile(img, vertical) {
  const { width: W, height: H, data: d } = img;
  const length = vertical ? W : H, across = vertical ? H : W;
  const stride = (vertical ? 1 : W) * 4, jump = (vertical ? W : 1) * 4;
  const step = Math.max(1, Math.floor(across / 500));
  const profile = new Float64Array(length);
  const lum = new Float64Array(length);
  let n = 0;

  for (let a = 0; a < across; a += step, n++) {
    for (let i = 0; i < length; i++) {
      const k = a * jump + i * stride;
      // Pixel transparente conta como branco. Soma vai de 0 a 765.
      lum[i] = d[k + 3] < 128 ? 765 : d[k] + d[k + 1] + d[k + 2];
    }
    for (let i = 1; i < length - 1; i++) {
      // Testa traços de várias espessuras.
      for (const r of [1, 2, 3, 5]) {
        if (i < r || i + r >= length) break;
        const l = lum[i - r] - lum[i], q = lum[i + r] - lum[i];
        if ((l > 24 && q > 24) || (l < -24 && q < -24)) { profile[i]++; break; }
      }
    }
  }
  return profile.map(v => v / n);
}

/*
 * Filtro "top-hat": mantém só o que é mais fino que `size`. Uma fileira de
 * textos forma uma faixa larga no perfil e some; as linhas da grade ficam.
 */
function thinOnly(profile, size) {
  // Mínimo (ou máximo) em uma janela que começa em i + from.
  const slide = (p, from, pick) => p.map((_, i) => {
    let v = null;
    for (let k = i + from; k < i + from + size; k++)
      if (k >= 0 && k < p.length) v = v === null ? p[k] : pick(v, p[k]);
    return v ?? 0;
  });
  const half = Math.floor(size / 2);
  const wide = slide(slide(profile, -half, Math.min), half - size + 1, Math.max);
  return profile.map((v, i) => Math.max(0, v - wide[i]));
}

// Transforma o perfil em uma lista de traços: { x: centro, v: força, width }.
// Do pico mais forte para o mais fraco; cada um leva os vizinhos que tenham
// pelo menos metade da sua força (a espessura do traço).
function findPeaks(profile) {
  const top = profile.reduce((a, b) => Math.max(a, b), 0);
  const min = Math.max(0.12, top * 0.2);
  const used = new Uint8Array(profile.length), peaks = [];
  const order = Array.from(profile.keys()).filter(i => profile[i] >= min)
    .sort((a, b) => profile[b] - profile[a]);
  for (const i of order) {
    if (used[i]) continue;
    let a = i, b = i;
    while (a > 0 && !used[a - 1] && profile[a - 1] >= profile[i] / 2) a--;
    while (b < profile.length - 1 && !used[b + 1] && profile[b + 1] >= profile[i] / 2) b++;
    let sum = 0, mass = 0;
    for (let k = a; k <= b; k++) { sum += (k + 0.5) * profile[k]; mass += profile[k]; }
    // Marca uma folga de 1 pixel, para a cauda do traço não virar outro pico.
    for (let k = Math.max(0, a - 1); k <= Math.min(profile.length - 1, b + 1); k++) used[k] = 1;
    peaks.push({ x: sum / mass, v: profile[i], width: b - a + 1 });
  }
  return peaks.sort((a, b) => a.x - b.x);
}

/*
 * Procura conjuntos de traços com espaçamento constante.
 * Cada par de traços próximos sugere um passo, e cada sugestão recebe uma nota
 * conforme os traços que explica (a mesma ideia do RANSAC, só que testando todos os pares).
 */
function fitLines(rawX, rawY) {
  // Células são quadradas (com 8% de folga): entre as sugestões dos dois
  // eixos, vence o par de passos compatíveis com a maior nota conjunta.
  const pair = size => {
    let best = null;
    const ys = fitPeaks(thinOnly(rawY, size));
    for (const x of fitPeaks(thinOnly(rawX, size))) for (const y of ys) {
      if (Math.abs(x.p / y.p - 1) > 0.08) continue;
      const score = x.score * y.score;
      if (!best || score > best.score) best = { x, y, score };
    }
    return best;
  };
  // Traços de até 4 pixels e, para imagens muito grandes, de até 10.
  const fine = pair(5), bold = pair(11);
  if (!fine || !bold) return fine || bold;
  // Se o traço fino só achou uma linha a cada 5 ou 10, a grade completa é a
  // outra: o passo de um é múltiplo exato do passo do outro.
  const ratio = fine.x.p / bold.x.p;
  return ratio > 1.9 && Math.abs(ratio - Math.round(ratio)) < 0.05 ? bold : fine;
}
function fitPeaks(profile) {
  const peaks = findPeaks(profile);
  if (peaks.length < 5 || peaks.length > 600) return [];
  const found = []; // a melhor sugestão para cada passo diferente

  for (let s = 0; s < peaks.length - 1; s++) for (let t = s + 1; t < Math.min(peaks.length, s + 4); t++) {
    let p = peaks[t].x - peaks[s].x, o = peaks[s].x;
    if (p < 5) continue;

    let hits = [];
    for (let round = 0; round < 4; round++) {
      // Para cada posição da grade, o traço mais próximo dentro da tolerância.
      // Na primeira volta, começa perto do par, pois o passo ainda é impreciso.
      const reach = round === 0 ? 6 : round === 1 ? 25 : Infinity;
      const byIndex = new Map();
      for (const q of peaks) {
        const n = Math.round((q.x - o) / p), err = Math.abs(q.x - o - n * p);
        if (Math.abs(n) > reach || err > Math.max(1.1, p * 0.1)) continue;
        if (!byIndex.has(n) || err < byIndex.get(n).err) byIndex.set(n, { n, err, ...q });
      }
      hits = [...byIndex.values()].sort((a, b) => a.n - b.n);
      if (hits.length < 3) break;
      // Reta de mínimos quadrados: posição = o + p * índice.
      const mn = hits.reduce((a, h) => a + h.n, 0) / hits.length;
      const mx = hits.reduce((a, h) => a + h.x, 0) / hits.length;
      const sxx = hits.reduce((a, h) => a + (h.n - mn) ** 2, 0);
      p = hits.reduce((a, h) => a + (h.n - mn) * (h.x - mx), 0) / sxx;
      o = mx - p * mn;
    }

    // Fica com o maior trecho contínuo (até 3 traços sumidos seguidos).
    let run = [], longest = [];
    for (const h of hits) {
      if (run.length && h.n - run[run.length - 1].n > 4) run = [];
      run.push(h);
      if (run.length > longest.length) longest = run.slice();
    }
    if (longest.length < 5) continue;
    const from = longest[0].n, to = longest[longest.length - 1].n;
    const coverage = longest.length / (to - from + 1);
    const widths = longest.map(h => h.width).sort((a, b) => a - b);
    // Traço grosso demais não é grade: pode ser um padrão xadrez do desenho.
    if (coverage < 0.6 || widths[widths.length >> 1] > Math.max(3, p * 0.34)) continue;
    // Nota = soma das forças x (força média)². A média conta traços ausentes
    // como zero. Isso evita aceitar metade do passo real só porque os códigos
    // escritos no meio das células também formam "traços" fracos.
    const force = longest.reduce((a, h) => a + h.v, 0);
    const score = force * (force / (to - from + 1)) ** 2;
    const fit = { score, p, start: o + from * p, cells: to - from };
    const twin = found.findIndex(f => Math.abs(f.p / p - 1) < 0.03);
    if (twin < 0) found.push(fit);
    else if (score > found[twin].score * 1.02) found[twin] = fit;
  }
  return found;
}

/*
 * Régua numerada: fileira da borda com fundo de uma cor só e textos
 * diferentes em cada célula (1, 2, 3...). Já uma fileira de beads iguais
 * teria o mesmo código repetido, e por isso não é confundida com régua.
 */
function isRuler(img, boxes) {
  const N = 14, marks = [];
  let first = null;
  for (const b of boxes) {
    const [rgb] = gridDeps.sampleGrid(img, b, 1, 1, 'pixel', 0.15);
    if (!rgb) continue;
    const lab = gridDeps.rgbToLab(rgb);
    first ||= lab;
    if (gridDeps.deltaE(first, lab) > 6) return false;
    // Mapa de "tinta": onde o pixel difere do fundo da célula.
    const ink = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const px = Math.floor(b.x0 + (0.14 + 0.72 * (i + 0.5) / N) * (b.x1 - b.x0));
      const py = Math.floor(b.y0 + (0.14 + 0.72 * (j + 0.5) / N) * (b.y1 - b.y0));
      const k = (py * img.width + px) * 4;
      ink.push(Math.abs(img.data[k] - rgb[0]) + Math.abs(img.data[k + 1] - rgb[1])
        + Math.abs(img.data[k + 2] - rgb[2]) > 110);
    }
    if (ink.filter(Boolean).length > N * N * 0.03) marks.push(ink);
  }
  if (marks.length < 3) return false;
  let differ = 0;
  for (let i = 1; i < marks.length; i++)
    if (marks[i].filter((v, k) => v !== marks[i - 1][k]).length > N * N * 0.04) differ++;
  return differ >= (marks.length - 1) * 0.7;
}

/*
 * O JPEG faz a mesma cor variar um pouco de célula para célula. Aqui, tons
 * quase iguais (ΔE < 3) passam a ser um só: o mais frequente.
 */
function mergeSimilar(cells) {
  const tally = new Map();
  for (const c of cells) if (c) {
    const key = c.join();
    const t = tally.get(key) || { rgb: c, n: 0 };
    t.n++; tally.set(key, t);
  }
  const kept = [], to = new Map();
  for (const [key, t] of [...tally].sort((a, b) => b[1].n - a[1].n)) {
    const lab = gridDeps.rgbToLab(t.rgb);
    let same = null, min = 3;
    for (const k of kept) { const e = gridDeps.deltaE(k.lab, lab); if (e < min) { min = e; same = k; } }
    if (!same) { same = { rgb: t.rgb, lab }; kept.push(same); }
    to.set(key, same.rgb);
  }
  return cells.map(c => c && to.get(c.join()));
}

/*
 * Função principal. Devolve null se a imagem não tem grade; senão:
 * { w, h, cells, x0, y0, px, py }, com uma cor por célula e a posição da
 * grade no arquivo original.
 */
function detectGrid(img) {
  const { width: W, height: H } = img;
  if (W < 25 || H < 25) return null;
  const lines = fitLines(lineProfile(img, true), lineProfile(img, false));
  if (!lines) return null;
  const { x, y } = lines;

  let { p: px, start: x0, cells: w } = x;
  let { p: py, start: y0, cells: h } = y;

  // Se a imagem foi cortada rente, falta a linha externa da última célula.
  // Só incluímos essa célula se as linhas do outro eixo chegam até ela.
  const lum = (x, y) => {
    const k = (y * W + x) * 4;
    return img.data[k + 3] < 128 ? 765 : img.data[k] + img.data[k + 1] + img.data[k + 2];
  };
  const strip = (vertical, from) => {
    const [o, p, n, size] = vertical ? [y0, py, h, px] : [x0, px, w, py];
    const limit = vertical ? W : H, along = vertical ? H : W;
    const at = (a, i) => (vertical ? lum(a, i) : lum(i, a));
    let ok = 0;
    for (let i = 1; i < n; i++) {
      const c = Math.floor(o + i * p);
      let hits = 0;
      // Em 8 pontos da faixa: o pixel da linha difere dos dois lados?
      for (let k = 0; k < 8; k++) {
        const a = Math.floor(from + size * (0.2 + 0.6 * k / 7));
        if (a < 0 || a >= limit) return false;
        for (const q of [c - 1, c, c + 1]) {
          if (q < 3 || q + 3 >= along) continue;
          const v = at(a, q);
          if (Math.abs(v - at(a, q - 3)) > 24 && Math.abs(v - at(a, q + 3)) > 24) { hits++; break; }
        }
      }
      if (hits >= 5) ok++;
    }
    return ok >= (n - 1) * 0.4;
  };
  // Repete enquanto houver espaço e as linhas continuarem.
  while (x0 > px * 0.7 && strip(true, x0 - px)) { x0 -= px; w++; }
  while (W - x0 - w * px > px * 0.7 && strip(true, x0 + w * px)) w++;
  while (y0 > py * 0.7 && strip(false, y0 - py)) { y0 -= py; h++; }
  while (H - y0 - h * py > py * 0.7 && strip(false, y0 + h * py)) h++;

  // Tira as réguas numeradas das quatro bordas.
  const box = (c, r) => ({ x0: x0 + c * px, y0: y0 + r * py, x1: x0 + (c + 1) * px, y1: y0 + (r + 1) * py });
  const row = r => Array.from({ length: w }, (_, c) => box(c, r));
  const col = c => Array.from({ length: h }, (_, r) => box(c, r));
  const left = isRuler(img, col(0)), right = isRuler(img, col(w - 1));
  const top = isRuler(img, row(0)), bottom = isRuler(img, row(h - 1));
  if (left) { x0 += px; w--; }
  if (right) w--;
  if (top) { y0 += py; h--; }
  if (bottom) h--;
  if (w < 4 || h < 4) return null;

  // Lê só o miolo de cada célula (as linhas ficam de fora). A cor que mais
  // aparece é o fundo da célula; o código escrito ocupa menos área.
  const region = { x0, y0, x1: x0 + w * px, y1: y0 + h * py };
  const cells = mergeSimilar(gridDeps.sampleGrid(img, region, w, h, 'pixel', 0.17));
  return { w, h, cells, x0, y0, px, py };
}

if (typeof module !== 'undefined') module.exports = { detectGrid };
