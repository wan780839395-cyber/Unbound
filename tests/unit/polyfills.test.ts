import { describe, expect, it } from 'vitest';
import { groupByMap, groupByObject } from '@app/polyfills.js';

describe('WebView ES2024 polyfills', () => {
  it('implements Object.groupBy with null-prototype result on arbitrary iterables', () => {
    const iterable = new Set([
      { kind: 'dc', name: 'title' },
      { kind: 'meta', name: 'modified' },
      { kind: 'dc', name: 'creator' },
    ]);

    const grouped = groupByObject(iterable, (item) => item.kind);
    expect(Object.getPrototypeOf(grouped)).toBeNull();
    expect(grouped.dc.map((x) => x.name)).toEqual(['title', 'creator']);
    expect(grouped.meta.map((x) => x.name)).toEqual(['modified']);
  });

  it('implements Map.groupBy preserving non-string keys including null', () => {
    const items = [
      { ref: '#id1', val: 'a' },
      { ref: null, val: 'b' },
      { ref: '#id1', val: 'c' },
    ];
    const map = groupByMap(items, (x) => x.ref);
    expect(map.get('#id1')?.map((x) => x.val)).toEqual(['a', 'c']);
    expect(map.get(null)?.map((x) => x.val)).toEqual(['b']);
  });
});
