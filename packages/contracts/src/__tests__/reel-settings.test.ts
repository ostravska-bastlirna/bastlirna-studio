import { validRecordingInput } from './fixtures';
import { recordingInputSchema } from '../recording';

describe('recording reel settings', () => {
  it.each([5, 20, 90, 180])('accepts optional target duration %s seconds', (durationSeconds) => {
    expect(
      recordingInputSchema.parse({
        ...validRecordingInput,
        reelSettings: { mode: 'montage', count: 1, durationSeconds },
      }).reelSettings,
    ).toEqual({ mode: 'montage', count: 1, durationSeconds });
  });

  it.each([0, 4, 181, 20.5, '30', null])('rejects invalid duration %s', (durationSeconds) => {
    expect(
      recordingInputSchema.safeParse({
        ...validRecordingInput,
        reelSettings: { mode: 'sections', count: 1, durationSeconds },
      }).success,
    ).toBe(false);
  });

  it('retains old recordings without settings and accepts explicit montage or sections', () => {
    expect(recordingInputSchema.parse(validRecordingInput).reelSettings).toBeUndefined();
    for (const mode of ['montage', 'sections']) {
      expect(
        recordingInputSchema.parse({
          ...validRecordingInput,
          reelSettings: { mode, count: 1 },
        }).reelSettings,
      ).toEqual({ mode, count: 1 });
    }
  });

  it.each([0, 11, 1.5])('rejects invalid output count %s', (count) => {
    expect(
      recordingInputSchema.safeParse({
        ...validRecordingInput,
        reelSettings: { mode: 'montage', count },
      }).success,
    ).toBe(false);
  });
});
