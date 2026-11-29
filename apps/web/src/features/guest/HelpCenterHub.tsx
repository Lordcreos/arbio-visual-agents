import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  CalendarClock,
  ChevronDown,
  Flame,
  KeyRound,
  MessageSquare,
  Search,
  ShieldAlert,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import type { GuestCatalog, IntakeCategory } from '@arbio/contracts';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/card';
import { TRANSITION_ENTER, TRANSITION_EXIT, TRANSITION_INSTANT } from '../../components/ui/motion';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { labelFor } from './guest-labels';
import {
  getGuideCopy,
  getHelpCenterCopy,
  HELP_GUIDES,
  interpolateCopy,
  matchesHelpGuide,
  type HelpGuide,
  type HelpGuideIconKind,
} from './help-guides';
import { ArrowRightIcon, ArrowUpRightIcon, CategoryIcon } from './intake/CategoryIcon';

export interface HelpCenterHubProps {
  readonly catalog: GuestCatalog | null;
  readonly onOpenGuideSupport: (guide: HelpGuide) => void;
  readonly onOpenTopic: (category: IntakeCategory) => void;
  readonly onOpenQuickChat: (prefill?: string, urgent?: boolean) => void;
  readonly onOpenAssistant: () => void;
}

function renderGuideIcon(kind: HelpGuideIconKind): ReactNode {
  const iconClass = 'size-5 shrink-0';
  switch (kind) {
    case 'wifi':
      return <Wifi aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
    case 'key':
      return <KeyRound aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
    case 'flame':
      return <Flame aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
    case 'sparkles':
      return <Sparkles aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
    case 'calendar':
      return <CalendarClock aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
    case 'shield':
      return <ShieldAlert aria-hidden="true" strokeWidth={1.8} className={iconClass} />;
  }
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Self-Service Stay Help Center (Obsidian Atelier polish): instant live search with ⌘K shortcut,
 * 6 safe localized guides expanding into numbered cobalt step cards and a clean support footer bar,
 * plus browseable support topic tiles.
 */
export function HelpCenterHub({
  catalog,
  onOpenGuideSupport,
  onOpenTopic,
  onOpenQuickChat,
  onOpenAssistant,
}: HelpCenterHubProps) {
  const i18n = useI18n();
  const { locale } = i18n;
  const copy = getHelpCenterCopy(locale);
  const reduceMotion = useReducedMotion();

  const [query, setQuery] = useState('');
  const [expandedGuideId, setExpandedGuideId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Keyboard shortcut ⌘K / Ctrl+K focuses Help Center search when no modal dialog is active.
  useEffect(() => {
    const handleGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        target &&
        target !== searchInputRef.current &&
        (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && query.length > 0) {
      event.preventDefault();
      setQuery('');
    }
  };

  const trimmedQuery = query.trim();
  const normalizedQuery = normalizeText(trimmedQuery);
  const queryTokens = normalizedQuery ? normalizedQuery.split(/\s+/) : [];

  const filteredGuides = HELP_GUIDES.filter((guide) => matchesHelpGuide(guide, trimmedQuery, locale));

  const catalogCategories = catalog?.categories ?? [];
  const filteredTopics = catalogCategories.filter((category) => {
    if (queryTokens.length === 0) return true;
    const title = labelFor(i18n, category.labelKey) ?? category.id;
    const hint = labelFor(i18n, `guest.intake.category_hint.${category.id}`) ?? '';
    const subLabels = category.subcategories
      .map((sub) => labelFor(i18n, sub.labelKey) ?? sub.id)
      .join(' ');
    const haystack = normalizeText(`${title} ${hint} ${subLabels} ${category.id}`);
    return queryTokens.every((token) => haystack.includes(token));
  });

  const hasAnyMatches = filteredGuides.length > 0 || filteredTopics.length > 0;

  return (
    <div className="flex flex-col gap-7 sm:gap-8">
      {/* Search & Header Hero Band */}
      <section
        aria-labelledby="help-center-title"
        className="flex flex-col gap-5 rounded-2xl border border-border bg-surface-raised p-5 shadow-raised sm:p-6"
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent" className="gap-1.5 px-2.5 py-0.5 text-[11.5px] font-semibold">
              <BookOpen aria-hidden="true" className="size-3.5" />
              <span>{copy.hubEyebrow}</span>
            </Badge>
          </div>
          <h2
            id="help-center-title"
            className="font-display text-[28px] leading-[1.12] font-normal tracking-[-0.015em] text-text sm:text-[34px]"
          >
            {copy.hubTitle}
          </h2>
          <p className="max-w-[60ch] text-[14.5px] leading-relaxed text-text-muted sm:text-[15px]">
            {copy.hubSubtitle}
          </p>
        </div>

        {/* Real-time search bar (min-h-12, 16px text to avoid iOS zoom, ⌘K hint or clear button) */}
        <div className="relative flex items-center">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-4 size-4.5 text-text-muted"
          />
          <input
            ref={searchInputRef}
            type="text"
            role="searchbox"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            aria-label={copy.searchLabel}
            placeholder={copy.searchPlaceholder}
            autoComplete="off"
            className="min-h-12 w-full rounded-xl border border-border-strong bg-surface-sunken/70 py-2.5 pr-14 pl-11 text-base text-text placeholder:text-text-subtle transition-[border-color,background-color] duration-150 ease-standard hover:border-border-strong focus:border-accent focus:bg-surface-raised motion-reduce:transition-none"
          />
          {trimmedQuery.length > 0 ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label={copy.clearSearchLabel}
              className="absolute right-1 inline-flex size-11 cursor-pointer items-center justify-center rounded-lg text-text-muted transition-colors duration-150 hover:bg-surface-sunken hover:text-text motion-reduce:transition-none"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          ) : (
            <kbd
              aria-hidden="true"
              className="pointer-events-none absolute right-3 hidden items-center rounded-md border border-border-strong/80 bg-surface-raised px-2 py-0.5 font-code text-[11px] font-medium text-text-muted shadow-2xs sm:inline-flex"
            >
              {copy.searchShortcutHint}
            </kbd>
          )}
        </div>
      </section>

      {/* Self-Service Stay Help Guides */}
      <section aria-labelledby="stay-guides-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="stay-guides-heading"
            className="text-[16px] font-semibold tracking-[-0.015em] text-text sm:text-[17px]"
          >
            {copy.guidesHeading}
          </h3>
          <Badge variant="default" className="font-code text-[11.5px] tabular-nums">
            {interpolateCopy(copy.guidesCountLabel, { count: filteredGuides.length })}
          </Badge>
        </div>

        {filteredGuides.length > 0 ? (
          <ul className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredGuides.map((guide) => {
              const guideCopy = getGuideCopy(guide, locale);
              const isExpanded = expandedGuideId === guide.id;
              const panelId = `help-guide-panel-${guide.id}`;

              return (
                <li
                  key={guide.id}
                  className={cn(
                    'flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-surface-raised shadow-raised transition-[border-color,box-shadow] duration-150 ease-standard motion-reduce:transition-none',
                    isExpanded
                      ? 'border-accent/65 ring-1 ring-accent/25 sm:col-span-2 lg:col-span-3'
                      : 'border-border hover:border-border-strong hover:shadow-lift',
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                    onClick={() => setExpandedGuideId((current) => (current === guide.id ? null : guide.id))}
                    className={cn(
                      'group flex min-h-[124px] w-full cursor-pointer flex-col justify-between p-4 text-left transition-colors duration-150 ease-standard motion-reduce:transition-none sm:p-5',
                      isExpanded ? 'bg-surface-sunken/35' : 'hover:bg-surface-sunken/30',
                    )}
                  >
                    <div className="flex w-full items-start justify-between gap-3">
                      <span
                        className={cn(
                          'inline-flex size-10 shrink-0 items-center justify-center rounded-xl border',
                          guide.urgent
                            ? 'border-changed/40 bg-changed-tint text-changed-text'
                            : 'border-border bg-surface-sunken text-accent-text',
                        )}
                      >
                        {renderGuideIcon(guide.iconKind)}
                      </span>

                      <span className="inline-flex min-h-8 items-center gap-1 rounded-full border border-border bg-surface-sunken/70 px-2.5 py-1 text-xs font-medium text-text-muted transition-colors group-hover:border-border-strong group-hover:text-text">
                        <span>{isExpanded ? copy.hideGuideLabel : copy.showGuideLabel}</span>
                        <ChevronDown
                          aria-hidden="true"
                          className={cn(
                            'size-3.5 transition-transform duration-150 ease-standard motion-reduce:transition-none',
                            isExpanded && 'rotate-180',
                          )}
                        />
                      </span>
                    </div>

                    <div className="mt-4 flex min-w-0 flex-col gap-1">
                      <span className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text">
                        {guideCopy.title}
                      </span>
                      <span className="text-[13.5px] leading-relaxed text-text-muted">{guideCopy.summary}</span>
                    </div>
                  </button>

                  <AnimatePresence initial={false}>
                    {isExpanded && (
                      <motion.div
                        id={panelId}
                        key={panelId}
                        initial={reduceMotion ? false : { opacity: 0, y: -4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={
                          reduceMotion
                            ? { opacity: 0, transition: TRANSITION_INSTANT }
                            : { opacity: 0, y: -4, transition: TRANSITION_EXIT }
                        }
                        transition={reduceMotion ? TRANSITION_INSTANT : TRANSITION_ENTER}
                        className="flex flex-col gap-4 border-t border-border bg-surface/55 p-4 sm:gap-5 sm:p-6"
                      >
                        {/* Numbered step cards with cobalt circles */}
                        <div className="flex flex-col gap-3">
                          <p className="font-code text-[11px] font-semibold tracking-[0.06em] text-text-muted uppercase">
                            {copy.stepsHeading}
                          </p>
                          <ol className="grid grid-cols-1 gap-3 md:grid-cols-2">
                            {guideCopy.steps.map((step, index) => (
                              <li
                                key={index}
                                className="flex items-start gap-3.5 rounded-xl border border-border bg-surface-raised p-3.5 shadow-2xs sm:p-4"
                              >
                                <span
                                  aria-hidden="true"
                                  className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-accent font-code text-xs font-semibold text-on-accent tabular-nums"
                                >
                                  {index + 1}
                                </span>
                                <span className="min-w-0 flex-1 text-[14px] leading-relaxed text-text">
                                  {step}
                                </span>
                              </li>
                            ))}
                          </ol>
                        </div>

                        {/* Safety notice (when applicable) */}
                        {guideCopy.safetyNote && (
                          <div
                            role="note"
                            className="flex items-start gap-3 rounded-xl border border-changed/40 bg-changed-tint px-4 py-3.5"
                          >
                            <ShieldAlert
                              aria-hidden="true"
                              className="mt-0.5 size-4.5 shrink-0 text-changed-text"
                            />
                            <div className="flex min-w-0 flex-col gap-1">
                              <p className="font-code text-[11px] font-semibold tracking-[0.04em] text-changed-text uppercase">
                                {copy.safetyHeading}
                              </p>
                              <p className="text-[13.5px] leading-relaxed text-text">{guideCopy.safetyNote}</p>
                            </div>
                          </div>
                        )}

                        {/* Clean footer bar with "Still need help?" + "Open a support case ->" */}
                        <div className="flex flex-col gap-3.5 rounded-xl border border-border bg-surface-raised px-4 py-3.5 sm:px-5 sm:py-4 lg:flex-row lg:items-center lg:justify-between">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <p className="text-[14.5px] font-semibold tracking-[-0.01em] text-text">
                              {copy.stillNeedHelpPrompt}
                            </p>
                            <p className="text-[13px] leading-relaxed text-text-muted">
                              {guideCopy.whenToOpenCase}
                            </p>
                          </div>

                          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5 lg:shrink-0">
                            <Button
                              variant="secondary"
                              className="min-h-11 w-full sm:w-auto"
                              onClick={() => onOpenQuickChat(guideCopy.quickChatPrompt, guide.urgent)}
                            >
                              <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-accent-text" />
                              <span>{copy.askInQuickChatCta}</span>
                            </Button>

                            <Button
                              variant={guide.urgent ? 'urgent' : 'primary'}
                              aria-label={copy.stillNeedHelpCta}
                              className="min-h-11 w-full sm:w-auto"
                              onClick={() => onOpenGuideSupport(guide)}
                            >
                              <span>{copy.openSupportCaseCta}</span>
                              <ArrowRightIcon className="size-4 shrink-0" />
                            </Button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </li>
              );
            })}
          </ul>
        ) : (
          <Card className="flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
            <div className="flex flex-col gap-1">
              <p className="text-[15.5px] font-semibold text-text">
                {interpolateCopy(copy.noResultsTitle, { query: trimmedQuery })}
              </p>
              <p className="text-sm text-text-muted">{copy.noResultsBody}</p>
            </div>
            <Button
              variant="primary"
              className="min-h-11 w-full shrink-0 sm:w-auto"
              onClick={() => onOpenQuickChat(trimmedQuery)}
            >
              <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
              <span>{copy.askConciergeDirectlyCta}</span>
            </Button>
          </Card>
        )}
      </section>

      {/* Browse All Support Topics (Quick Topic Cards → Opens Guided Assistant) */}
      {(hasAnyMatches || catalogCategories.length === 0) && (
        <section aria-labelledby="support-topics-heading" className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-col gap-1">
              <h3
                id="support-topics-heading"
                className="text-[16px] font-semibold tracking-[-0.015em] text-text sm:text-[17px]"
              >
                {copy.topicsHeading}
              </h3>
              <p className="text-sm text-text-muted">{copy.topicsSubtitle}</p>
            </div>

            <Button variant="secondary" className="min-h-11 self-start sm:self-auto" onClick={onOpenAssistant}>
              <span>{copy.openGuidedAssistantCta}</span>
              <ArrowRightIcon className="size-4 shrink-0" />
            </Button>
          </div>

          {filteredTopics.length > 0 && (
            <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {filteredTopics.map((category) => {
                const title = labelFor(i18n, category.labelKey) ?? category.id;
                const hint = labelFor(i18n, `guest.intake.category_hint.${category.id}`);
                return (
                  <li key={category.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenTopic(category.id)}
                      className="group flex min-h-[118px] w-full cursor-pointer flex-col justify-between rounded-2xl border border-border bg-surface-raised p-4 text-left shadow-raised transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard hover:-translate-y-0.5 hover:border-border-strong hover:bg-surface-sunken/35 hover:shadow-lift active:scale-[0.985] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100"
                    >
                      <div className="flex w-full items-start justify-between gap-2">
                        <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-sunken text-accent-text transition-colors duration-150 group-hover:border-accent/40 group-hover:bg-accent/15 motion-reduce:transition-none">
                          <CategoryIcon category={category.id} className="size-4.5" />
                        </span>
                        <ArrowUpRightIcon className="size-4 shrink-0 text-text-muted opacity-70 transition-[opacity,transform,color] duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent-text group-hover:opacity-100 motion-reduce:transition-none" />
                      </div>

                      <span className="mt-3 flex min-w-0 flex-col gap-1">
                        <span className="text-[14.5px] leading-snug font-semibold tracking-[-0.015em] break-words text-text">
                          {title}
                        </span>
                        {hint && <span className="line-clamp-2 text-[12.5px] leading-snug text-text-muted">{hint}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
