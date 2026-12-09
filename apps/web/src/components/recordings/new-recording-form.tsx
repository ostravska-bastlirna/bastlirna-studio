'use client';

import { useActionState, useEffect, useId, useRef, type ReactNode } from 'react';

import { useTranslations } from 'next-intl';

import { PROCESSING_MODES, PROCESSING_PROFILES, REEL_MODES } from '@studio/contracts';

import { createRecordingAction, type CreateRecordingState } from '@/app/recordings/new/actions';
import { Button } from '@/components/ui/button';

/** Outputs the pipeline produces today; social copy, article and thumbnails come later. */
const OUTPUTS = ['lecture_video', 'reels', 'transcript', 'subtitles', 'youtube_metadata'] as const;
const LANGUAGES = ['cs', 'sk', 'en'] as const;

const INPUT =
  'w-full border border-line bg-surface px-3 py-2 text-sm text-ink aria-invalid:border-amber';

/** Today's date in the browser's time zone, in the `YYYY-MM-DD` form a date input expects. */
const localToday = () => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  return `${now.getFullYear()}-${month}-${day}`;
};

type FieldProps = {
  name: string;
  label: string;
  hint?: string;
  error?: string | undefined;
  children: (props: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
};

const Field = ({ name, label, hint, error, children }: FieldProps) => {
  const id = `${useId()}-${name}`;
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm text-ink">
        {label}
      </label>
      {children({ id, describedBy: describedBy || undefined, invalid: Boolean(error) })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-amber">
          [chyba] {error}
        </p>
      ) : null}
    </div>
  );
};

type ChoiceProps = {
  type: 'radio' | 'checkbox';
  name: string;
  value: string;
  label: string;
  hint?: string;
  defaultChecked: boolean;
};

/** A bordered choice; the text tag shows the state, so color is never the only signal. */
const Choice = ({ type, name, value, label, hint, defaultChecked }: ChoiceProps) => (
  <label className="flex cursor-pointer gap-3 border border-line px-4 py-3 hover:border-azure has-checked:border-azure has-focus-visible:outline-2 has-focus-visible:outline-azure">
    <input
      type={type}
      name={name}
      value={value}
      defaultChecked={defaultChecked}
      className="peer sr-only"
    />
    <span
      aria-hidden
      className="shrink-0 text-sm text-muted before:content-['[_]'] peer-checked:text-azure peer-checked:before:content-['[x]']"
    />
    <span className="flex flex-col gap-1">
      <span className="text-sm text-ink">{label}</span>
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </span>
  </label>
);

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="flex flex-col gap-5 border-t border-line pt-6">
    <legend className="float-left mb-1 text-sm text-muted lowercase">{title}</legend>
    <div className="clear-left flex flex-col gap-5">{children}</div>
  </fieldset>
);

