import { errorCode, resumesAutomatically } from '../upload-errors';

const failure = (status: number, body = '') =>
  Object.assign(new Error('tus: failed'), {
    originalResponse: { getStatus: () => status, getBody: () => body },
  });

describe('errorCode', () => {
  it('treats a request without any response as a dropped connection', () => {
    expect(errorCode(new Error('tus: failed to upload chunk'))).toBe('network');
    expect(errorCode(failure(0))).toBe('network');
  });

  it('prefers the code the server sent', () => {
    expect(errorCode(failure(400, '{"code":"part_taken"}'))).toBe('part_taken');
  });

  it('maps statuses without a code', () => {
    expect(errorCode(failure(401))).toBe('unauthorized');
    expect(errorCode(failure(503))).toBe('upload_service_unavailable');
    expect(errorCode(failure(524, '<html>timeout</html>'))).toBe('unknown');
  });
});

describe('resumesAutomatically', () => {
  it('resumes connection and gateway failures', () => {
    expect(resumesAutomatically('network')).toBe(true);
    expect(resumesAutomatically('upload_service_unavailable')).toBe(true);
    expect(resumesAutomatically('unknown')).toBe(true);
  });

  it('leaves rejections and expired sign-ins to the organizer', () => {
    expect(resumesAutomatically('unauthorized')).toBe(false);
    expect(resumesAutomatically('part_taken')).toBe(false);
    expect(resumesAutomatically(null)).toBe(false);
  });
});
