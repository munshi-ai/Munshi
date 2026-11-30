'use client';

import React from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { getDocTypeById } from '@/config/doctypes';
import { getLanguageByCode } from '@/config/languages';
import { LetterLayout } from './LetterLayout';
import { EmailLayout } from './EmailLayout';
import { ProseLayout } from './ProseLayout';
import { VerseLayout } from './VerseLayout';
import { FileText } from 'lucide-react';
import type { Draft } from '@/contracts';

interface DocumentCanvasProps {
  draft: Draft;
}

export const DocumentCanvas: React.FC<DocumentCanvasProps> = ({ draft }) => {
  const editorActivity = useMunshiStore((s) => s.editorActivity);
  const docTypeDef = getDocTypeById(draft.docType);
  const groundingPolicy = docTypeDef?.grounding || 'facts';
  const langDef = getLanguageByCode(draft.lang);

  const fontFamilyStyle = langDef?.fontFamily
    ? { fontFamily: langDef.fontFamily }
    : undefined;

  const isIndic = langDef?.script && langDef.script !== 'Latin';
  const leadingClass = isIndic
    ? 'leading-[1.8] tracking-normal'
    : 'leading-relaxed tracking-normal';

  // Disclaimer block moved cleanly OUTSIDE and BELOW the paper sheet
  const disclaimerBlock = draft.blocks.find((b) => b.role === 'disclaimer');

  const renderLayout = () => {
    switch (draft.layout) {
      case 'letter':
        return (
          <LetterLayout
            blocks={draft.blocks}
            groundingPolicy={groundingPolicy}
            lang={draft.lang}
          />
        );
      case 'email':
        return (
          <EmailLayout
            blocks={draft.blocks}
            groundingPolicy={groundingPolicy}
          />
        );
      case 'verse':
        return (
          <VerseLayout
            blocks={draft.blocks}
            groundingPolicy={groundingPolicy}
          />
        );
      case 'prose':
      default:
        return (
          <ProseLayout
            blocks={draft.blocks}
            groundingPolicy={groundingPolicy}
          />
        );
    }
  };

  return (
    <div className="w-full flex flex-col items-center justify-start py-1.5 sm:py-2 px-1 sm:px-3 print:block print:p-0">
      {/* Crisp Genuine A4 Paper Sheet (Archival bond paper resting on desk) */}
      <div
        id="munshi-document-preview"
        style={fontFamilyStyle}
        className={`document-sheet relative overflow-hidden print:overflow-visible w-full max-w-[820px] min-h-[360px] sm:min-h-[520px] md:min-h-[560px] rounded-[4px] border border-munshi-border bg-munshi-surface text-munshi-foreground p-4 sm:p-10 md:p-14 shadow-paper transition-all select-text ${leadingClass}`}
      >
        {editorActivity && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-[2px] bg-munshi-accent-soft overflow-hidden no-print"
          >
            <div className="h-full w-1/3 bg-munshi-accent animate-[munshi-progress_1.4s_ease-in-out_infinite] motion-reduce:animate-none motion-reduce:w-full" />
          </div>
        )}
        {renderLayout()}
      </div>

      {/* AI-Assisted Statutory Disclaimer - Cleanly OUTSIDE and BELOW the paper sheet */}
      {disclaimerBlock && (
        <div className="w-full max-w-[820px] mt-4 p-3.5 sm:p-4 rounded-xl border border-munshi-border bg-munshi-surface text-xs text-munshi-muted no-print select-none shadow-2xs">
          <div className="font-semibold text-munshi-foreground mb-1 flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-munshi-accent" />
            <span>Official Notice</span>
          </div>
          <p className="leading-relaxed italic">
            {disclaimerBlock.text}
          </p>
        </div>
      )}
    </div>
  );
};
