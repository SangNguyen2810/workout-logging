import type { IncomingMessage, ServerResponse } from 'node:http';
import { requestId } from './request-id.js';

function fakes(headers: Record<string, string> = {}) {
  const req = { headers } as IncomingMessage & { id?: string };
  const res = { setHeader: vi.fn() } as unknown as ServerResponse & {
    setHeader: ReturnType<typeof vi.fn>;
  };
  return { req, res };
}

describe('requestId', () => {
  it("uses the caller's x-request-id and echoes it", () => {
    const { req, res } = fakes({ 'x-request-id': 'abc' });
    expect(requestId(req, res)).toBe('abc');
    expect(res.setHeader).toHaveBeenCalledWith('x-request-id', 'abc');
  });

  it('generates an id when none is sent, and keeps it for the rest of the request', () => {
    const { req, res } = fakes();
    const id = requestId(req, res);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestId(req, res)).toBe(id);
    expect(res.setHeader).toHaveBeenCalledTimes(1);
  });
});
