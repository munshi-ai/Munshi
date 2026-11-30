'use client';

import React from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import type { DraftBlock } from '@/contracts';
import { EditableBlock } from './EditableBlock';

interface EmailLayoutProps {
  blocks: DraftBlock[];
  groundingPolicy: 'strict' | 'facts' | 'creative';
}

export const EmailLayout: React.FC<EmailLayoutProps> = ({
  blocks,
  groundingPolicy,
}) => {
  const { contacts } = useMunshiStore();

  const getBlock = (role: string) => blocks.find((b) => b.role === role);

  const subject = getBlock('subject');
  const salutation = getBlock('salutation');
  const closing = getBlock('closing');

  // Sequential body and other content blocks
  const contentBlocks = blocks.filter(
    (b) =>
      b.role !== 'subject' &&
      b.role !== 'salutation' &&
      b.role !== 'closing' &&
      b.role !== 'disclaimer'
  );

  const recipientEmail = contacts[0]?.email || 'recipient@example.com';

  return (
    <div className="layout-email w-full rounded-[4px] border border-munshi-border bg-munshi-surface overflow-hidden shadow-2xs">
      {/* Email Header Card */}
      <div className="border-b border-munshi-border bg-munshi-surface-subtle/60 p-3.5 sm:p-4 space-y-2.5 text-xs print:bg-transparent print:px-0 print:pt-0 print:pb-3 print:border-neutral-300">
        <div className="flex items-start sm:items-center gap-2">
          <span className="w-14 sm:w-16 shrink-0 font-semibold text-munshi-muted uppercase tracking-wider select-none text-[11px]">
            To:
          </span>
          <span className="font-mono font-medium text-munshi-foreground break-all">
            {recipientEmail}
          </span>
        </div>
        <div className="flex items-start gap-2">
          <span className="w-14 sm:w-16 shrink-0 font-semibold text-munshi-muted uppercase tracking-wider pt-1.5 select-none text-[11px]">
            Subject:
          </span>
          <div className="flex-1 font-bold text-munshi-foreground text-sm">
            {subject ? (
              <EditableBlock
                block={subject}
                groundingPolicy={groundingPolicy}
                textareaClassName="font-bold text-munshi-foreground text-sm"
                placeholder="Email Subject..."
              />
            ) : (
              <span className="text-munshi-muted italic">(No subject)</span>
            )}
          </div>
        </div>
      </div>

      {/* Email Body Area */}
      <div className="p-5 sm:p-6 space-y-4 text-xs sm:text-sm text-munshi-foreground font-normal print:px-0 print:pb-0 print:pt-4 print:text-[11pt]">
        {salutation && (
          <div className="font-semibold text-munshi-foreground">
            <EditableBlock
              block={salutation}
              groundingPolicy={groundingPolicy}
              textareaClassName="font-semibold text-munshi-foreground"
              placeholder="Salutation (e.g., Dear Team,)..."
            />
          </div>
        )}

        <div className="space-y-4">
          {contentBlocks.map((b) => (
            <EditableBlock
              key={b.id}
              block={b}
              groundingPolicy={groundingPolicy}
              textareaClassName={
                b.role === 'heading'
                  ? 'font-bold text-sm sm:text-base text-munshi-foreground'
                  : 'text-munshi-foreground leading-relaxed'
              }
              placeholder={b.role === 'heading' ? 'Heading...' : 'Type content...'}
            />
          ))}
        </div>

        {closing && (
          <div className="pt-4 font-medium text-munshi-foreground max-w-xs">
            <EditableBlock
              block={closing}
              groundingPolicy={groundingPolicy}
              textareaClassName="font-medium text-munshi-foreground"
              placeholder="Sign off (e.g., Best regards,)..."
            />
          </div>
        )}
      </div>
    </div>
  );
};
