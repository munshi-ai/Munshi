'use client';

import React, { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Loader2, Trash2 } from 'lucide-react';
import {
  ALL_KEY_PROVIDER_IDS,
  LLM_PROVIDER_IDS,
  PROVIDERS,
  TRANSLATE_PROVIDER_IDS,
  VISION_PROVIDER_IDS,
  type AnyProviderId,
  type LlmProviderId,
  type TranslateProviderId,
  type VisionProviderId,
} from '@/config/providers';
import type { AiProviderPreferences, AiSettingsResponse } from '@/contracts';
import { MunshiApiClient } from '@/lib/api-client';
import { useMunshiStore } from '@/store/useMunshiStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { SelectDropdown } from '@/components/ui/SelectDropdown';

const DROPDOWN_BTN_CLASS =
  'flex w-full items-center justify-between gap-2 rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-1.5 text-xs font-medium text-munshi-foreground hover:bg-munshi-surface-subtle focus:border-munshi-accent focus:outline-none focus:ring-2 focus:ring-munshi-accent/15 transition-colors cursor-pointer';

const CUSTOM_MODEL_SENTINEL = '__custom__';

export const AiProvidersSection: React.FC = () => {
  const {
    authStatus,
    aiPreferences,
    guestAiKeys,
    setAiPreferences,
    setGuestAiKey,
    notifySuccess,
  } = useMunshiStore();

  const [serverSettings, setServerSettings] = useState<AiSettingsResponse | null>(null);
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [useCustomLlmModel, setUseCustomLlmModel] = useState(false);

  const isSignedIn = authStatus === 'authenticated';

  useEffect(() => {
    if (!isSignedIn) return;
    let cancelled = false;
    MunshiApiClient.getAiSettings()
      .then((res) => {
        if (cancelled) return;
        setServerSettings(res);
        setAiPreferences(res.preferences);
      })
      .catch(() => {
        // Gracefully ignore when DB or session isn't active
      });
    return () => {
      cancelled = true;
    };
  }, [isSignedIn, setAiPreferences]);

  useEffect(() => {
    const providerModels = PROVIDERS[aiPreferences.llmProvider]?.llmModels || [];
    const matchesCurated = providerModels.some((m) => m.id === aiPreferences.llmModel);
    setUseCustomLlmModel(!matchesCurated);
  }, [aiPreferences.llmProvider, aiPreferences.llmModel]);

  const persistPrefs = async (partial: Partial<AiProviderPreferences>) => {
    const next = { ...aiPreferences, ...partial };
    setAiPreferences(partial);
    if (isSignedIn) {
      try {
        const res = await MunshiApiClient.updateAiSettings({ preferences: next });
        setServerSettings(res);
      } catch {
        // Local preference already updated
      }
    }
  };

  const handleLlmProviderChange = (providerId: LlmProviderId) => {
    const defaultModel = PROVIDERS[providerId].defaultLlmModel || 'sarvam-105b-conversations';
    setUseCustomLlmModel(false);
    void persistPrefs({ llmProvider: providerId, llmModel: defaultModel });
  };

  const handleVisionProviderChange = (providerId: VisionProviderId) => {
    const defaultModel = PROVIDERS[providerId].defaultVisionModel || 'sarvam-vision';
    void persistPrefs({ visionProvider: providerId, visionModel: defaultModel });
  };

  const handleSaveKey = async (providerId: AnyProviderId) => {
    const val = (draftKeys[providerId] || '').trim();
    if (!val) return;
    setSavingKey(providerId);
    try {
      if (isSignedIn) {
        const res = await MunshiApiClient.updateAiSettings({
          preferences: aiPreferences,
          keys: { [providerId]: val },
        });
        setServerSettings(res);
      } else {
        setGuestAiKey(providerId, val);
      }
      setDraftKeys((prev) => ({ ...prev, [providerId]: '' }));
      notifySuccess(`${PROVIDERS[providerId].label} API key saved.`);
    } catch {
      setGuestAiKey(providerId, val);
      setDraftKeys((prev) => ({ ...prev, [providerId]: '' }));
      notifySuccess(`${PROVIDERS[providerId].label} API key saved in browser.`);
    } finally {
      setSavingKey(null);
    }
  };

  const handleClearKey = async (providerId: AnyProviderId) => {
    setSavingKey(providerId);
    try {
      setGuestAiKey(providerId, null);
      if (isSignedIn) {
        const res = await MunshiApiClient.updateAiSettings({
          keys: { [providerId]: null },
        });
        setServerSettings(res);
      }
      setTestResult((prev) => {
        const copy = { ...prev };
        delete copy[providerId];
        return copy;
      });
      notifySuccess(`${PROVIDERS[providerId].label} API key removed.`);
    } catch {
      // Guest key already cleared
    } finally {
      setSavingKey(null);
    }
  };

  const handleTestKey = async (providerId: AnyProviderId) => {
    setTestingProvider(providerId);
    try {
      const candidateKey = (draftKeys[providerId] || '').trim() || guestAiKeys[providerId];
      const model =
        providerId === aiPreferences.llmProvider ? aiPreferences.llmModel : undefined;
      const res = await MunshiApiClient.testAiConnection({
        provider: providerId,
        model,
        ...(candidateKey ? { apiKey: candidateKey } : {}),
      });
      setTestResult((prev) => ({
        ...prev,
        [providerId]: { ok: res.ok, message: res.message },
      }));
    } catch (err: unknown) {
      setTestResult((prev) => ({
        ...prev,
        [providerId]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Connection test failed.',
        },
      }));
    } finally {
      setTestingProvider(null);
    }
  };

  const llmModels = PROVIDERS[aiPreferences.llmProvider]?.llmModels || [];
  const visionModels = PROVIDERS[aiPreferences.visionProvider]?.visionModels || [];

  return (
    <section className="space-y-1.5">
      <h2 className="px-1 text-xs font-semibold text-munshi-muted">
        AI Providers &amp; API Keys (BYOK)
      </h2>
      <div className="rounded-xl border border-munshi-border bg-munshi-surface divide-y divide-munshi-border">
        {/* LLM Provider */}
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="text-sm font-medium text-munshi-foreground">Drafting &amp; Reasoning LLM</div>
            <p className="text-xs text-munshi-muted leading-snug">
              Choose which AI provider powers understanding, drafting, and smart edits.
            </p>
          </div>
          <div className="w-full sm:w-52 shrink-0">
            <SelectDropdown
              className="w-full"
              value={aiPreferences.llmProvider}
              onChange={(val) => handleLlmProviderChange(val as LlmProviderId)}
              options={LLM_PROVIDER_IDS.map((id) => ({
                value: id,
                label: PROVIDERS[id].label,
              }))}
              title="LLM Provider"
              headerTitle="LLM Provider"
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </div>
        </div>

        {/* LLM Model */}
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="text-sm font-medium text-munshi-foreground">LLM Model</div>
            <p className="text-xs text-munshi-muted leading-snug">
              Pick a curated model or enter a custom model ID.
            </p>
          </div>
          <div className="w-full sm:w-52 shrink-0 space-y-1.5">
            <SelectDropdown
              className="w-full"
              value={useCustomLlmModel ? CUSTOM_MODEL_SENTINEL : aiPreferences.llmModel}
              onChange={(val) => {
                if (val === CUSTOM_MODEL_SENTINEL) {
                  setUseCustomLlmModel(true);
                } else {
                  setUseCustomLlmModel(false);
                  void persistPrefs({ llmModel: val });
                }
              }}
              options={[
                ...llmModels.map((m) => ({ value: m.id, label: m.label })),
                { value: CUSTOM_MODEL_SENTINEL, label: 'Custom model ID...' },
              ]}
              title="LLM Model"
              headerTitle="LLM Model"
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
            {useCustomLlmModel && (
              <Input
                value={aiPreferences.llmModel}
                onChange={(e) => setAiPreferences({ llmModel: e.target.value })}
                onBlur={() => void persistPrefs({ llmModel: aiPreferences.llmModel })}
                placeholder="e.g. gpt-4.1-mini"
                className="text-xs py-1"
              />
            )}
          </div>
        </div>

        {/* Vision / OCR Provider */}
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="text-sm font-medium text-munshi-foreground">Document OCR / Vision</div>
            <p className="text-xs text-munshi-muted leading-snug">
              Extract text and contacts from uploaded PDFs and photos.
            </p>
          </div>
          <div className="w-full sm:w-52 shrink-0 space-y-1.5">
            <SelectDropdown
              className="w-full"
              value={aiPreferences.visionProvider}
              onChange={(val) => handleVisionProviderChange(val as VisionProviderId)}
              options={VISION_PROVIDER_IDS.map((id) => ({
                value: id,
                label: PROVIDERS[id].label,
              }))}
              title="Vision Provider"
              headerTitle="Vision Provider"
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
            {visionModels.length > 1 && (
              <SelectDropdown
                className="w-full"
                value={aiPreferences.visionModel}
                onChange={(val) => void persistPrefs({ visionModel: val })}
                options={visionModels.map((m) => ({ value: m.id, label: m.label }))}
                title="Vision Model"
                headerTitle="Vision Model"
                menuAlign="right"
                buttonClassName={DROPDOWN_BTN_CLASS}
              />
            )}
          </div>
        </div>

        {/* Translation Provider */}
        <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="text-sm font-medium text-munshi-foreground">Translation Engine</div>
            <p className="text-xs text-munshi-muted leading-snug">
              Sarvam Mayura is primary; Google Cloud Translate uses 0 LLM tokens.
            </p>
          </div>
          <div className="w-full sm:w-52 shrink-0">
            <SelectDropdown
              className="w-full"
              value={aiPreferences.translateProvider}
              onChange={(val) =>
                void persistPrefs({ translateProvider: val as TranslateProviderId })
              }
              options={TRANSLATE_PROVIDER_IDS.map((id) => ({
                value: id,
                label: id === 'google' ? 'Google Cloud Translate' : 'Sarvam Mayura',
              }))}
              title="Translation Engine"
              headerTitle="Translation Engine"
              menuAlign="right"
              buttonClassName={DROPDOWN_BTN_CLASS}
            />
          </div>
        </div>

        {/* API Keys Manager */}
        <div className="px-4 py-3 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-munshi-foreground flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-munshi-muted" />
                Your API Keys
              </div>
              <p className="text-xs text-munshi-muted leading-snug mt-0.5">
                {isSignedIn
                  ? 'Keys are encrypted with AES-256-GCM on the server for your account. Leave blank to use server defaults.'
                  : 'Guest mode: keys are stored in your browser localStorage and sent only with your requests.'}
              </p>
            </div>
          </div>

          <div className="space-y-2.5">
            {ALL_KEY_PROVIDER_IDS.map((providerId) => {
              const descriptor = PROVIDERS[providerId];
              const serverStatus = serverSettings?.keys?.[providerId];
              const guestKey = guestAiKeys[providerId];
              const hasSaved = Boolean(serverStatus?.hasKey || guestKey);
              const maskedPreview =
                serverStatus?.maskedKey ||
                (guestKey ? `${guestKey.slice(0, 4)}••••${guestKey.slice(-4)}` : null);
              const draftVal = draftKeys[providerId] || '';
              const isRevealed = Boolean(revealed[providerId]);
              const result = testResult[providerId];

              return (
                <div
                  key={providerId}
                  className="rounded-lg border border-munshi-border bg-munshi-surface-subtle/40 p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-munshi-foreground">
                        {descriptor.label}
                      </span>
                      {hasSaved ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-munshi-accent/15 px-2 py-0.5 text-[11px] font-medium text-munshi-accent">
                          <Check className="w-3 h-3" />
                          Saved ({maskedPreview})
                        </span>
                      ) : (
                        <span className="text-[11px] text-munshi-muted">
                          Using server default (if configured)
                        </span>
                      )}
                    </div>
                    {hasSaved && (
                      <button
                        type="button"
                        onClick={() => void handleClearKey(providerId)}
                        disabled={savingKey === providerId}
                        className="inline-flex items-center gap-1 text-[11px] text-munshi-muted hover:text-munshi-foreground cursor-pointer"
                        title="Remove saved API key"
                      >
                        <Trash2 className="w-3 h-3" />
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <div className="relative flex-1">
                      <Input
                        type={isRevealed ? 'text' : 'password'}
                        value={draftVal}
                        onChange={(e) =>
                          setDraftKeys((prev) => ({ ...prev, [providerId]: e.target.value }))
                        }
                        placeholder={
                          hasSaved
                            ? 'Enter new key to replace saved key'
                            : `Paste ${descriptor.label} key (${descriptor.keyPlaceholder})`
                        }
                        className="pr-8 text-xs py-1.5"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setRevealed((prev) => ({ ...prev, [providerId]: !prev[providerId] }))
                        }
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-munshi-muted hover:text-munshi-foreground cursor-pointer"
                        aria-label={isRevealed ? 'Hide API key' : 'Show API key'}
                      >
                        {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={testingProvider === providerId}
                        onClick={() => void handleTestKey(providerId)}
                        className="text-xs px-2.5 py-1.5"
                      >
                        {testingProvider === providerId ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          'Test'
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={!draftVal.trim() || savingKey === providerId}
                        onClick={() => void handleSaveKey(providerId)}
                        className="text-xs px-3 py-1.5"
                      >
                        {savingKey === providerId ? 'Saving...' : 'Save'}
                      </Button>
                    </div>
                  </div>

                  {result && (
                    <p
                      className={`text-[11px] ${
                        result.ok ? 'text-munshi-accent' : 'text-red-500'
                      }`}
                    >
                      {result.message}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
