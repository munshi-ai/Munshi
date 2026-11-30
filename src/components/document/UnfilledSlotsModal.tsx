'use client';

import React, { useEffect } from 'react';
import { AlertCircle } from 'lucide-react';
import { Portal } from '@/components/ui/Portal';

export type ExportActionType = 'print' | 'download' | 'send';

interface UnfilledSlotsModalProps {
  action: ExportActionType | null;
  slots: string[];
  onCancel: () => void;
  onConfirm: (action: ExportActionType) => void;
}

export const UnfilledSlotsModal: React.FC<UnfilledSlotsModalProps> = ({
  action,
  slots,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!action) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [action, onCancel]);

  if (!action) return null;

  const confirmLabel =
    action === 'print'
      ? 'Print Anyway'
      : action === 'download'
      ? 'Download Anyway'
      : 'Send Anyway';

  const visibleSlots = slots.slice(0, 8);
  const remainingCount = slots.length - visibleSlots.length;

  return (
    <Portal>
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unfilled-slots-title"
        className="w-full max-w-md rounded-2xl border border-munshi-border bg-munshi-surface p-6 shadow-modal space-y-4"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 p-2.5 text-amber-700 dark:text-amber-400 shrink-0">
            <AlertCircle className="h-5 w-5" />
          </div>
          <div className="space-y-1.5 min-w-0">
            <h3
              id="unfilled-slots-title"
              className="text-base font-semibold text-munshi-foreground"
            >
              Unfilled Placeholders Remaining
            </h3>
            <p className="text-xs text-munshi-muted leading-relaxed">
              Your document still contains placeholder slots. You can return to fill them in, or proceed with your {action} now.
            </p>
          </div>
        </div>

        {visibleSlots.length > 0 && (
          <div className="rounded-xl border border-munshi-border bg-munshi-bg/50 p-3 flex flex-wrap gap-1.5">
            {visibleSlots.map((slot, idx) => (
              <span
                key={`${slot}-${idx}`}
                className="inline-block bg-[#FDF6E2] text-[#785318] dark:bg-[#2B2312] dark:text-[#E5AD47] border-b border-dashed border-[#785318]/50 dark:border-[#E5AD47]/50 px-1.5 py-0.5 rounded-[2px] font-mono text-[11px]"
              >
                {slot}
              </span>
            ))}
            {remainingCount > 0 && (
              <span className="text-[11px] text-munshi-muted self-center px-1">
                +{remainingCount} more
              </span>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-munshi-border">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 rounded-lg border border-munshi-border bg-munshi-surface hover:bg-munshi-surface-subtle text-xs font-medium text-munshi-foreground transition-colors cursor-pointer"
          >
            Review Document
          </button>
          <button
            type="button"
            onClick={() => onConfirm(action)}
            className="px-3.5 py-1.5 rounded-lg bg-munshi-foreground text-munshi-surface hover:opacity-90 text-xs font-semibold transition-opacity cursor-pointer shadow-xs"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
      </div>
    </Portal>
  );
};
