import { describe, expect, it } from 'vitest';
import { findPaths } from '../src/find-paths.js';

const paths = (text: string) => { const parts = findPaths(text); expect(parts.map((p) => p.text).join('')).toBe(text); return parts.filter((p) => p.path).map((p) => p.path); };

describe('file and folder paths in AI output', () => {
  it('gives the folder and the file as two links', () => {
    expect(findPaths('Saved C:\\Apps\\out\\report.md (2 KB).')).toEqual([{ text: 'Saved ' }, { text: 'C:\\Apps\\out\\', path: 'C:\\Apps\\out' }, { text: 'report.md', path: 'C:\\Apps\\out\\report.md' }, { text: ' (2 KB).' }]);
    expect(paths('Look in C:\\x.txt, C:\\ and D:/GIS/a.csv.')).toEqual(['C:\\', 'C:\\x.txt', 'C:\\', 'D:\\GIS', 'D:\\GIS\\a.csv']);
    expect(paths('See `C:\\Apps\\gis-schematic\\`.')).toEqual(['C:\\Apps', 'C:\\Apps\\gis-schematic']);
  });

  it('reads names with spaces, and network folders', () => {
    const sde = 'S:\\GIS\\Data\\Enterprise GDB\\Connections';
    expect(paths(`${sde}\\dpcgis01-Default Version.sde is outside the allowed folders on GIS-02 (C:\\; S:\\GIS).`)).toEqual([sde, `${sde}\\dpcgis01-Default Version.sde`, 'C:\\', 'S:\\', 'S:\\GIS']);
    const share = '\\\\filesrv\\CommonShare\\Drawing and GIS Project';
    expect(paths(`Run ${share}\\a.py now`)).toEqual([share, `${share}\\a.py`]);
    expect(paths('On \\\\filesrv\\Common.')).toEqual(['\\\\filesrv\\Common']);
    expect(paths('Open "C:\\Program Files" first')).toEqual(['C:\\', 'C:\\Program Files']);
    expect(paths('C:\\Program Files (x86)\\App\\a.exe')).toEqual(['C:\\Program Files (x86)\\App', 'C:\\Program Files (x86)\\App\\a.exe']);
  });

  it('stops where the sentence goes on', () => {
    expect(paths('C:\\Apps\\notes on GIS-02 and x.py')).toEqual(['C:\\Apps', 'C:\\Apps\\notes']);
    expect(paths('Copied C:\\a\\x.py to backup\\x.py')).toEqual(['C:\\a', 'C:\\a\\x.py']);
    expect(paths('Is it C:\\a\\x.py?')).toEqual(['C:\\a', 'C:\\a\\x.py']);
  });

  it('reads the doubled backslashes of JSON', () => {
    const json = (value: unknown) => paths(JSON.stringify({ value }));
    expect(json('C:\\Work\\My Data')).toEqual(['C:\\Work', 'C:\\Work\\My Data']);
    expect(json('C:\\Work\\a.txt\nnext')).toEqual(['C:\\Work', 'C:\\Work\\a.txt']);
    expect(json('File "C:\\Work\\new\\a.py", line 3')).toEqual(['C:\\Work\\new', 'C:\\Work\\new\\a.py']);
    expect(json('\\\\filesrv\\Common\\a.py')).toEqual(['\\\\filesrv\\Common', '\\\\filesrv\\Common\\a.py']);
  });

  it('links only the known folder of an incomplete path, and nothing else', () => {
    expect(paths('C:\\Apps\\out\\*.csv')).toEqual(['C:\\Apps', 'C:\\Apps\\out']);
    expect(paths('f"C:\\Apps\\run_{name}.csv"')).toEqual(['C:\\', 'C:\\Apps']);
    for (const text of ['https://a.example/x', 'src/App.tsx', 'Call log:\\n  - waiting', 'as b:\\n    raise', 'a \\\\server only', 'ratio 1:2']) expect(paths(text)).toEqual([]);
  });
});
