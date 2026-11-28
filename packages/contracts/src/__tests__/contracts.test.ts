import {
  artifactSchema,
  editDecisionListSchema,
  highlightListSchema,
  objectKeyFor,
  objectKeySchema,
  recordingInputSchema,
  stageSchema,
  transcriptSchema,
  ulidSchema,
} from '..';

import {
  RECORDING_ID,
  validArtifact,
  validEditDecision,
  validEditDecisions,
  validHighlight,
  validHighlights,
  validRecordingInput,
  validStage,
  validTranscript,
} from './fixtures';

describe('ulid', () => {
  it('accepts a ULID and rejects ambiguous or traversal input', () => {
    expect(ulidSchema.safeParse(RECORDING_ID).success).toBe(true);
    expect(ulidSchema.safeParse(RECORDING_ID.toLowerCase()).success).toBe(false);
    expect(ulidSchema.safeParse('01JDZ8Q6V3W2X4Y5Z6A7B8C9DI').success).toBe(false);
    expect(ulidSchema.safeParse('../../etc/passwd').success).toBe(false);
  });
});

describe('recording input', () => {
  it('accepts a valid input', () => {
    expect(recordingInputSchema.safeParse(validRecordingInput).success).toBe(true);
  });

  it('requires explicit consent', () => {
    expect(
      recordingInputSchema.safeParse({ ...validRecordingInput, consentConfirmed: false }).success,
    ).toBe(false);
  });

  it('rejects duplicate outputs, empty outputs and unknown fields', () => {
    expect(
      recordingInputSchema.safeParse({ ...validRecordingInput, outputs: ['reels', 'reels'] })
        .success,
    ).toBe(false);
    expect(recordingInputSchema.safeParse({ ...validRecordingInput, outputs: [] }).success).toBe(
      false,
    );
    expect(
      recordingInputSchema.safeParse({ ...validRecordingInput, status: 'COMPLETED' }).success,
    ).toBe(false);
  });

  it('rejects blank titles after trimming', () => {
    expect(
      recordingInputSchema.safeParse({ ...validRecordingInput, talkTitle: '   ' }).success,
    ).toBe(false);
  });
});

describe('stage', () => {
  it('accepts a running stage and rejects unknown names or negative attempts', () => {
    expect(stageSchema.safeParse(validStage).success).toBe(true);
    expect(stageSchema.safeParse({ ...validStage, name: 'upload_to_youtube' }).success).toBe(false);
    expect(stageSchema.safeParse({ ...validStage, attempt: -1 }).success).toBe(false);
  });

  it('rejects progress with a zero total', () => {
    expect(
      stageSchema.safeParse({ ...validStage, progress: { completed: 0, total: 0, unit: 'items' } })
        .success,
    ).toBe(false);
  });
});

describe('object keys', () => {
  it.each([
    `recordings/${RECORDING_ID}/originals/camera/part-01.mp4`,
    `recordings/${RECORDING_ID}/outputs/reels/01_meteostanice.mp4`,
  ])('accepts %s', (key) => {
    expect(objectKeySchema.safeParse(key).success).toBe(true);
  });

  it.each([
    `recordings/${RECORDING_ID}/originals/../../other/x.mp4`,
    `recordings/${RECORDING_ID}/originals/./x.mp4`,
    `recordings/${RECORDING_ID}/secrets/x`,
    `recordings/${RECORDING_ID}/originals`,
    `recordings/${RECORDING_ID}/originals//x.mp4`,
    `recordings/${RECORDING_ID}/originals/Camera.MP4`,
    `/recordings/${RECORDING_ID}/originals/x.mp4`,
    'recordings/not-an-id/originals/x.mp4',
  ])('rejects %s', (key) => {
    expect(objectKeySchema.safeParse(key).success).toBe(false);
  });

  it('accepts a full artifact record', () => {
    expect(artifactSchema.safeParse(validArtifact).success).toBe(true);
  });
});

describe('time ranges', () => {
  it('accepts valid editorial files', () => {
    expect(transcriptSchema.safeParse(validTranscript).success).toBe(true);
    expect(editDecisionListSchema.safeParse(validEditDecisions).success).toBe(true);
    expect(highlightListSchema.safeParse(validHighlights).success).toBe(true);
  });

  it('rejects zero or negative durations and negative times', () => {
    const decision = validEditDecision;

    for (const range of [
      { start: 10, end: 10 },
      { start: 10, end: 5 },
      { start: -1, end: 5 },
    ]) {
      expect(
        editDecisionListSchema.safeParse({ version: 1, decisions: [{ ...decision, ...range }] })
          .success,
      ).toBe(false);
    }
  });

  it('rejects unsupported edit types and invalid sentence IDs', () => {
    const decision = validEditDecision;
    const highlight = validHighlight;

    expect(
      editDecisionListSchema.safeParse({
        version: 1,
        decisions: [{ ...decision, type: 'delete_all' }],
      }).success,
    ).toBe(false);
    expect(
      highlightListSchema.safeParse({
        version: 1,
        highlights: [{ ...highlight, startSentenceId: '10' }],
      }).success,
    ).toBe(false);
  });
});

describe('objectKeyFor', () => {
  it('builds keys for every storage area', () => {
    expect(
      objectKeyFor({
        recordingId: RECORDING_ID,
        area: 'originals',
        segments: ['camera', 'part-01.mp4'],
      }),
    ).toBe(`recordings/${RECORDING_ID}/originals/camera/part-01.mp4`);
  });

  it.each([[['..', 'x']], [['camera/../x']], [['Camera.MP4']], [[]], [['.hidden']]])(
    'rejects unsafe segments %j',
    (segments) => {
      expect(() =>
        objectKeyFor({ recordingId: RECORDING_ID, area: 'outputs', segments }),
      ).toThrow();
    },
  );

  it('rejects a foreign recording id', () => {
    expect(() =>
      objectKeyFor({ recordingId: '../other', area: 'outputs', segments: ['x'] }),
    ).toThrow();
  });
});
