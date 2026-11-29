'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMunshiStore, type FontScaleOffset } from '@/store/useMunshiStore';
import { DAILY_CREDIT_ALLOWANCE } from '@/config/pricing';
import { ROUTES } from '@/lib/routes';
import { languages, getDictationLanguages, getDocumentLanguages } from '@/config/languages';
import { TONES } from '@/config/tones';
import { clearAllSavedDocuments } from '@/lib/documents-storage';
import { t } from '@/lib/i18n';
import {
  Check,
  Sun,
  Moon,
  Coins,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SelectDropdown } from '@/components/ui/SelectDropdown';
import { HeaderControls } from '@/components/common/HeaderControls';

interface SettingsGroupProps {
  title: string;
  children: React.ReactNode;
}

const SettingsGroup: React.FC<SettingsGroupProps> = ({ title, children }) => (
  <section className="space-y-1.5">
    <h2 className="px-1 text-xs font-semibold text-munshi-muted">{title}</h2>
    <div className="rounded-xl border border-munshi-border bg-munshi-surface divide-y divide-munshi-border">
      {children}
    </div>
  </section>
);

interface SettingsRowProps {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
}

const SettingsRow: React.FC<SettingsRowProps> = ({ title, description, children }) => (
  <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
    <div className="space-y-0.5 min-w-0 flex-1">
      <div className="text-sm font-medium text-munshi-foreground">{title}</div>
      {description && (
        <p className="text-xs text-munshi-muted leading-snug">{description}</p>
      )}
    </div>
    <div className="w-full sm:w-52 shrink-0">{children}</div>
  </div>
);

const DROPDOWN_BTN_CLASS =
  'flex w-full items-center justify-between gap-2 rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-1.5 text-xs font-medium text-munshi-foreground hover:bg-munshi-surface-subtle focus:border-munshi-accent focus:outline-none focus:ring-2 focus:ring-munshi-accent/15 transition-colors cursor-pointer';

