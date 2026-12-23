/*
 * app.js: liga a tela aos cálculos
 * ------------------------------------------------------------
 *  1. Estado e atalhos
 *  2. Carregar a imagem
 *  3. Recalcular o esquema (em etapas, para o slider ser rápido)
 *  4. Desenhar o esquema na tela
 *  5. Lista de beads
 *  6. Exportar
 *  7. Eventos
 *  8. Início: nome em beads e desenho de exemplo
 */

/* ============ 1. ESTADO ============ */

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('pt-BR');
const MAX_SIDE = 200;             // limite de beads por lado
const RULER = 24;                 // espaço da régua, em pixels

const state = {
  img: null, name: '',            // imagem carregada (ImageData) e nome
  source: null, grid0: null,      // arquivo aberto e grade encontrada nele
  eco: true,                      // preferência de economia da pessoa
  lattice: null,                  // tamanho do pixel original
  region: null, natW: 0, natH: 0, // área útil e seu tamanho original
  w: 0, h: 0, index: null,        // grade atual e cor de origem por célula
  model: null, palette: [],       // resultado de buildModel
  curve: null, curveKey: '',      // opções de economia já calculadas
  choice: null, ref: null,        // opção em uso e imagem de referência
  wanted: null,                   // cores pedidas no slider (null = automático)
  grid: [],                       // resultado: cor MARD (ou null) por célula
  counts: [],                     // resultado: [{ color, n }]
  focus: null,                    // código destacado
  excluded: new Set(),            // códigos que a pessoa não tem
  cell: 20,                       // tamanho de cada bead na tela (zoom)
};

// Lembra o kit e as cores excluídas. Se o navegador bloquear, segue sem isso.
function savePrefs() {
  try { localStorage.beadPrefs = JSON.stringify({ kit: $('kit').value, excluded: [...state.excluded] }); } catch {}
}
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.beadPrefs);
    if ([...$('kit').options].some(o => o.value === p.kit)) $('kit').value = p.kit;
    state.excluded = new Set(p.excluded.filter(c => MARD.some(m => m.code === c)));
  } catch {}
}

/* ============ 2. CARREGAR A IMAGEM ============ */

// A imagem atual está sendo lida pela grade dela?
function gridOn() { return !!state.grid0 && $('useGrid').checked; }

function showSource(text, error = false) {
  $('source').textContent = text;
  $('source').classList.toggle('error', error);
}

