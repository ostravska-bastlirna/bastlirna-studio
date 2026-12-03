'use server';

import { redirect } from 'next/navigation';

import { recordingInputSchema } from '@studio/contracts';
import { createRecording } from '@studio/db';

import { requireViewer } from '@/lib/auth/viewer';
import { writeDatabase } from '@/lib/data/database';

export type FieldError = 'required' | 'tooLong' | 'date' | 'consent' | 'outputs' | 'invalid';

export type CreateRecordingState = {
  errors: Record<string, FieldError>;
  values: Record<string, string | string[]>;
} | null;

const text = (form: FormData, name: string) => {
  const value = form.get(name);

  return typeof value === 'string' ? value : '';
};

const optional = (value: string) => (value.trim() === '' ? undefined : value);

const vocabulary = (value: string) => [
  ...new Set(
    value
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter(Boolean),
  ),
];

const errorFor = (field: string, code: string): FieldError => {
  if (field === 'reelDurationSeconds') {
    return 'invalid';
  }

  if (field === 'consentConfirmed') {
    return 'consent';
  }

  if (field === 'outputs') {
    return 'outputs';
  }

  if (field === 'eventDate') {
    return 'date';
  }

  if (code === 'too_small') {
    return 'required';
  }

  return code === 'too_big' ? 'tooLong' : 'invalid';
};

export const createRecordingAction = async (
  _previous: CreateRecordingState,
  form: FormData,
): Promise<CreateRecordingState> => {
  const viewer = await requireViewer();
  const values = {
    eventName: text(form, 'eventName'),
    eventDate: text(form, 'eventDate'),
    talkTitle: text(form, 'talkTitle'),
    speakerName: text(form, 'speakerName'),
    talkDescription: text(form, 'talkDescription'),
    language: text(form, 'language'),
    vocabulary: text(form, 'vocabulary'),
    editorialInstructions: text(form, 'editorialInstructions'),
    profile: text(form, 'profile'),
    mode: text(form, 'mode'),
    reelMode: text(form, 'reelMode') || 'montage',
    reelCount: text(form, 'reelCount') || '1',
    reelDurationSeconds: text(form, 'reelDurationSeconds'),
    outputs: form.getAll('outputs').filter((item): item is string => typeof item === 'string'),
    consentConfirmed: form.get('consentConfirmed') === 'on' ? 'on' : '',
  };
  const parsed = recordingInputSchema.safeParse({
    ...Object.fromEntries(
      Object.entries(values).filter(
        ([key]) => !['reelMode', 'reelCount', 'reelDurationSeconds'].includes(key),
      ),
    ),
    reelSettings: {
      mode: values.reelMode,
      count: Number(values.reelCount),
      durationSeconds:
        optional(values.reelDurationSeconds) === undefined
          ? undefined
          : Number(values.reelDurationSeconds),
    },
    talkDescription: optional(values.talkDescription),
    editorialInstructions: optional(values.editorialInstructions),
    vocabulary: vocabulary(values.vocabulary),
    consentConfirmed: values.consentConfirmed === 'on',
  });

  if (!parsed.success) {
    const errors: Record<string, FieldError> = {};

    for (const issue of parsed.error.issues) {
      const field =
        issue.path[0] === 'reelSettings' && issue.path[1] === 'durationSeconds'
          ? 'reelDurationSeconds'
          : String(issue.path[0] ?? 'form');

      errors[field] ??= errorFor(field, issue.code);
    }

    return { errors, values };
  }

  const recording = createRecording(writeDatabase(), {
    input: parsed.data,
    createdBy: viewer.email,
  });

  redirect(`/recordings/${recording.id}/upload`);
};
