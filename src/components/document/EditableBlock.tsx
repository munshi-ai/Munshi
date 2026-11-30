'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { getLanguageByCode } from '@/config/languages';
import type { DraftBlock } from '@/contracts';
import { FileText, Lock } from 'lucide-react';

interface EditableBlockProps {
  block: DraftBlock;
  className?: string;
  textareaClassName?: string;
  groundingPolicy?: 'strict' | 'facts' | 'creative';
  placeholder?: string;
  prefix?: React.ReactNode;
  readOnly?: boolean;
}

export const EditableBlock: React.FC<EditableBlockProps> = ({
  block,
  className = '',
  textareaClassName = '',
  groundingPolicy = 'facts',
  placeholder = 'Type to edit...',
  prefix,
  readOnly = false,
}) => {
  const {
    draft,
    currentTTSBlockId,
    focusedEvidenceId,
    setFocusedEvidenceId,
    updateDraftBlock,
    commitDraftBlockEdit,
  } = useMunshiStore();

  const [text, setText] = useState(block.text);
  const [isFocused, setIsFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const langDef = getLanguageByCode(draft?.lang || 'en-IN');
  const isPlaying = currentTTSBlockId === block.id;
  const isLocked = block.locked || readOnly;

  // Sync external text updates (tone changes, translations, streaming)
  useEffect(() => {
    setText(block.text);
  }, [block.text]);

  const autoResize = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 24)}px`;
  };

  useEffect(() => {
    autoResize();
  }, [text, isFocused]);

  useEffect(() => {
    if (isFocused) {
      textareaRef.current?.focus();
      autoResize();
    }
  }, [isFocused]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newText = e.target.value;
    setText(newText);
    updateDraftBlock(block.id, newText);
  };

  const handleFocus = () => {
    setIsFocused(true);
  };

  const handleBlur = () => {
    setIsFocused(false);
    commitDraftBlockEdit(block.id, text);
  };

  const fontFamilyStyle = langDef?.fontFamily
    ? { fontFamily: langDef.fontFamily }
    : undefined;

  const isIndic = langDef?.script && langDef.script !== 'Latin';
  const leadingClass = isIndic
    ? 'leading-[1.8] tracking-normal'
    : 'leading-relaxed tracking-normal';

  // Soft inline blank slot styling for genuinely missing placeholders [ ... ] (ZERO warning triangles)
  const renderTextWithBlankSlots = (content: string) => {
    const parts = content.split(/(\[[^\]]+\])/g);
    return parts.map((part, idx) => {
      if (part.startsWith('[') && part.endsWith(']')) {
        return (
          <span
            key={idx}
            className="inline-block bg-[#FDF6E2] text-[#785318] dark:bg-[#2B2312] dark:text-[#E5AD47] border-b border-dashed border-[#785318]/50 dark:border-[#E5AD47]/50 px-1 py-0.5 rounded-[2px] font-mono text-xs mx-0.5 select-text"
          >
            {part}
          </span>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  };

  if (isLocked) {
    return (
      <div
        className={`group relative rounded-[3px] -mx-2 px-2 -my-0.5 py-0.5 transition-colors ${
          isPlaying ? 'bg-amber-50/70 dark:bg-amber-950/30 ring-1 ring-amber-400' : ''
        } ${className}`}
      >
        <div className="flex items-start gap-1.5 text-munshi-muted">
          <Lock className="h-3.5 w-3.5 text-munshi-muted/80 mt-1 shrink-0 no-print" />
          <p
            dir="auto"
            style={fontFamilyStyle}
            className={`whitespace-pre-line text-munshi-foreground ${leadingClass} ${textareaClassName}`}
          >
            {renderTextWithBlankSlots(text)}
          </p>
        </div>
      </div>
    );
  }

  // Check if text has unfilled placeholder bracket slots
  const hasPlaceholders = /\[[^\]]+\]/.test(text);

  return (
    <div
      className={`group relative rounded-[3px] transition-colors print:mx-0 print:px-0 print:my-0 print:py-0 print:bg-transparent print:ring-0 print:rounded-none ${
        isPlaying
          ? 'bg-amber-50/70 dark:bg-amber-950/30 ring-1 ring-amber-400 -mx-2 px-2 -my-0.5 py-0.5'
          : isFocused
          ? 'bg-munshi-surface ring-1 ring-munshi-border shadow-2xs -mx-2 px-2 -my-0.5 py-0.5'
          : 'hover:bg-munshi-surface-subtle/50 -mx-2 px-2 -my-0.5 py-0.5 cursor-text'
      } ${className}`}
    >
      {/* Print-only clean vector paragraph (zero scrollbar artifacts in PDF) */}
      <div className="hidden print:block">
        <p
          dir="auto"
          style={fontFamilyStyle}
          className={`whitespace-pre-line ${leadingClass} ${textareaClassName} !text-black`}
        >
          {prefix && <span className="mr-1.5 font-bold">{prefix}</span>}
          {text}
        </p>
      </div>

      {/* Screen in-place editor */}
      <div className="print:hidden">
        {!isFocused ? (
          /* Quiet Editorial Reader View: Perfect alignment, selectable across paragraphs */
          <div
            dir="auto"
            style={fontFamilyStyle}
            onClick={handleFocus}
            className={`w-full whitespace-pre-line text-munshi-foreground ${leadingClass} cursor-text select-text ${textareaClassName}`}
          >
            {prefix && (
              <span className="inline-block mr-1.5 select-none">{prefix}</span>
            )}
            {renderTextWithBlankSlots(text)}
          </div>
        ) : (
          /* Active Click-to-Edit Mode: Borderless, focused textarea */
          <div className="flex items-start gap-1.5">
            {prefix && (
              <div className="shrink-0 select-none pt-0.5">{prefix}</div>
            )}
            <div className="relative w-full">
              <textarea
                ref={textareaRef}
                rows={1}
                value={text}
                dir="auto"
                spellCheck={false}
                onChange={handleChange}
                onFocus={handleFocus}
                onBlur={handleBlur}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  }
                }}
                placeholder={placeholder}
                style={fontFamilyStyle}
                className={`w-full resize-none overflow-hidden bg-transparent border-0 p-0 text-munshi-foreground focus:outline-none focus:ring-0 font-[inherit] ${leadingClass} placeholder:text-munshi-muted/50 transition-colors ${textareaClassName}`}
              />
            </div>
          </div>
        )}

        {/* Quiet Provenance & Citation Chips (ZERO warning triangles or caution badges) */}
        {groundingPolicy !== 'creative' && block.evidenceIds && block.evidenceIds.length > 0 && (
          <div
            className={`mt-1 flex flex-wrap items-center gap-1.5 transition-opacity ${
              isFocused ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            {block.evidenceIds.map((evId) => (
              <button
                key={evId}
                type="button"
                onClick={() =>
                  setFocusedEvidenceId(focusedEvidenceId === evId ? null : evId)
                }
                className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                  focusedEvidenceId === evId
                    ? 'bg-munshi-foreground text-munshi-surface'
                    : 'bg-munshi-surface-subtle text-munshi-muted hover:text-munshi-foreground'
                }`}
              >
                <FileText className="h-2.5 w-2.5" />
                <span>Citation</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
