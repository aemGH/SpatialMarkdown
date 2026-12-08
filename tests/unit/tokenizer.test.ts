/**
 * Unit tests for the streaming tokenizer state machine.
 *
 * @module tests/unit/tokenizer
 */

import { createTokenizer } from '../../src/parser/tokenizer/state-machine';
import type { SpatialToken, TagOpenToken, TagCloseToken, TextToken } from '../../src/types/tokens';

// ─── Helpers ─────────────────────────────────────────────────────────

/** Narrow a token array to a specific kind by index. */
function assertKind<K extends SpatialToken['kind']>(
  tokens: SpatialToken[],
  index: number,
  kind: K,
): Extract<SpatialToken, { kind: K }> {
  const token = tokens[index];
  expect(token).toBeDefined();
  expect(token!.kind).toBe(kind);
  return token as Extract<SpatialToken, { kind: K }>;
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('Tokenizer (state-machine)', () => {
  describe('single-chunk tokenisation', () => {
    it('should tokenize simple text into a single TextToken', () => {
      const tokenizer = createTokenizer();

      // Committed text is emitted at the end of every feed() so streamed
      // prose becomes visible immediately.
      const feedTokens = tokenizer.feed('Hello world');
      expect(feedTokens).toHaveLength(1);
      const text = assertKind(feedTokens, 0, 'text');
      expect(text.content).toBe('Hello world');

      // flush() then only emits EOF
      const flushed = tokenizer.flush();
      expect(flushed).toHaveLength(1);
      assertKind(flushed, 0, 'eof');
    });

    it('should tokenize an opening tag into a TagOpenToken', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<Slide>');

      expect(tokens).toHaveLength(1);
      const tag = assertKind(tokens, 0, 'tag-open');
      expect(tag.tag).toBe('Slide');
      expect(tag.selfClosing).toBe(false);
      expect(tag.attributes.size).toBe(0);
    });

    it('should tokenize a closing tag into a TagCloseToken', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('</Slide>');

      expect(tokens).toHaveLength(1);
      const tag = assertKind(tokens, 0, 'tag-close');
      expect(tag.tag).toBe('Slide');
    });

    it('should tokenize a self-closing tag with selfClosing=true', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<Spacer/>');

      expect(tokens).toHaveLength(1);
      const tag = assertKind(tokens, 0, 'tag-open');
      expect(tag.tag).toBe('Spacer');
      expect(tag.selfClosing).toBe(true);
    });

    it('should parse quoted attributes into the attributes Map', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<Heading level="2">');

      expect(tokens).toHaveLength(1);
      const tag = assertKind(tokens, 0, 'tag-open');
      expect(tag.tag).toBe('Heading');
      expect(tag.attributes.get('level')).toBe('2');
    });

    it('should tokenize mixed content into [TagOpen, Text, TagClose]', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<Slide>Hello</Slide>');

      expect(tokens).toHaveLength(3);
      assertKind(tokens, 0, 'tag-open');
      const text = assertKind(tokens, 1, 'text');
      expect(text.content).toBe('Hello');
      assertKind(tokens, 2, 'tag-close');
    });

    it('should emit NewlineTokens for consecutive newlines', () => {
      const tokenizer = createTokenizer();

      const feedTokens = tokenizer.feed('Hello\n\nWorld');

      // feed() emits: Text("Hello"), Newline(2), Text("World")
      expect(feedTokens).toHaveLength(3);
      const t1 = assertKind(feedTokens, 0, 'text');
      expect(t1.content).toBe('Hello');
      const nl = assertKind(feedTokens, 1, 'newline');
      expect(nl.count).toBe(2);
      const t2 = assertKind(feedTokens, 2, 'text');
      expect(t2.content).toBe('World');
    });

    it('should emit invalid (lowercase) tags as text', () => {
      const tokenizer = createTokenizer();

      // <foo> — `<` enters tag-start, `f` is lowercase → bails to text.
      const feedTokens = tokenizer.feed('<foo>');
      expect(feedTokens).toHaveLength(1);
      const text = assertKind(feedTokens, 0, 'text');
      expect(text.content).toBe('<foo>');
    });

    it('should parse braced attributes like columns={3}', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<AutoGrid columns={3}>');

      expect(tokens).toHaveLength(1);
      const tag = assertKind(tokens, 0, 'tag-open');
      expect(tag.tag).toBe('AutoGrid');
      expect(tag.attributes.get('columns')).toBe('3');
    });

    it('should tokenize multiple nested tags into 5 tokens', () => {
      const tokenizer = createTokenizer();
      const tokens = tokenizer.feed('<Stack><Text>Hello</Text></Stack>');

      expect(tokens).toHaveLength(5);
      assertKind(tokens, 0, 'tag-open');   // <Stack>
      assertKind(tokens, 1, 'tag-open');   // <Text>
      assertKind(tokens, 2, 'text');       // Hello
      assertKind(tokens, 3, 'tag-close');  // </Text>
      assertKind(tokens, 4, 'tag-close');  // </Stack>

      expect((tokens[0] as TagOpenToken).tag).toBe('Stack');
      expect((tokens[1] as TagOpenToken).tag).toBe('Text');
      expect((tokens[2] as TextToken).content).toBe('Hello');
      expect((tokens[3] as TagCloseToken).tag).toBe('Text');
      expect((tokens[4] as TagCloseToken).tag).toBe('Stack');
    });
  });

  describe('streaming (multi-chunk) tokenisation', () => {
    it('should buffer a partial tag across two feed() calls', () => {
      const tokenizer = createTokenizer();

      const first = tokenizer.feed('<Sli');
      expect(first).toHaveLength(0); // tag name not complete yet

      const second = tokenizer.feed('de>');
      expect(second).toHaveLength(1);
      const tag = assertKind(second, 0, 'tag-open');
      expect(tag.tag).toBe('Slide');
    });

    it('should buffer a partial attribute across two feed() calls', () => {
      const tokenizer = createTokenizer();

      const first = tokenizer.feed('<Heading level=');
      expect(first).toHaveLength(0); // still inside the tag

      const second = tokenizer.feed('"2">');
      expect(second).toHaveLength(1);
      const tag = assertKind(second, 0, 'tag-open');
      expect(tag.tag).toBe('Heading');
      expect(tag.attributes.get('level')).toBe('2');
    });
  });

  describe('flush()', () => {
    it('should emit EOF as the last token on flush', () => {
      const tokenizer = createTokenizer();
      tokenizer.feed('Hello');
      const flushed = tokenizer.flush();

      expect(flushed.length).toBeGreaterThanOrEqual(1);
      const last = flushed[flushed.length - 1];
      expect(last).toBeDefined();
      expect(last!.kind).toBe('eof');
    });

    it('should flush a partial tag as text followed by EOF', () => {
      const tokenizer = createTokenizer();
      const feedResult = tokenizer.feed('<Sli');
      expect(feedResult).toHaveLength(0);

      const flushed = tokenizer.flush();
      // Should have the partial tag as text + EOF
      expect(flushed.length).toBeGreaterThanOrEqual(2);

      const textToken = assertKind(flushed, 0, 'text');
      expect(textToken.content).toBe('<Sli');

      const eofToken = flushed[flushed.length - 1];
      expect(eofToken).toBeDefined();
      expect(eofToken!.kind).toBe('eof');
    });
  });

  describe('regressions', () => {
    it('does not hang when a chunk ends with "/" inside a tag', () => {
      const tk = createTokenizer();
      expect(tk.feed('<Spacer /')).toHaveLength(0);
      const tokens = tk.feed('>');
      expect(assertKind(tokens, 0, 'tag-open').selfClosing).toBe(true);
    });

    it('does not hang when a chunk ends partway through </CodeBlock>', () => {
      const tk = createTokenizer();
      const first = tk.feed('<CodeBlock>x = 1</Code');
      expect(first.map(t => t.kind)).toEqual(['tag-open', 'text']);
      const second = tk.feed('Block>');
      expect(assertKind(second, 0, 'tag-close').tag).toBe('CodeBlock');
    });

    it('parses a tag whose attributes span multiple lines', () => {
      const tokens = createTokenizer().feed('<Slide\n  padding={48}\n  background="#fff">hi</Slide>');
      const open = assertKind(tokens, 0, 'tag-open');
      expect(open.tag).toBe('Slide');
      expect(open.attributes.get('padding')).toBe('48');
      expect(open.attributes.get('background')).toBe('#fff');
      expect(assertKind(tokens, 1, 'text').content).toBe('hi');
      assertKind(tokens, 2, 'tag-close');
    });

    it('supports single-quoted, bare and boolean attributes', () => {
      const tokens = createTokenizer().feed("<DataTable columns='A|B' compact striped=true />");
      const open = assertKind(tokens, 0, 'tag-open');
      expect(open.attributes.get('columns')).toBe('A|B');
      expect(open.attributes.get('compact')).toBe('true');
      expect(open.attributes.get('striped')).toBe('true');
      expect(open.selfClosing).toBe(true);
    });

    it('does not end a tag on /> or > inside a quoted value', () => {
      const tokens = createTokenizer().feed('<MetricCard label="a/>b" value=\'x > y\' />');
      expect(tokens).toHaveLength(1);
      const open = assertKind(tokens, 0, 'tag-open');
      expect(open.attributes.get('label')).toBe('a/>b');
      expect(open.attributes.get('value')).toBe('x > y');
    });

    it('keeps nested braces in expression values intact', () => {
      const tokens = createTokenizer().feed('<Chart data={[{"x":1},{"x":2}]} />');
      const open = assertKind(tokens, 0, 'tag-open');
      expect(open.attributes.get('data')).toBe('[{"x":1},{"x":2}]');
    });

    it('produces the same tokens however the input is chunked', () => {
      const src = '<Slide\n padding={24}>\n<Heading level={2}>Title</Heading>\nSome <b> text\n<MetricCard label="a>b" value=\'1\' />\n</Slide >';
      const whole = createTokenizer();
      const expected = [...whole.feed(src), ...whole.flush()];
      const normalize = (ts: ReturnType<typeof whole.feed>) => {
        // Text may be split across tokens when chunked; merge adjacent text
        const out: string[] = [];
        for (const t of ts) {
          const repr = t.kind === 'text' ? 'T:' + t.content
            : t.kind === 'tag-open' ? 'O:' + t.tag + JSON.stringify([...t.attributes]) + t.selfClosing
            : t.kind === 'tag-close' ? 'C:' + t.tag
            : t.kind === 'newline' ? 'N' + t.count : 'EOF';
          const last = out[out.length - 1];
          if (repr.startsWith('T:') && last !== undefined && last.startsWith('T:')) out[out.length - 1] = last + repr.slice(2);
          else out.push(repr);
        }
        return out;
      };
      for (const size of [1, 2, 3, 5, 7, 13]) {
        const tk = createTokenizer();
        const got: ReturnType<typeof tk.feed> = [];
        for (let i = 0; i < src.length; i += size) got.push(...tk.feed(src.slice(i, i + size)));
        got.push(...tk.flush());
        expect(normalize(got)).toEqual(normalize(expected));
      }
    });
  });
});
