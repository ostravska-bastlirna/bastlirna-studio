// Shared valid fixtures. Also exported to JSON for the Python parity test.
export const RECORDING_ID = '01JDZ8Q6V3W2X4Y5Z6A7B8C9DE';
export const STAGE_ID = '01JDZ8Q6V3W2X4Y5Z6A7B8C9DF';

export const validRecordingInput = {
  eventName: 'Bastlírna #2',
  eventDate: '2026-12-16',
  talkTitle: 'Jak jsem postavil meteostanici',
  speakerName: 'Jana Nováková',
  language: 'cs',
  vocabulary: ['ESP32', 'MQTT'],
  consentConfirmed: true,
  profile: 'camera_mic',
  mode: 'review',
  outputs: ['lecture_video', 'transcript'],
};

export const validStage = {
  id: STAGE_ID,
  recordingId: RECORDING_ID,
  name: 'transcript',
  status: 'running',
  attempt: 1,
  leaseOwner: 'worker-1',
  leaseExpiresAt: '2026-11-28T18:00:00Z',
  heartbeatAt: '2026-11-28T17:59:30Z',
  startedAt: '2026-11-28T17:50:00Z',
  finishedAt: null,
  cancelRequested: false,
  progress: { completed: 120, total: 2700, unit: 'seconds' },
  error: null,
  pipelineVersion: '0.1.0',
};

export const validArtifact = {
  id: STAGE_ID,
  recordingId: RECORDING_ID,
  kind: 'original_camera',
  objectKey: `recordings/${RECORDING_ID}/originals/camera/part-01.mp4`,
  sha256: 'a'.repeat(64),
  sizeBytes: 1024,
  contentType: 'video/mp4',
  available: true,
  createdAt: '2026-11-28T17:00:00Z',
};

export const validTranscript = {
  version: 1,
  model: 'large-v3',
  language: 'cs',
  segments: [
    {
      id: 0,
      start: 0.5,
      end: 2.1,
      text: 'Ahoj všichni.',
      words: [
        { text: 'Ahoj', start: 0.5, end: 0.9, probability: 0.98 },
        { text: 'všichni.', start: 1.0, end: 2.1, probability: 0.95 },
      ],
    },
  ],
  sentences: [
    { id: 'S0001', start: 0.5, end: 2.1, text: 'Ahoj všichni.', firstWord: 0, lastWord: 1 },
  ],
};

export const validEditDecision = {
  id: 'E001',
  type: 'trim',
  start: 0,
  end: 152.4,
  reason: 'příprava před začátkem',
  source: 'ai',
  status: 'proposed',
};

export const validEditDecisions = { version: 1, decisions: [validEditDecision] };

export const validHighlight = {
  id: 'H01',
  slug: 'meteostanice-za-stovku',
  startSentenceId: 'S0010',
  endSentenceId: 'S0014',
  start: 300,
  end: 345,
  hook: 'Meteostanice za stovku',
  title: 'Meteostanice za stovku',
  caption: 'Jak postavit meteostanici z ESP32.',
  keywords: ['ESP32'],
  selected: false,
};

export const validHighlights = { version: 1, highlights: [validHighlight] };

export const validRecording = {
  ...validRecordingInput,
  id: RECORDING_ID,
  status: 'QUEUED',
  createdAt: '2026-11-28T16:00:00Z',
  updatedAt: '2026-11-28T16:05:00+01:00',
};

export const validChapters = {
  version: 1,
  chapters: [
    { start: 0, title: 'Úvod' },
    { start: 95.5, title: 'Jak funguje ESP32' },
  ],
};

export const validYoutube = {
  version: 1,
  title: 'Jak jsem postavil meteostanici',
  description: 'Meteostanice z ESP32 krok za krokem.',
  keywords: ['ESP32', 'meteostanice'],
};
