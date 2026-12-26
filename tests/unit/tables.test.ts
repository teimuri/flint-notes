import { describe, expect, it } from 'vitest';
import * as m from '@/tables/model';

const TEXT = '| Year | Name | Cite |\n| ---- | :--: | ---- |\n| 2021 | [Beta](https://b.example/x) | 1,018 |\n| 2020 | **alpha** a\\|b | 12 |\n|  | Gamma<br>two |  |';
const t = m.readTable(TEXT);
const column = (x: m.Table, c: number) => x.rows.slice(1).map((r) => r[c]);

describe('tables', () => {
  it('reads and writes the same text, lined up or not', () => {
    expect(t.aligned).toBe(false);
    expect(m.writeTable(t)).toBe(TEXT);
    const lined = m.formatTable([t.rows[0]!, t.rule, ...t.rows.slice(1)]).join('\n');
    expect(m.readTable(lined).aligned).toBe(true);
    expect(m.writeTable(m.readTable(lined))).toBe(lined);
    expect(m.readTable('a | b\n-|-\n1').rows).toEqual([['a', 'b'], ['1', '']]);
  });
  it('keeps lines and bars inside a cell', () => {
    expect(m.toCell(' one\ntwo | [[Note|name]] ')).toBe('one<br>two \\| [[Note\\|name]]');
    expect(m.toCell(m.fromCell('one<br><br>two'))).toBe('one<br><br>two');
    expect(m.fromCell('one<br>two<br/>\\| x')).toBe('one\ntwo\n| x');
    expect(m.setCell(t, 1, 1, 'x\ny').rows[1]).toEqual(['2021', 'x<br>y', '1,018']);
  });
  it('adds, removes and moves rows and columns, with the alignment', () => {
    expect(column(m.addRow(t, 0), 0)).toEqual(['', '2021', '2020', '']);
    expect(column(m.removeRow(t, 1), 0)).toEqual(['2020', '']);
    expect(column(m.moveRow(t, 1, 2), 0)).toEqual(['2020', '2021', '']);
    expect(m.addColumn(t, 1).rows[0]).toEqual(['Year', '', 'Name', 'Cite']);
    expect(m.addColumn(t, 1).rule).toEqual(['----', '---', ':--:', '----']);
    const moved = m.moveColumn(t, 1, 0);
    expect([moved.rows[0], moved.rule[0]]).toEqual([['Name', 'Year', 'Cite'], ':--:']);
    expect(m.removeColumn(t, 0).rows[2]).toEqual(['**alpha** a\\|b', '12']);
  });
  it('sorts numbers by size, text by what is read, and keeps empty cells last', () => {
    expect(column(m.sortRows(t, 2), 2)).toEqual(['12', '1,018', '']);
    expect(column(m.sortRows(t, 2, true), 2)).toEqual(['1,018', '12', '']);
    expect(column(m.sortRows(t, 1), 0)).toEqual(['2020', '2021', '']);
    expect(m.isSorted(m.sortRows(t, 1), 1)).toBe(true);
    expect(m.isSorted(t, 2)).toBe(false);
  });
  it('takes a block of cells and grows for it', () => {
    const next = m.fillCells(t, 3, 2, [['a', 'b'], ['c|d', 'e']]);
    expect(next.rows.map((r) => r.length)).toEqual([4, 4, 4, 4, 4]);
    expect(next.rows[4]).toEqual(['', '', 'c\\|d', 'e']);
    expect(m.writeTable(m.newTable([['a', 'b'], ['1\n2']]))).toBe('| a      | b   |\n| ------ | --- |\n| 1<br>2 |     |');
  });
});