async function loadFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const el = new Image();
    el.src = url;
    await el.decode();
    // Celulares limitam o canvas a cerca de 16 milhões de pixels.
    const s = Math.min(1, Math.sqrt(16e6 / (el.naturalWidth * el.naturalHeight)));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.floor(el.naturalWidth * s));
    c.height = Math.max(1, Math.floor(el.naturalHeight * s));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(el, 0, 0, c.width, c.height);
    openImage(ctx.getImageData(0, 0, c.width, c.height), file.name);
  } catch {
    showSource('Não foi possível abrir este arquivo. Tente um PNG, JPG, GIF ou WebP.', true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function openImage(img, name) {
  state.source = img;
  state.name = name;
  state.grid0 = detectGrid(img);
  $('gridBox').hidden = !state.grid0;
  $('useGrid').checked = !!state.grid0;
  prepare();
}

// Define com qual imagem trabalhar e ajusta os controles para ela.
function prepare() {
  const g = $('useGrid').checked ? state.grid0 : null;
  let img = state.source;
  if (g) {
    // Troca o arquivo por uma versão limpa, com 1 pixel por célula. O resto
    // do site (fundo, tamanho, economia) funciona sem saber da diferença.
    img = new ImageData(g.w, g.h);
    g.cells.forEach((c, i) => { if (c) img.data.set([...c, 255], i * 4); });
  }
  state.img = img;
  state.lattice = g ? { p: 1, ox: 0, oy: 0 } : detectLattice(img);
  // Esquema pronto: cada célula é um bead, então não agrupamos nada.
  $('eco').checked = g ? false : state.eco;
  state.curveKey = '';            // imagem nova: recalcular a economia
  state.wanted = null;
  state.focus = null;
  $('mode').value = !g && looksLikePhoto(img, state.lattice) ? 'photo' : 'pixel';
  $('bg').checked = false;
  findRegion();
  useNativeSize();
  rebuild(true);
}

/*
 * Descobre a área útil: tira margens transparentes e, se pedido, o fundo.
 * Faz isso em uma grade reduzida, para ser rápido até em imagens enormes.
 */
function findRegion() {
  const { img, lattice: { p, ox, oy } } = state;
  // A grade pode começar antes da borda, se a imagem foi recortada.
  const x0 = ox ? ox - p : 0, y0 = oy ? oy - p : 0;
  const nw = Math.ceil((img.width - x0) / p), nh = Math.ceil((img.height - y0) / p);
  const full = { x0, y0, x1: x0 + nw * p, y1: y0 + nh * p };

  const s = Math.min(1, 400 / Math.max(nw, nh));
  const w = Math.max(1, Math.round(nw * s)), h = Math.max(1, Math.round(nh * s));
  let cells = sampleGrid(img, full, w, h, $('mode').value);
  if ($('bg').checked) cells = removeBackground(cells, w, h);
  const box = contentBox(cells, w, h) || { x0: 0, y0: 0, x1: w, y1: h };

  // Volta da grade reduzida para pixels do arquivo.
  const kx = nw * p / w, ky = nh * p / h;
  state.region = { x0: x0 + box.x0 * kx, y0: y0 + box.y0 * ky, x1: x0 + box.x1 * kx, y1: y0 + box.y1 * ky };
  state.natW = Math.max(1, Math.round((box.x1 - box.x0) * kx / p));
  state.natH = Math.max(1, Math.round((box.y1 - box.y0) * ky / p));
}

function setLimits(w, h) {
  const clamp = v => Math.max(4, Math.min(MAX_SIDE, Math.round(v) || 4));
  $('maxW').value = $('maxWn').value = clamp(w);
  $('maxH').value = $('maxHn').value = clamp(h);
}

// 1 pixel do desenho = 1 bead, quando couber; senão, um limite razoável.
function useNativeSize() {
  const fits = Math.max(state.natW, state.natH) <= MAX_SIDE;
  if (fits && $('mode').value === 'pixel') setLimits(state.natW, state.natH);
  else if ($('mode').value === 'pixel') setLimits(MAX_SIDE, MAX_SIDE);
  else setLimits(52, 52);
  $('native').disabled = !fits;
}

/* ============ 3. RECALCULAR ============ */

/*
 * Modo econômico: calcula a curva "beads x semelhança" e escolhe o ponto mais
 * barato. A curva só é refeita quando algo que a afeta muda; mexer no slider
 * de semelhança ou nos limites apenas escolhe outro ponto dela.
 */
function economize() {
  const { img, region, natW, natH, palette } = state;
  const maxW = +$('maxW').value, maxH = +$('maxH').value;
  const key = [natW, natH, $('mode').value, $('bg').checked,
    $('kit').value, ...state.excluded].join();
  if (key !== state.curveKey) {
    // Referência: o desenho original, com no máximo 320 pixels de lado.
    const s = Math.min(1, 320 / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * s)), h = Math.max(1, Math.round(natH * s));
    let cells = sampleGrid(img, region, w, h, $('mode').value);
    if ($('bg').checked) cells = removeBackground(cells, w, h);
    state.ref = buildReference(cells, w, h, palette,
      $('mode').value === 'pixel' && Math.max(natW, natH) > MAX_SIDE);
    state.curve = searchSizes(state.ref, MAX_SIDE, MAX_SIDE);
    state.curveKey = key;
  }
  // Imagem estreita demais para os limites: usa a conversão comum.
  const allowed = state.curve.filter(c => c.w <= maxW && c.h <= maxH);
  if (!allowed.length) return null;
  state.choice = cheapest(allowed, $('alike').value / 100);
  return { w: state.choice.w, h: state.choice.h, cells: mergedCells(state.ref, state.choice) };
}

function describeEco(on) {
  const target = +$('alike').value;
  $('alikeOut').textContent = `${target}%`;
  $('ecoField').hidden = $('ecoNote').hidden = !$('eco').checked;
  if (!on) { $('ecoNote').textContent = 'Não há como agrupar mais esta imagem.'; return; }

  const { choice, ref, natW, natH } = state;
  // Quantos beads seriam gastos com 1 bead por pixel do desenho original.
  const filled = ref.ids.reduce((n, id) => n + (id ? 1 : 0), 0);
  const before = Math.round(filled * (natW * natH) / (ref.w * ref.h));
  // Arredonda para baixo: "100%" só aparece quando é idêntico.
  const got = Math.floor(choice.score * 100 + 1e-6);
  let text = `${choice.w} × ${choice.h} beads, ${got}% de semelhança.`;
  // Em imagens grandes sem grade, "1 bead por pixel" não é uma comparação útil.
  if (Math.max(natW, natH) > MAX_SIDE) text += ` São ${fmt(choice.beads)} beads.`;
  else if (choice.beads < before)
    text += ` São ${fmt(choice.beads)} beads em vez de ${fmt(before)} (${Math.floor((1 - choice.beads / before) * 100)}% a menos).`;
  else text += ' Este desenho já está no menor tamanho para essa semelhança.';
  if (got < target) text += ' É o máximo possível para esta imagem nos limites atuais.';
  $('ecoNote').textContent = text;
}

// Etapa pesada: roda quando muda imagem, tamanho, kit ou fundo.
function rebuild(refit = false) {
  const { img, region, natW, natH } = state;
  if (!img) return;

  // a) Paleta disponível = kit escolhido menos as cores que faltam
  const kit = +$('kit').value;
  state.palette = MARD.filter(c => c.kit <= kit && !state.excluded.has(c.code));

  // b) Imagem -> grade de beads, no modo econômico ou no tamanho pedido
  const eco = $('eco').checked ? economize() : null;
  let size = eco, cells = eco && eco.cells;
  if (!eco) {
    size = fitSize(natW, natH, +$('maxW').value, +$('maxH').value);
    cells = sampleGrid(img, region, size.w, size.h, $('mode').value);
    if ($('bg').checked) cells = removeBackground(cells, size.w, size.h);
  }
  const resized = size.w !== state.w || size.h !== state.h;
  state.w = size.w; state.h = size.h;

  // c) Ordem de importância das cores
  const { points, index } = groupColors(cells);
  state.index = index;
  state.model = points.length ? buildModel(points, state.palette) : null;

  // d) Ajusta o alcance do slider ao que a imagem realmente usa
  const max = state.model ? state.model.maxColors : 1;
  $('colors').max = max;
  $('colors').value = Math.min(state.wanted ?? (gridOn() ? max : 24), max);
  $('colors').disabled = max < 2;

  describeSize(size);
  describeEco(!!eco);
  drawBefore();
  applyColors();
  if (refit || resized) zoomFit(); else draw();
}

// Etapa leve: roda a cada movimento do slider de cores.
function applyColors() {
  const k = +$('colors').value;
  const max = +$('colors').max;
  $('colorsOut').textContent = `${k} de ${max}`;

  const tally = new Map();
  if (state.model) {
    const assign = choosePalette(state.model, k);
    state.grid = Array.from(state.index, i => (i < 0 ? null : state.palette[assign[i]]));
    for (const c of state.grid) if (c) tally.set(c, (tally.get(c) || 0) + 1);
  } else state.grid = new Array(state.w * state.h).fill(null);

  state.counts = [...tally].map(([color, n]) => ({ color, n })).sort((a, b) => b.n - a.n);
  if (!state.counts.some(c => c.color.code === state.focus)) state.focus = null;
  renderList();
  drawAfter();
}

function totalBeads() { return state.counts.reduce((s, c) => s + c.n, 0); }

function describeSize({ w, h, scale }) {
  const { lattice, natW, natH } = state;
  if (gridOn()) showSource(`${state.name}: grade de ${state.grid0.w} × ${state.grid0.h} células reconhecida.`);
  else showSource(lattice.p > 1
    ? `${state.name}: desenho de ${natW} × ${natH}, com cada pixel ampliado ${lattice.p} vezes.`
    : `${state.name}: ${natW} × ${natH} pixels.`);

  // Escalas "quebradas" deformam pixel art; avisamos em vez de esconder.
  let note = `Resultado: ${w} × ${h} beads.`;
  if ($('mode').value === 'pixel' && scale) {
    if (scale < 0.999) note += ' Menor que o original: alguns detalhes podem se perder.';
    else if (Math.abs(scale - Math.round(scale)) > 0.001)
      note += ' O aumento não é exato, então alguns pixels ficam mais largos que outros.';
  }
  $('scaleNote').textContent = note;
}

// Agrupa pedidos seguidos em um só, para o slider não travar no celular.
let pending = 0;
function schedule(fn) { cancelAnimationFrame(pending); pending = requestAnimationFrame(fn); }

/* ============ 4. DESENHAR ============ */

// Preto ou branco: o que tiver mais contraste com a cor do bead.
function inkFor(rgb) { return rgbToLab(rgb)[0] > 55 ? '#000' : '#fff'; }

/*
 * Desenha um trecho do esquema. Serve para a tela e para o PNG.
 * (x0, y0) é a posição da primeira célula; [c0,c1) x [r0,r1) é o trecho.
 */
function paint(ctx, { x0, y0, cell, c0, c1, r0, r1, focus }) {
  const { w, grid } = state;
  const showCodes = cell >= 17;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
    const color = grid[r * w + c];
    const x = x0 + c * cell, y = y0 + r * cell;
    if (!color) { // célula vazia: só o pino da placa
      ctx.fillStyle = '#C3D6DD';
      ctx.beginPath();
      ctx.arc(x + cell / 2, y + cell / 2, Math.max(0.6, cell * 0.09), 0, 7);
      ctx.fill();
      continue;
    }
    const dim = focus && color.code !== focus;
    ctx.globalAlpha = dim ? 0.14 : 1;
    ctx.fillStyle = color.hex;
    ctx.fillRect(x, y, cell + 0.5, cell + 0.5);
    if (showCodes && !dim) {
      ctx.fillStyle = inkFor(color.rgb);
      ctx.font = `600 ${cell * (color.code.length > 2 ? 0.4 : 0.47)}px "Familjen Grotesk", sans-serif`;
      ctx.fillText(color.code, x + cell / 2, y + cell / 2 + cell * 0.03);
    }
    ctx.globalAlpha = 1;
  }

  // Linhas: finas em cada bead e fortes a cada 10, para contar sem se perder.
  const line = (every, style, width) => {
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.beginPath();
    const top = y0 + r0 * cell, bottom = y0 + r1 * cell;
    const left = x0 + c0 * cell, right = x0 + c1 * cell;
    for (let c = c0; c <= c1; c++) if (c % every === 0 || c === w) {
      ctx.moveTo(x0 + c * cell, top); ctx.lineTo(x0 + c * cell, bottom);
    }
    for (let r = r0; r <= r1; r++) if (r % every === 0 || r === state.h) {
      ctx.moveTo(left, y0 + r * cell); ctx.lineTo(right, y0 + r * cell);
    }
    ctx.stroke();
  };
  if (cell >= 7) line(1, 'rgba(28,51,77,.22)', 1);
  line(10, '#1C334D', cell >= 14 ? 2 : 1);
}

