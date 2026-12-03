'use client';

import { useRef, useState, type RefObject, type ReactEventHandler } from 'react';

import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';

import { enterVideoFullscreen } from './video-fullscreen';

type VideoPlayerProps = {
  src: string;
  label: string;
  portrait?: boolean;
  videoRef?: RefObject<HTMLVideoElement | null>;
  onTimeUpdate?: ReactEventHandler<HTMLVideoElement>;
};

/** Explicit fullscreen control stays available even on narrow portrait players. */
export const VideoPlayer = ({
  src,
  label,
  portrait = false,
  videoRef,
  onTimeUpdate,
}: VideoPlayerProps) => {
  const t = useTranslations('video');
  const localVideo = useRef<HTMLVideoElement>(null);
  const video = videoRef ?? localVideo;
  const [failed, setFailed] = useState(false);

  const fullscreen = async () => {
    if (!video.current) {
      return;
    }

    setFailed(false);
    try {
      await enterVideoFullscreen(video.current);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <video
        ref={video}
        controls
        playsInline
        preload="metadata"
        src={src}
        onTimeUpdate={onTimeUpdate}
        aria-label={label}
        className={`w-full border border-line bg-surface object-contain [&:fullscreen]:h-screen [&:fullscreen]:w-screen [&:fullscreen]:max-w-none ${portrait ? 'aspect-[9/16] max-w-[16rem] self-center' : ''}`}
      />
      <Button
        tone="quiet"
        onClick={() => void fullscreen()}
        aria-label={t('fullscreenLabel', { title: label })}
      >
        {t('fullscreen')}
      </Button>
      {failed ? (
        <p role="alert" className="text-xs text-amber">
          {t('fullscreenFailed')}{' '}
          <a href={src} target="_blank" rel="noopener noreferrer" className="underline">
            {t('open')}
          </a>
        </p>
      ) : null}
    </div>
  );
};
