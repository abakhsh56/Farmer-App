import { describe, expect, it } from 'vitest';
import { DevelopmentAiProvider } from './develop';

const context = { language: 'ur', cropCode: 'cotton' };

describe('the development assistant as a conversation', () => {
  const ai = new DevelopmentAiProvider();

  it('answers a greeting instead of refusing it', async () => {
    const answer = await ai.ask('Assalam o alaikum', context);
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('اردو:');
    expect(answer.text).toContain('English:');
    expect(answer.text).toContain('فارم اسسٹنٹ');
  });

  it('answers a thrips question with both languages and a citation', async () => {
    const answer = await ai.ask('thrips q lagti h', context);
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('تھرپس');
    expect(answer.text).toContain('Thrips');
    expect(answer.citations.length).toBeGreaterThan(0);
  });

  it('explains why disease appears rather than claiming a local outbreak', async () => {
    const answer = await ai.ask('bimari q lagti h', context);
    expect(answer.gate).toBe('agriculture');
    expect(answer.text).toContain('بیماری');
    expect(answer.text).not.toMatch(/outbreak|پھیل رہی/i);
  });

  it('still refuses a question that is not farming at all', async () => {
    const answer = await ai.ask('who won the cricket match last night', context);
    expect(answer.gate).toBe('off_domain');
  });
});
