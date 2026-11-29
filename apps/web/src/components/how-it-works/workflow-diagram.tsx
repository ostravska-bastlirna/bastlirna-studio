import { getTranslations } from 'next-intl/server';

import type { StageName } from '@studio/contracts';

type Condition = 'sync' | 'reels' | 'lecture' | 'notYet';
type Step =
  { stage: StageName; when?: Condition } | { upload: 'form' | 'upload' | 'validate' | 'queue' };
type Phase = { key: string; where: 'web' | 'worker' | 'you'; steps: Step[] };

// Mirrors STAGE_NAMES and buildStagePlan in packages/contracts (order and conditions).
const PHASES: Phase[] = [
  {
    key: 'upload',
    where: 'web',
    steps: [{ upload: 'form' }, { upload: 'upload' }, { upload: 'validate' }, { upload: 'queue' }],
  },
  {
    key: 'prepare',
    where: 'worker',
    steps: [{ stage: 'ingest' }, { stage: 'join' }, { stage: 'probe' }, { stage: 'proxy' }],
  },
  {
    key: 'sound',
    where: 'worker',
    steps: [{ stage: 'audio' }, { stage: 'sync', when: 'sync' }, { stage: 'transcript' }],
  },
  {
    key: 'suggest',
    where: 'worker',
    steps: [
      { stage: 'ai_editorial' },
      { stage: 'edit_plan', when: 'lecture' },
      { stage: 'highlights', when: 'reels' },
      { stage: 'previews', when: 'reels' },
    ],
  },
  { key: 'review', where: 'you', steps: [{ stage: 'review' }] },
  {
    key: 'produce',
    where: 'worker',
    steps: [
      { stage: 'layout', when: 'lecture' },
      { stage: 'brand', when: 'lecture' },
      { stage: 'render', when: 'lecture' },
      { stage: 'reels', when: 'reels' },
      { stage: 'check' },
      { stage: 'metadata' },
    ],
  },
  { key: 'store', where: 'worker', steps: [{ stage: 'persist' }] },
];

/**
 * The pipeline as one circuit trace: each phase is a pad, its steps are parts soldered
 * along it. Conditions read like code comments, missing steps are marked in amber.
 */
export const WorkflowDiagram = async () => {
  const t = await getTranslations();

  return (
    <ol className="relative flex flex-col">
      {PHASES.map((phase, index) => (
        <li key={phase.key} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 sm:gap-x-6">
          <div aria-hidden className="relative flex justify-center">
            <span
              className={`absolute top-0 w-0.5 ${index === 0 ? 'top-2' : ''} ${index === PHASES.length - 1 ? 'h-2' : 'bottom-0'} bg-line`}
            />
            <span
              className={`relative z-10 mt-1 size-4 border ${phase.where === 'you' ? 'border-amber bg-amber' : 'border-azure bg-ground'}`}
            />
          </div>
          <div className="flex flex-col gap-3 pb-10">
            <h3 className="flex flex-wrap items-baseline gap-x-3 text-xl font-medium tracking-[-0.04em] lowercase">
              {t(`howItWorks.phases.${phase.key}.title`)}
              <span className={`text-xs ${phase.where === 'you' ? 'text-amber' : 'text-azure'}`}>
                {t(`howItWorks.where.${phase.where}`)}
              </span>
            </h3>
            <p className="max-w-[65ch] text-sm text-muted">
              {t(`howItWorks.phases.${phase.key}.text`)}
            </p>
            <ul className="flex flex-wrap gap-2">
              {phase.steps.map((step) => {
                const label =
                  'upload' in step
                    ? t(`howItWorks.uploadSteps.${step.upload}`)
                    : t(`stage.${step.stage}`);
                const when = 'stage' in step ? step.when : undefined;
                const missing = when === 'notYet';

                return (
                  <li
                    key={label}
                    className={`flex flex-col border px-3 py-2 text-xs ${missing ? 'border-amber border-dashed' : 'border-line bg-surface'}`}
                  >
                    <span className={missing ? 'text-amber' : 'text-ink'}>{label}</span>
                    {when ? (
                      <span className={missing ? 'text-amber' : 'text-muted'}>
                        {missing ? '[' : '// '}
                        {t(`howItWorks.conditions.${when}`)}
                        {missing ? ']' : ''}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        </li>
      ))}
    </ol>
  );
};
