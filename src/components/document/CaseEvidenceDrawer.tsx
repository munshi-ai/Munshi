'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { DocumentUpload } from '@/components/capture/DocumentUpload';
import { getLanguageByCode } from '@/config/languages';
import {
  isAbortError,
  resolveLetterLang,
  runDraftStreamWithActivity,
} from '@/lib/draft-stream-activity';
import {
  X,
  Layers,
  FileText,
  MessageSquareQuote,
  Tag,
  Mail,
  Plus,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ShieldAlert,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import type { CaseDoc, Contact, Fact } from '@/contracts';
import { MAX_ATTACHMENTS_PER_CASE } from '@/lib/document-validation';
import { getActiveSenderContext } from '@/lib/profiles';

interface CaseEvidenceDrawerProps {
  isOpen: boolean;
  onClose: () => void;
}

export const CaseEvidenceDrawer: React.FC<CaseEvidenceDrawerProps> = ({
  isOpen,
  onClose,
}) => {
  const {
    caseState,
    draft,
    prefs,
    userProfile,
    otherProfiles,
    activeProfileId,
    setCaseState,
    removeCaseDoc,
    setDraft,
    setEditorActivity,
    setError,
    contacts,
    focusedEvidenceId,
    setFocusedEvidenceId,
    notifySuccess,
  } = useMunshiStore();

  const [showUpload, setShowUpload] = useState(false);
  const [hasEvidenceChanged, setHasEvidenceChanged] = useState(false);
  const [isRefreshingDraft, setIsRefreshingDraft] = useState(false);
  const [expandedDocs, setExpandedDocs] = useState<Record<string, boolean>>({});
  const highlightedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen && focusedEvidenceId && highlightedRef.current) {
      highlightedRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isOpen, focusedEvidenceId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const docs = caseState?.docs || [];
  const segments = caseState?.segments || [];
  const facts = caseState?.facts || [];
  const evidenceList = caseState?.evidence || [];

  const focusedEvidence = focusedEvidenceId
    ? evidenceList.find((ev) => ev.id === focusedEvidenceId)
    : null;

  const formatMs = (ms: number) => {
    const totalSecs = Math.floor(ms / 1000);
    const m = Math.floor(totalSecs / 60);
    const s = totalSecs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const toggleDocExpand = (docId: string) => {
    setExpandedDocs((prev) => ({ ...prev, [docId]: !prev[docId] }));
  };

  const handleBatchProcessed = (
    newDocs: CaseDoc[],
    newContacts?: Contact[],
  ) => {
    setCaseState((prev) => {
      if (!prev) return prev;
      const mergedDocs = [...prev.docs, ...newDocs];
      const mergedContacts = [...prev.contacts];
      if (newContacts && newContacts.length > 0) {
        for (const c of newContacts) {
          if (!mergedContacts.some((existing) => existing.email === c.email)) {
            mergedContacts.push(c);
          }
        }
      }
      return {
        ...prev,
        docs: mergedDocs,
        contacts: mergedContacts,
      };
    });

    const newlyExpanded: Record<string, boolean> = {};
    for (const d of newDocs) {
      newlyExpanded[d.id] = true;
    }
    setExpandedDocs((prev) => ({ ...prev, ...newlyExpanded }));
    setShowUpload(false);
    setHasEvidenceChanged(true);
    notifySuccess(
      newDocs.length === 1
        ? `Attached ${newDocs[0].name}`
        : `Attached ${newDocs.length} documents`,
    );
  };

  const handleDocumentProcessed = (
    doc: CaseDoc,
    _newFields?: Fact[],
    newContacts?: Contact[],
  ) => {
    handleBatchProcessed([doc], newContacts);
  };

  const handleRemoveDoc = (doc: CaseDoc) => {
    removeCaseDoc(doc.id);
    setHasEvidenceChanged(true);
    notifySuccess(`Removed ${doc.name}`);
  };

  const handleRefreshDraft = async () => {
    const latestCase = useMunshiStore.getState().caseState;
    if (!latestCase || isRefreshingDraft) return;

    const controller = new AbortController();
    const snapshot = draft;
    try {
      setIsRefreshingDraft(true);
      const letterLang = draft?.lang || resolveLetterLang(prefs.letterLang, latestCase.inputLang);
      const tone = draft?.tone || prefs.tone || { id: 'formal' };

      const { draft: refreshed, aborted } = await runDraftStreamWithActivity({
        payload: {
          case: latestCase,
          letterLang,
          tone,
          params: latestCase.params || {},
          today: new Date().toISOString().split('T')[0],
          mode: 'rewrite',
          currentDraft: snapshot || undefined,
          senderProfile: getActiveSenderContext(userProfile, otherProfiles, activeProfileId)
            .senderProfile,
        },
        snapshotDraft: snapshot,
        initialOrbState: 'solving',
        initialText: 'Updating draft with attached evidence...',
        controller,
        setDraft,
        setEditorActivity,
      });

      setEditorActivity(null);
      if (!aborted && refreshed) {
        setDraft(refreshed, true);
        setHasEvidenceChanged(false);
        notifySuccess(`Draft updated · v${refreshed.version}`);
      }
    } catch (err: unknown) {
      setEditorActivity(null);
      if (!isAbortError(err)) {
        setError(err as import('@/contracts').ApiError, handleRefreshDraft);
      }
    } finally {
      setIsRefreshingDraft(false);
    }
  };

  const hasAnyContent =
    docs.length > 0 || segments.length > 0 || facts.length > 0 || contacts.length > 0;
  const atAttachmentCap = docs.length >= MAX_ATTACHMENTS_PER_CASE;

  return (
    <aside
      role="complementary"
      aria-label="Evidence Drawer"
      className="h-full w-full bg-munshi-surface flex flex-col select-text min-h-0"
    >
      {/* Drawer Header */}
      <div className="flex items-center justify-between border-b border-munshi-border px-5 py-3.5 select-none bg-munshi-surface-subtle/50 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Layers className="h-4 w-4 text-munshi-accent shrink-0" />
          <h3 className="text-sm font-semibold text-munshi-foreground truncate">
            Evidence
          </h3>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {caseState && (
            <button
              type="button"
              disabled={atAttachmentCap && !showUpload}
              onClick={() => setShowUpload((prev) => !prev)}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-munshi-border bg-munshi-surface hover:bg-munshi-surface-subtle text-xs font-medium text-munshi-foreground transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
              title={
                atAttachmentCap
                  ? `Maximum ${MAX_ATTACHMENTS_PER_CASE} documents attached`
                  : 'Attach supplementary document or bill'
              }
            >
              <Plus className="h-3.5 w-3.5 text-munshi-accent shrink-0" />
              <span className="sm:hidden">Add</span>
              <span className="hidden sm:inline">Add Document</span>
            </button>
          )}
          <IconButton
            label="Close evidence drawer"
            size="sm"
            variant="ghost"
            onClick={onClose}
            className="text-munshi-muted hover:text-munshi-foreground shrink-0"
          >
            <X className="h-4 w-4" />
          </IconButton>
        </div>
      </div>

      {/* Drawer Content */}
      <div className="flex-1 overflow-y-auto p-5 sm:p-6 bg-munshi-bg/40 space-y-5">
        {/* Optional inline supplementary document upload (staged first, user confirms Analyze & Attach) */}
        {showUpload && (
          <div className="rounded-xl border border-munshi-border bg-munshi-surface p-3 shadow-2xs">
            <DocumentUpload
              uploadMode="expected"
              existingDocs={docs}
              onDocumentProcessed={handleDocumentProcessed}
              onBatchComplete={handleBatchProcessed}
            />
          </div>
        )}

        {/* Non-blocking prompt to refresh draft after evidence add/remove */}
        {hasEvidenceChanged && draft && (
          <div className="rounded-xl border border-munshi-accent/35 bg-munshi-accent-soft/50 p-3 flex items-center justify-between gap-3">
            <p className="text-xs text-munshi-foreground leading-snug">
              Attachments updated. Refresh the draft to sync enclosures and details.
            </p>
            <Button
              type="button"
              variant="subtle"
              size="xs"
              isLoading={isRefreshingDraft}
              onClick={handleRefreshDraft}
              icon={<RefreshCw className="h-3 w-3" />}
            >
              Refresh Draft
            </Button>
          </div>
        )}

        {/* Focused citation banner */}
        {focusedEvidence && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-900 dark:text-amber-300 uppercase tracking-wider text-[10px]">
                Highlighted Citation ({focusedEvidence.kind})
              </span>
              <button
                type="button"
                onClick={() => setFocusedEvidenceId(null)}
                className="text-[11px] text-amber-800 dark:text-amber-400 hover:underline cursor-pointer"
              >
                Clear highlight
              </button>
            </div>
            <p className="text-munshi-foreground leading-relaxed italic">
              &ldquo;{focusedEvidence.snippet}&rdquo;
            </p>
          </div>
        )}

        {!hasAnyContent && !showUpload ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-munshi-surface border border-munshi-border flex items-center justify-center text-munshi-muted mb-3">
              <Layers className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-munshi-foreground mb-1">
              No supporting evidence attached
            </p>
            <p className="text-xs text-munshi-muted max-w-xs leading-relaxed">
              Uploaded bills, OCR extracted facts, and spoken audio transcripts for this draft will appear here.
            </p>
          </div>
        ) : (
          <>
            {/* 1. Attached Documents */}
            {docs.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-munshi-muted flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-munshi-accent" />
                    <span>Attached Documents ({docs.length}/{MAX_ATTACHMENTS_PER_CASE})</span>
                  </h4>
                </div>

                <div className="space-y-2.5">
                  {docs.map((doc) => {
                    const isHighlighted = focusedEvidence?.docId === doc.id;
                    const isExpanded = expandedDocs[doc.id] ?? isHighlighted ?? docs.length === 1;

                    return (
                      <div
                        key={doc.id}
                        ref={isHighlighted ? highlightedRef : null}
                        className={`rounded-xl border bg-munshi-surface transition-all ${
                          isHighlighted
                            ? 'border-amber-400 ring-2 ring-amber-400/20'
                            : 'border-munshi-border'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 p-3.5">
                          <button
                            type="button"
                            onClick={() => toggleDocExpand(doc.id)}
                            className="flex flex-1 items-center gap-2.5 min-w-0 text-left cursor-pointer hover:opacity-85 transition-opacity"
                          >
                            <div className="w-8 h-8 rounded-lg bg-munshi-accent-soft text-munshi-accent-strong flex items-center justify-center shrink-0">
                              <FileText className="w-4 h-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-munshi-foreground truncate">
                                {doc.name}
                              </p>
                              <p className="text-[11px] text-munshi-muted">
                                {doc.pages} {doc.pages === 1 ? 'page' : 'pages'} · OCR extracted
                              </p>
                            </div>
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4 text-munshi-muted shrink-0" />
                            ) : (
                              <ChevronDown className="w-4 h-4 text-munshi-muted shrink-0" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRemoveDoc(doc)}
                            title={`Remove ${doc.name}`}
                            aria-label={`Remove ${doc.name}`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-munshi-muted hover:text-munshi-danger hover:bg-munshi-danger-soft/70 transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {isExpanded && doc.markdown && (
                          <div className="px-3.5 pb-3.5 pt-1 border-t border-munshi-border/60">
                            <pre className="whitespace-pre-wrap font-sans text-xs text-munshi-foreground/90 leading-relaxed max-h-56 overflow-y-auto bg-munshi-bg/50 rounded-lg p-3 border border-munshi-border/60">
                              {doc.markdown}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 2. Spoken Audio Transcript */}
            {segments.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-munshi-muted flex items-center gap-1.5">
                    <MessageSquareQuote className="w-3.5 h-3.5 text-munshi-accent" />
                    <span>Spoken Audio Transcript ({segments.length})</span>
                  </h4>
                </div>

                <div className="space-y-2">
                  {segments.map((seg) => {
                    const isHighlighted =
                      focusedEvidenceId === seg.id || focusedEvidence?.segmentId === seg.id;
                    const langDef = getLanguageByCode(seg.lang);

                    return (
                      <div
                        key={seg.id}
                        ref={isHighlighted ? highlightedRef : null}
                        onClick={() =>
                          setFocusedEvidenceId(isHighlighted ? null : seg.id)
                        }
                        className={`cursor-pointer rounded-xl border p-3 text-xs transition-all ${
                          isHighlighted
                            ? 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-400 ring-2 ring-amber-400/20'
                            : 'bg-munshi-surface border-munshi-border hover:bg-munshi-surface-subtle/50'
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between text-[10px] text-munshi-muted">
                          <span className="font-mono">
                            {formatMs(seg.startMs)} – {formatMs(seg.endMs)}
                          </span>
                          <span className="rounded bg-munshi-surface-subtle px-1.5 py-0.5 font-medium text-munshi-muted border border-munshi-border/60">
                            {langDef?.nativeLabel || seg.lang}
                          </span>
                        </div>
                        <p className="leading-relaxed text-munshi-foreground">{seg.text}</p>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 3. Extracted Entities & Facts */}
            {facts.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-munshi-muted flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-munshi-accent" />
                    <span>Extracted Entities ({facts.length})</span>
                  </h4>
                </div>

                <div className="flex flex-wrap gap-2">
                  {facts.map((fact) => {
                    const isHighlighted = Boolean(
                      focusedEvidenceId && fact.evidenceIds?.includes(focusedEvidenceId)
                    );
                    return (
                      <div
                        key={fact.key}
                        className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                          isHighlighted
                            ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/30 text-munshi-foreground'
                            : 'border-munshi-border bg-munshi-surface text-munshi-foreground'
                        }`}
                      >
                        <span className="text-munshi-muted mr-1">{fact.label}:</span>
                        <span className="font-semibold">{fact.value}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* 4. Extracted Contacts */}
            {contacts.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-munshi-muted flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-munshi-accent" />
                    <span>Discovered Contacts ({contacts.length})</span>
                  </h4>
                </div>

                <div className="space-y-2">
                  {contacts.map((contact, idx) => (
                    <div
                      key={`${contact.id}-${contact.email}-${idx}`}
                      className="rounded-xl border border-munshi-border bg-munshi-surface p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-munshi-foreground">
                          {contact.label || 'Recipient'}
                        </span>
                        {contact.trust === 'official' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] text-munshi-success font-medium">
                            <ShieldCheck className="w-3 h-3" /> Official
                          </span>
                        ) : contact.trust === 'third_party' ? (
                          <span className="inline-flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                            <ShieldAlert className="w-3 h-3" /> Third-party
                          </span>
                        ) : null}
                      </div>
                      <p className="font-mono text-[11px] text-munshi-muted break-all">
                        {contact.email}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
