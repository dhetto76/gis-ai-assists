import { describe, expect, it } from 'vitest';
import { findLinks } from '../src/find-links.js';

const links = (text: string, named = true) => findLinks(text, named).filter((p) => p.href).map((p) => [p.text, p.href]);

describe('links in AI output', () => {
  it('links addresses and leaves the sentence around them alone', () => {
    const text = 'Open https://gis.example.com:6443/arcgis/rest?f=json, then (see http://a.example/b).';
    expect(links(text).map(([shown]) => shown)).toEqual(['https://gis.example.com:6443/arcgis/rest?f=json', 'http://a.example/b']);
    expect(findLinks(text).map((p) => p.text).join('')).toBe(text);
    expect(findLinks('No links.')).toEqual([{ text: 'No links.' }]);
  });

  it('keeps brackets that belong to the address, and adds https to www', () => {
    expect(links('https://a.example/Map_(GIS)')).toEqual([['https://a.example/Map_(GIS)', 'https://a.example/Map_(GIS)']]);
    expect(links('www.example.com.')).toEqual([['www.example.com', 'https://www.example.com/']]);
  });

  it('reads [name](address) in prose, not in scripts', () => {
    expect(links('See [the guide](https://a.example/x_(1)).')).toEqual([['the guide', 'https://a.example/x_(1)']]);
    expect(links('d[key](https://a.example/x)', false)).toEqual([['https://a.example/x', 'https://a.example/x']]);
  });

  it('stops at quotes and escapes in JSON', () => {
    expect(links(JSON.stringify({ out: 'url "https://a.example/p"\r\nhttps://b.example/q\r\nend' }), false).map(([shown]) => shown)).toEqual(['https://a.example/p', 'https://b.example/q']);
  });

  it('never links other schemes, or an address with a missing part', () => {
    for (const text of ['javascript:alert(1)', '[x](javascript:alert(1))', 'file:///C:/a', 'startswith("https://")', 'https://gis.{host}/x', 'https://a.example/?token=[REDACTED]']) expect(links(text)).toEqual([]);
  });
});
