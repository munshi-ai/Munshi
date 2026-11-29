'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useMunshiStore } from '@/store/useMunshiStore';
import { getDocTypeById } from '@/config/doctypes';
import { t } from '@/lib/i18n';
import { ROUTES, getEditorHref } from '@/lib/routes';
import { InlineRenameInput } from '@/components/common/InlineRenameInput';
import { ProfileAvatar } from '@/components/profile/ProfileAvatar';
import {
  PenLine,
  Settings,
  FileEdit,
  PanelLeftClose,
  Pin,
  FileText,
  Trash2,
  Search,
  X,
  Pencil,
  LogIn,
  Coins,
} from 'lucide-react';

export const Sidebar: React.FC = () => {
  const router = useRouter();
  const {
    activeView,
    draft,
    activeCaseId,
    isSidebarExpanded,
    toggleSidebar,
    setSidebarExpanded,
    userProfile,
    avatarUrl,
    authStatus,
    authUser,
    creditStatus,
    byokConfig,
    savedCases,
    setShowSignInModal,
    prefs,
    togglePinSavedDraft,
    renameSavedDraft,
    deleteSavedDraft,
    saveCurrentDraft,
    closeActiveDraft,
    resetNewCase,
  } = useMunshiStore();

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);

  // Listen for Ctrl+K / Cmd+K global shortcut to open sidebar document search
  useEffect(() => {
    const handleOpenSearch = () => {
      if (!isSidebarExpanded) {
        setSidebarExpanded(true);
      }
      setIsSearchOpen(true);
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 60);
    };
    window.addEventListener('munshi:open-sidebar-search', handleOpenSearch);
    return () => window.removeEventListener('munshi:open-sidebar-search', handleOpenSearch);
  }, [isSidebarExpanded, setSidebarExpanded]);

  // Desktop default expansion: expanded by default on desktop (>=1280px) if >=1 draft exists
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const isDesktop = window.innerWidth >= 1280;
      const hasDocs = authStatus === 'authenticated' && savedCases.length > 0;
      const hasStoredPreference = localStorage.getItem('munshi_sidebar_v4.0.0') !== null;
      if (!hasStoredPreference && isDesktop && hasDocs && !isSidebarExpanded) {
        setSidebarExpanded(true);
      }
    }
  }, [setSidebarExpanded, isSidebarExpanded, authStatus, savedCases.length]);

  const documents = authStatus === 'authenticated' ? savedCases : [];

  // Sorted documents: pinned first, then by updatedAt, filtered by searchQuery
  const recentDocs = useMemo(() => {
    const sorted = [...documents].sort((a, b) => {
      if (a.isPinned && !b.isPinned) return -1;
      if (!a.isPinned && b.isPinned) return 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

    const q = searchQuery.trim().toLowerCase();
    if (!q) return sorted;

    return sorted.filter((doc) => {
      const docTypeDef = getDocTypeById(doc.docType);
      const docTypeLabel = docTypeDef ? t(docTypeDef.labelKey, prefs.uiLang).toLowerCase() : doc.docType.toLowerCase();
      return (
        (doc.title || '').toLowerCase().includes(q) ||
        docTypeLabel.includes(q) ||
        (doc.lang || '').toLowerCase().includes(q)
      );
    });
  }, [documents, searchQuery, prefs.uiLang]);

  const handleTogglePin = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (authStatus === 'authenticated') {
      void togglePinSavedDraft(id);
    }
  };

  const handleRenameDocStart = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setRenamingDocId(id);
  };

  const handleRenameDocConfirm = async (id: string, nextTitle: string) => {
    await renameSavedDraft(id, nextTitle);
    setRenamingDocId(null);
  };

  const handleOpenDoc = (doc: (typeof recentDocs)[number]) => {
    if (authStatus === 'authenticated') {
      router.push(ROUTES.draft(doc.id));
    }
  };

  const handleDeleteDoc = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (window.confirm('Delete this saved document?')) {
      const isCurrent = activeCaseId === id || draft?.caseId === id;
      deleteSavedDraft(id);
      if (isCurrent) {
        router.push(ROUTES.home);
      }
    }
  };

  const handleNewDraft = () => {
    if (draft) {
      saveCurrentDraft();
      closeActiveDraft();
    } else {
      resetNewCase();
    }
    router.push(ROUTES.home);
  };

  const handleAsideClick = (e: React.MouseEvent) => {
    if (!isSidebarExpanded) {
      const target = e.target as HTMLElement;
      // If clicked on empty space / not inside a button or clickable link
      if (!target.closest('button') && !target.closest('a')) {
        setSidebarExpanded(true);
      }
    }
  };

  const handleLogoClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isSidebarExpanded) {
      setSidebarExpanded(true);
    } else {
      router.push(ROUTES.home);
    }
  };

  const hasProfile = !!userProfile.fullName;

  return (
    <aside
      id="app-sidebar"
      aria-label="Main Navigation"
      onClick={handleAsideClick}
      className={`hidden md:flex flex-col justify-between border-r border-munshi-border bg-munshi-surface py-4 z-40 select-none h-screen sticky top-0 transition-all duration-200 ease-in-out ${
        isSidebarExpanded ? 'w-64 min-w-64 px-3' : 'w-16 min-w-16 items-center px-2 cursor-ew-resize'
      }`}
    >
      {/* 1. Header & Navigation Items */}
      <div className="flex flex-col gap-4 w-full min-h-0">
        {/* Brand Header */}
        <div className={`flex items-center w-full ${isSidebarExpanded ? 'justify-between px-2' : 'justify-center'}`}>
          {/* Persistent Brand Anchor: Monogram "मु" - Clicking expands sidebar when collapsed, goes to Home when expanded */}
          <button
            type="button"
            onClick={handleLogoClick}
            title={isSidebarExpanded ? 'Munshi (Home)' : t('nav.expand_sidebar', prefs.uiLang)}
            aria-label={isSidebarExpanded ? 'Munshi Home' : t('nav.expand_sidebar', prefs.uiLang)}
            className="flex items-center gap-3 cursor-pointer group text-left"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-munshi-foreground text-munshi-surface font-serif text-lg font-bold shadow-xs transition-transform active:scale-95 group-hover:bg-munshi-accent group-hover:text-white">
              मु
            </div>
            {isSidebarExpanded && (
              <div className="text-left animate-in fade-in duration-150">
                <span className="font-serif text-lg font-bold text-munshi-foreground tracking-tight block leading-tight">
                  Munshi
                </span>
                <span className="text-[length:calc(11px+var(--munshi-font-offset,1px))] text-munshi-muted block font-sans">
                  मुंशी Studio
                </span>
              </div>
            )}
          </button>

          {/* Search & Collapse Buttons (Only shown in expanded state) */}
          {isSidebarExpanded && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsSearchOpen((prev) => {
                    if (prev) setSearchQuery('');
                    return !prev;
                  });
                }}
                title="Search documents (Ctrl+K)"
                aria-label="Search documents (Ctrl+K)"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  isSearchOpen
                    ? 'bg-munshi-accent-soft text-munshi-accent-strong'
                    : 'text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle'
                }`}
              >
                <Search className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSidebar();
                }}
                title={t('nav.collapse_sidebar', prefs.uiLang)}
                aria-label={t('nav.collapse_sidebar', prefs.uiLang)}
                className="p-1.5 rounded-lg text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface-subtle transition-colors cursor-pointer"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        {/* Primary Navigation Items */}
        <nav className="flex flex-col gap-1 w-full shrink-0">
          {/* New Draft */}
          <button
            type="button"
            onClick={handleNewDraft}
            title={t('nav.new_draft', prefs.uiLang)}
            aria-label={t('nav.new_draft', prefs.uiLang)}
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full ${
              isSidebarExpanded ? 'px-3 py-2.5 gap-3 justify-start' : 'h-10 w-10 justify-center mx-auto'
            } ${
              activeView === 'home'
                ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                : 'text-munshi-muted hover:bg-munshi-surface-subtle hover:text-munshi-foreground'
            }`}
          >
            <PenLine className="h-4.5 w-4.5 shrink-0 stroke-[1.8]" />
            {isSidebarExpanded && (
              <span className="text-xs font-medium truncate">{t('nav.new_draft', prefs.uiLang)}</span>
            )}
          </button>

          {/* Active Editor */}
          <button
            type="button"
            onClick={() => router.push(getEditorHref(activeCaseId))}
            title={draft ? t('nav.active_editor', prefs.uiLang) : t('nav.active_editor', prefs.uiLang)}
            aria-label={draft ? t('nav.active_editor', prefs.uiLang) : t('nav.active_editor', prefs.uiLang)}
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full relative ${
              isSidebarExpanded ? 'px-3 py-2.5 gap-3 justify-start' : 'h-10 w-10 justify-center mx-auto'
            } ${
              activeView === 'editor'
                ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                : 'text-munshi-muted hover:bg-munshi-surface-subtle hover:text-munshi-foreground'
            }`}
          >
            <div className="relative shrink-0">
              <FileEdit className="h-4.5 w-4.5 stroke-[1.8]" />
              {draft && (
                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-munshi-accent ring-2 ring-munshi-surface" />
              )}
            </div>
            {isSidebarExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">
                  {t('nav.active_editor', prefs.uiLang)}
                </span>
                {draft && draft.version > 1 && (
                  <span className="px-1.5 py-0.2 rounded text-[length:calc(10px+var(--munshi-font-offset,1px))] font-bold bg-munshi-accent-soft text-munshi-accent-strong shrink-0">
                    v{draft.version}
                  </span>
                )}
              </div>
            )}
          </button>

          {/* Credits & API Keys */}
          <button
            type="button"
            onClick={() => router.push(ROUTES.credits)}
            title="Credits & AI Keys"
            aria-label="Credits & AI Keys"
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full ${
              isSidebarExpanded ? 'px-3 py-2.5 gap-3 justify-start' : 'h-10 w-10 justify-center mx-auto'
            } ${
              activeView === 'credits'
                ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                : 'text-munshi-muted hover:bg-munshi-surface-subtle hover:text-munshi-foreground'
            }`}
          >
            <Coins className="h-4.5 w-4.5 shrink-0 stroke-[1.8]" />
            {isSidebarExpanded && (
              <div className="flex items-center justify-between flex-1 min-w-0">
                <span className="text-xs font-medium truncate">Credits</span>
                <span className="px-1.5 py-0.2 rounded text-[length:calc(10px+var(--munshi-font-offset,1px))] font-semibold bg-munshi-surface-subtle text-munshi-foreground shrink-0">
                  {byokConfig.enabled && byokConfig.apiKey.trim()
                    ? 'BYOK'
                    : creditStatus?.isUnlimited
                      ? '∞'
                      : creditStatus
                        ? `${creditStatus.creditsRemaining} cr`
                        : '—'}
                </span>
              </div>
            )}
          </button>

          {/* Settings */}
          <button
            type="button"
            onClick={() => router.push(ROUTES.settings)}
            title={t('nav.settings', prefs.uiLang)}
            aria-label={t('nav.settings', prefs.uiLang)}
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full ${
              isSidebarExpanded ? 'px-3 py-2.5 gap-3 justify-start' : 'h-10 w-10 justify-center mx-auto'
            } ${
              activeView === 'settings'
                ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                : 'text-munshi-muted hover:bg-munshi-surface-subtle hover:text-munshi-foreground'
            }`}
          >
            <Settings className="h-4.5 w-4.5 shrink-0 stroke-[1.8]" />
            {isSidebarExpanded && (
              <span className="text-xs font-medium truncate">{t('nav.settings', prefs.uiLang)}</span>
            )}
          </button>
        </nav>

        {/* 2. Expanded Mode: Inline Recent Drafts List */}
        {isSidebarExpanded && (
          <div className="flex flex-col flex-1 min-h-0 pt-3 border-t border-munshi-border">
            {isSearchOpen && (
              <div className="px-1 mb-2.5 animate-in fade-in duration-150">
                <div className="relative flex items-center">
                  <Search className="h-3.5 w-3.5 text-munshi-muted absolute left-2.5 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    autoFocus
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSearchQuery('');
                        setIsSearchOpen(false);
                      }
                    }}
                    placeholder="Search documents..."
                    aria-label="Search documents"
                    className="w-full rounded-lg border border-munshi-border bg-munshi-bg/60 pl-8 pr-7 py-1.5 text-xs text-munshi-foreground placeholder:text-munshi-muted/70 focus:border-munshi-accent focus:outline-none focus:ring-1 focus:ring-munshi-accent/30"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2 text-munshi-muted hover:text-munshi-foreground cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between px-2 mb-2">
              <span className="text-[length:calc(10px+var(--munshi-font-offset,1px))] font-bold uppercase tracking-wider text-munshi-muted">
                {t('nav.recent_documents', prefs.uiLang)}
              </span>
              <span className="text-[length:calc(10px+var(--munshi-font-offset,1px))] text-munshi-muted/80 font-mono">
                {recentDocs.length}
              </span>
            </div>

            {/* Documents List */}
            <div className="flex-1 overflow-y-auto space-y-1 px-1 pr-1.5 scrollbar-thin">
              {recentDocs.length === 0 ? (
                <div className="py-6 text-center text-xs text-munshi-muted px-2">
                  <p>{t('nav.no_recent_docs', prefs.uiLang)}</p>
                </div>
              ) : (
                recentDocs.map((doc) => {
                  const docTypeDef = getDocTypeById(doc.docType);
                  const isCurrent = activeCaseId === doc.id || draft?.caseId === doc.id;
                  return (
                    <div
                      key={doc.id}
                      onClick={() => handleOpenDoc(doc)}
                      className={`group flex items-center justify-between p-2 rounded-xl text-left transition-all cursor-pointer ${
                        isCurrent
                          ? 'bg-munshi-accent-soft text-munshi-accent-strong font-medium'
                          : 'hover:bg-munshi-surface-subtle text-munshi-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <FileText className={`h-3.5 w-3.5 shrink-0 ${doc.isPinned ? 'text-munshi-accent' : 'text-munshi-muted'}`} />
                        <div className="min-w-0 flex-1">
                          {renamingDocId === doc.id ? (
                            <InlineRenameInput
                              initialValue={doc.title || 'Untitled'}
                              size="sm"
                              onConfirm={(nextTitle) => handleRenameDocConfirm(doc.id, nextTitle)}
                              onCancel={() => setRenamingDocId(null)}
                            />
                          ) : (
                            <p className="text-xs truncate font-medium">
                              {doc.title || 'Untitled'}
                            </p>
                          )}
                          <div className="flex items-center gap-1.5 text-[length:calc(10px+var(--munshi-font-offset,1px))] text-munshi-muted">
                            <span className="truncate">
                              {docTypeDef ? t(docTypeDef.labelKey, prefs.uiLang) : doc.docType}
                            </span>
                            <span>·</span>
                            <span className="uppercase">{doc.lang?.split('-')[0]}</span>
                          </div>
                        </div>
                      </div>

                      {/* Action buttons: Rename, Pin & Delete */}
                      {renamingDocId !== doc.id && (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          {authStatus === 'authenticated' && (
                            <button
                              type="button"
                              onClick={(e) => handleRenameDocStart(e, doc.id)}
                              title="Rename"
                              className="p-1 rounded-md text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface transition-all cursor-pointer"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}

                          {/* Pin Button */}
                          <button
                            type="button"
                            onClick={(e) => handleTogglePin(e, doc.id)}
                            title={doc.isPinned ? 'Unpin' : 'Pin to top'}
                            className={`p-1 rounded-md transition-all cursor-pointer ${
                              doc.isPinned
                                ? 'text-munshi-accent !opacity-100'
                                : 'text-munshi-muted hover:text-munshi-foreground hover:bg-munshi-surface'
                            }`}
                          >
                            <Pin className={`h-3 w-3 ${doc.isPinned ? 'fill-current' : ''}`} />
                          </button>

                          {/* Delete Button */}
                          <button
                            type="button"
                            onClick={(e) => handleDeleteDoc(e, doc.id)}
                            title="Delete document"
                            className="p-1 rounded-md text-munshi-muted hover:text-red-500 hover:bg-munshi-surface transition-all cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Spacer in Collapsed Mode: hovering shows <- -> resize cursor, clicking expands sidebar */}
      {!isSidebarExpanded && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => setSidebarExpanded(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setSidebarExpanded(true);
            }
          }}
          title={t('nav.expand_sidebar', prefs.uiLang)}
          aria-label={t('nav.expand_sidebar', prefs.uiLang)}
          className="flex-1 w-full cursor-ew-resize focus:outline-none focus-visible:ring-1 focus-visible:ring-munshi-accent rounded-lg"
        />
      )}

      {/* 3. Footer: Account / Sender Profile */}
      <div className="flex flex-col gap-2 w-full pt-3 border-t border-munshi-border shrink-0">
        {authStatus !== 'authenticated' ? (
          <button
            type="button"
            onClick={() => setShowSignInModal(true)}
            title="Sign in with Google"
            aria-label="Sign in with Google"
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full text-munshi-accent-strong hover:bg-munshi-accent-soft ${
              isSidebarExpanded ? 'px-3 py-2 gap-2.5 justify-start text-left' : 'h-10 w-10 justify-center mx-auto'
            }`}
          >
            <div className="h-7 w-7 rounded-lg bg-munshi-accent-soft text-munshi-accent-strong flex items-center justify-center shrink-0">
              <LogIn className="h-3.5 w-3.5" />
            </div>
            {isSidebarExpanded && (
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-munshi-foreground truncate">
                  Sign in
                </div>
                <div className="text-[length:calc(10px+var(--munshi-font-offset,1px))] text-munshi-muted truncate">
                  Sync drafts with Google
                </div>
              </div>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => router.push(ROUTES.profile)}
            title={hasProfile ? userProfile.fullName : authUser?.name || t('nav.profile', prefs.uiLang)}
            aria-label={hasProfile ? userProfile.fullName : authUser?.name || t('nav.profile', prefs.uiLang)}
            className={`flex items-center rounded-xl transition-all duration-150 cursor-pointer w-full ${
              activeView === 'profile'
                ? 'bg-munshi-accent-soft text-munshi-accent-strong font-semibold'
                : 'text-munshi-muted hover:bg-munshi-surface-subtle hover:text-munshi-foreground'
            } ${
              isSidebarExpanded ? 'px-3 py-2 gap-2.5 justify-start text-left' : 'h-10 w-10 justify-center mx-auto'
            }`}
          >
            <ProfileAvatar
              size="sm"
              avatarUrl={avatarUrl}
              googleImageUrl={authUser?.image}
              name={hasProfile ? userProfile.fullName : authUser?.name}
            />
            {isSidebarExpanded && (
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-munshi-foreground truncate">
                  {hasProfile ? userProfile.fullName : authUser?.name || t('nav.profile', prefs.uiLang)}
                </div>
                <div className="text-[length:calc(10px+var(--munshi-font-offset,1px))] text-munshi-muted truncate">
                  {userProfile.email || authUser?.email || 'Set sender details'}
                </div>
              </div>
            )}
          </button>
        )}
      </div>

    </aside>
  );
};
