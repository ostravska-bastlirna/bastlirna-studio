import { type ProcessingProfile, type RequestedOutput } from './recording';
import { type RecordingStatus } from './recording-status';
import { STAGE_NAMES, type StageName, type StageStatus } from './stage';

// Allowed recording transitions (PLAN.md § State machine). Exported to Python.
export const RECORDING_TRANSITIONS = {
  DRAFT: ['UPLOADING', 'CANCELLED'],
  UPLOADING: ['QUEUED', 'FAILED', 'CANCELLED'],
  QUEUED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['AWAITING_REVIEW', 'RENDERING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  AWAITING_REVIEW: ['PROCESSING', 'RENDERING', 'COMPLETED', 'CANCELLED'],
  RENDERING: ['AWAITING_REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'],
  FAILED: ['QUEUED'],
  COMPLETED: ['PROCESSING'],
  CANCELLED: [],
} as const satisfies Record<RecordingStatus, readonly RecordingStatus[]>;

// Allowed stage transitions. A running stage whose lease expired goes back to pending.
export const STAGE_TRANSITIONS = {
  pending: ['running', 'cancelled', 'invalidated'],
  running: ['succeeded', 'failed', 'cancelled', 'pending'],
  succeeded: ['invalidated'],
  failed: ['pending', 'invalidated', 'cancelled'],
  invalidated: ['pending'],
  cancelled: [],
} as const satisfies Record<StageStatus, readonly StageStatus[]>;

export const canTransitionRecording = (from: RecordingStatus, to: RecordingStatus): boolean =>
  (RECORDING_TRANSITIONS[from] as readonly RecordingStatus[]).includes(to);

export const canTransitionStage = (from: StageStatus, to: StageStatus): boolean =>
  (STAGE_TRANSITIONS[from] as readonly StageStatus[]).includes(to);

// Stages done by people, never claimed by the worker.
export const HUMAN_STAGES = ['review'] as const satisfies readonly StageName[];

// Stages after the review gate move the recording to RENDERING.
export const RENDER_PHASE_STAGES = [
  'layout',
  'brand',
  'render',
  'reels',
  'check',
  'metadata',
  'persist',
] as const satisfies readonly StageName[];

type StagePlanInput = {
  profile: ProcessingProfile;
  outputs: readonly RequestedOutput[];
};

const AI_OUTPUTS: readonly RequestedOutput[] = [
  'lecture_video',
  'reels',
  'youtube_metadata',
  'social_copy',
  'article',
];
const METADATA_OUTPUTS: readonly RequestedOutput[] = [
  'transcript',
  'subtitles',
  'youtube_metadata',
  'social_copy',
  'article',
  'thumbnails',
];

const STAGE_RULES: Record<
  StageName,
  (input: StagePlanInput, wants: (o: RequestedOutput) => boolean) => boolean
> = {
  ingest: () => true,
  join: () => true,
  probe: () => true,
  proxy: () => true,
  audio: () => true,
  sync: ({ profile }) => profile !== 'single_video',
  transcript: () => true,
  ai_editorial: (_, wants) => AI_OUTPUTS.some(wants),
  edit_plan: (_, wants) => wants('lecture_video'),
  highlights: (_, wants) => wants('reels'),
  previews: (_, wants) => wants('reels'),
  review: () => true,
  layout: (_, wants) => wants('lecture_video'),
  brand: (_, wants) => wants('lecture_video') || wants('thumbnails'),
  render: (_, wants) => wants('lecture_video'),
  reels: (_, wants) => wants('reels'),
  check: (_, wants) => wants('lecture_video') || wants('reels'),
  metadata: (_, wants) => METADATA_OUTPUTS.some(wants),
  persist: () => true,
};

// Ordered stages for one recording. Inapplicable stages get no row at all.
export const buildStagePlan = (input: StagePlanInput): StageName[] => {
  const wants = (output: RequestedOutput): boolean => input.outputs.includes(output);

  return STAGE_NAMES.filter((name) => STAGE_RULES[name](input, wants));
};
