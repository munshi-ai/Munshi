'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useMunshiStore } from '@/store/useMunshiStore';
import { Portal } from '@/components/ui/Portal';
import { getDocTypeById } from '@/config/doctypes';
import { buildMailtoUrl, buildGmailUrl } from '@/lib/mailto';
import { extractEmailComposition } from '@/lib/document-blocks';
import {
  MAX_ATTACHMENTS_PER_CASE,
  MAX_TOTAL_BATCH_BYTES,
  SUPPORTED_DOCUMENT_EXTENSIONS,
  validateDocumentFile,
} from '@/lib/document-validation';
import {
  validateSendEmail,
  validateSendEmailField,
  type SendEmailFieldErrors,
} from '@/lib/validation';
import { t } from '@/lib/i18n';
import {
  X,
  Mail,
  Send,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  FileText,
  AlertCircle,
  Paperclip,
  Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import type { Contact } from '@/contracts';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SendModal: React.FC = () => {
  const {
    showSendModal,
    setShowSendModal,
    draft,
    sendDraftOverride,
    contacts,
    prefs,
    caseState,
  } = useMunshiStore();
  const targetDraft = sendDraftOverride ?? draft;

  const [toEmail, setToEmail] = useState('');
  const [subjectText, setSubjectText] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [clipboardFallbackNotice, setClipboardFallbackNotice] = useState(false);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SendEmailFieldErrors>({});
  const [includedCaseDocIds, setIncludedCaseDocIds] = useState<string[]>([]);
  const [extraFiles, setExtraFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const toEmailRef = useRef<HTMLInputElement | null>(null);
  const subjectRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeDocTypeId = targetDraft?.docType || caseState?.docType || prefs.lastDocType || '';
  const docTypeDef = getDocTypeById(activeDocTypeId);
  const caseDocs = caseState?.docs || [];

  useEffect(() => {
    if (showSendModal && targetDraft) {
      const fallbackSubject = docTypeDef ? t(docTypeDef.labelKey, prefs.uiLang) : 'Draft';
      const { subject, body } = extractEmailComposition(targetDraft, fallbackSubject);

      setSubjectText(subject);
      setBodyText(body);

      if (contacts && contacts.length > 0) {
        setSelectedContact(contacts[0]);
        setToEmail(contacts[0].email);
      } else {
        setSelectedContact(null);
        setToEmail('');
      }

      setIncludedCaseDocIds((caseState?.docs || []).map((d) => d.id));
      setExtraFiles([]);
      setAttachmentError(null);
      setClipboardFallbackNotice(false);
      setFieldErrors({});
    }
  }, [showSendModal, targetDraft, contacts, docTypeDef, prefs.uiLang, caseState?.docs]);

  if (!showSendModal || !targetDraft) return null;

  const includedCaseDocs = caseDocs.filter((d) => includedCaseDocIds.includes(d.id));
  const totalAttachmentCount = includedCaseDocs.length + extraFiles.length;

  const handleAttachFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setAttachmentError(null);

    const incoming = Array.from(fileList);
    const nextExtra = [...extraFiles];
    let totalBytes = nextExtra.reduce((sum, f) => sum + f.size, 0);

    for (const file of incoming) {
      if (includedCaseDocs.length + nextExtra.length >= MAX_ATTACHMENTS_PER_CASE) {
        setAttachmentError(`Maximum ${MAX_ATTACHMENTS_PER_CASE} attachments allowed.`);
        break;
      }

      const validation = validateDocumentFile(file);
      if (!validation.valid) {
        setAttachmentError(validation.error || 'Unsupported file.');
        continue;
      }

      const isDuplicate =
        nextExtra.some((f) => f.name === file.name && f.size === file.size) ||
        includedCaseDocs.some((d) => d.name === file.name);
      if (isDuplicate) {
        setAttachmentError(`"${file.name}" is already attached.`);
        continue;
      }

      if (totalBytes + file.size > MAX_TOTAL_BATCH_BYTES) {
        const maxMb = Math.round(MAX_TOTAL_BATCH_BYTES / (1024 * 1024));
        setAttachmentError(`Total attachment size cannot exceed ${maxMb} MB.`);
        break;
      }

      nextExtra.push(file);
      totalBytes += file.size;
    }

    setExtraFiles(nextExtra);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleRemoveCaseDoc = (docId: string) => {
    setIncludedCaseDocIds((prev) => prev.filter((id) => id !== docId));
    setAttachmentError(null);
  };

  const handleRemoveExtraFile = (index: number) => {
    setExtraFiles((prev) => prev.filter((_, i) => i !== index));
    setAttachmentError(null);
  };

  const validateBeforeSend = () => {
    const result = validateSendEmail({
      to: toEmail,
      subject: subjectText,
      body: bodyText,
    });
    if (!result.success || !result.data) {
      setFieldErrors(result.fieldErrors);
      if (result.fieldErrors.to) toEmailRef.current?.focus();
      else if (result.fieldErrors.subject) subjectRef.current?.focus();
      else if (result.fieldErrors.body) bodyRef.current?.focus();
      return null;
    }
    setFieldErrors({});
    return result.data;
  };

  const handleOpenMailApp = async () => {
    const valid = validateBeforeSend();
    if (!valid) return;

    const res = await buildMailtoUrl({
      to: valid.to,
      subject: valid.subject,
      body: valid.body,
    });

    if (res.type === 'clipboard_fallback') {
      setClipboardFallbackNotice(true);
    }

    window.location.href = res.url;
  };

  const handleOpenGmail = async () => {
    const valid = validateBeforeSend();
    if (!valid) return;

    const res = await buildGmailUrl({
      to: valid.to,
      subject: valid.subject,
      body: valid.body,
    });

    if (res.type === 'clipboard_fallback') {
      setClipboardFallbackNotice(true);
    }

    window.open(res.url, '_blank', 'noopener,noreferrer');
  };

  return (
    <Portal>
      <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 modal-backdrop animate-in fade-in duration-150">
      <div className="w-full max-w-xl max-h-[90dvh] overflow-y-auto scrollbar-thin rounded-2xl bg-munshi-surface p-4 sm:p-6 shadow-modal border border-munshi-border animate-in zoom-in-95 duration-150 text-munshi-foreground">
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-munshi-border">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-munshi-accent-soft text-munshi-accent-strong">
              <Mail className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-base font-semibold text-munshi-foreground">
                {t('send.modal_title', prefs.uiLang)}
              </h3>
              <p className="text-xs text-munshi-muted">
                Review details before opening in your email client
              </p>
            </div>
          </div>
          <IconButton
            label="Close"
            size="sm"
            variant="ghost"
            onClick={() => setShowSendModal(false)}
          >
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        {/* Form fields */}
        <div className="mt-4 space-y-4">
          {/* Recipient Input & Source Badge */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="send-to-email" className="text-xs font-semibold text-munshi-foreground">
                {t('send.recipient_label', prefs.uiLang)}
              </label>

              {/* Source Badge */}
              {selectedContact && (
                <div className="flex items-center gap-1">
                  {selectedContact.origin === 'document' ? (
                    <span className="flex items-center gap-1 rounded bg-munshi-surface-subtle px-2 py-0.5 text-[10px] font-medium text-munshi-muted">
                      <FileText className="h-2.5 w-2.5" />
                      {t('send.source_doc', prefs.uiLang)}
                    </span>
                  ) : selectedContact.trust === 'official' ? (
                    <span className="flex items-center gap-1 rounded bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 text-[10px] font-medium text-munshi-success border border-emerald-200 dark:border-emerald-800/40">
                      <ShieldCheck className="h-2.5 w-2.5 text-munshi-success" />
                      {t('send.source_official', prefs.uiLang)}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 rounded bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800/40">
                      <ShieldAlert className="h-2.5 w-2.5 text-amber-600 dark:text-amber-400" />
                      {t('send.source_third_party', prefs.uiLang)}
                    </span>
                  )}
                </div>
              )}
            </div>

            <Input
              ref={toEmailRef}
              id="send-to-email"
              type="email"
              aria-invalid={Boolean(fieldErrors.to)}
              error={fieldErrors.to}
              value={toEmail}
              onChange={(e) => {
                setToEmail(e.target.value);
                if (fieldErrors.to) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    to: validateSendEmailField('to', e.target.value),
                  }));
                }
              }}
              onBlur={() =>
                setFieldErrors((prev) => ({
                  ...prev,
                  to: validateSendEmailField('to', toEmail),
                }))
              }
              placeholder={t('send.recipient_placeholder', prefs.uiLang)}
              className="font-mono text-xs"
            />
          </div>

          {/* Subject Field */}
          <div>
            <label htmlFor="send-subject" className="text-xs font-semibold text-munshi-foreground block mb-1.5">
              {t('send.subject_label', prefs.uiLang)}
            </label>
            <Input
              ref={subjectRef}
              id="send-subject"
              type="text"
              aria-invalid={Boolean(fieldErrors.subject)}
              error={fieldErrors.subject}
              value={subjectText}
              onChange={(e) => {
                setSubjectText(e.target.value);
                if (fieldErrors.subject) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    subject: validateSendEmailField('subject', e.target.value),
                  }));
                }
              }}
              onBlur={() =>
                setFieldErrors((prev) => ({
                  ...prev,
                  subject: validateSendEmailField('subject', subjectText),
                }))
              }
            />
          </div>

          {/* Body Preview */}
          <div>
            <label htmlFor="send-body" className="text-xs font-semibold text-munshi-foreground block mb-1.5">
              {t('send.body_label', prefs.uiLang)}
            </label>
            <Textarea
              ref={bodyRef}
              id="send-body"
              rows={6}
              aria-invalid={Boolean(fieldErrors.body)}
              error={fieldErrors.body}
              value={bodyText}
              onChange={(e) => {
                setBodyText(e.target.value);
                if (fieldErrors.body) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    body: validateSendEmailField('body', e.target.value),
                  }));
                }
              }}
              onBlur={() =>
                setFieldErrors((prev) => ({
                  ...prev,
                  body: validateSendEmailField('body', bodyText),
                }))
              }
              className="text-xs"
            />
          </div>

          {/* Attachments Section */}
          <div className="rounded-xl border border-munshi-border bg-munshi-surface-subtle/50 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-munshi-foreground">
                <Paperclip className="h-3.5 w-3.5 text-munshi-muted" />
                <span>
                  Attachments ({totalAttachmentCount}/{MAX_ATTACHMENTS_PER_CASE})
                </span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={SUPPORTED_DOCUMENT_EXTENSIONS.join(',')}
                className="hidden"
                onChange={(e) => handleAttachFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={totalAttachmentCount >= MAX_ATTACHMENTS_PER_CASE}
                className="inline-flex items-center gap-1 rounded-lg border border-munshi-border bg-munshi-surface px-2.5 py-1 text-[11px] font-medium text-munshi-foreground hover:bg-munshi-surface-subtle disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                <span>Attach files</span>
              </button>
            </div>

            {totalAttachmentCount === 0 ? (
              <p className="text-[11px] text-munshi-muted">
                No documents attached. You can attach supporting files here.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                {includedCaseDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-munshi-border bg-munshi-surface px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-munshi-accent" />
                      <span className="truncate font-medium text-munshi-foreground" title={doc.name}>
                        {doc.name}
                      </span>
                      <span className="shrink-0 rounded bg-munshi-surface-subtle px-1.5 py-0.5 text-[10px] text-munshi-muted">
                        {doc.pages} {doc.pages === 1 ? 'page' : 'pages'} · From draft
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveCaseDoc(doc.id)}
                      aria-label={`Remove ${doc.name}`}
                      className="shrink-0 rounded p-0.5 text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle transition-colors cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}

                {extraFiles.map((file, idx) => (
                  <div
                    key={`${file.name}-${file.size}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-munshi-border bg-munshi-surface px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-munshi-accent" />
                      <span className="truncate font-medium text-munshi-foreground" title={file.name}>
                        {file.name}
                      </span>
                      <span className="shrink-0 text-[10px] text-munshi-muted">
                        {formatFileSize(file.size)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveExtraFile(idx)}
                      aria-label={`Remove ${file.name}`}
                      className="shrink-0 rounded p-0.5 text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle transition-colors cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {attachmentError && (
              <p className="text-[11px] text-munshi-danger flex items-center gap-1">
                <AlertCircle className="h-3 w-3 shrink-0" />
                <span>{attachmentError}</span>
              </p>
            )}

            {totalAttachmentCount > 0 && (
              <p className="text-[11px] text-munshi-muted leading-snug">
                Note: Browser email links cannot transfer local files automatically — please attach these files in your email client before sending.
              </p>
            )}
          </div>

          {/* Fallback Warning */}
          {clipboardFallbackNotice && (
            <div className="flex items-center gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800/40">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{t('send.clipboard_copied', prefs.uiLang)}</span>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-munshi-border">
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink className="h-3.5 w-3.5 text-munshi-accent" />}
              onClick={handleOpenGmail}
            >
              <span>{t('send.open_gmail', prefs.uiLang)}</span>
            </Button>

            <Button
              variant="primary"
              size="sm"
              icon={<Send className="h-3.5 w-3.5" />}
              onClick={handleOpenMailApp}
            >
              <span>{t('send.open_mail_app', prefs.uiLang)}</span>
            </Button>
          </div>
        </div>
      </div>
      </div>
    </Portal>
  );
};
