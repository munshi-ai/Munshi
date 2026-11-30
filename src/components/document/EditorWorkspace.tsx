'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Columns2 } from 'lucide-react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { ROUTES } from '@/lib/routes';
import { DocumentCanvas } from './DocumentCanvas';
import { PreDraftConsultation } from './PreDraftConsultation';
import { FloatingCorrectionBar } from './FloatingCorrectionBar';
import { SideBySideEditor } from './SideBySideEditor';
import { UnfilledSlotsModal, type ExportActionType } from './UnfilledSlotsModal';
import { EditorEmptyState } from './EditorEmptyState';
import { EditorHeader } from './EditorHeader';
import { EditorUtilityStrip } from './EditorUtilityStrip';
import { EditorActionToolbar } from './EditorActionToolbar';
import { EditorSidePanel } from './EditorSidePanel';
import { getDocTypeById } from '@/config/doctypes';
import { getLanguageByCode } from '@/config/languages';
import { getTonesForCategory, isToneAllowedForType } from '@/config/tones';
import {
  buildSafeDownloadFilename,
  getDraftTitle,
  getUnfilledBlankSlots,
} from '@/lib/document-blocks';
import { downloadDraftAsPdf } from '@/lib/pdf';
import { copyDraftToClipboard, toggleDraftReadAloud } from '@/lib/draft-actions';
import { isAbortError, runDraftStreamWithActivity } from '@/lib/draft-stream-activity';
import {
  SELF_PROFILE_ID,
  resolveActiveSenderProfile,
  getActiveSenderContext,
  formatSenderProfileBlock,
  matchesAnyFormattedProfile,
} from '@/lib/profiles';
import { t } from '@/lib/i18n';

