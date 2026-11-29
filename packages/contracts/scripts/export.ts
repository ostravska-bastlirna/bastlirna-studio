// Writes JSON Schemas and parity fixtures derived from the Zod contracts.
// Run through `pnpm contracts:generate`; the output is committed and checked in CI.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import {
  OBJECT_KEY_MAX_LENGTH,
  OBJECT_KEY_PATTERN,
  OBJECT_KEY_SEGMENT_PATTERN,
  STORAGE_AREAS,
} from '../src/artifact';
import { ULID_PATTERN } from '../src/primitives';
import { RECORDING_STATUSES, TERMINAL_RECORDING_STATUSES } from '../src/recording-status';
import { CONTRACT_SCHEMAS, type ContractName } from '../src/registry';
import { STAGE_NAMES } from '../src/stage';
import {
  HUMAN_STAGES,
  RECORDING_TRANSITIONS,
  RENDER_PHASE_STAGES,
  STAGE_TRANSITIONS,
} from '../src/state-machine';
import {
  RECORDING_ID,
  validArtifact,
  validChapters,
  validEditDecision,
  validEditDecisions,
  validHighlight,
  validHighlights,
  validRecording,
  validRecordingInput,
  validStage,
  validTranscript,
  validYoutube,
} from '../src/__tests__/fixtures';

const root = join(import.meta.dirname, '..');
const schemaDir = join(root, 'schemas');
const fixtureDir = join(root, 'fixtures');
const generatedDir = join(root, 'generated');

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

// Fixtures that both TypeScript and Python must judge identically. Only structural rules
// count here; cross-field rules (end > start, unique outputs) are not in JSON Schema.
const parityFixtures: Record<ContractName, { valid: unknown[]; invalid: unknown[] }> = {
  recording_input: {
    valid: [validRecordingInput],
    invalid: [
      { ...validRecordingInput, consentConfirmed: false },
      { ...validRecordingInput, profile: 'webcam_only' },
      { ...validRecordingInput, status: 'COMPLETED' },
    ],
  },
  recording: {
    valid: [validRecording],
    invalid: [
      { ...validRecording, id: 'x' },
      { ...validRecording, status: 'DONE' },
      { ...validRecording, updatedAt: 'yesterday' },
    ],
  },
  stage: {
    valid: [validStage],
    invalid: [
      { ...validStage, name: 'upload_to_youtube' },
      { ...validStage, attempt: -1 },
    ],
  },
  artifact: {
    valid: [validArtifact],
    invalid: [
      { ...validArtifact, objectKey: `recordings/${RECORDING_ID}/originals/../x.mp4` },
      { ...validArtifact, sha256: 'not-a-hash' },
    ],
  },
  transcript: { valid: [validTranscript], invalid: [{ ...validTranscript, version: 2 }] },
  edit_decisions: {
    valid: [validEditDecisions],
    invalid: [
      {
        version: 1,
        decisions: [{ ...validEditDecision, type: 'delete_all' }],
      },
    ],
  },
  chapters: {
    valid: [validChapters],
    invalid: [
      { version: 1, chapters: [{ start: -1, title: 'x' }] },
      { version: 1, chapters: [{ start: 1, title: '' }] },
    ],
  },
  youtube: {
    valid: [validYoutube],
    invalid: [
      { ...validYoutube, title: 'x'.repeat(101) },
      { ...validYoutube, keywords: Array.from({ length: 16 }, (_, i) => `k${i}`) },
    ],
  },
  highlights: {
    valid: [validHighlights],
    invalid: [
      {
        version: 1,
        highlights: [{ ...validHighlight, startSentenceId: '10' }],
      },
    ],
  },
};

rmSync(schemaDir, { recursive: true, force: true });
rmSync(fixtureDir, { recursive: true, force: true });
mkdirSync(schemaDir, { recursive: true });
mkdirSync(fixtureDir, { recursive: true });

for (const [name, schema] of Object.entries(CONTRACT_SCHEMAS) as [ContractName, z.ZodType][]) {
  const jsonSchema = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });

  writeJson(join(schemaDir, `${name}.json`), {
    ...jsonSchema,
    $id: `urn:bastlirna-studio:schema:${name}`,
    title: name,
  });
  writeJson(join(fixtureDir, `${name}.json`), parityFixtures[name]);
}

// Python copy of the state machine, written as source so the worker needs no JSON at runtime.
const pyTuple = (items: readonly string[]): string =>
  `(${items.map((item) => JSON.stringify(item)).join(', ')}${items.length === 1 ? ',' : ''})`;
const pyMapping = (table: Record<string, readonly string[]>): string =>
  Object.entries(table)
    .map(([from, to]) => `    ${JSON.stringify(from)}: frozenset(${pyTuple(to)}),`)
    .join('\n');

const stateMachinePy = [
  '"""Generated from packages/contracts/src/state-machine.ts. Do not edit."""',
  '',
  'from typing import Final',
  '',
  `RECORDING_STATUSES: Final = ${pyTuple(RECORDING_STATUSES)}`,
  `TERMINAL_RECORDING_STATUSES: Final = frozenset(${pyTuple(TERMINAL_RECORDING_STATUSES)})`,
  `STAGE_NAMES: Final = ${pyTuple(STAGE_NAMES)}`,
  `HUMAN_STAGES: Final = frozenset(${pyTuple(HUMAN_STAGES)})`,
  `RENDER_PHASE_STAGES: Final = frozenset(${pyTuple(RENDER_PHASE_STAGES)})`,
  '',
  'RECORDING_TRANSITIONS: Final[dict[str, frozenset[str]]] = {',
  pyMapping(RECORDING_TRANSITIONS),
  '}',
  '',
  'STAGE_TRANSITIONS: Final[dict[str, frozenset[str]]] = {',
  pyMapping(STAGE_TRANSITIONS),
  '}',
  '',
].join('\n');

rmSync(generatedDir, { recursive: true, force: true });
mkdirSync(generatedDir, { recursive: true });
writeFileSync(join(generatedDir, 'state_machine.py'), stateMachinePy);

const storageKeysPy = [
  '"""Generated from packages/contracts/src/artifact.ts. Do not edit."""',
  '',
  'from typing import Final',
  '',
  `ULID_PATTERN: Final = ${JSON.stringify(ULID_PATTERN)}`,
  `OBJECT_KEY_PATTERN: Final = ${JSON.stringify(OBJECT_KEY_PATTERN)}`,
  `OBJECT_KEY_SEGMENT_PATTERN: Final = ${JSON.stringify(OBJECT_KEY_SEGMENT_PATTERN)}`,
  `OBJECT_KEY_MAX_LENGTH: Final = ${OBJECT_KEY_MAX_LENGTH}`,
  `STORAGE_AREAS: Final = ${pyTuple(STORAGE_AREAS)}`,
  '',
].join('\n');

writeFileSync(join(generatedDir, 'storage_keys.py'), storageKeysPy);

console.info(`exported ${Object.keys(CONTRACT_SCHEMAS).length} schemas`);
