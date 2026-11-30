'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ThinkingOrb } from 'thinking-orbs';
import { useMunshiStore } from '@/store/useMunshiStore';
import { MunshiApiClient } from '@/lib/api-client';
import { ROUTES } from '@/lib/routes';
import { VoiceRecorder, formatTime } from '@/lib/audio';
import { detectScriptLanguage } from '@/config/languages';
import { t } from '@/lib/i18n';
import {
  createInitialDraftSnapshot,
  isAbortError,
  resolveLetterLang,
  runDraftStreamWithActivity,
} from '@/lib/draft-stream-activity';
import { LanguagePairSelector } from '@/components/common/LanguagePairSelector';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { AttachmentTray } from '@/components/capture/AttachmentTray';
import { useAttachmentStaging } from '@/hooks/useAttachmentStaging';
import { MAX_ATTACHMENTS_PER_CASE, MAX_PDF_PAGES_PER_DOC } from '@/lib/document-validation';
import { getActiveSenderContext } from '@/lib/profiles';
import {
  Mic,
  Square,
  Paperclip,
  ArrowRight,
  Loader2,
  X,
  FileText,
  UploadCloud,
  AlertCircle,
} from 'lucide-react';
import type { Segment, Lang } from '@/contracts';

const POPULAR_DOC_TYPES = [
  { id: 'auto', labelKey: 'home.format_auto' },
  { id: 'grievance', labelKey: 'doctype.grievance.label' },
  { id: 'billing_dispute', labelKey: 'doctype.billing_dispute.label' },
  { id: 'consumer_complaint', labelKey: 'doctype.consumer_complaint.label' },
  { id: 'rti', labelKey: 'doctype.rti_application.label' },
  { id: 'formal_application', labelKey: 'doctype.formal_application.label' },
  { id: 'general_email', labelKey: 'doctype.general_email.label' },
  { id: 'general_letter', labelKey: 'doctype.general_letter.label' },
  { id: 'job_application', labelKey: 'doctype.job_application.label' },
  { id: 'resignation', labelKey: 'doctype.resignation_letter.label' },
  { id: 'poem', labelKey: 'doctype.poem.label' },
  { id: 'short_story', labelKey: 'doctype.short_story.label' },
];

const ROTATING_PLACEHOLDERS = [
  'home.input_placeholder_1',
  'home.input_placeholder_2',
  'home.input_placeholder_3',
  'home.input_placeholder_4',
  'home.input_placeholder_5',
];