export const SettingsScreen: React.FC = () => {
  const router = useRouter();
  const {
    prefs,
    setPrefs,
    theme,
    setTheme,
    fontSizeOffset,
    setFontSizeOffset,
    editorViewMode,
    setEditorViewMode,
    setShowShortcutsModal,
    resetNewCase,
    authStatus,
    creditStatus,
    fetchCreditStatus,
    byokConfig,
  } = useMunshiStore();

  useEffect(() => {
    if (authStatus === 'authenticated' && !creditStatus) {
      void fetchCreditStatus();
    }
  }, [authStatus, creditStatus, fetchCreditStatus]);

  const [dataCleared, setDataCleared] = useState(false);

  const handleClearData = () => {
    const confirmed = window.confirm(t('settings.clear_confirm', prefs.uiLang));
    if (confirmed) {
      clearAllSavedDocuments();
      resetNewCase();
      setDataCleared(true);
      setTimeout(() => setDataCleared(false), 2500);
    }
  };

  const currentToneId = prefs.tone && 'id' in prefs.tone ? prefs.tone.id : 'formal';

  return (
    <div className="relative w-full min-h-full flex flex-col px-4 sm:px-6 py-4 sm:py-6 select-none">
      {/* Top Row: Mobile Brand + Discreet Corner Controls */}
      <div className="w-full flex items-center justify-between md:justify-end gap-3 shrink-0 mb-4 sm:mb-2">
        <div className="flex md:hidden items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-munshi-foreground text-munshi-surface font-serif text-sm font-bold">
            मु
          </div>
          <span className="font-serif text-base font-bold text-munshi-foreground tracking-tight">
            Munshi
          </span>
        </div>
        <HeaderControls className="shrink-0" />
      </div>

      {/* Settings Header */}
      <div className="w-full max-w-3xl mx-auto mb-5">
        <h1 className="font-editorial text-2xl sm:text-[length:calc(26px+var(--munshi-font-offset,1px))] font-semibold text-munshi-foreground truncate">
          {t('settings.title', prefs.uiLang)}
        </h1>
        <p className="text-[length:calc(13px+var(--munshi-font-offset,1px))] text-munshi-muted mt-0.5">
          {t('settings.subtitle', prefs.uiLang)}
        </p>
      </div>

      <div className="w-full max-w-3xl mx-auto space-y-6 pb-10">
        {/* 1. Language & Writing Preferences */}
        <SettingsGroup title="Language & Writing">
          <SettingsRow
            title={t('settings.default_interface_language', prefs.uiLang) || 'Default Interface Language'}
            description={
              t('settings.default_interface_language_desc', prefs.uiLang) ||
              'Set the default primary language for the application interface and notifications.'
            }
          >
            <SelectDropdown
              className="w-full"
              value={prefs.uiLang}
              onChange={(val) => setPrefs({ uiLang: val as any })}
              options={languages.map((lang) => ({
                value: lang.code,
                label: lang.nativeLabel,
                secondaryLabel: lang.label.split(' ')[0],
              }))}
              title={t('settings.default_interface_language', prefs.uiLang) || 'Default Interface Language'}
              headerTitle={t('settings.default_interface_language', prefs.uiLang) || 'Default Interface Language'}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.stt_language', prefs.uiLang)}
            description={t('settings.stt_language_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={prefs.dictationLang}
              onChange={(val) => setPrefs({ dictationLang: val as any })}
              options={[
                {
                  value: 'auto',
                  label: t('setup.auto_detect', prefs.uiLang),
                  secondaryLabel: 'Multilingual',
                },
                ...getDictationLanguages().map((lang) => ({
                  value: lang.code,
                  label: lang.nativeLabel,
                  secondaryLabel: lang.label.split(' ')[0],
                })),
              ]}
              title={t('settings.stt_language', prefs.uiLang)}
              headerTitle={t('settings.stt_language', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.doc_language', prefs.uiLang)}
            description={t('settings.doc_language_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={prefs.letterLang}
              onChange={(val) => setPrefs({ letterLang: val as any })}
              options={[
                {
                  value: 'same',
                  label: t('settings.same_as_input', prefs.uiLang),
                  secondaryLabel: 'Dynamic',
                },
                ...getDocumentLanguages().map((lang) => ({
                  value: lang.code,
                  label: lang.nativeLabel,
                  secondaryLabel: lang.label.split(' ')[0],
                })),
              ]}
              title={t('settings.doc_language', prefs.uiLang)}
              headerTitle={t('settings.doc_language', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.tone', prefs.uiLang)}
            description={t('settings.tone_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={currentToneId}
              onChange={(val) => setPrefs({ tone: { id: val as any } })}
              options={TONES.map((tone) => ({
                value: tone.id,
                label: t(`tone.${tone.id}`, prefs.uiLang) || tone.id,
                secondaryLabel: tone.guidance ? tone.guidance.split('.')[0] : undefined,
              }))}
              title={t('settings.tone', prefs.uiLang)}
              headerTitle={t('settings.tone', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={`${DROPDOWN_BTN_CLASS} capitalize`}
            />
          </SettingsRow>
        </SettingsGroup>

        {/* 2. Studio Workspace & Appearance */}
        <SettingsGroup title="Workspace & Appearance">
          <SettingsRow
            title={t('settings.view_mode', prefs.uiLang)}
            description={t('settings.view_mode_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={editorViewMode}
              onChange={(val) => setEditorViewMode(val as any)}
              options={[
                {
                  value: 'single',
                  label: t('settings.view_single', prefs.uiLang),
                  secondaryLabel: 'Full Width',
                },
                {
                  value: 'side-by-side',
                  label: t('settings.view_split', prefs.uiLang),
                  secondaryLabel: 'Dual Pane',
                },
              ]}
              title={t('settings.view_mode', prefs.uiLang)}
              headerTitle={t('settings.view_mode', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.appearance', prefs.uiLang)}
            description={t('settings.appearance_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={theme}
              onChange={(val) => setTheme(val as any)}
              options={[
                {
                  value: 'light',
                  label: t('settings.theme_light', prefs.uiLang),
                  secondaryLabel: 'Day',
                  icon: <Sun className="h-3.5 w-3.5 text-munshi-accent" />,
                },
                {
                  value: 'dark',
                  label: t('settings.theme_dark', prefs.uiLang),
                  secondaryLabel: 'Night',
                  icon: <Moon className="h-3.5 w-3.5 text-munshi-accent" />,
                },
              ]}
              title={t('settings.appearance', prefs.uiLang)}
              headerTitle={t('settings.appearance', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.font_size', prefs.uiLang)}
            description={t('settings.font_size_desc', prefs.uiLang)}
          >
            <SelectDropdown
              className="w-full"
              value={String(fontSizeOffset)}
              onChange={(val) => setFontSizeOffset(Number(val) as FontScaleOffset)}
              options={[
                {
                  value: '0',
                  label: t('settings.font_size_compact', prefs.uiLang),
                  secondaryLabel: '0px',
                },
                {
                  value: '1',
                  label: t('settings.font_size_default', prefs.uiLang),
                  secondaryLabel: '+1px',
                },
                {
                  value: '2',
                  label: t('settings.font_size_medium', prefs.uiLang),
                  secondaryLabel: '+2px',
                },
                {
                  value: '3',
                  label: t('settings.font_size_large', prefs.uiLang),
                  secondaryLabel: '+3px',
                },
                {
                  value: '4',
                  label: t('settings.font_size_xlarge', prefs.uiLang),
                  secondaryLabel: '+4px',
                },
              ]}
              title={t('settings.font_size', prefs.uiLang)}
              headerTitle={t('settings.font_size', prefs.uiLang)}
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </SettingsRow>

          <SettingsRow
            title={t('settings.shortcuts_title', prefs.uiLang)}
            description={t('settings.shortcuts_desc', prefs.uiLang)}
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowShortcutsModal(true)}
              className="w-full justify-center rounded-lg py-1.5 text-xs"
            >
              {t('settings.shortcuts_button', prefs.uiLang)}
            </Button>
          </SettingsRow>
        </SettingsGroup>

        {/* 3. Credits & AI Models */}
        <SettingsGroup title="Credits & AI Models">
          <SettingsRow
            title="Daily Credits & Own API Key"
            description={
              byokConfig.enabled && byokConfig.apiKey.trim()
                ? `Using your own ${byokConfig.provider.toUpperCase()} API key (server credits not charged).`
                : creditStatus?.isUnlimited
                  ? 'Unlimited Access active on this account.'
                  : authStatus === 'authenticated'
                    ? `${creditStatus?.creditsRemaining ?? DAILY_CREDIT_ALLOWANCE} / ${creditStatus?.dailyLimit ?? DAILY_CREDIT_ALLOWANCE} credits remaining today (refills daily at 00:00 UTC).`
                    : `Sign in with Google to receive ${DAILY_CREDIT_ALLOWANCE} daily credits, or configure your own API key.`
            }
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => router.push(ROUTES.credits)}
              className="w-full justify-center gap-1.5 rounded-lg py-1.5 text-xs"
            >
              <Coins className="w-3.5 h-3.5" />
              Manage Credits &amp; Keys
            </Button>
          </SettingsRow>
        </SettingsGroup>

        {/* 4. Workspace Storage */}
        <SettingsGroup title="Workspace Storage">
          <SettingsRow
            title={t('settings.clear_data', prefs.uiLang)}
            description={t('settings.clear_data_desc', prefs.uiLang)}
          >
            <Button
              size="sm"
              variant="destructive"
              onClick={handleClearData}
              className="w-full justify-center rounded-lg py-1.5 text-xs"
            >
              {dataCleared ? <Check className="w-3.5 h-3.5" /> : t('settings.clear_data_btn', prefs.uiLang)}
            </Button>
          </SettingsRow>
        </SettingsGroup>

        {/* 4. Studio Attribution (No Sparkle icons) */}
        <div className="p-4 rounded-xl border border-munshi-border bg-munshi-surface-subtle/70 text-xs text-munshi-muted space-y-1">
          <div className="font-semibold text-munshi-foreground">
            {t('settings.about_title', prefs.uiLang)}
          </div>
          <p>{t('settings.about_desc', prefs.uiLang)}</p>
        </div>
      </div>
    </div>
  );
};
