import React, { useEffect, useRef } from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';
import { Portal } from './Portal';

export interface DialogProps {
  open?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  className?: string;
  dismissible?: boolean;
}

export const Dialog: React.FC<DialogProps> = ({
  open,
  isOpen,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = 'md',
  className,
  dismissible = true,
}) => {
  const isDialogOpen = open ?? isOpen ?? false;
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (dismissible && e.key === 'Escape' && isDialogOpen) {
        onClose();
      }
    };
    if (isDialogOpen) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dismissible, isDialogOpen, onClose]);

  if (!isDialogOpen) return null;

  const maxWidthStyles = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
  }[maxWidth];

  return (
    <Portal>
      <div
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        onClick={(e) => {
          if (dismissible && e.target === overlayRef.current) onClose();
        }}
        className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
      >
      <div
        className={twMerge(
          clsx(
            'relative w-full rounded-2xl bg-munshi-surface border border-munshi-border shadow-modal overflow-hidden animate-in zoom-in-95 duration-200 text-munshi-foreground',
            maxWidthStyles,
            className
          )
        )}
      >
        {/* Header */}
        {(title || description) && (
          <div className="flex items-start justify-between border-b border-munshi-border p-4 sm:p-5">
            <div>
              {title && (
                <h3 className="text-base font-semibold text-munshi-foreground font-interface">
                  {title}
                </h3>
              )}
              {description && (
                <p className="mt-1 text-xs text-munshi-muted leading-normal">{description}</p>
              )}
            </div>
            {dismissible && (
              <IconButton
                label="Close dialog"
                variant="ghost"
                size="sm"
                onClick={onClose}
                className="-mr-1 -mt-1 text-munshi-muted hover:text-munshi-foreground shrink-0"
              >
                <X className="w-4 h-4" />
              </IconButton>
            )}
          </div>
        )}

        {/* Content */}
        <div className="p-4 sm:p-5 overflow-y-auto scrollbar-thin max-h-[calc(90dvh-130px)]">{children}</div>

        {/* Footer */}
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-munshi-border bg-munshi-surface-subtle/50 px-4 sm:px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
      </div>
    </Portal>
  );
};