export const WritingInput: React.FC = () => {
  const router = useRouter();
  const {
    caseState,
    authStatus,
    userProfile,
    otherProfiles,
    activeProfileId,
    theme,
    setShowSignInModal,
    setCaseState,
    setDraft,
    setActivePhoneTab,
    prefs,
    setLoading,
    setEditorActivity,
    setError,
  } = useMunshiStore();

  const [promptText, setPromptText] = useState('');
  const [detectedVoiceLang, setDetectedVoiceLang] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingLabel, setProcessingLabel] = useState('');
  const [selectedFormat, setSelectedFormat] = useState('auto');
  const [isDragging, setIsDragging] = useState(false);
  const [fileValidationError, setFileValidationError] = useState<string | null>(null);
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [animStage, setAnimStage] = useState<'visible' | 'exiting' | 'entering'>('visible');

  const {
    attachments,
    summary,
    notice,
    isProcessingBatch,
    addFiles,
    removeAttachment,
    clearAll,
    dismissNotice,
    processAllStaged,
    retryAttachment,
    cancelBatchProcessing,
  } = useAttachmentStaging();

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);
  const animTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submitControllerRef = useRef<AbortController | null>(null);

  const showFileError = useCallback((msg: string) => {
    setFileValidationError(msg);
    if (errorTimeoutRef.current) clearTimeout(errorTimeoutRef.current);
    errorTimeoutRef.current = setTimeout(() => {
      setFileValidationError(null);
    }, 6500);
  }, []);

  // Rotate example placeholders when idle
  useEffect(() => {
    if (promptText.trim() || isRecording || isProcessing || attachments.length > 0) {
      if (animTimeoutRef.current) clearTimeout(animTimeoutRef.current);
      setAnimStage('visible');
      return;
    }

    const interval = setInterval(() => {
      setAnimStage('exiting');
      animTimeoutRef.current = setTimeout(() => {
        setPlaceholderIndex((prev) => (prev + 1) % ROTATING_PLACEHOLDERS.length);
        setAnimStage('entering');
        animTimeoutRef.current = setTimeout(() => {
          setAnimStage('visible');
        }, 40);
      }, 350);
    }, 5500);

    return () => {
      clearInterval(interval);
      if (animTimeoutRef.current) clearTimeout(animTimeoutRef.current);
    };
  }, [promptText, isRecording, isProcessing, attachments.length]);

  // Prevent browser from navigating on accidental window drops
  useEffect(() => {
    const preventDefaultDrag = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', preventDefaultDrag);
    window.addEventListener('drop', preventDefaultDrag);
    return () => {
      window.removeEventListener('dragover', preventDefaultDrag);
      window.removeEventListener('drop', preventDefaultDrag);
    };
  }, []);

  // Auto-resize textarea up to 120px
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      const scrollHeight = textareaRef.current.scrollHeight;
      textareaRef.current.style.height = `${Math.min(Math.max(scrollHeight, 44), 120)}px`;
    }
  }, [promptText]);

  const toggleRecordingRef = useRef<() => void>(() => {});
  const handleCancelSubmit = useCallback(() => {
    if (submitControllerRef.current) {
      submitControllerRef.current.abort();
      submitControllerRef.current = null;
    }
    cancelBatchProcessing();
    setIsProcessing(false);
    setProcessingLabel('');
    setLoading(false);
  }, [cancelBatchProcessing, setLoading]);

  useEffect(() => {
    const onGlobalToggleMic = () => toggleRecordingRef.current();
    window.addEventListener('munshi:toggle-mic', onGlobalToggleMic);
    return () => {
      window.removeEventListener('munshi:toggle-mic', onGlobalToggleMic);
      if (submitControllerRef.current) submitControllerRef.current.abort();
      if (recorderRef.current) recorderRef.current.cancel();
      if (timerRef.current) clearInterval(timerRef.current);
      if (errorTimeoutRef.current) clearTimeout(errorTimeoutRef.current);
    };
  }, []);

  // Allow Esc key to cancel active OCR or understanding request
  useEffect(() => {
    if (!isProcessing && !isProcessingBatch) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancelSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isProcessing, isProcessingBatch, handleCancelSubmit]);

  const stopAndTranscribeRecording = async (): Promise<{
    transcript: string;
    sttLang: string | null;
  }> => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsRecording(false);
    if (!recorderRef.current) {
      return { transcript: '', sttLang: null };
    }

    setIsTranscribingAudio(true);
    try {
      const blob = await recorderRef.current.stop();
      if (blob.size < 500) {
        return { transcript: '', sttLang: null };
      }
      const lang = prefs.dictationLang || 'auto';
      const { segments } = await MunshiApiClient.speechToText(blob, lang);
      const transcript = segments.map((s) => s.text).join(' ').trim();
      const sttLang = segments.find((s) => s.lang && s.lang !== 'auto')?.lang || null;
      if (sttLang) setDetectedVoiceLang(sttLang);
      if (transcript) {
        setPromptText((prev) => (prev ? `${prev}\n${transcript}` : transcript));
      }
      return { transcript, sttLang };
    } finally {
      setIsTranscribingAudio(false);
    }
  };

  const toggleRecording = async () => {
    if (isRecording) {
      try {
        await stopAndTranscribeRecording();
      } catch (err: unknown) {
        setError(err as import('@/contracts').ApiError);
      }
    } else {
      if (authStatus === 'unauthenticated') {
        setShowSignInModal(true);
        return;
      }
      try {
        const recorder = new VoiceRecorder();
        await recorder.start();
        recorderRef.current = recorder;
        setIsRecording(true);
        setRecordSeconds(0);
        timerRef.current = setInterval(() => {
          setRecordSeconds((sec) => sec + 1);
        }, 1000);
      } catch (err: unknown) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Could not access microphone. Please enable microphone access in your browser settings.';
        setError({
          code: 'VALIDATION_FAILED',
          message,
          retryable: false,
          requestId: '',
        });
      }
    }
  };

  toggleRecordingRef.current = toggleRecording;

  // Stage files locally without triggering Vision OCR until user presses Next/Start
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileValidationError(null);
    if (e.target.files && e.target.files.length > 0) {
      await addFiles(e.target.files);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = summary.atCapacity ? 'none' : 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    setFileValidationError(null);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      await addFiles(files);
    }
  };

  const handleContinue = async () => {
    const hasPrompt = Boolean(promptText.trim());
    const hasAttachments = attachments.length > 0;
    if (!hasPrompt && !isRecording && !hasAttachments && !caseState?.segments?.length) return;
    if (isProcessing || isProcessingBatch || isTranscribingAudio) return;

    if (authStatus === 'unauthenticated') {
      setShowSignInModal(true);
      return;
    }

    const controller = new AbortController();
    submitControllerRef.current = controller;

    try {
      setFileValidationError(null);
      dismissNotice();
      setIsProcessing(true);

      let activePromptText = promptText.trim();
      let activeVoiceLang = detectedVoiceLang;

      if (isRecording) {
        setProcessingLabel('Transcribing speech...');
        setLoading(true, 'Transcribing speech...');
        try {
          const { transcript, sttLang } = await stopAndTranscribeRecording();
          if (transcript) {
            activePromptText = activePromptText
              ? `${activePromptText}\n${transcript}`
              : transcript;
          }
          if (sttLang) {
            activeVoiceLang = sttLang;
          }
        } catch (err: unknown) {
          setError(err as import('@/contracts').ApiError);
          return;
        }
      }

      if (!activePromptText && !hasAttachments && !caseState?.segments?.length) {
        return;
      }

      let docsToSubmit: import('@/contracts').CaseDoc[] = [];

      if (hasAttachments) {
        setProcessingLabel(
          attachments.length === 1
            ? `Reading ${attachments[0].name}...`
            : `Reading ${attachments.length} attached documents...`,
        );
        setLoading(true, 'Reading attached documents...');

        const ocrResult = await processAllStaged(controller.signal);
        if (ocrResult.aborted || controller.signal.aborted) {
          return;
        }
        if (!ocrResult.allSucceeded) {
          showFileError(
            ocrResult.failedCount > 0
              ? `${ocrResult.failedCount} attachment${ocrResult.failedCount === 1 ? '' : 's'} could not be read. Retry or remove failed items to continue.`
              : 'Some attachments could not finish processing. Please retry or remove pending items to continue.',
          );
          return;
        }
        docsToSubmit = ocrResult.docs;
      }

      setProcessingLabel(t('home.step_understanding', prefs.uiLang));
      setLoading(true, 'Understanding your request...');

      const effectivePrompt =
        activePromptText ||
        (docsToSubmit.length > 0
          ? `Draft an appropriate document based on the attached ${
              docsToSubmit.length === 1
                ? `document (${docsToSubmit[0].name})`
                : `${docsToSubmit.length} documents (${docsToSubmit.map((d) => d.name).join(', ')})`
            }, incorporating key details, dates, and identifiers.`
          : '');

      const detectedScript = detectScriptLanguage(effectivePrompt);
      const inputLang =
        prefs.dictationLang !== 'auto'
          ? prefs.dictationLang
          : activeVoiceLang || detectedScript || prefs.uiLang || 'en-IN';

      const segments: Segment[] = [
        {
          id: `seg_${Date.now()}`,
          text: effectivePrompt,
          startMs: 0,
          endMs: 0,
          lang: inputLang as Lang,
        },
      ];

      const senderContext = getActiveSenderContext(userProfile, otherProfiles, activeProfileId);

      const understoodCase = await MunshiApiClient.understand(
        {
          docTypeId: selectedFormat,
          customBrief: effectivePrompt,
          params: {},
          segments,
          docs: docsToSubmit,
          inputLang,
          senderProfile: senderContext.senderProfile,
          draftingForSelf: senderContext.draftingForSelf,
        },
        controller.signal,
      );

      if (controller.signal.aborted) return;

      setCaseState(understoodCase);

      if ((understoodCase.missing?.length ?? 0) > 0) {
        setDraft(null);
        router.push(ROUTES.editor);
        setActivePhoneTab('document');
        return;
      }

      // Stream draft onto canvas immediately
      const letterLang = resolveLetterLang(prefs.letterLang, understoodCase.inputLang);
      const tone = prefs.tone || { id: 'formal' };
      const initialDraft = createInitialDraftSnapshot(understoodCase, letterLang, tone);
      const draftController = new AbortController();

      setLoading(false);
      setIsProcessing(false);
      setProcessingLabel('');
      setDraft(initialDraft, false);
      router.push(ROUTES.editor);
      setActivePhoneTab('document');

      const { draft: finalDraft, aborted } = await runDraftStreamWithActivity({
        payload: {
          case: understoodCase,
          letterLang,
          tone,
          params: understoodCase.params || {},
          today: new Date().toISOString().split('T')[0],
          senderProfile: senderContext.senderProfile,
        },
        snapshotDraft: initialDraft,
        initialOrbState: 'solving',
        initialText: 'Drafting your document...',
        controller: draftController,
        setDraft,
        setEditorActivity,
      });

      setEditorActivity(null);
      if (aborted || !finalDraft) {
        setDraft(null, false);
        return;
      }
      setDraft(finalDraft, true);
    } catch (err: unknown) {
      setEditorActivity(null);
      if (!isAbortError(err)) {
        setDraft(null, false);
        setError(err as import('@/contracts').ApiError, handleContinue);
      }
    } finally {
      submitControllerRef.current = null;
      setLoading(false);
      setIsProcessing(false);
      setProcessingLabel('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      e.key === 'Tab' &&
      !e.shiftKey &&
      !promptText.trim() &&
      !isRecording &&
      !isTranscribingAudio
    ) {
      const currentPlaceholder = t(ROTATING_PLACEHOLDERS[placeholderIndex], prefs.uiLang);
      if (currentPlaceholder) {
        e.preventDefault();
        setPromptText(currentPlaceholder);
      }
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleContinue();
    }
  };

  const activeAlert = fileValidationError || notice;
  const isBusy = isProcessing || isProcessingBatch;
  const isDarkTheme =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const accentColor = isDarkTheme ? '#D97E52' : '#B66B45';

  return (
    <div className="w-full flex flex-col gap-3">
      {/* 1. Clean Language Pair Selector */}
      <div className="relative z-30">
        <LanguagePairSelector />
      </div>

      {/* 2. Seamless Prompt Card with Multi-File Drag & Drop */}
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative z-10 w-full overflow-hidden rounded-2xl border bg-munshi-surface shadow-paper transition-all duration-200 focus-within:border-munshi-accent/50 focus-within:ring-2 focus-within:ring-munshi-accent/15 ${
          isDragging
            ? 'border-munshi-accent border-dashed ring-4 ring-munshi-accent/10 bg-munshi-accent-soft/20'
            : 'border-munshi-border'
        }`}
      >
        {/* Top 2px progress rail during OCR or understanding */}
        {isBusy && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 z-30 h-[2px] bg-munshi-accent-soft overflow-hidden pointer-events-none"
          >
            <div className="h-full w-1/3 bg-munshi-accent animate-[munshi-progress_1.4s_ease-in-out_infinite] motion-reduce:animate-none motion-reduce:w-full" />
          </div>
        )}

        {/* Drag & Drop Visual Overlay */}
        {isDragging && (
          <div className="absolute inset-0 z-40 rounded-2xl bg-munshi-surface/95 backdrop-blur-2xs flex flex-col items-center justify-center p-6 text-center animate-dropdown-bottom pointer-events-none select-none">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-munshi-accent text-white mb-2.5 shadow-xs">
              <UploadCloud className="h-6 w-6 stroke-[2]" />
            </div>
            <p className="text-sm font-semibold text-munshi-foreground">
              {summary.atCapacity
                ? `Attachment limit reached (${summary.count}/${MAX_ATTACHMENTS_PER_CASE})`
                : 'Drop documents, bills, or photos here'}
            </p>
            <p className="text-xs text-munshi-muted mt-0.5">
              {summary.atCapacity
                ? 'Remove an existing attachment to add another'
                : `Up to ${MAX_ATTACHMENTS_PER_CASE} files · PDF (max ${MAX_PDF_PAGES_PER_DOC} pages), PNG, JPG, or WebP`}
            </p>
          </div>
        )}

        {/* Inline File Validation / Batch Notice Banner */}
        {activeAlert && (
          <div className="mx-3 sm:mx-4 mt-3 p-2.5 sm:p-3 rounded-xl border border-munshi-danger/30 bg-munshi-danger-soft/80 text-xs text-munshi-danger flex items-center justify-between gap-3 animate-dropdown-bottom">
            <div className="flex items-start sm:items-center gap-2 min-w-0 flex-1">
              <AlertCircle className="h-4 w-4 shrink-0 text-munshi-danger mt-0.5 sm:mt-0" />
              <span className="font-medium break-words">{activeAlert}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setFileValidationError(null);
                dismissNotice();
              }}
              className="p-1 rounded-md text-munshi-danger hover:bg-munshi-danger/10 transition-colors cursor-pointer shrink-0"
              title="Dismiss notice"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Staged / Processing Attachment Cards */}
        {attachments.length > 0 && (
          <div className="mx-3 sm:mx-4 mt-3">
            <AttachmentTray
              attachments={attachments}
              summary={summary}
              isProcessing={isBusy}
              onRemove={removeAttachment}
              onRetry={retryAttachment}
              onClearAll={clearAll}
            />
          </div>
        )}

        {/* Text Input Area */}
        <div className="relative px-4 pt-3 pb-2 sm:px-5 sm:pt-3.5 sm:pb-2.5 min-h-[4.5rem]">
          {!promptText && !isRecording && !isTranscribingAudio && attachments.length === 0 && (
            <div
              aria-hidden="true"
              className={`absolute inset-x-4 top-3 sm:inset-x-5 sm:top-3.5 pointer-events-none select-none text-sm sm:text-base text-munshi-muted/50 leading-relaxed font-sans line-clamp-2 ${
                animStage === 'exiting'
                  ? 'opacity-0 translate-y-2.5 transition-all duration-300 ease-in'
                  : animStage === 'entering'
                    ? 'opacity-0 -translate-y-2.5 transition-none'
                    : 'opacity-100 translate-y-0 transition-all duration-500 ease-out'
              }`}
            >
              {t(ROTATING_PLACEHOLDERS[placeholderIndex], prefs.uiLang)}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={promptText}
            onChange={(e) => {
              const nextVal = e.target.value;
              setPromptText(nextVal);
              if (!nextVal.trim()) setDetectedVoiceLang(null);
            }}
            onKeyDown={handleKeyDown}
            disabled={isTranscribingAudio || isBusy}
            placeholder={
              isTranscribingAudio
                ? 'Transcribing your audio...'
                : isRecording
                  ? `${t('home.listening', prefs.uiLang)} (${formatTime(recordSeconds)})`
                  : attachments.length > 0
                    ? 'Add context or speak what you need drafted (optional)...'
                    : undefined
            }
            rows={2}
            className="relative z-10 w-full resize-none border-0 bg-transparent p-0 text-sm sm:text-base text-munshi-foreground placeholder:text-munshi-muted/60 focus:outline-none focus:ring-0 leading-relaxed font-sans max-h-32 overflow-y-auto scrollbar-thin disabled:opacity-70"
          />
        </div>

        {/* Seamless Action Bar or Live Processing Strip */}
        {isBusy ? (
          <div className="flex items-center justify-between gap-3 px-3.5 sm:px-4 pb-3 pt-1 border-t border-munshi-border-subtle/70">
            <div className="flex items-center gap-2.5 min-w-0">
              <ThinkingOrb
                state="solving"
                size={20}
                color={accentColor}
                theme={isDarkTheme ? 'dark' : 'light'}
                aria-label={processingLabel || 'Processing'}
              />
              <span
                role="status"
                aria-live="polite"
                className="text-xs font-medium text-munshi-foreground truncate"
              >
                {processingLabel || 'Preparing your draft...'}
              </span>
            </div>

            <button
              type="button"
              onClick={handleCancelSubmit}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-munshi-border bg-munshi-surface-subtle hover:bg-munshi-danger-soft hover:text-munshi-danger hover:border-munshi-danger/30 text-xs font-medium text-munshi-muted transition-colors cursor-pointer shrink-0"
              title="Cancel (Esc)"
            >
              <X className="h-3.5 w-3.5" />
              <span>Cancel</span>
              <span className="hidden sm:inline text-[10px] font-mono opacity-75">Esc</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 px-3 sm:px-3.5 pb-3 pt-0">
            {/* Left Actions: Attach Documents (Multiple, Deferred OCR) */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => {
                  if (authStatus === 'unauthenticated') {
                    setShowSignInModal(true);
                    return;
                  }
                  fileInputRef.current?.click();
                }}
                disabled={isBusy || summary.atCapacity}
                title={
                  summary.atCapacity
                    ? `Maximum ${MAX_ATTACHMENTS_PER_CASE} attachments attached`
                    : t('home.upload_doc', prefs.uiLang)
                }
                aria-label={t('home.upload_doc', prefs.uiLang)}
                className="flex h-9 items-center justify-center gap-1.5 px-2 rounded-xl text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Paperclip className="h-4.5 w-4.5 stroke-[1.8]" />
                {summary.count > 0 && (
                  <span className="text-[11px] font-semibold text-munshi-accent-strong tabular-nums">
                    {summary.count}/{summary.maxCount}
                  </span>
                )}
              </button>
            </div>

            {/* Right Actions: [ Document Format ] + [ Speak ] + [ Continue / Start ] */}
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              <SelectDropdown
                value={selectedFormat}
                onChange={setSelectedFormat}
                options={POPULAR_DOC_TYPES.map((fmt) => ({
                  value: fmt.id,
                  label: t(fmt.labelKey, prefs.uiLang),
                }))}
                icon={<FileText className="h-3.5 w-3.5 text-munshi-accent shrink-0" />}
                title={t('home.format_selector', prefs.uiLang)}
                headerTitle={t('home.format_selector', prefs.uiLang)}
                menuPlacement="bottom"
                menuAlign="right"
                menuClassName="w-64"
                buttonClassName="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl border border-munshi-border bg-munshi-surface text-xs font-medium text-munshi-foreground hover:bg-munshi-surface-subtle transition-colors cursor-pointer max-w-[130px] sm:max-w-none truncate"
              />

              <button
                type="button"
                onClick={toggleRecording}
                disabled={isTranscribingAudio}
                title={
                  isTranscribingAudio
                    ? 'Transcribing audio...'
                    : isRecording
                      ? t('home.stop', prefs.uiLang)
                      : t('home.speak_btn', prefs.uiLang)
                }
                aria-label={
                  isTranscribingAudio
                    ? 'Transcribing audio...'
                    : isRecording
                      ? t('home.stop', prefs.uiLang)
                      : t('home.speak_btn', prefs.uiLang)
                }
                className={`flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl transition-all cursor-pointer ${
                  isTranscribingAudio
                    ? 'bg-munshi-accent-soft text-munshi-accent-strong border border-munshi-accent/30 animate-pulse'
                    : isRecording
                      ? 'bg-munshi-accent text-white animate-pulse shadow-sm'
                      : 'text-munshi-muted hover:text-munshi-accent hover:bg-munshi-surface-subtle'
                }`}
              >
                {isTranscribingAudio ? (
                  <Loader2 className="h-4.5 w-4.5 animate-spin text-munshi-accent" />
                ) : isRecording ? (
                  <Square className="h-4.5 w-4.5 fill-current" />
                ) : (
                  <Mic className="h-4.5 w-4.5 stroke-[1.8]" />
                )}
              </button>

              <button
                type="button"
                onClick={handleContinue}
                disabled={
                  isTranscribingAudio ||
                  (!isRecording &&
                    !promptText.trim() &&
                    attachments.length === 0 &&
                    !caseState?.segments?.length)
                }
                title="Generate document (Ctrl+Enter)"
                aria-label="Generate document"
                className="flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-xl bg-munshi-foreground text-munshi-surface hover:opacity-90 active:scale-95 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed shadow-xs"
              >
                <ArrowRight className="h-4.5 w-4.5 stroke-[2.2]" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
