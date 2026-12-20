import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Poller } from '../src/poller';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { hidden: false, addEventListener: () => undefined });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('tenta de novo aos 5, 10, 20 e 20 s e volta aos 10 s quando recupera', async () => {
  const start = Date.now();
  const at: number[] = [];
  const poller = new Poller(async () => {
    at.push((Date.now() - start) / 1000);
    if (at.length < 5) throw new Error('falhou');
  });
  poller.start();
  await vi.advanceTimersByTimeAsync(65_000);
  poller.stop();
  expect(at).toEqual([0, 5, 15, 35, 55, 65]);
});
