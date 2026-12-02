'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { formatJson } from '@/components/processing/json-format';
import { Button } from '@/components/ui/button';

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; text: string }
  | { status: 'error' };

type JsonPreviewProps = { href: string; fileName: string };

/** File name that opens a modal with the formatted JSON, loaded on first open. */
export const JsonPreview = ({ href, fileName }: JsonPreviewProps) => {
  const t = useTranslations('outputs');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<PreviewState>({ status: 'idle' });
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'copyFailed'>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
    } catch {
      setCopyState('copyFailed');
    }

    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopyState('idle'), 2000);
  };

  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const open = async () => {
    dialogRef.current?.showModal();

    if (state.status === 'ready' || state.status === 'loading') {
      return;
    }

    setState({ status: 'loading' });

    try {
      const response = await fetch(href, { cache: 'no-store' });

      if (!response.ok) {
        throw new Error(`status ${response.status}`);
      }

      setState({ status: 'ready', text: formatJson(await response.text()) });
    } catch {
      setState({ status: 'error' });
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void open()}
        className="truncate text-left text-ink underline decoration-line underline-offset-4 hover:text-azure hover:decoration-azure"
        aria-haspopup="dialog"
      >
        {fileName}
      </button>
      <dialog
        ref={dialogRef}
        aria-label={fileName}
        onClick={(event) => {
          // A click on the backdrop lands on the dialog element itself.
          if (event.target === event.currentTarget) {
            event.currentTarget.close();
          }
        }}
        className="m-auto max-h-[85vh] w-[min(64rem,calc(100vw-2rem))] border border-line bg-ground p-0 text-ink backdrop:bg-ground/80"
      >
        <div className="flex max-h-[85vh] flex-col">
          <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
            <span className="truncate text-sm">{fileName}</span>
            <span className="flex shrink-0 items-center gap-4 text-xs">
              {state.status === 'ready' ? (
                <button
                  type="button"
                  onClick={() => void copy(state.text)}
                  className="text-azure hover:text-azure-bright"
                >
                  {copyState === 'idle' ? t('copy') : t(copyState)}
                </button>
              ) : null}
              <span className="sr-only" role="status">
                {copyState === 'idle' ? '' : t(copyState)}
              </span>
              <a href={`${href}?download`} className="text-azure hover:text-azure-bright">
                {t('download')}
              </a>
              <Button tone="quiet" onClick={() => dialogRef.current?.close()}>
                {t('close')}
              </Button>
            </span>
          </header>
          <div className="min-h-0 overflow-auto px-4 py-3">
            {state.status === 'ready' ? (
              <pre className="text-xs leading-relaxed whitespace-pre">{state.text}</pre>
            ) : (
              <p className="text-sm text-muted" role="status">
                {state.status === 'error' ? t('previewError') : t('loading')}
              </p>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
};
