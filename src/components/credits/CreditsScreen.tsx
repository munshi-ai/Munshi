'use client';

import React, { useEffect, useState } from 'react';
import {
  AI_PROVIDER_LIST,
  AI_PROVIDERS,
  CREDIT_PRICING,
  DAILY_CREDIT_ALLOWANCE,
  TYPICAL_MINIMAL_DOC_COST,
  TYPICAL_RICH_DOC_COST,
  type AiProviderId,
} from '@/config/pricing';
import { useMunshiStore } from '@/store/useMunshiStore';
import { Button } from '@/components/ui/Button';
import {
  Coins,
  KeyRound,
  ShieldCheck,
  Eye,
  EyeOff,
  Check,
  Infinity as InfinityIcon,
  Sparkles,
  Clock,
  AlertCircle,
} from 'lucide-react';

export const CreditsScreen: React.FC = () => {
  const {
    authStatus,
    creditStatus,
    fetchCreditStatus,
    redeemDevCode,
    revokeDevUnlimited,
    byokConfig,
    setByokConfig,
    clearByokConfig,
    setShowSignInModal,
  } = useMunshiStore();

  const [devCode, setDevCode] = useState('');
  const [devBusy, setDevBusy] = useState(false);
  const [devFeedback, setDevFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const [localByok, setLocalByok] = useState(byokConfig);
  const [showKey, setShowKey] = useState(false);
  const [byokSaved, setByokSaved] = useState(false);

  useEffect(() => {
    setLocalByok(byokConfig);
  }, [byokConfig]);

  useEffect(() => {
    if (authStatus !== 'authenticated') return;

    void fetchCreditStatus();

    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        void fetchCreditStatus();
      }
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchCreditStatus();
      }
    }, 10_000);

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [authStatus, fetchCreditStatus]);

  const handleRedeemCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!devCode.trim()) return;
    setDevBusy(true);
    setDevFeedback(null);
    try {
      await redeemDevCode(devCode.trim());
      setDevCode('');
      setDevFeedback({ type: 'ok', msg: 'Unlimited credits access activated for your account.' });
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Invalid unlimited access code.';
      setDevFeedback({ type: 'err', msg });
    } finally {
      setDevBusy(false);
    }
  };

  const handleRevokeUnlimited = async () => {
    setDevBusy(true);
    setDevFeedback(null);
    try {
      await revokeDevUnlimited();
      setDevFeedback({ type: 'ok', msg: 'Unlimited access revoked; standard daily quota restored.' });
    } catch {
      setDevFeedback({ type: 'err', msg: 'Could not revoke unlimited access.' });
    } finally {
      setDevBusy(false);
    }
  };

  const handleSaveByok = (e: React.FormEvent) => {
    e.preventDefault();
    setByokConfig({
      ...localByok,
      apiKey: localByok.apiKey.trim(),
      model: localByok.model?.trim() || '',
      baseUrl: localByok.baseUrl?.trim() || '',
    });
    setByokSaved(true);
    setTimeout(() => setByokSaved(false), 2000);
  };

  const handleClearByok = () => {
    clearByokConfig();
    setLocalByok({
      enabled: false,
      provider: 'sarvam',
      apiKey: '',
      model: '',
      baseUrl: '',
    });
  };

  const dailyLimit = creditStatus?.dailyLimit ?? DAILY_CREDIT_ALLOWANCE;
  const remaining = creditStatus?.creditsRemaining ?? dailyLimit;
  const used = creditStatus?.creditsUsedToday ?? 0;
  const isUnlimited = Boolean(creditStatus?.isUnlimited);
  const isByokActive = Boolean(byokConfig.enabled && byokConfig.apiKey.trim());
  const pctRemaining = isUnlimited ? 100 : Math.min(100, Math.round((remaining / dailyLimit) * 100));
  const selectedProviderInfo = AI_PROVIDERS[localByok.provider];

  const minDocsLeft = Math.floor(remaining / TYPICAL_MINIMAL_DOC_COST);
  const richDocsLeft = Math.floor(remaining / TYPICAL_RICH_DOC_COST);

  return (
    <div className="relative w-full min-h-full flex flex-col px-4 sm:px-6 py-4 sm:py-6">
      {/* Header */}
      <div className="w-full max-w-3xl mx-auto mb-5">
        <h1 className="font-editorial text-2xl sm:text-[length:calc(26px+var(--munshi-font-offset,1px))] font-semibold text-munshi-foreground">
          Credits & AI Models
        </h1>
        <p className="text-[length:calc(13px+var(--munshi-font-offset,1px))] text-munshi-muted mt-0.5">
          Track your daily server credits, view operation pricing, or connect your own API key.
        </p>
      </div>

      <div className="w-full max-w-3xl mx-auto space-y-6 pb-12">
        {/* 1. Daily Credits Overview */}
        <section className="rounded-xl border border-munshi-border bg-munshi-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-munshi-accent-soft text-munshi-accent-strong flex items-center justify-center">
                <Coins className="h-4.5 w-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-munshi-foreground">Daily Server Credits</h2>
                <p className="text-xs text-munshi-muted">
                  Refills automatically every day at 00:00 UTC ({DAILY_CREDIT_ALLOWANCE} credits/day)
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {isByokActive && (
                <span className="inline-flex items-center gap-1 rounded-full bg-munshi-accent-soft px-2.5 py-1 text-xs font-semibold text-munshi-accent-strong">
                  <KeyRound className="h-3 w-3" />
                  Own API Key Active
                </span>
              )}
              {isUnlimited && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <InfinityIcon className="h-3.5 w-3.5" />
                  Unlimited Access
                </span>
              )}
            </div>
          </div>

          {authStatus !== 'authenticated' ? (
            <div className="rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-munshi-muted">
                Sign in with Google to receive your {DAILY_CREDIT_ALLOWANCE} daily credits and track usage.
              </div>
              <Button size="sm" onClick={() => setShowSignInModal(true)} className="shrink-0 text-xs">
                Sign in with Google
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <div className="text-2xl font-bold text-munshi-foreground">
                    {isUnlimited ? (
                      <span className="inline-flex items-center gap-1.5">
                        Unlimited <span className="text-xs font-normal text-munshi-muted">(Access Code Active)</span>
                      </span>
                    ) : (
                      <>
                        {remaining}{' '}
                        <span className="text-sm font-normal text-munshi-muted">
                          / {dailyLimit} credits left today
                        </span>
                      </>
                    )}
                  </div>
                  <div className="text-xs text-munshi-muted">
                    Used today: <span className="font-medium text-munshi-foreground">{used}</span>
                  </div>
                </div>

                <div className="h-2.5 w-full rounded-full bg-munshi-surface-subtle overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isUnlimited
                        ? 'bg-emerald-500'
                        : pctRemaining > 35
                          ? 'bg-munshi-accent'
                          : pctRemaining > 10
                            ? 'bg-amber-500'
                            : 'bg-red-500'
                    }`}
                    style={{ width: `${pctRemaining}%` }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-munshi-muted pt-1">
                  <span>
                    {isUnlimited
                      ? 'Unlimited document generation enabled.'
                      : `Enough for ~${minDocsLeft} standard documents (or ~${richDocsLeft} full OCR/voice documents) today.`}
                  </span>
                  {creditStatus?.resetsAt && !isUnlimited && (
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      Resets {new Date(creditStatus.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} UTC
                    </span>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {/* 2. Bring Your Own API Key (Modular Providers) */}
        <section className="rounded-xl border border-munshi-border bg-munshi-surface p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-munshi-accent-soft text-munshi-accent-strong flex items-center justify-center">
                <KeyRound className="h-4.5 w-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-munshi-foreground">
                  Use Your Own API Key (BYOK)
                </h2>
                <p className="text-xs text-munshi-muted">
                  Out of credits or prefer another model? Plug in your own key — server credits are never charged when BYOK is enabled.
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer select-none shrink-0">
              <input
                type="checkbox"
                checked={localByok.enabled}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setLocalByok((prev) => ({ ...prev, enabled }));
                  setByokConfig({ enabled });
                }}
                className="h-4 w-4 accent-munshi-accent rounded"
              />
              <span className="text-xs font-medium text-munshi-foreground">Enabled</span>
            </label>
          </div>

          <form onSubmit={handleSaveByok} className="space-y-4">
            {/* Provider Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {AI_PROVIDER_LIST.map((prov) => {
                const selected = localByok.provider === prov.id;
                return (
                  <button
                    key={prov.id}
                    type="button"
                    onClick={() =>
                      setLocalByok((prev) => ({
                        ...prev,
                        provider: prov.id as AiProviderId,
                        model: prev.provider === prov.id ? prev.model : prov.defaultModel,
                      }))
                    }
                    className={`text-left rounded-lg border p-3 transition-all cursor-pointer ${
                      selected
                        ? 'border-munshi-accent bg-munshi-accent-soft/40'
                        : 'border-munshi-border bg-munshi-surface-subtle/40 hover:bg-munshi-surface-subtle'
                    }`}
                  >
                    <div className="text-xs font-semibold text-munshi-foreground">{prov.name}</div>
                    <div className="text-[11px] text-munshi-muted mt-0.5 line-clamp-2">
                      {prov.description}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* API Key & Model */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-munshi-foreground">
                  {selectedProviderInfo.name} API Key
                </label>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={localByok.apiKey}
                    onChange={(e) => setLocalByok((prev) => ({ ...prev, apiKey: e.target.value }))}
                    placeholder={selectedProviderInfo.keyPlaceholder}
                    className="w-full rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-2 pr-9 text-xs text-munshi-foreground focus:border-munshi-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-munshi-muted hover:text-munshi-foreground cursor-pointer"
                  >
                    {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-munshi-foreground">
                  Model ID (optional)
                </label>
                <input
                  type="text"
                  value={localByok.model || ''}
                  onChange={(e) => setLocalByok((prev) => ({ ...prev, model: e.target.value }))}
                  placeholder={selectedProviderInfo.defaultModel}
                  className="w-full rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-2 text-xs text-munshi-foreground focus:border-munshi-accent focus:outline-none"
                />
              </div>
            </div>

            {selectedProviderInfo.supportsCustomBaseUrl && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-munshi-foreground">
                  Custom Base URL (optional, for Groq / OpenRouter / Ollama)
                </label>
                <input
                  type="url"
                  value={localByok.baseUrl || ''}
                  onChange={(e) => setLocalByok((prev) => ({ ...prev, baseUrl: e.target.value }))}
                  placeholder={selectedProviderInfo.baseUrlPlaceholder}
                  className="w-full rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-2 text-xs text-munshi-foreground focus:border-munshi-accent focus:outline-none"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-munshi-muted">
                Stored locally in your browser. Sent only when BYOK is enabled.
              </span>
              <div className="flex items-center gap-2">
                {localByok.apiKey && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleClearByok}
                    className="rounded-lg text-xs"
                  >
                    Clear Key
                  </Button>
                )}
                <Button type="submit" size="sm" className="rounded-lg text-xs gap-1.5">
                  {byokSaved ? <Check className="h-3.5 w-3.5" /> : null}
                  {byokSaved ? 'Saved' : 'Save API Key'}
                </Button>
              </div>
            </div>
          </form>
        </section>

        {/* 3. Unlimited Access Code */}
        <section className="rounded-xl border border-munshi-border bg-munshi-surface p-5 space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-lg bg-munshi-accent-soft text-munshi-accent-strong flex items-center justify-center">
              <ShieldCheck className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-munshi-foreground">
                Unlimited Access Code
              </h2>
              <p className="text-xs text-munshi-muted">
                Anyone with the unlimited access code can enter it here to unlock unlimited credits.
              </p>
            </div>
          </div>

          {isUnlimited ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5">
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                Unlimited access is active on this account.
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={handleRevokeUnlimited}
                disabled={devBusy}
                className="text-xs rounded-lg"
              >
                Revoke
              </Button>
            </div>
          ) : (
            <form onSubmit={handleRedeemCode} className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                value={devCode}
                onChange={(e) => setDevCode(e.target.value)}
                placeholder="Enter unlimited access code"
                disabled={authStatus !== 'authenticated' || devBusy}
                className="flex-1 rounded-lg border border-munshi-border bg-munshi-surface-subtle/60 px-3 py-2 text-xs text-munshi-foreground focus:border-munshi-accent focus:outline-none"
              />
              <Button
                type="submit"
                size="sm"
                disabled={authStatus !== 'authenticated' || !devCode.trim() || devBusy}
                className="rounded-lg text-xs shrink-0"
              >
                {devBusy ? 'Verifying...' : 'Unlock Unlimited'}
              </Button>
            </form>
          )}

          {devFeedback && (
            <div
              className={`flex items-center gap-1.5 text-xs ${
                devFeedback.type === 'ok'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-600 dark:text-red-400'
              }`}
            >
              {devFeedback.type === 'ok' ? (
                <Check className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{devFeedback.msg}</span>
            </div>
          )}
        </section>

        {/* 4. Operation Pricing Table */}
        <section className="rounded-xl border border-munshi-border bg-munshi-surface overflow-hidden">
          <div className="px-5 py-3.5 border-b border-munshi-border flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-munshi-accent" />
            <h2 className="text-sm font-semibold text-munshi-foreground">Server Model Pricing</h2>
          </div>
          <div className="divide-y divide-munshi-border">
            {Object.values(CREDIT_PRICING).map((item) => (
              <div
                key={item.operation}
                className="px-5 py-3 flex items-center justify-between gap-4 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-munshi-foreground">{item.label}</div>
                  <div className="text-munshi-muted mt-0.5">{item.description}</div>
                </div>
                <div className="shrink-0 text-right">
                  <span className="inline-flex items-center rounded-md bg-munshi-surface-subtle px-2 py-1 font-semibold text-munshi-foreground">
                    {item.cost} {item.cost === 1 ? 'credit' : 'credits'}
                  </span>
                  <div className="text-[11px] text-munshi-muted mt-0.5">{item.unit}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 5. Recent Usage Activity */}
        {creditStatus && creditStatus.recentUsage.length > 0 && (
          <section className="rounded-xl border border-munshi-border bg-munshi-surface overflow-hidden">
            <div className="px-5 py-3.5 border-b border-munshi-border">
              <h2 className="text-sm font-semibold text-munshi-foreground">Today&apos;s Activity</h2>
            </div>
            <div className="divide-y divide-munshi-border">
              {creditStatus.recentUsage.slice(0, 10).map((entry) => {
                const pricing = CREDIT_PRICING[entry.operation];
                return (
                  <div
                    key={entry.id}
                    className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <span className="font-medium text-munshi-foreground">
                        {pricing?.label || entry.operation}
                      </span>
                      {entry.units > 1 && (
                        <span className="text-munshi-muted ml-1.5">({entry.units} units)</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-medium text-munshi-foreground">-{entry.cost} cr</span>
                      <span className="text-munshi-muted">
                        {new Date(entry.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