export const NewRecordingForm = () => {
  const t = useTranslations('newRecording');
  const [state, action, pending] = useActionState<CreateRecordingState, FormData>(
    createRecordingAction,
    null,
  );
  const value = (name: string) => {
    const current = state?.values[name];

    return typeof current === 'string' ? current : undefined;
  };
  const error = (name: string) => {
    const code = state?.errors[name];

    return code ? t(`errors.${code}`) : undefined;
  };
  const outputs = (state?.values.outputs as string[] | undefined) ?? [...OUTPUTS];
  const profile = value('profile') ?? 'camera_mic';
  const mode = value('mode') ?? 'review';
  const eventDateRef = useRef<HTMLInputElement>(null);

  // The date depends on the browser clock, so it is filled in after hydration.
  useEffect(() => {
    const input = eventDateRef.current;

    if (input && !input.value) {
      input.value = localToday();
    }
  }, []);

  return (
    <form action={action} className="flex max-w-3xl flex-col gap-10" noValidate>
      {state ? (
        <p role="alert" className="border border-amber px-4 py-3 text-sm text-amber">
          {t('errors.summary')}
        </p>
      ) : null}

      <Group title={t('talk')}>
        <Field name="talkTitle" label={t('talkTitle')} error={error('talkTitle')}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              name="talkTitle"
              required
              maxLength={300}
              defaultValue={value('talkTitle')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={INPUT}
            />
          )}
        </Field>
        <Field name="speakerName" label={t('speakerName')} error={error('speakerName')}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              name="speakerName"
              required
              maxLength={200}
              autoComplete="off"
              defaultValue={value('speakerName')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={INPUT}
            />
          )}
        </Field>
        <Field
          name="talkDescription"
          label={t('talkDescription')}
          hint={t('talkDescriptionHint')}
          error={error('talkDescription')}
        >
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              name="talkDescription"
              rows={4}
              maxLength={5000}
              defaultValue={value('talkDescription')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={INPUT}
            />
          )}
        </Field>
      </Group>

      <Group title={t('event')}>
        <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <Field name="eventName" label={t('eventName')} error={error('eventName')}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                name="eventName"
                required
                maxLength={200}
                placeholder="Bastlírna #3"
                defaultValue={value('eventName')}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                className={INPUT}
              />
            )}
          </Field>
          <Field name="eventDate" label={t('eventDate')} error={error('eventDate')}>
            {({ id, describedBy, invalid }) => (
              <input
                ref={eventDateRef}
                id={id}
                name="eventDate"
                type="date"
                required
                defaultValue={value('eventDate')}
                aria-describedby={describedBy}
                aria-invalid={invalid}
                className={`${INPUT} scheme-dark`}
              />
            )}
          </Field>
        </div>
        <Field name="language" label={t('language')} error={error('language')}>
          {({ id, describedBy, invalid }) => (
            <select
              id={id}
              name="language"
              defaultValue={value('language') ?? 'cs'}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={`${INPUT} sm:w-60`}
            >
              {LANGUAGES.map((language) => (
                <option key={language} value={language}>
                  {t(`languages.${language}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </Group>

      <Group title={t('sources')}>
        <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label={t('sources')}>
          {PROCESSING_PROFILES.map((item) => (
            <Choice
              key={item}
              type="radio"
              name="profile"
              value={item}
              label={t(`profiles.${item}.label`)}
              hint={t(`profiles.${item}.files`)}
              defaultChecked={profile === item}
            />
          ))}
        </div>
      </Group>

      <Group title={t('outputs')}>
        <div className="grid gap-3 sm:grid-cols-2">
          {OUTPUTS.map((item) => (
            <Choice
              key={item}
              type="checkbox"
              name="outputs"
              value={item}
              label={t(`outputLabels.${item}`)}
              defaultChecked={outputs.includes(item)}
            />
          ))}
        </div>
        {error('outputs') ? <p className="text-xs text-amber">[chyba] {error('outputs')}</p> : null}
      </Group>

      <Group title={t('reelSettings')}>
        <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t('reelSettings')}>
          {REEL_MODES.map((item) => (
            <Choice
              key={item}
              type="radio"
              name="reelMode"
              value={item}
              label={t(`reelModes.${item}.label`)}
              hint={t(`reelModes.${item}.hint`)}
              defaultChecked={(value('reelMode') ?? 'montage') === item}
            />
          ))}
        </div>
        <Field
          name="reelCount"
          label={t('reelCount')}
          hint={t('reelCountHint')}
          error={error('reelSettings')}
        >
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              name="reelCount"
              type="number"
              min={1}
              max={10}
              step={1}
              defaultValue={value('reelCount') ?? '1'}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={`${INPUT} sm:w-32`}
            />
          )}
        </Field>
        <Field
          name="reelDurationSeconds"
          label={t('reelDuration')}
          hint={t('reelDurationHint')}
          error={error('reelDurationSeconds')}
        >
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              name="reelDurationSeconds"
              type="number"
              min={5}
              max={180}
              step={1}
              defaultValue={value('reelDurationSeconds') ?? ''}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={`${INPUT} sm:w-32`}
            />
          )}
        </Field>
      </Group>

      <Group title={t('mode')}>
        <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={t('mode')}>
          {PROCESSING_MODES.map((item) => (
            <Choice
              key={item}
              type="radio"
              name="mode"
              value={item}
              label={t(`modes.${item}.label`)}
              hint={t(`modes.${item}.hint`)}
              defaultChecked={mode === item}
            />
          ))}
        </div>
      </Group>

      <Group title={t('editing')}>
        <Field
          name="vocabulary"
          label={t('vocabulary')}
          hint={t('vocabularyHint')}
          error={error('vocabulary')}
        >
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              name="vocabulary"
              rows={2}
              placeholder="ESP32, MQTT, Home Assistant"
              defaultValue={value('vocabulary')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={INPUT}
            />
          )}
        </Field>
        <Field
          name="editorialInstructions"
          label={t('editorialInstructions')}
          hint={t('editorialInstructionsHint')}
          error={error('editorialInstructions')}
        >
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              name="editorialInstructions"
              rows={3}
              maxLength={5000}
              defaultValue={value('editorialInstructions')}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              className={INPUT}
            />
          )}
        </Field>
      </Group>

      <div className="flex flex-col gap-6 border-t border-line pt-6">
        <div className="flex flex-col gap-2">
          <Choice
            type="checkbox"
            name="consentConfirmed"
            value="on"
            label={t('consent')}
            defaultChecked={value('consentConfirmed') === 'on'}
          />
          {error('consentConfirmed') ? (
            <p className="text-xs text-amber">[chyba] {error('consentConfirmed')}</p>
          ) : null}
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? t('submitting') : t('submit')}
        </Button>
      </div>
    </form>
  );
};