// Números da régua: 1, 10, 20, 30...
function paintRuler(ctx, { x0, y0, cell, c0, c1, r0, r1, rx, ry }) {
  ctx.fillStyle = '#1C334D';
  ctx.font = '600 11px "Familjen Grotesk", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const every = cell >= 22 ? 5 : 10;
  const show = i => i === 0 || (i + 1) % every === 0;
  // Perto do 1, o próximo número só aparece se houver espaço.
  for (let c = c0; c < c1; c++) if (show(c)) ctx.fillText(c + 1, x0 + (c + 0.5) * cell, ry);
  for (let r = r0; r < r1; r++) if (show(r)) ctx.fillText(r + 1, rx, y0 + (r + 0.5) * cell);
}

/*
 * Na tela, o canvas tem o tamanho da janela e acompanha a rolagem.
 * Assim um esquema de 200 x 200 com zoom não estoura a memória do celular.
 */
function draw() {
  const view = $('view'), canvas = $('canvas'), { w, h, cell } = state;
  const vw = view.clientWidth, vh = view.clientHeight, dpr = Math.min(3, devicePixelRatio || 1);
  if (!vw || !w) return;
  const fullW = RULER + w * cell + 8, fullH = RULER + h * cell + 8;
  $('space').style.width = `${Math.max(vw, fullW)}px`;
  $('space').style.height = `${Math.max(vh, fullH)}px`;
  if (canvas.width !== Math.round(vw * dpr) || canvas.height !== Math.round(vh * dpr)) {
    canvas.width = Math.round(vw * dpr); canvas.height = Math.round(vh * dpr);
    canvas.style.width = `${vw}px`; canvas.style.height = `${vh}px`;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#DDEAEE';
  ctx.fillRect(0, 0, vw, vh);

  // Se sobra espaço, centraliza; senão, segue a rolagem.
  const x0 = RULER + Math.max(0, (vw - fullW) / 2) - view.scrollLeft;
  const y0 = RULER + Math.max(0, (vh - fullH) / 2) - view.scrollTop;
  const part = {
    x0, y0, cell, focus: state.focus,
    c0: Math.max(0, Math.floor((RULER - x0) / cell)), c1: Math.min(w, Math.ceil((vw - x0) / cell)),
    r0: Math.max(0, Math.floor((RULER - y0) / cell)), r1: Math.min(h, Math.ceil((vh - y0) / cell)),
  };
  paint(ctx, part);

  // Régua por cima, presa às bordas.
  const rx = Math.max(0, x0 - RULER), ry = Math.max(0, y0 - RULER);
  ctx.fillStyle = '#DDEAEE';
  ctx.fillRect(0, 0, vw, ry + RULER - 1);
  ctx.fillRect(0, 0, rx + RULER - 1, vh);
  paintRuler(ctx, { ...part, rx: rx + RULER / 2, ry: ry + RULER / 2 });

  $('hint').textContent = state.focus ? `Destacando ${state.focus}. Toque nela de novo para ver tudo.`
    : cell < 17 ? 'Aumente o zoom para ver os códigos em cada bead.' : '';
}

// Miniaturas da comparação: o original e o resultado, no mesmo tamanho.
function drawBefore() {
  let { img, region } = state;
  const c = $('before');
  if (gridOn()) {
    // Mostra o trecho do arquivo original que corresponde às células usadas.
    const g = state.grid0, r = region;
    img = state.source;
    region = { x0: g.x0 + r.x0 * g.px, x1: g.x0 + r.x1 * g.px, y0: g.y0 + r.y0 * g.py, y1: g.y0 + r.y1 * g.py };
  }
  const full = document.createElement('canvas');
  full.width = img.width; full.height = img.height;
  full.getContext('2d').putImageData(img, 0, 0);
  const rw = region.x1 - region.x0, rh = region.y1 - region.y0;
  const s = 480 / Math.max(rw, rh);
  c.width = Math.max(1, Math.round(rw * s)); c.height = Math.max(1, Math.round(rh * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = s < 1; // suaviza só ao reduzir
  ctx.drawImage(full, region.x0, region.y0, rw, rh, 0, 0, c.width, c.height);
}
function drawAfter() {
  const { w, h, grid } = state, c = $('after');
  c.width = w; c.height = h; // 1 pixel por bead; o CSS amplia
  const ctx = c.getContext('2d');
  grid.forEach((color, i) => {
    if (!color) return;
    ctx.fillStyle = color.hex;
    ctx.fillRect(i % w, Math.floor(i / w), 1, 1);
  });
}

function fitCell() {
  const v = $('view');
  return Math.min((v.clientWidth - RULER - 8) / state.w, (v.clientHeight - RULER - 8) / state.h);
}
function zoomFit() {
  state.cell = Math.min(44, fitCell());
  $('view').scrollTo(0, 0);
  draw();
}
// Zoom mantendo parado o ponto (px, py) da janela; por padrão, o centro.
function zoomTo(cell, px, py) {
  const v = $('view'), old = state.cell;
  px ??= v.clientWidth / 2; py ??= v.clientHeight / 2;
  state.cell = Math.max(Math.min(fitCell(), 44), Math.min(56, cell));
  const k = state.cell / old;
  const left = (v.scrollLeft + px - RULER) * k - px + RULER;
  const top = (v.scrollTop + py - RULER) * k - py + RULER;
  draw();                 // primeiro atualiza o tamanho da área de rolagem
  v.scrollTo(left, top);
  draw();
}

/* ============ 5. LISTA ============ */

function renderList() {
  const total = totalBeads(), { w, h, counts } = state;
  const cm = (n, mm) => (n * mm / 10).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  $('summary').innerHTML =
    `${fmt(total)} beads em ${counts.length} ${counts.length === 1 ? 'cor' : 'cores'}`
    + `<span>${cm(w, 2.6)} × ${cm(h, 2.6)} cm com beads de 2,6 mm</span>`;

  $('colorsList').replaceChildren(...counts.map(({ color, n }) => {
    const li = document.createElement('li');
    const pct = (n / total * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
    li.innerHTML = `
      <button type="button" class="pick" data-code="${color.code}" aria-pressed="${state.focus === color.code}">
        <span class="bead" style="--c:${color.hex}"></span>
        <span class="code">${color.code}</span>
        <span class="share">${pct}%</span>
        <span class="qty">${fmt(n)}</span>
      </button>
      <button type="button" class="drop" data-drop="${color.code}" aria-label="Não tenho a cor ${color.code}">Não tenho</button>`;
    return li;
  }));

  $('excluded').hidden = !state.excluded.size;
  $('excludedList').replaceChildren(...[...state.excluded].map(code => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.restore = code;
    b.innerHTML = `<span class="bead" style="--c:${MARD.find(c => c.code === code).hex}"></span>${code}`;
    return b;
  }));
}

/* ============ 6. EXPORTAR ============ */

// Monta uma imagem única: título, esquema com códigos e legenda.
function buildSheet() {
  const { w, h, counts } = state, pad = 40;
  // Mantém a imagem abaixo do limite de 16 milhões de pixels do iPhone.
  let cell = 34, W, H, cols, legendH;
  for (; ; cell--) {
    W = Math.max(760, w * cell + pad * 2);
    cols = Math.floor((W - pad * 2) / 170);
    legendH = Math.ceil(counts.length / cols) * 44;
    H = 70 + pad + h * cell + 40 + legendH + pad;
    if (W * H < 16e6 || cell <= 17) break;
  }
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#1C334D';
  ctx.textBaseline = 'middle';
  ctx.font = '700 28px "Familjen Grotesk", sans-serif';
  ctx.fillText(`${w} × ${h}: ${fmt(totalBeads())} beads, ${counts.length} cores MARD`, pad, 42);

  const x0 = Math.floor((W - w * cell) / 2), y0 = 70 + pad;
  const all = { x0, y0, cell, c0: 0, c1: w, r0: 0, r1: h };
  paint(ctx, all);
  paintRuler(ctx, { ...all, rx: x0 - 16, ry: y0 - 14 });

  ctx.textAlign = 'left';
  counts.forEach(({ color, n }, i) => {
    const x = pad + (i % cols) * 170, y = y0 + h * cell + 40 + Math.floor(i / cols) * 44;
    ctx.fillStyle = color.hex; ctx.fillRect(x, y, 32, 32);
    ctx.strokeStyle = '#1C334D'; ctx.lineWidth = 1; ctx.strokeRect(x, y, 32, 32);
    ctx.fillStyle = '#1C334D';
    ctx.font = '700 20px "Familjen Grotesk", sans-serif'; ctx.fillText(color.code, x + 42, y + 17);
    ctx.font = '400 20px "Familjen Grotesk", sans-serif'; ctx.fillText(fmt(n), x + 94, y + 17);
  });
  return c;
}

// Mostra a confirmação no próprio botão por 2 segundos.
function flash(button, text) {
  button.dataset.label ??= button.textContent;
  button.textContent = text;
  setTimeout(() => { button.textContent = button.dataset.label; }, 2000);
}

function download() {
  buildSheet().toBlob(blob => {
    if (!blob) return flash($('download'), 'Falhou: reduza o tamanho');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.name.replace(/\.[^.]+$/, '')}-${state.w}x${state.h}-mard.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    flash($('download'), 'Esquema baixado');
  });
}

async function copyList() {
  const text = [`${state.w} × ${state.h}, ${fmt(totalBeads())} beads`,
    ...state.counts.map(c => `${c.color.code}: ${c.n}`)].join('\n');
  try { await navigator.clipboard.writeText(text); flash($('copy'), 'Lista copiada'); }
  catch { flash($('copy'), 'O navegador bloqueou a cópia'); }
}

/* ============ 7. EVENTOS ============ */

$('file').addEventListener('change', e => { loadFile(e.target.files[0]); e.target.value = ''; });
document.addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
document.addEventListener('drop', e => {
  e.preventDefault(); $('drop').classList.remove('over'); loadFile(e.dataTransfer.files[0]);
});
document.addEventListener('paste', e => loadFile([...e.clipboardData.files][0]));

$('colors').addEventListener('input', () => {
  state.wanted = +$('colors').value;
  schedule(() => { applyColors(); draw(); });
});

// Slider e campo numérico mostram sempre o mesmo valor.
for (const id of ['maxW', 'maxH']) {
  $(id).addEventListener('input', () => { $(id + 'n').value = $(id).value; schedule(() => rebuild()); });
  $(id + 'n').addEventListener('change', () => { setLimits($('maxWn').value, $('maxHn').value); rebuild(); });
}
$('native').addEventListener('click', () => {
  $('eco').checked = false;
  if (!gridOn()) state.eco = false; // "original" é 1 pixel = 1 bead, sem agrupar
  setLimits(state.natW, state.natH); rebuild();
});
$('eco').addEventListener('change', () => {
  if (!gridOn()) state.eco = $('eco').checked;
  rebuild();
});
$('useGrid').addEventListener('change', prepare);
$('alike').addEventListener('input', () => schedule(() => rebuild()));
document.querySelectorAll('[data-size]').forEach(b =>
  b.addEventListener('click', () => { setLimits(b.dataset.size, b.dataset.size); rebuild(); }));

$('kit').addEventListener('change', () => { savePrefs(); rebuild(); });
$('mode').addEventListener('change', () => { findRegion(); rebuild(); });
$('bg').addEventListener('change', () => {
  // Se estava em tamanho original, continua em tamanho original.
  const wasNative = +$('maxW').value === state.natW && +$('maxH').value === state.natH;
  findRegion();
  if (wasNative) useNativeSize();
  rebuild();
});

$('colorsList').addEventListener('click', e => {
  const pick = e.target.closest('[data-code]'), drop = e.target.closest('[data-drop]');
  if (pick) {
    const code = pick.dataset.code;
    state.focus = state.focus === code ? null : code;
    // Só muda o destaque; não recria a lista, para o foco não se perder.
    document.querySelectorAll('.pick').forEach(b => b.setAttribute('aria-pressed', b.dataset.code === state.focus));
    draw();
  }
  if (drop) { state.excluded.add(drop.dataset.drop); savePrefs(); rebuild(); }
});
$('excludedList').addEventListener('click', e => {
  const b = e.target.closest('[data-restore]');
  if (b) { state.excluded.delete(b.dataset.restore); savePrefs(); rebuild(); }
});

$('zoomIn').addEventListener('click', () => zoomTo(state.cell * 1.5));
$('zoomOut').addEventListener('click', () => zoomTo(state.cell / 1.5));
$('zoomFit').addEventListener('click', zoomFit);
$('view').addEventListener('scroll', draw, { passive: true });
new ResizeObserver(draw).observe($('view'));

// Pinça com dois dedos para dar zoom.
let pinch = null;
const spread = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
$('view').addEventListener('touchstart', e => {
  if (e.touches.length === 2) pinch = { d: spread(e.touches), cell: state.cell };
}, { passive: true });
$('view').addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const box = $('view').getBoundingClientRect(), [a, b] = e.touches;
  zoomTo(pinch.cell * spread(e.touches) / pinch.d,
    (a.clientX + b.clientX) / 2 - box.left, (a.clientY + b.clientY) / 2 - box.top);
}, { passive: false });
$('view').addEventListener('touchend', () => { pinch = null; });

