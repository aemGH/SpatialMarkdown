import { describe, it, expect } from 'vitest';
import * as streams from '../../src/streams/index';
import { fromGemini } from '../../src/streams/from-gemini';

describe('stream adapter exports', () => {
  it('the default streams entry does not include Gemini (opt-in only)', () => {
    expect(Object.keys(streams).sort()).toEqual(['fromAnthropic', 'fromOpenAI', 'fromSSE']);
  });

  it('Gemini is available from its own entry point', () => {
    expect(typeof fromGemini).toBe('function');
  });
});