export const EditorWorkspace: React.FC = () => {
  const router = useRouter();
  const {
    draft,
    setDraft,
    caseState,
    activeCaseId,
    savedCases,
    draftHistory,
    draftHistoryIndex,
    prefs,
    setPrefs,
    statusNotification,
    editorActivity,
    setEditorActivity,
    notifySuccess,
    setError,
    editorViewMode,
    setEditorViewMode,
    isPlayingTTS,
    setIsPlayingTTS,
    userProfile,
    otherProfiles,
    activeProfileId,
    focusedEvidenceId,
    updateDraftBlock,
    commitDraftBlockEdit,
    setActiveProfileId,
    openProfileModal,
    setShowSendModal,
    setShowLangChangeDialog,
    saveCurrentDraft,
    undoDraft,
    redoDraft,
  } = useMunshiStore();

  const [copied, setCopied] = useState(false);
  const [verifyDrawerOpen, setVerifyDrawerOpen] = useState(false);
  const [evidenceDrawerOpen, setEvidenceDrawerOpen] = useState(false);
  const [sidePanelWidth, setSidePanelWidth] = useState(420);
  const [isResizingPanel, setIsResizingPanel] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ExportActionType | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const hasDraftBlocks = Boolean(draft && draft.blocks.length > 0);
  useEffect(() => {
    if (hasDraftBlocks && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [hasDraftBlocks, draft?.caseId]);

  useEffect(() => {
    if (!isResizingPanel) return;

    const handleMouseMove = (e: MouseEvent) => {
      setSidePanelWidth(Math.min(680, Math.max(320, window.innerWidth - e.clientX)));
    };
    const handleMouseUp = () => setIsResizingPanel(false);

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingPanel]);

  useEffect(() => {
    if (focusedEvidenceId) {
      setVerifyDrawerOpen(false);
      setEvidenceDrawerOpen(true);
    }
  }, [focusedEvidenceId]);

  const activeDocTypeId =
    draft?.docType || caseState?.docType || prefs.lastDocType || 'grievance';
  const docTypeDef = getDocTypeById(activeDocTypeId);
  const categoryId = docTypeDef?.category || 'complaints';
  const allowedTones = docTypeDef?.allowedTones || 'all';
  const availableTones = getTonesForCategory(categoryId).filter((tone) =>
    isToneAllowedForType(tone.id, allowedTones, categoryId),
  );

  const previousDraft =
    draftHistoryIndex > 0 ? draftHistory[draftHistoryIndex - 1] : null;

  const inputLangCode =
    caseState?.inputLang ||
    (prefs.dictationLang !== 'auto' ? prefs.dictationLang : null);
  const outputLangCode = draft?.lang || 'en-IN';
  const showVerifyButton = Boolean(
    inputLangCode && outputLangCode && inputLangCode !== outputLangCode,
  );
  const inputLangDef = inputLangCode ? getLanguageByCode(inputLangCode) : null;

  const unfilledSlots = getUnfilledBlankSlots(draft);

  const handleSaveDraft = () => {
    if (!draft) return;
    saveCurrentDraft();
    notifySuccess('All changes synced');
  };

  const executeDownload = () => {
    if (draft) downloadDraftAsPdf(draft);
  };

  const executePrint = () => {
    if (typeof window === 'undefined') return;
    const prevTitle = document.title;
    if (draft) {
      const dynamicName = buildSafeDownloadFilename(draft).replace(/\.pdf$/i, '');
      if (dynamicName) {
        document.title = dynamicName;
      }
    }
    const restoreTitle = () => {
      document.title = prevTitle;
      window.removeEventListener('afterprint', restoreTitle);
    };
    window.addEventListener('afterprint', restoreTitle);
    window.print();
    setTimeout(restoreTitle, 1000);
  };

  useEffect(() => {
    if (typeof window === 'undefined' || !draft) return;
    let prevTitle = document.title;
    const onBeforePrint = () => {
      prevTitle = document.title;
      const dynamicName = buildSafeDownloadFilename(draft).replace(/\.pdf$/i, '');
      if (dynamicName) {
        document.title = dynamicName;
      }
    };
    const onAfterPrint = () => {
      document.title = prevTitle;
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [draft]);

  const initiateExportAction = (action: ExportActionType, immediate: () => void) => {
    if (unfilledSlots.length > 0) {
      setConfirmAction(action);
    } else {
      immediate();
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!draft) return;
      const activeEl = document.activeElement;
      const isInput =
        activeEl?.tagName === 'INPUT' ||
        activeEl?.tagName === 'TEXTAREA' ||
        (activeEl as HTMLElement)?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveDraft();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        initiateExportAction('print', executePrint);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setVerifyDrawerOpen(false);
        setEvidenceDrawerOpen((prev) => !prev);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v') {
        if (showVerifyButton) {
          e.preventDefault();
          setEvidenceDrawerOpen(false);
          setVerifyDrawerOpen((prev) => !prev);
        }
        return;
      }

      if (!isInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redoDraft();
        } else {
          undoDraft();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  useEffect(() => {
    const flushSave = () => {
      if (useMunshiStore.getState().draft) {
        useMunshiStore.getState().saveCurrentDraft();
      }
    };
    window.addEventListener('beforeunload', flushSave);
    return () => {
      window.removeEventListener('beforeunload', flushSave);
      flushSave();
    };
  }, []);

  const titleFallback =
    docTypeDef && draft
      ? t(docTypeDef.labelKey, prefs.uiLang)
      : t('nav.active_editor', prefs.uiLang) || 'Active Editor';
  const activeSavedCase = savedCases.find(
    (c) => (activeCaseId && c.id === activeCaseId) || (draft && c.id === draft.caseId),
  );
  const chatTitle =
    activeSavedCase?.isTitleCustom && activeSavedCase.title.trim()
      ? activeSavedCase.title
      : getDraftTitle(draft, titleFallback, 40);

  const handleToggleReadAloud = () =>
    toggleDraftReadAloud({
      draft,
      isPlayingTTS,
      isStillPlaying: () => useMunshiStore.getState().isPlayingTTS,
      setIsPlayingTTS,
    });

  const handleCopyText = async () => {
    if (!draft) return;
    if (await copyDraftToClipboard(draft)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleSelectProfile = (selectedId: string) => {
    if (selectedId === SELF_PROFILE_ID && !userProfile.fullName.trim()) {
      openProfileModal({ mode: 'self', applyToDraft: true });
      return;
    }

    setActiveProfileId(selectedId);
    if (!draft) return;

    const resolved = resolveActiveSenderProfile(userProfile, otherProfiles, selectedId);
    const sender = draft.blocks.find((b) => b.role === 'sender');
    if (!sender) return;

    if (resolved.mode === 'custom') {
      if (matchesAnyFormattedProfile(sender.text, userProfile, otherProfiles)) {
        const placeholderSender = '[Full Name of Applicant]\n[Postal Address]\n[Phone / Email]';
        updateDraftBlock(sender.id, placeholderSender);
        commitDraftBlockEdit(sender.id, placeholderSender);
      }
      return;
    }

    if (resolved.profile) {
      const formattedProfile = formatSenderProfileBlock(resolved.profile);
      updateDraftBlock(sender.id, formattedProfile);
      commitDraftBlockEdit(sender.id, formattedProfile);
    }
  };

  const handleSelectTone = async (toneId: string) => {
    if (!caseState) {
      setPrefs({ tone: { id: toneId } });
      return;
    }

    const controller = new AbortController();
    const snapshot = draft;

    try {
      setPrefs({ tone: { id: toneId } });
      const targetLang =
        prefs.letterLang === 'same' ? caseState.inputLang || 'en-IN' : prefs.letterLang;

      const { draft: newDraft, aborted } = await runDraftStreamWithActivity({
        payload: {
          case: caseState,
          letterLang: targetLang,
          tone: { id: toneId },
          params: caseState.params || {},
          today: new Date().toISOString().split('T')[0],
          toneChange: { id: toneId },
          currentDraft: snapshot || undefined,
          senderProfile: getActiveSenderContext(userProfile, otherProfiles, activeProfileId)
            .senderProfile,
        },
        snapshotDraft: snapshot,
        initialOrbState: 'solving',
        initialText: `Adjusting tone to ${toneId}...`,
        controller,
        setDraft,
        setEditorActivity,
      });

      if (aborted || !newDraft) {
        setEditorActivity(null);
        return;
      }

      setDraft(newDraft, true);
      notifySuccess(`Refined tone to ${toneId} · v${newDraft.version}`);
    } catch (err: unknown) {
      setEditorActivity(null);
      if (!isAbortError(err)) {
        setError(err as import('@/contracts').ApiError, () => handleSelectTone(toneId));
      }
    }
  };

  const isStreamingDraft = Boolean(draft && draft.blocks.length === 0 && editorActivity);
  const hasDraftToDisplay = Boolean(draft && (draft.blocks.length > 0 || editorActivity));
  const isEmptyLanding =
    !hasDraftToDisplay &&
    !(caseState && (caseState.missing?.length ?? 0) > 0);
  const isSidePanelOpen =
    evidenceDrawerOpen || (verifyDrawerOpen && Boolean(draft && inputLangCode));
  const evidenceCount =
    (caseState?.docs?.length || 0) + (caseState?.segments?.length || 0);

  return (
    <div
      id="editor-workspace"
      className="relative flex flex-row h-full w-full overflow-hidden bg-munshi-bg transition-colors"
    >
      <div className="flex-1 min-w-0 relative flex flex-col h-full overflow-hidden transition-all duration-200 ease-out">
        <EditorHeader
          title={chatTitle}
          draftVersion={draft?.version}
          statusNotification={statusNotification}
          onBack={() => {
            if (draft) saveCurrentDraft();
            router.push(ROUTES.home);
          }}
        />

        <div className="relative flex-1 min-h-0 flex flex-col">
          {!isEmptyLanding && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-4 bg-gradient-to-b from-munshi-bg/90 to-transparent z-10 no-print"
            />
          )}

          <div
            ref={scrollContainerRef}
            className={`flex-1 min-h-0 px-4 sm:px-6 pt-1.5 pb-4 relative flex flex-col overscroll-y-contain ${
              isEmptyLanding ? 'overflow-hidden' : 'overflow-y-auto'
            }`}
          >
            {caseState && (!draft || draft.blocks.length === 0) && !isStreamingDraft && (caseState.missing?.length ?? 0) > 0 ? (
              <div className="w-full animate-in fade-in slide-in-from-bottom-2 duration-300">
                <PreDraftConsultation
                  onDraftGenerated={(newDraft) => {
                    setDraft(newDraft, true);
                    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' });
                  }}
                />
              </div>
            ) : !hasDraftToDisplay || !draft ? (
              <EditorEmptyState />
            ) : (
              <div className="w-full max-w-[860px] mx-auto flex flex-col items-center justify-start pb-6 sm:pb-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
                {editorViewMode === 'side-by-side' ? (
                  <div className="w-full space-y-4">
                    <div className="w-full max-w-[820px] mx-auto flex items-center justify-end no-print">
                      <button
                        type="button"
                        onClick={() => setEditorViewMode('single')}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-munshi-border bg-munshi-surface hover:bg-munshi-surface-subtle text-xs font-medium text-munshi-foreground transition-colors cursor-pointer shadow-2xs"
                      >
                        <Columns2 className="w-3.5 h-3.5 text-munshi-accent" />
                        <span>Back to Single Sheet</span>
                      </button>
                    </div>
                    <SideBySideEditor currentDraft={draft} previousDraft={previousDraft} />
                  </div>
                ) : (
                  <div className="w-full flex flex-col items-center justify-start">
                    <EditorUtilityStrip
                      uiLang={prefs.uiLang}
                      draftLang={draft.lang}
                      draftVersion={draft.version}
                      selectedToneId={prefs.tone && 'id' in prefs.tone ? prefs.tone.id : 'formal'}
                      availableTones={availableTones}
                      userProfile={userProfile}
                      otherProfiles={otherProfiles}
                      activeProfileId={activeProfileId}
                      showVerifyButton={showVerifyButton}
                      inputLangDef={inputLangDef}
                      hasPreviousDraft={Boolean(previousDraft)}
                      evidenceDrawerOpen={evidenceDrawerOpen}
                      verifyDrawerOpen={verifyDrawerOpen}
                      sidePanelWidth={sidePanelWidth}
                      editorViewMode={editorViewMode}
                      evidenceCount={evidenceCount}
                      onSelectProfile={handleSelectProfile}
                      onCreateOtherProfile={() =>
                        openProfileModal({ mode: 'create-other', applyToDraft: true })
                      }
                      onEditActiveProfile={() => {
                        const resolved = resolveActiveSenderProfile(
                          userProfile,
                          otherProfiles,
                          activeProfileId,
                        );
                        if (resolved.mode === 'other') {
                          openProfileModal({
                            mode: 'edit-other',
                            profileId: resolved.id,
                            applyToDraft: true,
                          });
                        } else {
                          openProfileModal({ mode: 'self', applyToDraft: true });
                        }
                      }}
                      onManageProfiles={() => router.push(ROUTES.profile)}
                      onSelectTone={handleSelectTone}
                      onSelectLanguage={(targetLang) => {
                        if (targetLang && targetLang !== draft.lang) {
                          setShowLangChangeDialog({ targetLang });
                        }
                      }}
                      onOpenVerify={() => {
                        setEvidenceDrawerOpen(false);
                        setVerifyDrawerOpen(true);
                      }}
                      onCompare={() => setEditorViewMode('side-by-side')}
                      onToggleEvidence={() => {
                        setVerifyDrawerOpen(false);
                        setEvidenceDrawerOpen((prev) => !prev);
                      }}
                    />

                    <DocumentCanvas draft={draft} />

                    <EditorActionToolbar
                      isPlayingTTS={isPlayingTTS}
                      copied={copied}
                      onToggleReadAloud={handleToggleReadAloud}
                      onCopyText={handleCopyText}
                      onDownload={() => initiateExportAction('download', executeDownload)}
                      onPrint={() => initiateExportAction('print', executePrint)}
                      onSend={() => initiateExportAction('send', () => setShowSendModal(true))}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {hasDraftToDisplay && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-munshi-bg/90 to-transparent z-10 no-print"
            />
          )}
        </div>

        {hasDraftToDisplay && (
          <div className="shrink-0 px-4 sm:px-6 pt-1 pb-2 sm:pb-4 bg-munshi-bg z-20 no-print">
            <FloatingCorrectionBar />
          </div>
        )}
      </div>

      <EditorSidePanel
        isOpen={isSidePanelOpen}
        sidePanelWidth={sidePanelWidth}
        isResizing={isResizingPanel}
        draft={draft}
        inputLangCode={inputLangCode}
        verifyDrawerOpen={verifyDrawerOpen}
        evidenceDrawerOpen={evidenceDrawerOpen}
        onStartResize={() => setIsResizingPanel(true)}
        onStepWidth={(delta) =>
          setSidePanelWidth((w) => Math.min(680, Math.max(320, w + delta)))
        }
        onCloseVerify={() => setVerifyDrawerOpen(false)}
        onCloseEvidence={() => setEvidenceDrawerOpen(false)}
      />

      <UnfilledSlotsModal
        action={confirmAction}
        slots={unfilledSlots}
        onCancel={() => setConfirmAction(null)}
        onConfirm={(action) => {
          setConfirmAction(null);
          if (action === 'print') executePrint();
          else if (action === 'download') executeDownload();
          else if (action === 'send') setShowSendModal(true);
        }}
      />
    </div>
  );
};