$('download').addEventListener('click', download);
$('copy').addEventListener('click', copyList);

/* ----- Instalação como aplicativo ----- */

// O Android avisa quando a página pode ser instalada; só então o botão aparece.
let installPrompt = null;
addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  $('install').hidden = false;
});
$('install').addEventListener('click', () => {
  installPrompt?.prompt();        // cada aviso só pode ser usado uma vez
  installPrompt = null;
  $('install').hidden = true;
});
addEventListener('appinstalled', () => { $('install').hidden = true; });

// Service worker: guarda o site no aparelho para abrir sem internet.
if ('serviceWorker' in navigator && location.protocol.startsWith('http'))
  navigator.serviceWorker.register('sw.js').catch(() => {});

/* ============ 8. INÍCIO ============ */

// Nome do site montado bead a bead: cada "#" vira um bead.
function buildWordmark() {
  const font = {
    B: ['###.', '#..#', '###.', '#..#', '###.'], E: ['###', '#..', '##.', '#..', '###'],
    A: ['.##.', '#..#', '####', '#..#', '#..#'], D: ['###.', '#..#', '#..#', '#..#', '###.'],
    U: ['#..#', '#..#', '#..#', '#..#', '.##.'], I: ['#', '#', '#', '#', '#'],
    L: ['#..', '#..', '#..', '#..', '###'], R: ['###.', '#..#', '###.', '#.#.', '#..#'],
    ' ': ['.', '.', '.', '.', '.'],
  };
  const hues = ['#C63478', '#F77C31', '#1C9C4F', '#3677D2', '#8854B3']; // E7, A10, B8, C7, D7
  let x = 0, letter = 0, beads = '';
  for (const ch of 'BEAD BUILDER') {
    const rows = font[ch], hue = hues[letter % hues.length];
    if (ch !== ' ') letter++;
    rows.forEach((row, y) => [...row].forEach((v, i) => {
      if (v === '#') beads += `<circle cx="${x + i + 0.5}" cy="${y + 0.5}" r=".32" stroke="${hue}"/>`;
    }));
    x += rows[0].length + 1;
  }
  $('wordmark').innerHTML =
    `<svg viewBox="0 0 ${x - 1} 5" aria-hidden="true" fill="#fff" stroke-width=".3">${beads}</svg>`;
}

