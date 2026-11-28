import {
  isRecordingStatus,
  isTerminalRecordingStatus,
  RECORDING_STATUSES,
} from '../recording-status';

describe('recording status', () => {
  it('accepts every declared status', () => {
    for (const status of RECORDING_STATUSES) {
      expect(isRecordingStatus(status)).toBe(true);
    }
  });

  it('rejects unknown values', () => {
    expect(isRecordingStatus('DONE')).toBe(false);
    expect(isRecordingStatus('queued')).toBe(false);
    expect(isRecordingStatus(3)).toBe(false);
    expect(isRecordingStatus(null)).toBe(false);
  });

  it('marks only completed, failed and cancelled as terminal', () => {
    const terminal = RECORDING_STATUSES.filter(isTerminalRecordingStatus);

    expect(terminal).toEqual(['COMPLETED', 'FAILED', 'CANCELLED']);
  });
});
