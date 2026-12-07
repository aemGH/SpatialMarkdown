import { describe, it, expect } from 'vitest';
import { splitDelimited } from '../../src/renderer/commands/parse';
import { parseTableColumns } from '../../src/renderer/commands/data-table';
import { parseChartData } from '../../src/renderer/commands/chart';
import { parseAttributes } from '../../src/parser/tokenizer/patterns';

describe('splitDelimited', () => {
  it('splits and trims plain cells', () => {
    expect(splitDelimited(' a | b |c ', '|')).toEqual(['a', 'b', 'c']);
  });

  it('keeps delimiters inside double quotes', () => {
    expect(splitDelimited('"Revenue, Q1", 12', ',')).toEqual(['Revenue, Q1', '12']);
    expect(splitDelimited('"a|b"|c', '|')).toEqual(['a|b', 'c']);
  });

  it('supports "" escapes and backslash-escaped delimiters', () => {
    expect(splitDelimited('"say ""hi""",x', ',')).toEqual(['say "hi"', 'x']);
    expect(splitDelimited('a\\|b|c', '|')).toEqual(['a|b', 'c']);
  });

  it('keeps empty cells', () => {
    expect(splitDelimited('a||c', '|')).toEqual(['a', '', 'c']);
  });
});

describe('parseTableColumns', () => {
  it('reads trailing alignment only', () => {
    expect(parseTableColumns('Name|Time: Q1|Revenue:right|Mid:center')).toEqual([
      { label: 'Name', align: 'left' },
      { label: 'Time: Q1', align: 'left' },
      { label: 'Revenue', align: 'right' },
      { label: 'Mid', align: 'center' },
    ]);
  });
});

describe('parseChartData', () => {
  it('handles quoted category labels containing commas', () => {
    const data = parseChartData('Region,Growth\n"EMEA, North",24\nAPAC,12');
    expect(data.labels).toEqual(['EMEA, North', 'APAC']);
    expect(data.series).toEqual([{ name: 'Growth', values: [24, 12] }]);
  });
});

describe('parseAttributes', () => {
  it('parses every supported form', () => {
    const attrs = parseAttributes(
      `a="x" b='y z' c={3} d={[{"k":"}"}]} e={"str"} f=bare g\n h = "spaced"`,
    );
    expect(Object.fromEntries(attrs)).toEqual({
      a: 'x',
      b: 'y z',
      c: '3',
      d: '[{"k":"}"}]',
      e: 'str',
      f: 'bare',
      g: 'true',
      h: 'spaced',
    });
  });

  it('never throws on malformed input', () => {
    expect(() => parseAttributes('a="unterminated b={ c=')).not.toThrow();
  });
});
