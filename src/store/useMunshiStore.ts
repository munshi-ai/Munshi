import { create } from 'zustand';
import {
  saveDocument,
  getSavedDocuments,
  deleteSavedDocument,
  clearAllSavedDocuments,
  type SavedDocument,
} from '@/lib/documents-storage';
import type {
  AiApiKeyMap,
  AiProviderPreferences,
  ApiError,
  CaseDetail,
  CaseState,
  CaseSummary,
  Draft,
  Contact,
  Prefs,
  Lang,
  SavedSenderProfile,
} from '@/contracts';
import { DEFAULT_AI_PREFERENCES, type AnyProviderId } from '@/config/providers';
import { SELF_PROFILE_ID, generateProfileId } from '@/lib/profiles';

function toCaseSummary(detail: CaseDetail): CaseSummary {
  return {
    id: detail.id,
    title: detail.title,
    isTitleCustom: detail.isTitleCustom,
    docType: detail.docType,
    layout: detail.layout,
    lang: detail.lang,
    wordCount: detail.wordCount,
    isPinned: detail.isPinned,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

const STORE_VERSION = 'v4.0.0';
const SESSION_STORAGE_KEY = `munshi_session_${STORE_VERSION}`;
const LOCAL_STORAGE_PREFS_KEY = `munshi_prefs_${STORE_VERSION}`;
const LOCAL_STORAGE_PROFILE_KEY = `munshi_profile_${STORE_VERSION}`;
const LOCAL_STORAGE_OTHER_PROFILES_KEY = `munshi_other_profiles_${STORE_VERSION}`;
const LOCAL_STORAGE_ACTIVE_PROFILE_KEY = `munshi_active_profile_${STORE_VERSION}`;
const LOCAL_STORAGE_AVATAR_KEY = `munshi_avatar_${STORE_VERSION}`;
const LOCAL_STORAGE_THEME_KEY = `munshi_theme_${STORE_VERSION}`;
const LOCAL_STORAGE_FONT_SIZE_KEY = `munshi_font_size_${STORE_VERSION}`;
const LOCAL_STORAGE_SIDEBAR_KEY = `munshi_sidebar_${STORE_VERSION}`;
const LOCAL_STORAGE_VIEW_MODE_KEY = `munshi_view_mode_${STORE_VERSION}`;
const LOCAL_STORAGE_AI_PREFS_KEY = `munshi_ai_prefs_${STORE_VERSION}`;
const LOCAL_STORAGE_GUEST_AI_KEYS_KEY = `munshi_guest_ai_keys_${STORE_VERSION}`;
const ACCESS_CODE_KEY = 'munshi_access_code';

export type EditorOrbState =
  | 'working'
  | 'searching'
  | 'solving'
  | 'listening'
  | 'connecting'
  | 'weaving'
  | 'composing'
  | 'breathing'
  | 'shaping';

export interface EditorActivity {
  orbState: EditorOrbState;
  text: string;
  cancel?: () => void;
}

export interface UserProfile {
  fullName: string;
  email: string;
  phone: string;
  address: string;
  designation?: string;
  organization?: string;
}

export type ProfileModalTarget =
  | { mode: 'self'; applyToDraft?: boolean }
  | { mode: 'create-other'; applyToDraft?: boolean }
  | { mode: 'edit-other'; profileId: string; applyToDraft?: boolean }
  | null;

type ThemeMode = 'light' | 'dark' | 'system';
export type FontScaleOffset = 0 | 1 | 2 | 3 | 4;

interface PersistedSession {
  caseState: CaseState | null;
  draft: Draft | null;
  contacts: Contact[];
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
}

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface MunshiStoreState {
  caseState: CaseState | null;
  draft: Draft | null;
  draftHistory: Draft[];
  draftHistoryIndex: number;
  contacts: Contact[];
  focusedEvidenceId: string | null;
  lastSavedAt: Date | null;
  activeCaseId: string | null;
  savedCases: CaseSummary[];
  isSavingCloud: boolean;

  authUser: AuthUser | null;
  authStatus: AuthStatus;
  isProfileLoaded: boolean;
  showSignInModal: boolean;

  prefs: Prefs;
  aiPreferences: AiProviderPreferences;
  guestAiKeys: AiApiKeyMap;
  userProfile: UserProfile;
  otherProfiles: SavedSenderProfile[];
  activeProfileId: string;
  avatarUrl: string | null;
  theme: ThemeMode;
  fontSizeOffset: FontScaleOffset;
  isSidebarExpanded: boolean;

  accessCode: string | null;
  isAccessDenied: boolean;
  isHydrated: boolean;

  isLoading: boolean;
  loadingMessage: string;
  editorActivity: EditorActivity | null;
  statusNotification: { message: string; type: 'success' | 'info' } | null;
  error: ApiError | null;
  errorRetryAction: (() => void) | null;
  activePhoneTab: 'capture' | 'document';
  activeView: 'home' | 'capture' | 'editor' | 'documents' | 'templates' | 'profile' | 'settings';
  editorViewMode: 'single' | 'side-by-side';
  isPlayingTTS: boolean;
  currentTTSBlockId: string | null;

  showSendModal: boolean;
  sendDraftOverride: Draft | null;
  showLangChangeDialog: { targetLang: Lang } | null;
  showCustomTypeModal: boolean;
  showShortcutsModal: boolean;
  showProfileModal: boolean;
  profileModalTarget: ProfileModalTarget;

  setShowSignInModal: (show: boolean) => void;
  setAuthSession: (user: AuthUser | null) => void;
  loadCloudData: (query?: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  syncDraftToCloud: (draftToSave?: Draft | null) => Promise<void>;
  renameSavedDraft: (caseId: string, title: string) => Promise<void>;
  togglePinSavedDraft: (caseId: string) => Promise<void>;
  openCloudCase: (caseId: string) => Promise<void>;

  setActiveView: (view: MunshiStoreState['activeView']) => void;
  setEditorViewMode: (mode: 'single' | 'side-by-side') => void;
  toggleSidebar: () => void;
  setSidebarExpanded: (expanded: boolean) => void;
  setTheme: (theme: ThemeMode) => void;
  setFontSizeOffset: (offset: FontScaleOffset) => void;
  setUserProfile: (profile: Partial<UserProfile>) => void;
  saveUserProfile: (profile: UserProfile) => Promise<boolean>;
  setActiveProfileId: (profileId: string) => void;
  saveOtherProfile: (profile: UserProfile, profileId?: string) => Promise<SavedSenderProfile | null>;
  deleteOtherProfile: (profileId: string) => Promise<boolean>;
  saveAvatarUrl: (avatarUrl: string | null) => Promise<boolean>;
  setAccessCode: (code: string) => void;
  setAccessDenied: (denied: boolean) => void;
  setPrefs: (partial: Partial<Prefs>) => void;
  setAiPreferences: (partial: Partial<AiProviderPreferences>) => void;
  setGuestAiKey: (provider: AnyProviderId, apiKey: string | null) => void;
  setCaseState: (
    state: CaseState | null | ((prev: CaseState | null) => CaseState | null),
  ) => void;
  removeCaseDoc: (docId: string) => void;
  setDraft: (draft: Draft | null, addToHistory?: boolean) => void;
  undoDraft: () => void;
  redoDraft: () => void;
  setFocusedEvidenceId: (id: string | null) => void;
  updateFact: (factKey: string, newValue: string) => void;
  confirmFact: (factKey: string) => void;
  resolveConflict: (factKey: string, chosenValue: string) => void;
  updateContact: (contactId: string, partial: Partial<Contact>) => void;
  setLoading: (loading: boolean, message?: string) => void;
  setEditorActivity: (activity: EditorActivity | null) => void;
  setStatusNotification: (notif: { message: string; type: 'success' | 'info' } | null) => void;
  notifySuccess: (message: string, durationMs?: number) => void;
  setError: (error: ApiError | null, retryAction?: (() => void) | null) => void;
  setActivePhoneTab: (tab: 'capture' | 'document') => void;
  setIsPlayingTTS: (playing: boolean, blockId?: string | null) => void;
  setShowSendModal: (show: boolean, targetDraft?: Draft | null) => void;
  setShowLangChangeDialog: (dialog: { targetLang: Lang } | null) => void;
  setShowCustomTypeModal: (show: boolean) => void;
  setShowShortcutsModal: (show: boolean) => void;
  setShowProfileModal: (show: boolean) => void;
  openProfileModal: (target: ProfileModalTarget) => void;
  updateDraftBlock: (blockId: string, newText: string) => void;
  commitDraftBlockEdit: (blockId: string, newText: string) => void;
  verifyDraftBlock: (blockId: string) => void;
  resetNewCase: () => void;
  closeActiveDraft: () => void;
  saveCurrentDraft: () => boolean;
  openSavedDraft: (savedDoc: SavedDocument) => void;
  deleteSavedDraft: (docId: string) => SavedDocument[];
  rehydrate: () => void;
}

const defaultProfile: UserProfile = {
  fullName: '',
  email: '',
  phone: '',
  address: '',
  designation: '',
  organization: '',
};

const defaultPrefs: Prefs = {
  uiLang: 'en-IN',
  dictationLang: 'auto',
  letterLang: 'en-IN',
  tone: { id: 'formal' },
  lastDocType: 'grievance',
};

function readStorageItem(key: string, storage: 'local' | 'session' = 'local'): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return (storage === 'session' ? sessionStorage : localStorage).getItem(key);
  } catch (err) {
    console.error(`Failed to read ${key}`, err);
    return null;
  }
}

function writeStorageItem(key: string, value: string, storage: 'local' | 'session' = 'local'): void {
  if (typeof window === 'undefined') return;
  try {
    (storage === 'session' ? sessionStorage : localStorage).setItem(key, value);
  } catch (err) {
    console.error(`Failed to write ${key}`, err);
  }
}

function readStorageJson<T>(key: string, storage: 'local' | 'session' = 'local'): Partial<T> | null {
  const raw = readStorageItem(key, storage);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Partial<T>;
  } catch (err) {
    console.error(`Failed to parse ${key}`, err);
    return null;
  }
}

