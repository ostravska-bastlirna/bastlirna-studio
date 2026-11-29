import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { ArchitectureDiagram } from '@/components/how-it-works/architecture-diagram';
import { WorkflowDiagram } from '@/components/how-it-works/workflow-diagram';
import { TypedPrompt } from '@/components/ui/typed-prompt';
import { requireViewer } from '@/lib/auth/viewer';

const OUTPUTS = [
  'lecture',
  'reels',
  'subtitles',
  'transcript',
  'chapters',
  'youtube',
  'plan',
  'report',
] as const;

export const generateMetadata = async (): Promise<Metadata> => {
  const t = await getTranslations('howItWorks');

  return { title: t('title') };
};

const HowItWorksPage = async () => {
  await requireViewer();
  const t = await getTranslations('howItWorks');
  const missing = t.raw('missingList') as string[];

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-14 px-4 py-8 sm:px-8 sm:py-12"
    >
      <TypedPrompt command="man studio" />

      <section className="flex flex-col gap-4">
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {t('title')}
        </h1>
        <p className="max-w-[65ch] text-base text-muted">{t('intro')}</p>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="architecture">
        <h2 id="architecture" className="text-2xl font-medium tracking-[-0.04em] lowercase">
          {t('architecture')}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted">{t('architectureText')}</p>
        <ArchitectureDiagram />
      </section>

      <section className="flex flex-col gap-6" aria-labelledby="workflow">
        <div className="flex flex-col gap-3">
          <h2 id="workflow" className="text-2xl font-medium tracking-[-0.04em] lowercase">
            {t('workflow')}
          </h2>
          <p className="max-w-[65ch] text-sm text-muted">{t('workflowText')}</p>
        </div>
        <WorkflowDiagram />
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="outputs">
        <h2 id="outputs" className="text-2xl font-medium tracking-[-0.04em] lowercase">
          {t('outputs')}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted">{t('outputsText')}</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs text-muted">
                <th scope="col" className="py-2 pr-4 font-normal">
                  {t('outputHeaders.output')}
                </th>
                <th scope="col" className="py-2 pr-4 font-normal">
                  {t('outputHeaders.file')}
                </th>
                <th scope="col" className="py-2 font-normal">
                  {t('outputHeaders.format')}
                </th>
              </tr>
            </thead>
            <tbody>
              {OUTPUTS.map((key) => (
                <tr key={key} className="border-b border-line align-top">
                  <th scope="row" className="py-3 pr-4 font-normal text-ink">
                    {t(`outputList.${key}.name`)}
                  </th>
                  <td className="py-3 pr-4 text-xs text-azure">{t(`outputList.${key}.file`)}</td>
                  <td className="py-3 text-xs text-muted">{t(`outputList.${key}.format`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="flex flex-col gap-5" aria-labelledby="missing">
        <h2 id="missing" className="text-2xl font-medium tracking-[-0.04em] lowercase">
          {t('missing')}
        </h2>
        <ul className="flex max-w-[70ch] flex-col gap-2 text-sm text-muted">
          {missing.map((item) => (
            <li key={item} className="flex gap-3">
              <span aria-hidden className="shrink-0 text-amber">
                [ ]
              </span>
              {item}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
};

export default HowItWorksPage;