// Desenho de exemplo (um cacto florido), para a página já abrir funcionando.
function exampleImage() {
  const art = [
    '.......pp.......',
    '......pyyp......',
    '.......pp.......',
    '......kggk......',
    '.....kgGGdk.....',
    '.kk..kgGGdk.....',
    'kgdk.kgwGdk..kk.',
    'kgdk.kgGGdk.kgdk',
    'kgddkkgGGdk.kgdk',
    '.kgddggGwdkkgddk',
    '..kkkkgGGdggddk.',
    '.....kgGGdkkkk..',
    '.....kgwGdk.....',
    '...kkkkkkkkkk...',
    '...kooooooork...',
    '...kkkkkkkkkk...',
    '....kooooork....',
    '....kooooork....',
    '.....koorrk.....',
    '.....kkkkkk.....',
  ];
  const colors = {
    p: [245, 81, 162], y: [255, 218, 69], k: [28, 51, 77], g: [101, 226, 166], G: [61, 175, 128],
    d: [28, 156, 79], w: [255, 255, 255], o: [247, 124, 49], r: [193, 68, 74],
  };
  const img = new ImageData(16, art.length);
  art.forEach((row, y) => [...row].forEach((ch, x) => {
    if (colors[ch]) img.data.set([...colors[ch], 255], (y * 16 + x) * 4);
  }));
  return img;
}

loadPrefs();
buildWordmark();
openImage(exampleImage(), 'Exemplo');
// Redesenha quando a fonte terminar de carregar, pois o canvas não faz isso só.
document.fonts?.ready.then(draw);