function persistSession(session: PersistedSession): void {
  const serialized = JSON.stringify(session);
  if (serialized.length <= 3_500_000) {
    writeStorageItem(SESSION_STORAGE_KEY, serialized, 'session');
    return;
  }

  // Guard browser sessionStorage quota when multiple large OCR attachments exist
  const trimmedSession: PersistedSession = {
    ...session,
    caseState: session.caseState
      ? {
          ...session.caseState,
          docs: session.caseState.docs.map((d) => ({
            ...d,
            markdown: d.markdown.slice(0, 6_000),
          })),
        }
      : null,
  };
  writeStorageItem(SESSION_STORAGE_KEY, JSON.stringify(trimmedSession), 'session');
}

function clearSession(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (err) {
    console.error('Failed to clear sessionStorage', err);
  }
}

function applyThemeClass(theme: ThemeMode): void {
  if (typeof window === 'undefined') return;
  try {
    const isDark =
      theme === 'dark' ||
      (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', isDark);
  } catch (err) {
    console.error('Failed to apply theme', err);
  }
}

function loadInitialTheme(): ThemeMode {
  const saved = readStorageItem(LOCAL_STORAGE_THEME_KEY);
  if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  return 'light';
}

function applyFontSizeOffset(offset: FontScaleOffset): void {
  if (typeof window === 'undefined') return;
  try {
    document.documentElement.style.setProperty('--munshi-font-offset', `${offset}px`);
  } catch (err) {
    console.error('Failed to apply font size offset', err);
  }
}

function loadInitialFontSizeOffset(): FontScaleOffset {
  const saved = readStorageItem(LOCAL_STORAGE_FONT_SIZE_KEY);
  const parsed = saved !== null ? Number.parseInt(saved, 10) : NaN;
  if (parsed === 0 || parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4) {
    return parsed;
  }
  return 1;
}

function loadInitialSidebar(): boolean {
  if (typeof window === 'undefined') return false;
  const saved = readStorageItem(LOCAL_STORAGE_SIDEBAR_KEY);
  if (saved !== null) return saved === 'true';
  return window.innerWidth >= 1280 && getSavedDocuments().length > 0;
}

function loadInitialSession(): PersistedSession {
  const empty: PersistedSession = { caseState: null, draft: null, contacts: [] };
  if (typeof window === 'undefined') return empty;

  const hasSavedDocs = getSavedDocuments().length > 0;
  const parsed = readStorageJson<PersistedSession>(SESSION_STORAGE_KEY, 'session');
  if (!parsed) return empty;

  // Purge stale session draft if all saved documents were cleared
  if (!hasSavedDocs && parsed.draft) {
    clearSession();
    return empty;
  }

  return {
    caseState: parsed.caseState || null,
    draft: parsed.draft || null,
    contacts: parsed.contacts || [],
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isCaseNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  return (
    e.code === 'VALIDATION_FAILED' &&
    typeof e.message === 'string' &&
    /case not found/i.test(e.message)
  );
}

let cloudSaveTimer: ReturnType<typeof setTimeout> | null = null;
let profileSaveTimer: ReturnType<typeof setTimeout> | null = null;
let cloudSyncEpoch = 0;
let inFlightCloudSync: Promise<void> | null = null;
const deletedCloudCaseIds = new Set<string>();

function cancelScheduledCloudDraftSave(): void {
  if (cloudSaveTimer) {
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = null;
  }
}

function cancelScheduledCloudProfileSave(): void {
  if (profileSaveTimer) {
    clearTimeout(profileSaveTimer);
    profileSaveTimer = null;
  }
}

function markCloudCaseDeleted(caseId: string): void {
  deletedCloudCaseIds.add(caseId);
  if (deletedCloudCaseIds.size > 50) {
    const oldest = deletedCloudCaseIds.values().next().value;
    if (oldest) deletedCloudCaseIds.delete(oldest);
  }
}

const AUTO_SAVE_DEBOUNCE_MS = 600;

function scheduleCloudDraftSave(delayMs = AUTO_SAVE_DEBOUNCE_MS): void {
  if (typeof window === 'undefined') return;
  cancelScheduledCloudDraftSave();
  cloudSaveTimer = setTimeout(() => {
    cloudSaveTimer = null;
    const state = useMunshiStore.getState();
    if (!state.draft || state.draft.blocks.length === 0) return;
    state.saveCurrentDraft();
  }, delayMs);
}

function scheduleCloudProfileSave(delayMs = 400): void {
  if (typeof window === 'undefined') return;
  if (profileSaveTimer) clearTimeout(profileSaveTimer);
  profileSaveTimer = setTimeout(async () => {
    const state = useMunshiStore.getState();
    if (state.authStatus !== 'authenticated') return;
    try {
      const { MunshiApiClient } = await import('@/lib/api-client');
      await MunshiApiClient.updateProfile({
        userProfile: state.userProfile,
        otherProfiles: state.otherProfiles,
        activeProfileId: state.activeProfileId,
        avatarUrl: state.avatarUrl,
        prefs: state.prefs,
        theme: state.theme,
        editorViewMode: state.editorViewMode,
      });
    } catch {
      // Non-blocking background sync
    }
  }, delayMs);
}

export const useMunshiStore = create<MunshiStoreState>((set, get) => ({
  caseState: null,
  draft: null,
  draftHistory: [],
  draftHistoryIndex: -1,
  contacts: [],
  focusedEvidenceId: null,
  lastSavedAt: null,
  activeCaseId: null,
  savedCases: [],
  isSavingCloud: false,

  authUser: null,
  authStatus: 'loading',
  isProfileLoaded: false,
  showSignInModal: false,

  prefs: defaultPrefs,
  aiPreferences: { ...DEFAULT_AI_PREFERENCES },
  guestAiKeys: {},
  userProfile: defaultProfile,
  otherProfiles: [],
  activeProfileId: SELF_PROFILE_ID,
  avatarUrl: null,
  theme: 'light',
  fontSizeOffset: 1,
  isSidebarExpanded: false,
  accessCode: null,
  isAccessDenied: false,
  isHydrated: false,

  isLoading: false,
  loadingMessage: '',
  editorActivity: null,
  statusNotification: null,
  error: null,
  errorRetryAction: null,
  activePhoneTab: 'capture',
  activeView: 'home',
  editorViewMode: 'single',
  isPlayingTTS: false,
  currentTTSBlockId: null,

  showSendModal: false,
  sendDraftOverride: null,
  showLangChangeDialog: null,
  showCustomTypeModal: false,
  showShortcutsModal: false,
  showProfileModal: false,
  profileModalTarget: null,

  setShowSignInModal: (show) => set({ showSignInModal: show }),

  setAiPreferences: (partial) => {
    const next = { ...get().aiPreferences, ...partial };
    set({ aiPreferences: next });
    writeStorageItem(LOCAL_STORAGE_AI_PREFS_KEY, JSON.stringify(next));
  },

  setGuestAiKey: (provider, apiKey) => {
    const next = { ...get().guestAiKeys };
    if (!apiKey || !apiKey.trim()) {
      delete next[provider];
    } else {
      next[provider] = apiKey.trim();
    }
    set({ guestAiKeys: next });
    writeStorageItem(LOCAL_STORAGE_GUEST_AI_KEYS_KEY, JSON.stringify(next));
  },

  setAuthSession: (user) => {
    const prevUserId = get().authUser?.id;
    if (user) {
      const isNewSessionUser = prevUserId !== user.id;
      if (isNewSessionUser) {
        cancelScheduledCloudDraftSave();
        cloudSyncEpoch++;
        deletedCloudCaseIds.clear();
      }
      set({
        authUser: user,
        authStatus: 'authenticated',
        isAccessDenied: false,
        showSignInModal: false,
        ...(isNewSessionUser ? { isProfileLoaded: false, activeCaseId: null } : {}),
      });
      if (isNewSessionUser) {
        void get().loadCloudData();
      }
    } else {
      cancelScheduledCloudDraftSave();
      cancelScheduledCloudProfileSave();
      cloudSyncEpoch++;
      set({
        authUser: null,
        authStatus: 'unauthenticated',
        isProfileLoaded: false,
        savedCases: [],
        activeCaseId: null,
      });
    }
  },

  loadCloudData: async (query) => {
    if (typeof window === 'undefined' || get().authStatus !== 'authenticated') return;
    try {
      const { MunshiApiClient } = await import('@/lib/api-client');
      const [casesList, profileData] = await Promise.all([
        MunshiApiClient.listCases(query),
        query === undefined ? MunshiApiClient.getProfile() : Promise.resolve(null),
      ]);

      const updates: Partial<MunshiStoreState> = { savedCases: casesList };
      if (profileData) {
        const hasCloudProfile = Boolean(profileData.userProfile.fullName.trim());
        const nextTheme = hasCloudProfile ? profileData.theme : get().theme;
        const cloudOtherProfiles = Array.isArray(profileData.otherProfiles)
          ? profileData.otherProfiles
          : [];
        const cloudActiveId = profileData.activeProfileId || SELF_PROFILE_ID;
        const validActiveId =
          cloudActiveId === SELF_PROFILE_ID ||
          cloudActiveId === 'custom' ||
          cloudOtherProfiles.some((p) => p.id === cloudActiveId)
            ? cloudActiveId
            : SELF_PROFILE_ID;

        updates.userProfile = profileData.userProfile;
        updates.otherProfiles = cloudOtherProfiles;
        updates.activeProfileId = validActiveId;
        updates.avatarUrl = profileData.avatarUrl ?? null;
        updates.prefs = profileData.prefs;
        updates.theme = nextTheme;
        updates.editorViewMode = profileData.editorViewMode;
        updates.isProfileLoaded = true;
        writeStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY, JSON.stringify(cloudOtherProfiles));
        writeStorageItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY, validActiveId);
        if (profileData.avatarUrl) {
          writeStorageItem(LOCAL_STORAGE_AVATAR_KEY, profileData.avatarUrl);
        } else if (typeof window !== 'undefined') {
          try {
            localStorage.removeItem(LOCAL_STORAGE_AVATAR_KEY);
          } catch {
            // ignore storage errors
          }
        }
        writeStorageItem(LOCAL_STORAGE_THEME_KEY, nextTheme);
        applyThemeClass(nextTheme);
      }
      set(updates);
    } catch (err) {
      console.error('Failed to load cloud data', err);
    }
  },

  signOutUser: async () => {
    cancelScheduledCloudDraftSave();
    cancelScheduledCloudProfileSave();
    cloudSyncEpoch++;
    deletedCloudCaseIds.clear();
    try {
      const { signOut } = await import('@/lib/auth-client');
      await signOut();
    } catch (err) {
      console.error('Sign out error', err);
    }

    clearSession();
    clearAllSavedDocuments();
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(LOCAL_STORAGE_PROFILE_KEY);
        localStorage.removeItem(LOCAL_STORAGE_OTHER_PROFILES_KEY);
        localStorage.removeItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY);
        localStorage.removeItem(LOCAL_STORAGE_AVATAR_KEY);
        sessionStorage.removeItem(ACCESS_CODE_KEY);
      } catch {
        // ignore storage errors
      }
    }

    set({
      authUser: null,
      authStatus: 'unauthenticated',
      isProfileLoaded: false,
      savedCases: [],
      activeCaseId: null,
      caseState: null,
      draft: null,
      draftHistory: [],
      draftHistoryIndex: -1,
      contacts: [],
      focusedEvidenceId: null,
      lastSavedAt: null,
      userProfile: defaultProfile,
      otherProfiles: [],
      activeProfileId: SELF_PROFILE_ID,
      avatarUrl: null,
      activeView: 'home',
    });
  },

  syncDraftToCloud: async (draftToSave) => {
    const callTimeEpoch = cloudSyncEpoch;

    while (inFlightCloudSync) {
      try {
        await inFlightCloudSync;
      } catch {
        // Prior sync failure was already handled inside runSync
      }
    }

    if (cloudSyncEpoch !== callTimeEpoch) {
      return;
    }

    const runSync = async (): Promise<void> => {
      const state = get();
      const targetDraft = draftToSave ?? state.draft;
      if (
        typeof window === 'undefined' ||
        state.authStatus !== 'authenticated' ||
        !targetDraft ||
        targetDraft.blocks.length === 0
      ) {
        return;
      }

      const epoch = cloudSyncEpoch;
      const candidateCaseId = state.activeCaseId;
      if (
        (candidateCaseId && deletedCloudCaseIds.has(candidateCaseId)) ||
        (targetDraft.caseId && deletedCloudCaseIds.has(targetDraft.caseId))
      ) {
        return;
      }

      const applySyncedCase = (
        detail: import('@/contracts').CaseDetail,
        replacePrepend: boolean,
        staleIdToDrop?: string,
      ) => {
        if (cloudSyncEpoch !== epoch || deletedCloudCaseIds.has(detail.id)) {
          set({ isSavingCloud: false });
          return;
        }
        const summary = toCaseSummary(detail);
        set((prev) => {
          if (cloudSyncEpoch !== epoch || prev.authStatus !== 'authenticated') {
            return { isSavingCloud: false };
          }
          const filteredCases = prev.savedCases.filter(
            (c) => c.id !== detail.id && c.id !== staleIdToDrop,
          );
          const hasExisting = prev.savedCases.some((c) => c.id === detail.id);
          return {
            isSavingCloud: false,
            activeCaseId: detail.id,
            lastSavedAt: new Date(detail.updatedAt),
            draft: prev.draft ? { ...prev.draft, caseId: detail.id } : prev.draft,
            caseState: prev.caseState ? { ...prev.caseState, caseId: detail.id } : prev.caseState,
            savedCases: replacePrepend
              ? [summary, ...filteredCases]
              : hasExisting
                ? prev.savedCases.map((c) => (c.id === detail.id ? summary : c))
                : [summary, ...filteredCases],
          };
        });
      };

      try {
        set({ isSavingCloud: true });
        const { MunshiApiClient } = await import('@/lib/api-client');

        let staleIdToDrop: string | undefined;

        if (candidateCaseId) {
          if (UUID_RE.test(candidateCaseId)) {
            try {
              const updated = await MunshiApiClient.updateCase(candidateCaseId, {
                draft: targetDraft,
                caseState: state.caseState,
              });
              applySyncedCase(updated, false);
              return;
            } catch (err) {
              if (!isCaseNotFoundError(err)) {
                throw err;
              }
              // Bail silently if user closed, reset, deleted, or signed out while PATCH was in flight
              if (cloudSyncEpoch !== epoch || deletedCloudCaseIds.has(candidateCaseId)) {
                set({ isSavingCloud: false });
                return;
              }
              // Stale/missing DB case on an active open draft: clear stale ID and recreate cleanly
              staleIdToDrop = candidateCaseId;
              set((prev) => ({
                activeCaseId: prev.activeCaseId === candidateCaseId ? null : prev.activeCaseId,
                savedCases: prev.savedCases.filter((c) => c.id !== candidateCaseId),
              }));
            }
          } else {
            // Non-UUID local draft IDs cannot be patched via /api/cases/[uuid]; promote via createCase
            staleIdToDrop = candidateCaseId;
          }
        }

        if (cloudSyncEpoch !== epoch) {
          set({ isSavingCloud: false });
          return;
        }

        const created = await MunshiApiClient.createCase({
          draft: targetDraft,
          caseState: state.caseState,
        });
        applySyncedCase(created, true, staleIdToDrop);
      } catch (err) {
        set({ isSavingCloud: false });
        console.error('Failed to sync draft to cloud', err);
      }
    };

    const task = runSync();
    inFlightCloudSync = task;
    try {
      await task;
    } finally {
      if (inFlightCloudSync === task) {
        inFlightCloudSync = null;
      }
    }
  },

  renameSavedDraft: async (caseId, title) => {
    const { DocumentTitleSchema } = await import('@/contracts');
    const parsed = DocumentTitleSchema.safeParse(title);
    if (!parsed.success) return;
    if (get().authStatus !== 'authenticated') return;
    const current = get().savedCases.find((c) => c.id === caseId);
    if (current && current.title.trim() === parsed.data) return;
    const { MunshiApiClient } = await import('@/lib/api-client');
    const updated = await MunshiApiClient.updateCase(caseId, { title: parsed.data });
    set((prev) => ({
      savedCases: prev.savedCases.map((c) =>
        c.id === caseId ? { ...c, title: updated.title, isTitleCustom: true, updatedAt: updated.updatedAt } : c,
      ),
    }));
    get().notifySuccess('Document renamed');
  },

  togglePinSavedDraft: async (caseId) => {
    if (get().authStatus !== 'authenticated') return;
    const target = get().savedCases.find((c) => c.id === caseId);
    if (!target) return;
    const nextPinned = !target.isPinned;
    const { MunshiApiClient } = await import('@/lib/api-client');
    const updated = await MunshiApiClient.updateCase(caseId, { isPinned: nextPinned });
    set((prev) => ({
      savedCases: prev.savedCases.map((c) =>
        c.id === caseId ? { ...c, isPinned: updated.isPinned, updatedAt: updated.updatedAt } : c,
      ),
    }));
  },

  openCloudCase: async (caseId) => {
    cancelScheduledCloudDraftSave();
    cloudSyncEpoch++;
    deletedCloudCaseIds.delete(caseId);
    const { MunshiApiClient } = await import('@/lib/api-client');
    const detail = await MunshiApiClient.getCase(caseId);
    const caseState = detail.caseState ?? null;
    persistSession({ caseState, draft: detail.draft, contacts: caseState?.contacts || [] });
    set({
      activeCaseId: detail.id,
      draft: detail.draft,
      draftHistory: [detail.draft],
      draftHistoryIndex: 0,
      caseState,
      contacts: caseState?.contacts || [],
      lastSavedAt: new Date(detail.updatedAt),
      activeView: 'editor',
    });
  },

  setActiveView: (view) => set({ activeView: view }),

  setEditorViewMode: (mode) => {
    writeStorageItem(LOCAL_STORAGE_VIEW_MODE_KEY, mode);
    set({ editorViewMode: mode });
    scheduleCloudProfileSave();
  },

  toggleSidebar: () =>
    set((state) => {
      const next = !state.isSidebarExpanded;
      writeStorageItem(LOCAL_STORAGE_SIDEBAR_KEY, String(next));
      return { isSidebarExpanded: next };
    }),

  setSidebarExpanded: (expanded) => {
    writeStorageItem(LOCAL_STORAGE_SIDEBAR_KEY, String(expanded));
    set({ isSidebarExpanded: expanded });
  },

  setTheme: (theme) => {
    writeStorageItem(LOCAL_STORAGE_THEME_KEY, theme);
    applyThemeClass(theme);
    set({ theme });
    scheduleCloudProfileSave();
  },

  setFontSizeOffset: (offset) => {
    writeStorageItem(LOCAL_STORAGE_FONT_SIZE_KEY, String(offset));
    applyFontSizeOffset(offset);
    set({ fontSizeOffset: offset });
  },

  setUserProfile: (profile) =>
    set((state) => {
      const updated = { ...state.userProfile, ...profile };
      writeStorageItem(LOCAL_STORAGE_PROFILE_KEY, JSON.stringify(updated));
      scheduleCloudProfileSave();
      return { userProfile: updated };
    }),

  saveUserProfile: async (profile) => {
    const { UserProfileSchema } = await import('@/contracts');
    const parsed = UserProfileSchema.safeParse({
      fullName: profile.fullName,
      email: profile.email,
      phone: profile.phone,
      address: profile.address,
      designation: profile.designation || undefined,
      organization: profile.organization || undefined,
    });
    if (!parsed.success) return false;

    const trimmed: UserProfile = {
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      phone: parsed.data.phone,
      address: parsed.data.address,
      designation: parsed.data.designation || undefined,
      organization: parsed.data.organization || undefined,
    };

    if (profileSaveTimer) clearTimeout(profileSaveTimer);
    const state = get();

    if (state.authStatus === 'authenticated') {
      try {
        const { MunshiApiClient } = await import('@/lib/api-client');
        const result = await MunshiApiClient.updateProfile({
          userProfile: trimmed,
          prefs: state.prefs,
          theme: state.theme,
          editorViewMode: state.editorViewMode,
        });
        writeStorageItem(LOCAL_STORAGE_PROFILE_KEY, JSON.stringify(result.userProfile));
        set({ userProfile: result.userProfile, isProfileLoaded: true });
        return true;
      } catch (err) {
        console.error('Failed to save user profile', err);
        return false;
      }
    }

    writeStorageItem(LOCAL_STORAGE_PROFILE_KEY, JSON.stringify(trimmed));
    set({ userProfile: trimmed });
    return true;
  },

  setActiveProfileId: (profileId) => {
    const state = get();
    const isValid =
      profileId === SELF_PROFILE_ID ||
      profileId === 'custom' ||
      state.otherProfiles.some((p) => p.id === profileId);
    const nextId = isValid ? profileId : SELF_PROFILE_ID;
    writeStorageItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY, nextId);
    set({ activeProfileId: nextId });
    scheduleCloudProfileSave();
  },

  saveOtherProfile: async (profile, profileId) => {
    const { UserProfileSchema } = await import('@/contracts');
    const parsed = UserProfileSchema.safeParse(profile);
    if (!parsed.success) return null;

    const trimmed: UserProfile = {
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      phone: parsed.data.phone,
      address: parsed.data.address,
      designation: parsed.data.designation || undefined,
      organization: parsed.data.organization || undefined,
    };

    const state = get();
    const existingIdx = profileId
      ? state.otherProfiles.findIndex((p) => p.id === profileId)
      : -1;

    const savedItem: SavedSenderProfile = {
      ...trimmed,
      id: existingIdx >= 0 ? state.otherProfiles[existingIdx].id : generateProfileId(),
    };

    const nextList =
      existingIdx >= 0
        ? state.otherProfiles.map((p, idx) => (idx === existingIdx ? savedItem : p))
        : [...state.otherProfiles, savedItem];

    if (profileSaveTimer) clearTimeout(profileSaveTimer);

    if (state.authStatus === 'authenticated') {
      try {
        const { MunshiApiClient } = await import('@/lib/api-client');
        const result = await MunshiApiClient.updateProfile({
          otherProfiles: nextList,
          activeProfileId: state.activeProfileId,
        });
        const syncedList = Array.isArray(result.otherProfiles) ? result.otherProfiles : nextList;
        writeStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY, JSON.stringify(syncedList));
        set({ otherProfiles: syncedList });
        return savedItem;
      } catch (err) {
        console.error('Failed to save other profile', err);
        return null;
      }
    }

    writeStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY, JSON.stringify(nextList));
    set({ otherProfiles: nextList });
    return savedItem;
  },

  deleteOtherProfile: async (profileId) => {
    const state = get();
    const nextList = state.otherProfiles.filter((p) => p.id !== profileId);
    const nextActiveId =
      state.activeProfileId === profileId ? SELF_PROFILE_ID : state.activeProfileId;

    if (profileSaveTimer) clearTimeout(profileSaveTimer);

    if (state.authStatus === 'authenticated') {
      try {
        const { MunshiApiClient } = await import('@/lib/api-client');
        const result = await MunshiApiClient.updateProfile({
          otherProfiles: nextList,
          activeProfileId: nextActiveId,
        });
        const syncedList = Array.isArray(result.otherProfiles) ? result.otherProfiles : nextList;
        writeStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY, JSON.stringify(syncedList));
        writeStorageItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY, nextActiveId);
        set({ otherProfiles: syncedList, activeProfileId: nextActiveId });
        return true;
      } catch (err) {
        console.error('Failed to delete other profile', err);
        return false;
      }
    }

    writeStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY, JSON.stringify(nextList));
    writeStorageItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY, nextActiveId);
    set({ otherProfiles: nextList, activeProfileId: nextActiveId });
    return true;
  },

  saveAvatarUrl: async (avatarUrl) => {
    const normalized = avatarUrl?.trim() ? avatarUrl.trim() : null;
    if (normalized !== null) {
      const { AvatarUrlSchema } = await import('@/contracts');
      const parsed = AvatarUrlSchema.safeParse(normalized);
      if (!parsed.success) return false;
    }

    const state = get();
    if (state.authStatus === 'authenticated') {
      try {
        const { MunshiApiClient } = await import('@/lib/api-client');
        const result = await MunshiApiClient.updateProfile({
          avatarUrl: normalized ?? '',
        });
        const savedAvatar = result.avatarUrl ?? null;
        if (savedAvatar) {
          writeStorageItem(LOCAL_STORAGE_AVATAR_KEY, savedAvatar);
        } else if (typeof window !== 'undefined') {
          try {
            localStorage.removeItem(LOCAL_STORAGE_AVATAR_KEY);
          } catch {
            // ignore storage errors
          }
        }
        set({ avatarUrl: savedAvatar });
        return true;
      } catch (err) {
        console.error('Failed to save profile picture', err);
        return false;
      }
    }

    if (normalized) {
      writeStorageItem(LOCAL_STORAGE_AVATAR_KEY, normalized);
    } else if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(LOCAL_STORAGE_AVATAR_KEY);
      } catch {
        // ignore storage errors
      }
    }
    set({ avatarUrl: normalized });
    return true;
  },

  setShowShortcutsModal: (show) => set({ showShortcutsModal: show }),
  setShowProfileModal: (show) =>
    set({
      showProfileModal: show,
      profileModalTarget: show ? { mode: 'self' } : null,
    }),
  openProfileModal: (target) =>
    set({
      showProfileModal: Boolean(target),
      profileModalTarget: target,
    }),

  setAccessCode: (code) => {
    writeStorageItem(ACCESS_CODE_KEY, code, 'session');
    set({ accessCode: code, isAccessDenied: false });
  },

  setAccessDenied: (denied) => set({ isAccessDenied: denied }),

  setPrefs: (partial) =>
    set((state) => {
      const updated = { ...state.prefs, ...partial };
      writeStorageItem(LOCAL_STORAGE_PREFS_KEY, JSON.stringify(updated));
      scheduleCloudProfileSave();
      return { prefs: updated };
    }),

  setCaseState: (updater) =>
    set((state) => {
      const nextCaseState = typeof updater === 'function' ? updater(state.caseState) : updater;
      const nextContacts = nextCaseState ? nextCaseState.contacts : [];
      persistSession({ caseState: nextCaseState, draft: state.draft, contacts: nextContacts });
      return { caseState: nextCaseState, contacts: nextContacts };
    }),

  removeCaseDoc: (docId) =>
    set((state) => {
      if (!state.caseState) return state;
      const removedEvidenceIds = new Set(
        state.caseState.evidence.filter((e) => e.docId === docId).map((e) => e.id),
      );
      const nextDocs = state.caseState.docs.filter((d) => d.id !== docId);
      const nextEvidence = state.caseState.evidence.filter((e) => e.docId !== docId);
      const nextFacts = state.caseState.facts
        .map((f) => {
          const hadDocEvidence = f.evidenceIds.some((id) => removedEvidenceIds.has(id));
          const remainingIds = f.evidenceIds.filter((id) => !removedEvidenceIds.has(id));
          if (hadDocEvidence && remainingIds.length === 0 && f.status === 'extracted') {
            return null;
          }
          return remainingIds.length === f.evidenceIds.length
            ? f
            : { ...f, evidenceIds: remainingIds };
        })
        .filter((f): f is NonNullable<typeof f> => f !== null);
      const nextContacts = state.caseState.contacts.filter(
        (c) => !c.id.startsWith(`cnt_${docId}_`),
      );
      const nextCaseState: CaseState = {
        ...state.caseState,
        docs: nextDocs,
        evidence: nextEvidence,
        facts: nextFacts,
        contacts: nextContacts,
      };
      const nextFocused =
        state.focusedEvidenceId && removedEvidenceIds.has(state.focusedEvidenceId)
          ? null
          : state.focusedEvidenceId;
      persistSession({ caseState: nextCaseState, draft: state.draft, contacts: nextContacts });
      if (state.authStatus === 'authenticated' && state.activeCaseId) {
        scheduleCloudDraftSave(400);
      }
      return {
        caseState: nextCaseState,
        contacts: nextContacts,
        focusedEvidenceId: nextFocused,
      };
    }),

  setDraft: (newDraft, addToHistory = true) =>
    set((state) => {
      let history = state.draftHistory;
      let index = state.draftHistoryIndex;

      if (newDraft && addToHistory) {
        history = [...history.slice(0, index + 1), newDraft];
        index = history.length - 1;
      }

      let lastSavedAt = state.lastSavedAt;
      if (newDraft && typeof window !== 'undefined') {
        if (state.authStatus === 'authenticated') {
          if (newDraft.blocks.length > 0 && addToHistory) {
            scheduleCloudDraftSave(400);
          }
        } else {
          saveDocument(newDraft, state.caseState);
          lastSavedAt = new Date();
        }
      }

      persistSession({ caseState: state.caseState, draft: newDraft, contacts: state.contacts });

      return {
        draft: newDraft,
        draftHistory: history,
        draftHistoryIndex: index,
        lastSavedAt,
        ...(newDraft ? { activeView: 'editor' as const } : {}),
      };
    }),

  undoDraft: () => {
    const state = get();
    if (state.draftHistoryIndex <= 0) return;
    const newIndex = state.draftHistoryIndex - 1;
    const nextDraft = state.draftHistory[newIndex];
    persistSession({ caseState: state.caseState, draft: nextDraft, contacts: state.contacts });
    if (nextDraft && nextDraft.blocks.length > 0) {
      scheduleCloudDraftSave(400);
    }
    set({
      draft: nextDraft,
      draftHistoryIndex: newIndex,
    });
  },

  redoDraft: () => {
    const state = get();
    if (state.draftHistoryIndex >= state.draftHistory.length - 1) return;
    const newIndex = state.draftHistoryIndex + 1;
    const nextDraft = state.draftHistory[newIndex];
    persistSession({ caseState: state.caseState, draft: nextDraft, contacts: state.contacts });
    if (nextDraft && nextDraft.blocks.length > 0) {
      scheduleCloudDraftSave(400);
    }
    set({
      draft: nextDraft,
      draftHistoryIndex: newIndex,
    });
  },

  updateDraftBlock: (blockId, newText) =>
    set((state) => {
      if (!state.draft) return state;
      const updatedDraft: Draft = {
        ...state.draft,
        blocks: state.draft.blocks.map((b) =>
          b.id === blockId ? { ...b, text: newText } : b,
        ),
      };
      persistSession({ caseState: state.caseState, draft: updatedDraft, contacts: state.contacts });
      if (updatedDraft.blocks.length > 0) {
        scheduleCloudDraftSave();
      }
      return { draft: updatedDraft };
    }),

  commitDraftBlockEdit: (blockId, newText) => {
    const state = get();
    if (!state.draft) return;

    const lastHistoryDraft = state.draftHistory[state.draftHistoryIndex];
    const lastHistoryBlock = lastHistoryDraft?.blocks.find((b) => b.id === blockId);
    if (lastHistoryBlock && lastHistoryBlock.text === newText) {
      return;
    }

    const nextVersionDraft: Draft = {
      ...state.draft,
      version: (state.draft.version || 1) + 1,
      blocks: state.draft.blocks.map((b) =>
        b.id === blockId ? { ...b, text: newText } : b,
      ),
    };

    state.setDraft(nextVersionDraft, true);
    state.notifySuccess(`Saved edit · v${nextVersionDraft.version}`);
  },

  verifyDraftBlock: (blockId) =>
    set((state) => {
      if (!state.draft) return state;
      const updatedDraft: Draft = {
        ...state.draft,
        blocks: state.draft.blocks.map((b) =>
          b.id === blockId ? { ...b, grounding: 'verified' as const } : b,
        ),
      };
      persistSession({ caseState: state.caseState, draft: updatedDraft, contacts: state.contacts });
      if (updatedDraft.blocks.length > 0) {
        scheduleCloudDraftSave(400);
      }
      return { draft: updatedDraft };
    }),

  setFocusedEvidenceId: (id) => set({ focusedEvidenceId: id }),

  updateFact: (factKey, newValue) =>
    set((state) => {
      if (!state.caseState) return state;
      const nextCaseState: CaseState = {
        ...state.caseState,
        facts: state.caseState.facts.map((f) =>
          f.key === factKey
            ? {
                ...f,
                previousValue: f.value !== newValue ? f.value : f.previousValue,
                value: newValue,
                status: 'corrected' as const,
              }
            : f,
        ),
      };
      persistSession({ caseState: nextCaseState, draft: state.draft, contacts: state.contacts });
      return { caseState: nextCaseState };
    }),

  confirmFact: (factKey) =>
    set((state) => {
      if (!state.caseState) return state;
      return {
        caseState: {
          ...state.caseState,
          facts: state.caseState.facts.map((f) =>
            f.key === factKey ? { ...f, status: 'confirmed' as const } : f,
          ),
        },
      };
    }),

  resolveConflict: (factKey, chosenValue) =>
    set((state) => {
      if (!state.caseState) return state;
      return {
        caseState: {
          ...state.caseState,
          facts: state.caseState.facts.map((f) =>
            f.key === factKey
              ? {
                  ...f,
                  value: chosenValue,
                  status: 'confirmed' as const,
                  alternatives: undefined,
                }
              : f,
          ),
        },
      };
    }),

  updateContact: (contactId, partial) =>
    set((state) => ({
      contacts: state.contacts.map((c) => (c.id === contactId ? { ...c, ...partial } : c)),
    })),

  setLoading: (loading, message = '') =>
    set((state) => ({
      isLoading: loading,
      loadingMessage: message,
      statusNotification: loading ? null : state.statusNotification,
    })),

  setEditorActivity: (activity) =>
    set((state) => ({
      editorActivity: activity,
      statusNotification: activity ? null : state.statusNotification,
    })),

  setStatusNotification: (notif) => set({ statusNotification: notif }),

  notifySuccess: (message, durationMs = 3000) => {
    set({
      statusNotification: { message, type: 'success' },
      isLoading: false,
      loadingMessage: '',
      editorActivity: null,
    });
    setTimeout(() => {
      if (get().statusNotification?.message === message) {
        set({ statusNotification: null });
      }
    }, durationMs);
  },

  setError: (error, retryAction = null) =>
    set({ error, errorRetryAction: error ? retryAction : null }),

  setActivePhoneTab: (tab) => set({ activePhoneTab: tab }),

  setIsPlayingTTS: (playing, blockId = null) =>
    set({ isPlayingTTS: playing, currentTTSBlockId: blockId }),

  setShowSendModal: (show, targetDraft = null) =>
    set({ showSendModal: show, sendDraftOverride: show ? targetDraft : null }),
  setShowLangChangeDialog: (dialog) => set({ showLangChangeDialog: dialog }),
  setShowCustomTypeModal: (show) => set({ showCustomTypeModal: show }),

  resetNewCase: () => {
    cancelScheduledCloudDraftSave();
    cloudSyncEpoch++;
    clearSession();
    set({
      activeCaseId: null,
      caseState: null,
      draft: null,
      draftHistory: [],
      draftHistoryIndex: -1,
      contacts: [],
      focusedEvidenceId: null,
      lastSavedAt: null,
      isLoading: false,
      loadingMessage: '',
      editorActivity: null,
      statusNotification: null,
      error: null,
      errorRetryAction: null,
      activePhoneTab: 'capture',
      activeView: 'home',
      isPlayingTTS: false,
      currentTTSBlockId: null,
      showSendModal: false,
      sendDraftOverride: null,
      showLangChangeDialog: null,
      showCustomTypeModal: false,
    });
  },

  closeActiveDraft: () => {
    cancelScheduledCloudDraftSave();
    cloudSyncEpoch++;
    clearSession();
    set({
      activeCaseId: null,
      caseState: null,
      draft: null,
      draftHistory: [],
      draftHistoryIndex: -1,
      contacts: [],
      focusedEvidenceId: null,
      lastSavedAt: null,
      activeView: 'home',
      isPlayingTTS: false,
      currentTTSBlockId: null,
    });
  },

  saveCurrentDraft: () => {
    const state = get();
    if (!state.draft) return false;
    if (state.authStatus === 'authenticated') {
      void state.syncDraftToCloud(state.draft);
      return true;
    }
    saveDocument(state.draft, state.caseState);
    set({ lastSavedAt: new Date() });
    return true;
  },

  openSavedDraft: (savedDoc) => {
    cancelScheduledCloudDraftSave();
    cloudSyncEpoch++;
    const caseState = savedDoc.caseState || null;
    const isAuth = get().authStatus === 'authenticated';
    const nextActiveCaseId =
      isAuth && !UUID_RE.test(savedDoc.id) ? null : savedDoc.id;
    persistSession({ caseState, draft: savedDoc.draft, contacts: [] });
    set({
      activeCaseId: nextActiveCaseId,
      draft: savedDoc.draft,
      draftHistory: [savedDoc.draft],
      draftHistoryIndex: 0,
      caseState,
      lastSavedAt: savedDoc.updatedAt ? new Date(savedDoc.updatedAt) : null,
      activeView: 'editor',
    });
  },

  deleteSavedDraft: (docId) => {
    const state = get();
    const isDeletingActive =
      state.activeCaseId === docId || state.draft?.caseId === docId;
    if (isDeletingActive) {
      cancelScheduledCloudDraftSave();
      cloudSyncEpoch++;
    }
    if (state.authStatus === 'authenticated') {
      markCloudCaseDeleted(docId);
      set((prev) => ({
        savedCases: prev.savedCases.filter((c) => c.id !== docId),
      }));
      if (UUID_RE.test(docId)) {
        void import('@/lib/api-client').then(({ MunshiApiClient }) =>
          MunshiApiClient.deleteCase(docId).catch((err) => {
            if (!isCaseNotFoundError(err)) {
              console.error('Failed to delete cloud case', err);
            }
          }),
        );
      }
    }
    const updatedDocs = deleteSavedDocument(docId);
    if (get().activeCaseId === docId || get().draft?.caseId === docId) {
      get().closeActiveDraft();
    }
    return updatedDocs;
  },

  rehydrate: () => {
    const prefs = { ...defaultPrefs, ...readStorageJson<Prefs>(LOCAL_STORAGE_PREFS_KEY) };
    const userProfile = {
      ...defaultProfile,
      ...readStorageJson<UserProfile>(LOCAL_STORAGE_PROFILE_KEY),
    };
    const rawOtherProfiles = readStorageItem(LOCAL_STORAGE_OTHER_PROFILES_KEY);
    let otherProfiles: SavedSenderProfile[] = [];
    if (rawOtherProfiles) {
      try {
        const parsed = JSON.parse(rawOtherProfiles);
        if (Array.isArray(parsed)) otherProfiles = parsed as SavedSenderProfile[];
      } catch {
        otherProfiles = [];
      }
    }
    const storedActiveId = readStorageItem(LOCAL_STORAGE_ACTIVE_PROFILE_KEY);
    const activeProfileId =
      storedActiveId &&
      (storedActiveId === SELF_PROFILE_ID ||
        storedActiveId === 'custom' ||
        otherProfiles.some((p) => p.id === storedActiveId))
        ? storedActiveId
        : SELF_PROFILE_ID;
    const storedAvatar = readStorageItem(LOCAL_STORAGE_AVATAR_KEY);
    const avatarUrl = storedAvatar && storedAvatar.trim() ? storedAvatar : null;
    const theme = loadInitialTheme();
    const fontSizeOffset = loadInitialFontSizeOffset();
    const isSidebarExpanded = loadInitialSidebar();
    const session = loadInitialSession();
    const accessCode = readStorageItem(ACCESS_CODE_KEY, 'session');
    const savedMode = readStorageItem(LOCAL_STORAGE_VIEW_MODE_KEY);
    const editorViewMode: 'single' | 'side-by-side' =
      savedMode === 'side-by-side' ? 'side-by-side' : 'single';
    const aiPreferences: AiProviderPreferences = {
      ...DEFAULT_AI_PREFERENCES,
      ...readStorageJson<AiProviderPreferences>(LOCAL_STORAGE_AI_PREFS_KEY),
    };
    const guestAiKeys: AiApiKeyMap = {
      ...readStorageJson<AiApiKeyMap>(LOCAL_STORAGE_GUEST_AI_KEYS_KEY),
    };

    applyThemeClass(theme);
    applyFontSizeOffset(fontSizeOffset);

    set({
      prefs,
      aiPreferences,
      guestAiKeys,
      userProfile,
      otherProfiles,
      activeProfileId,
      avatarUrl,
      theme,
      fontSizeOffset,
      isSidebarExpanded,
      editorViewMode,
      caseState: session.caseState,
      draft: session.draft,
      draftHistory: session.draft ? [session.draft] : [],
      draftHistoryIndex: session.draft ? 0 : -1,
      contacts: session.contacts,
      accessCode,
      isHydrated: true,
      activeView: 'home',
    });
  },
}));
