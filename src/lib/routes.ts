export type MunshiView =
  | 'home'
  | 'capture'
  | 'editor'
  | 'documents'
  | 'templates'
  | 'credits'
  | 'profile'
  | 'settings';

export const ROUTES = {
  home: '/',
  editor: '/editor',
  documents: '/documents',
  templates: '/templates',
  credits: '/credits',
  profile: '/profile',
  settings: '/settings',
  draft: (caseId: string): string => `/draft/${encodeURIComponent(caseId)}`,
} as const;

/**
 * Maps a Next.js URL pathname to the corresponding Munshi studio view token.
 */
export function resolveViewFromPathname(pathname: string): MunshiView {
  if (pathname === '/' || pathname === '') return 'home';
  if (pathname === '/editor' || pathname.startsWith('/draft/')) return 'editor';
  if (pathname.startsWith('/documents')) return 'documents';
  if (pathname.startsWith('/templates')) return 'templates';
  if (pathname.startsWith('/credits')) return 'credits';
  if (pathname.startsWith('/profile')) return 'profile';
  if (pathname.startsWith('/settings')) return 'settings';
  return 'home';
}

/**
 * Returns the canonical URL for the active draft/editor workspace.
 */
export function getEditorHref(activeCaseId?: string | null): string {
  return activeCaseId ? ROUTES.draft(activeCaseId) : ROUTES.editor;
}
