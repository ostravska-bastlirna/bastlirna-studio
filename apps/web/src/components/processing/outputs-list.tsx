import { useTranslations } from 'next-intl';

import type { ArtifactView } from '@studio/db';

import { isJsonPreviewable } from '@/components/processing/json-format';
import { JsonPreview } from '@/components/processing/json-preview';
import { formatBytes } from '@/components/recordings/upload-board';

type OutputsListProps = { recordingId: string; outputs: ArtifactView[] };

/**
 * Outputs with downloads; the lecture video plays in place (range requests seek) and
 * JSON outputs open formatted in a modal.
 */
export const OutputsList = ({ recordingId, outputs }: OutputsListProps) => {
  const t = useTranslations('outputs');
  const href = (id: string) => `/api/recordings/${recordingId}/artifacts/${id}`;
  const lecture = outputs.find((item) => item.kind === 'lecture_video');

  return (
    <section className="flex flex-col gap-4" aria-labelledby="outputs-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="outputs-title" className="text-sm text-muted lowercase">
          {t('title')}
        </h2>
        {outputs.length > 1 ? (
          <a
            href={`/api/recordings/${recordingId}/artifacts/archive`}
            className="text-xs text-azure hover:text-azure-bright"
          >
            {t('downloadAll')}
          </a>
        ) : null}
      </div>
      {lecture ? (
        <video
          controls
          preload="metadata"
          src={href(lecture.id)}
          aria-label={t('play')}
          className="w-full border border-line bg-surface"
        />
      ) : null}
      {outputs.length === 0 ? (
        <p className="text-sm text-muted">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col border-t border-line">
          {outputs.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line py-3"
            >
              <span className="flex min-w-0 items-baseline gap-3 text-sm">
                <span className="shrink-0 text-xs text-muted">
                  {t.has(`kinds.${item.kind}`) ? t(`kinds.${item.kind}`) : item.kind}
                </span>
                {isJsonPreviewable(item) ? (
                  <JsonPreview href={href(item.id)} fileName={item.fileName} />
                ) : (
                  <span className="truncate text-ink">{item.fileName}</span>
                )}
              </span>
              <span className="flex items-baseline gap-4 text-xs">
                <span className="text-muted">{formatBytes(item.sizeBytes)}</span>
                <a
                  href={`${href(item.id)}?download`}
                  className="text-azure hover:text-azure-bright"
                >
                  {t('download')}
                </a>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
