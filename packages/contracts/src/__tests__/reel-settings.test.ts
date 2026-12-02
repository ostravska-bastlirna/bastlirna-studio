import { validRecordingInput } from './fixtures';
import { recordingInputSchema } from '../recording';

describe('recording reel settings', () => {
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
