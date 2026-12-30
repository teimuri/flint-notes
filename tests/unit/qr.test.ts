import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { qrCode } from '../../obsidian-plugin/src/setup/qr';

it('has the shape of a QR code in every size', () => {
  for (const [length, size] of [[1, 21], [17, 21], [18, 25], [32, 25], [53, 29], [78, 33], [106, 37], [134, 41]] as const) {
    const grid = qrCode('x'.repeat(length));
    expect([grid.length, grid[0]!.length]).toEqual([size, size]);
    expect(grid[0]!.slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
  }
  expect(() => qrCode('x'.repeat(135))).toThrow('too long');
  // For a check with a real reader: QR_OUT=folder, then read the pictures.
  if (process.env.QR_OUT) for (const text of ['A', 'https://a.workers.dev', 'obsidian://flint-sync?server=flint-notes-abcdefghjk.sara.workers.dev', 'ž'.repeat(20), 'x'.repeat(100), 'obsidian://flint-sync?server=flint-notes-23456789zy.'.padEnd(130, 'q')]) {
    const g = qrCode(text); const n = (g.length + 8) * 8;
    const px = Array.from({ length: n * n }, (_, i) => (g[(Math.floor(i / n) >> 3) - 4]?.[((i % n) >> 3) - 4] ? 0 : 255));
    writeFileSync(`${process.env.QR_OUT}/${g.length}.pgm`, Buffer.concat([Buffer.from(`P5 ${n} ${n} 255\n`), Buffer.from(px)])); writeFileSync(`${process.env.QR_OUT}/${g.length}.txt`, text);
  }
});
