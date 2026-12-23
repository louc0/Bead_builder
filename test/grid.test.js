/*
 * Testes do reconhecimento de grade. Para rodar: node --test
 */
const test = require('node:test');
const assert = require('node:assert');
const { detectGrid } = require('../js/grid.js');

const COLORS = [[255, 255, 255], [240, 60, 60], [20, 20, 40], [250, 220, 80], [30, 150, 90]];
const art = (x, y) => COLORS[(x * 7 + y * 13 + x * y * 5) % 17 % 5];

// Desenha cols x rows células de `cell` pixels, com margem e linhas opcionais.
function chart(cols, rows, cell, { margin = 0, line = [150, 150, 150] } = {}) {
  const width = cols * cell + 2 * margin + 1, height = rows * cell + 2 * margin + 1;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < rows * cell + 1; y++) for (let x = 0; x < cols * cell + 1; x++) {
    const onLine = line && (x % cell === 0 || y % cell === 0);
    const c = onLine ? line : art(Math.min(cols - 1, x / cell | 0), Math.min(rows - 1, y / cell | 0));
    data.set([...c, 255], ((y + margin) * width + x + margin) * 4);
  }
  return { width, height, data };
}

test('lê uma célula por bead, com e sem margem', () => {
  for (const margin of [0, 33]) {
    const g = detectGrid(chart(20, 14, 18, { margin }));
    assert.deepEqual([g.w, g.h], [20, 14]);
    g.cells.forEach((c, i) => assert.deepEqual(c, art(i % 20, i / 20 | 0)));
  }
});

test('funciona com linhas pretas e células pequenas', () => {
  const g = detectGrid(chart(30, 25, 8, { line: [0, 0, 0] }));
  assert.deepEqual([g.w, g.h], [30, 25]);
});

test('funciona com esquemas pequenos e alongados', () => {
  for (const [c, r, cell, margin] of [[12, 12, 30, 5], [9, 17, 25, 40], [40, 22, 11, 0]]) {
    const g = detectGrid(chart(c, r, cell, { margin }));
    assert.deepEqual([g.w, g.h], [c, r]);
  }
});

test('pixel art sem linhas não é confundida com grade', () => {
  assert.equal(detectGrid(chart(20, 14, 18, { line: null })), null);
});
