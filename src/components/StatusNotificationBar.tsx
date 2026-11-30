'use client';

import React from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { t } from '@/lib/i18n';
import { Loader2, AlertCircle, RefreshCw, X } from 'lucide-react';

export const StatusNotificationBar: React.FC = () => {
  const {
    isLoading,
    loadingMessage,
    error,
    errorRetryAction,
    setError,
    prefs,
    activeView,
    showSendModal,
    showLangChangeDialog,
    showCustomTypeModal,
    showShortcutsModal,
    showProfileModal,
    showSignInModal,
  } = useMunshiStore();

  // Suppress all global status bars when a modal is open so status never leaks or dims behind modals
  const isAnyModalOpen =
    showSendModal ||
    !!showLangChangeDialog ||
    showCustomTypeModal ||
    showShortcutsModal ||
    showProfileModal ||
    showSignInModal;

  if (isAnyModalOpen) return null;

  // In 'editor' and 'home', progress is handled directly inside the active control
  const isInlineLoadingHandled = activeView === 'editor' || activeView === 'home';
  if (isInlineLoadingHandled && !error) return null;
  if (!isLoading && !error) return null;

  const userGuidance =
    error && 'userGuidance' in error && typeof (error as { userGuidance?: unknown }).userGuidance === 'string'
      ? (error as { userGuidance: string }).userGuidance
      : null;

  const handleRetry = () => {
    const retryFn = errorRetryAction;
    setError(null);
    if (retryFn) {
      retryFn();
    }
  };

  return (
    <>
      {/* 1. Loading State (for secondary views): Top-center slot + thin rail, clear of right HeaderControls */}
      {isLoading && !isInlineLoadingHandled && (
        <>
          <div
            aria-hidden="true"
            className="fixed inset-x-0 top-0 z-50 h-[2px] bg-munshi-accent-soft overflow-hidden pointer-events-none"
          >
            <div className="h-full w-1/3 bg-munshi-accent animate-[munshi-progress_1.4s_ease-in-out_infinite] motion-reduce:animate-none motion-reduce:w-full" />
          </div>
          <div
            role="status"
            aria-live="polite"
            className="fixed top-3 left-1/2 -translate-x-1/2 z-50 pointer-events-none select-none animate-in fade-in slide-in-from-top-2 duration-150"
          >
            <div className="flex items-center gap-2 bg-munshi-surface border border-munshi-border rounded-full px-3.5 py-1.5 text-xs text-munshi-foreground shadow-modal">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-munshi-accent" />
              <span className="truncate font-medium max-w-[200px] sm:max-w-xs">
                {loadingMessage || t('app.loading', prefs.uiLang)}
              </span>
            </div>
          </div>
        </>
      )}

      {/* 2. Error State: Positioned below the header row so it never overlaps HeaderControls */}
      {error && (
        <aside
          role="alert"
          aria-live="assertive"
          className="fixed top-16 inset-x-3 sm:inset-x-auto sm:right-5 z-50 sm:w-full sm:max-w-md pointer-events-auto select-none animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-start justify-between gap-3 bg-munshi-surface border border-munshi-danger/30 rounded-xl p-3.5 text-xs text-munshi-danger shadow-modal">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0 text-munshi-danger mt-0.5" />
              <div className="min-w-0">
                <span className="font-semibold block text-munshi-foreground">
                  {error.message || t(`error.${error.code}`, prefs.uiLang) || 'An error occurred'}
                </span>
                {userGuidance && (
                  <span className="text-[11px] text-munshi-muted mt-0.5 block leading-relaxed">
                    {userGuidance}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {error.retryable && errorRetryAction && (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="flex items-center gap-1 rounded-md bg-munshi-danger/10 hover:bg-munshi-danger/20 px-2 py-1 text-[11px] font-semibold text-munshi-danger transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>{t('app.retry', prefs.uiLang)}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setError(null)}
                title="Dismiss notice"
                aria-label="Dismiss notice"
                className="rounded-md p-1 text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle transition-colors cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </aside>
      )}
    </>
  );
};
