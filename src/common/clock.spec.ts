import { SystemClock } from './clock.js';

describe('SystemClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T23:30:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the current instant', () => {
    expect(new SystemClock().now().toISOString()).toBe(
      '2026-12-17T23:30:00.000Z',
    );
  });

  it("returns today's date in the given timezone", () => {
    expect(new SystemClock().today('UTC')).toBe('2026-12-17');
    expect(new SystemClock().today('Asia/Ho_Chi_Minh')).toBe('2026-12-18');
  });
});
