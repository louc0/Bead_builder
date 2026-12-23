/*
 * Testes da conversão. Para rodar: node --test
 */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../js/convert.js');
const { MARD, MARD_ROWS } = require('../js/palette.js');

// Cria uma imagem RGBA a partir de uma função (x, y) -> [r, g, b, a].
function image(width, height, fn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set(fn(x, y), (y * width + x) * 4);
  return { width, height, data };
}
// Desenho pseudoaleatório, porém repetível, com 4 cores bem diferentes.
const COLORS = [[255, 0, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255], [0, 0, 0, 255]];
const art = (x, y) => COLORS[(x * 7 + y * 13 + x * y * 5) % 11 % 4];

test('paleta tem 291 cores e os kits fecham', () => {
  assert.equal(new Set(MARD_ROWS.map(r => r[0])).size, 291);
  for (const k of [72, 96, 120, 144, 221, 291])
    assert.equal(MARD_ROWS.filter(r => r[2] <= k).length, k);
});

test('CIEDE2000 bate com os valores de referência de Sharma (2005)', () => {
  const refs = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, -1, 2], [50, 0, 0], 2.3669],
    [[50, 2.49, -0.001], [50, -2.49, 0.0011], 7.2195],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[50, 2.5, 0], [56, -27, -3], 31.9030],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[6.7747, -0.2908, -2.4247], [5.8714, -0.0985, -2.2286], 0.6377],
    [[2.0776, 0.0795, -1.1350], [0.9033, -0.0636, -0.5514], 0.9082],
  ];
  for (const [a, b, e] of refs) assert.ok(Math.abs(C.deltaE(a, b) - e) < 1e-4, `${C.deltaE(a, b)} != ${e}`);
});

test('acha o pixel original, inclusive com imagem recortada', () => {
  assert.deepEqual(C.detectLattice(image(160, 160, (x, y) => art(x / 10 | 0, y / 10 | 0))), { p: 10, ox: 0, oy: 0 });
  assert.deepEqual(C.detectLattice(image(150, 150, (x, y) => art((x + 7) / 10 | 0, (y + 4) / 10 | 0))), { p: 10, ox: 3, oy: 6 });
  assert.equal(C.detectLattice(image(16, 16, art)).p, 1);
});

test('não inventa grade em imagem com ruído', () => {
  let seed = 1;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const noisy = image(300, 200, x => [x * 0.8 + rnd() * 40, 120 + rnd() * 40, 90 + rnd() * 40, 255]);
  assert.equal(C.detectLattice(noisy).p, 1);
});

test('reduzir ao pixel original recupera o desenho exato', () => {
  const img = image(160, 120, (x, y) => art(x / 10 | 0, y / 10 | 0));
  const cells = C.sampleGrid(img, { x0: 0, y0: 0, x1: 160, y1: 120 }, 16, 12, 'pixel');
  cells.forEach((c, i) => assert.deepEqual(c, art(i % 16, i / 16 | 0).slice(0, 3)));
});

test('cada cor MARD é convertida nela mesma', () => {
  const { points, index } = C.groupColors(MARD.map(c => c.rgb));
  const model = C.buildModel(points, MARD);
  const a = C.choosePalette(model, model.maxColors);
  MARD.forEach((c, i) => assert.equal(MARD[a[index[i]]].hex, c.hex));
});

test('nunca passa do limite de cores e o erro não aumenta com mais cores', () => {
  const cells = Array.from({ length: 900 }, (_, i) => [i * 37 % 256, i * 91 % 256, i * 53 % 256]);
  const { points } = C.groupColors(cells);
  const model = C.buildModel(points, MARD);
  let last = Infinity;
  for (const k of [1, 2, 5, 10, 20, 40, model.maxColors]) {
    const a = C.choosePalette(model, k);
    assert.ok(new Set(a).size <= k);
    const err = a.reduce((s, j, i) => s + model.cost[i * model.m + j], 0);
    assert.ok(err <= last); last = err;
  }
});

test('remover fundo preserva a mesma cor cercada pelo desenho', () => {
  const W = [255, 255, 255], K = [0, 0, 0];
  const g = [W, W, W, W, W, W, K, K, K, W, W, K, W, K, W, W, K, K, K, W, W, W, W, W, W];
  const out = C.removeBackground(g, 5, 5);
  assert.equal(out.filter(Boolean).length, 9);
  assert.deepEqual(out[12], W);
  assert.deepEqual(C.contentBox(out, 5, 5), { x0: 1, y0: 1, x1: 4, y1: 4 });
});

test('o tamanho final respeita os dois limites', () => {
  const s = C.fitSize(32, 16, 50, 20);
  assert.deepEqual([s.w, s.h], [40, 20]);
});

// Atalho: imagem -> referência, 1 pixel por célula.
const reference = img => C.buildReference(
  C.sampleGrid(img, { x0: 0, y0: 0, x1: img.width, y1: img.height }, img.width, img.height, 'pixel'),
  img.width, img.height, MARD);

test('economia: junta blocos iguais sem perder nada', () => {
  // Blocos de 3x3 deslocados: a grade certa começa 1 pixel antes da imagem.
  const ref = reference(image(47, 47, (x, y) => art((x + 1) / 3 | 0, (y + 1) / 3 | 0)));
  const best = C.cheapest(C.searchSizes(ref, 200, 200), 1);
  assert.deepEqual([best.w, best.h, best.score], [16, 16, 1]);
  C.mergedCells(ref, best).forEach((c, i) => assert.deepEqual(c, art(i % 16, i / 16 | 0).slice(0, 3)));
});

test('economia: acha blocos de tamanho quebrado', () => {
  const ref = reference(image(125, 125, (x, y) => art((x + 0.5) / 6.25 | 0, (y + 0.5) / 6.25 | 0)));
  const best = C.cheapest(C.searchSizes(ref, 200, 200), 0.99);
  assert.deepEqual([best.w, best.h], [20, 20]);
});

test('economia: menos semelhança nunca gasta mais beads, e respeita limites', () => {
  const ref = reference(image(40, 30, art));
  const curve = C.searchSizes(ref, 200, 200);
  let last = Infinity;
  for (const t of [1, 0.9, 0.8, 0.7, 0.5]) {
    const b = C.cheapest(curve, t);
    assert.ok(b.score >= t - 1e-9 && b.beads <= last); last = b.beads;
  }
  C.searchSizes(ref, 20, 12).forEach(c => assert.ok(c.w <= 20 && c.h <= 12));
});
