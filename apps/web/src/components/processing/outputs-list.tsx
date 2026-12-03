import Image from 'next/image';
import { useTranslations } from 'next-intl';

import type { ArtifactView } from '@studio/db';

import { isJsonPreviewable } from '@/components/processing/json-format';
import { JsonPreview } from '@/components/processing/json-preview';
import { VideoPlayer } from './video-player';
import { formatBytes } from '@/lib/format-bytes';

type OutputsListProps = { recordingId: string; outputs: ArtifactView[]; compact?: boolean };

/**
 * Outputs with downloads; the lecture video plays in place (range requests seek) and
 * JSON outputs open formatted in a modal.
 */
export const OutputsList = ({ recordingId, outputs, compact = false }: OutputsListProps) => {
  const t = useTranslations('outputs');
  const href = (id: string) => `/api/recordings/${recordingId}/artifacts/${id}`;
  const lecture = outputs.find((item) => item.kind === 'lecture_video');
  const reels = outputs.filter((item) => item.kind === 'reel');
  const images = outputs.filter((item) => item.contentType.startsWith('image/'));
  const headingId = `outputs-${recordingId}`;

  const files =
    outputs.length === 0 ? (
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
              <a href={`${href(item.id)}?download`} className="text-azure hover:text-azure-bright">
                {t('download')}
              </a>
            </span>
          </li>
        ))}
      </ul>
    );

  return (
    <section className="flex flex-col gap-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-sm text-muted lowercase">
          {t('title')}
        </h2>
        {outputs.length > 1 ? (
          <a
            href={`/api/recordings/${recordingId}/artifacts/archive${compact ? '?final=1' : ''}`}
            className="text-xs text-azure hover:text-azure-bright"
          >
            {t('downloadAll')}
          </a>
        ) : null}
      </div>
      {lecture ? <VideoPlayer src={href(lecture.id)} label={t('play')} /> : null}
      {reels.length > 0 ? (
        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {reels.map((reel) => (
            <VideoPlayer key={reel.id} src={href(reel.id)} label={reel.fileName} portrait />
          ))}
        </div>
      ) : null}
      {images.length > 0 ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {images.map((image) => (
            <Image
              key={image.id}
              src={href(image.id)}
              alt={image.fileName}
              width={1280}
              height={720}
              unoptimized
              className="h-auto w-full border border-line object-contain"
            />
          ))}
        </div>
      ) : null}
      {compact && outputs.length > 0 ? (
        <details className="border-t border-line pt-3">
          <summary className="cursor-pointer text-xs text-muted">
            {t('files', { count: outputs.length })}
          </summary>
          <div className="pt-3">{files}</div>
        </details>
      ) : (
        files
      )}
    </section>
  );
};
