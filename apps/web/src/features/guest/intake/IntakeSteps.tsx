import type { Dispatch, ReactNode, RefObject } from 'react';
import type { Channel, GuestCatalog, IntakeQuestion } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { TextField } from '../../../components/ui/Field';
import { OptionPill } from '../../../components/ui/OptionPill';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import { AlertIcon, ArrowRightIcon, CategoryIcon, ChatIcon, CheckIcon, ChevronIcon, PhoneIcon } from './CategoryIcon';
import {
  findCategory,
  findSubcategory,
  type IntakeAction,
  type IntakeAnswerValue,
  type IntakeState,
  type IntakeStep,
} from './intake-model';

const FREE_TEXT_MAX = 2000;
const TEXT_ANSWER_MAX = 500;

/** Human-readable answer for the pass and the summary. */
export function formatAnswer(
  i18n: Pick<I18nContextValue, 't' | 'tDynamic'>,
  question: IntakeQuestion,
  value: IntakeAnswerValue | undefined,
): string | null {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return i18n.t(value ? 'guest.intake.yes' : 'guest.intake.no');
  const optionLabel = (id: string) =>
    labelFor(i18n, question.options.find((option) => option.id === id)?.labelKey) ?? id;
  if (typeof value === 'string') {
    return question.type === 'single' ? optionLabel(value) : value;
  }
  return value.map(optionLabel).join(', ');
}

export interface StepHeadingProps {
  readonly title: string;
  readonly lead?: string;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}

export function StepHeading({ title, lead, headingRef }: StepHeadingProps) {
  return (
    <div className="flex flex-col gap-2">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-board text-[34px] leading-[1.02] font-bold tracking-[0.01em] text-balance text-text uppercase outline-none sm:text-[42px]"
      >
        {title}
      </h1>
      {lead && <p className="max-w-[60ch] text-base leading-relaxed text-text-muted">{lead}</p>}
    </div>
  );
}

/** Tactile category card for the 2x4 desktop / 2-col mobile grid. */
function CategoryCard({
  title,
  hint,
  icon,
  selected,
  onClick,
}: {
  readonly title: string;
  readonly hint?: string | null;
  readonly icon: ReactNode;
  readonly selected: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group relative flex min-h-[112px] w-full flex-col justify-between rounded-lg p-3.5 text-left',
        'transition-[border-color,background-color,box-shadow,transform] duration-[180ms] active:scale-[.98] motion-reduce:transition-none motion-reduce:active:scale-100',
        selected
          ? 'border-2 border-accent bg-surface-raised shadow-raised ring-1 ring-accent/15'
          : 'border border-border bg-surface-raised shadow-raised hover:border-border-strong hover:bg-surface-sunken/40',
      )}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <span
          className={cn(
            'inline-flex size-9 shrink-0 items-center justify-center rounded-md transition-colors duration-[180ms] motion-reduce:transition-none',
            selected
              ? 'bg-accent text-on-accent'
              : 'bg-surface-sunken text-text-muted group-hover:bg-surface-sunken group-hover:text-text',
          )}
        >
          {icon}
        </span>
        {selected && (
          <span
            aria-hidden="true"
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent"
          >
            <CheckIcon className="size-3" />
          </span>
        )}
      </div>
      <span className="mt-3 flex min-w-0 flex-col gap-0.5">
        <span className="font-board text-[17px] leading-[1.12] font-bold tracking-[0.03em] break-words text-text uppercase">
          {title}
        </span>
        {hint && <span className="line-clamp-2 text-xs leading-snug text-text-muted">{hint}</span>}
      </span>
    </button>
  );
}

/** Tactile choice card used for subcategories: >=56px tap target, clear selection state, chevron. */
function ChoiceCard({
  title,
  selected,
  onClick,
}: {
  readonly title: string;
  readonly selected?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group flex min-h-14 w-full items-center justify-between gap-3 rounded-md px-4 py-3 text-left',
        'transition-[border-color,background-color,transform] duration-[180ms] active:scale-[.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        selected
          ? 'border-2 border-accent bg-surface-sunken/70 text-text'
          : 'border border-border-strong bg-surface-raised text-text hover:border-text hover:bg-surface-sunken/40',
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px]',
            selected ? 'border-accent bg-accent text-on-accent' : 'border-border-strong bg-surface-raised',
          )}
        >
          {selected && <CheckIcon className="size-3" />}
        </span>
        <span className="font-board text-[20px] leading-[1.12] font-semibold tracking-[0.03em] break-words uppercase">
          {title}
        </span>
      </span>
      <ChevronIcon className="size-4 shrink-0 text-text-muted transition-transform duration-[180ms] group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </button>
  );
}

export function CategoryStep({
  catalog,
  state,
  dispatch,
}: {
  readonly catalog: GuestCatalog;
  readonly state: IntakeState;
  readonly dispatch: Dispatch<IntakeAction>;
}) {
  const i18n = useI18n();
  return (
    <ul className="grid grid-cols-2 gap-3 @min-[640px]:grid-cols-4">
      {catalog.categories.map((category) => (
        <li key={category.id} className="min-w-0">
          <CategoryCard
            title={labelFor(i18n, category.labelKey) ?? category.id}
            hint={labelFor(i18n, `guest.intake.category_hint.${category.id}`)}
            icon={<CategoryIcon category={category.id} className="size-5" />}
            selected={state.category === category.id}
            onClick={() => dispatch({ type: 'select_category', category: category.id })}
          />
        </li>
      ))}
    </ul>
  );
}

export function SubcategoryStep({
  catalog,
  state,
  dispatch,
}: {
  readonly catalog: GuestCatalog;
  readonly state: IntakeState;
  readonly dispatch: Dispatch<IntakeAction>;
}) {
  const i18n = useI18n();
  const category = findCategory(catalog, state.category);
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-surface-raised p-4 shadow-raised sm:p-6">
      <ul className="grid grid-cols-1 gap-2.5 @min-[520px]:grid-cols-2">
        {(category?.subcategories ?? []).map((sub) => (
          <li key={sub.id} className="min-w-0">
            <ChoiceCard
              title={labelFor(i18n, sub.labelKey) ?? sub.id}
              selected={state.subcategory === sub.id}
              onClick={() => dispatch({ type: 'select_subcategory', subcategory: sub.id })}
            />
          </li>
        ))}
      </ul>
      <div className="border-t border-border pt-3">
        <NotSureButton dispatch={dispatch} />
      </div>
    </div>
  );
}

function NotSureButton({ dispatch }: { readonly dispatch: Dispatch<IntakeAction> }) {
  const { t } = useI18n();
  return (
    <Button variant="ghost" className="self-start underline underline-offset-4" onClick={() => dispatch({ type: 'not_sure' })}>
      {t('guest.intake.not_sure')}
    </Button>
  );
}

function QuestionField({
  question,
  value,
  dispatch,
}: {
  readonly question: IntakeQuestion;
  readonly value: IntakeAnswerValue | undefined;
  readonly dispatch: Dispatch<IntakeAction>;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const label = labelFor(i18n, question.labelKey) ?? question.id;
  const set = (next: IntakeAnswerValue | null) => dispatch({ type: 'answer', questionId: question.id, value: next });

  if (question.type === 'text' || question.type === 'charge_select') {
    return (
      <TextField
        label={label}
        multiline={false}
        value={typeof value === 'string' ? value : ''}
        maxLength={TEXT_ANSWER_MAX}
        placeholder={t('guest.intake.text_placeholder')}
        onChange={(text) => set(text.length > 0 ? text : null)}
      />
    );
  }

  const groupId = `q-${question.id}`;
  return (
    <fieldset className="flex flex-col gap-3" aria-describedby={question.type === 'multi' ? `${groupId}-hint` : undefined}>
      <legend className="mb-2 font-board text-lg leading-snug font-bold tracking-[0.04em] text-text uppercase">
        {label}
      </legend>
      {question.type === 'multi' && (
        <p id={`${groupId}-hint`} className="-mt-1.5 text-sm text-text-muted">
          {t('guest.intake.multi_hint')}
        </p>
      )}
      <div className="flex flex-wrap gap-2.5">
        {question.type === 'boolean' ? (
          <>
            <OptionPill pressed={value === true} onClick={() => set(value === true ? null : true)}>
              {t('guest.intake.yes')}
            </OptionPill>
            <OptionPill pressed={value === false} onClick={() => set(value === false ? null : false)}>
              {t('guest.intake.no')}
            </OptionPill>
          </>
        ) : (
          question.options.map((option) => {
            const selected =
              question.type === 'single' ? value === option.id : Array.isArray(value) && value.includes(option.id);
            const toggle = () => {
              if (question.type === 'single') {
                set(selected ? null : option.id);
                return;
              }
              const current = Array.isArray(value) ? value : [];
              const next = selected ? current.filter((id) => id !== option.id) : [...current, option.id];
              set(next.length > 0 ? next : null);
            };
            return (
              <OptionPill key={option.id} pressed={selected} onClick={toggle}>
                {labelFor(i18n, option.labelKey) ?? option.id}
              </OptionPill>
            );
          })
        )}
      </div>
    </fieldset>
  );
}

export function QuestionsStep({
  catalog,
  state,
  dispatch,
}: {
  readonly catalog: GuestCatalog;
  readonly state: IntakeState;
  readonly dispatch: Dispatch<IntakeAction>;
}) {
  const { t } = useI18n();
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  return (
    <div className="flex flex-col gap-6 rounded-lg border border-border bg-surface-raised p-5 shadow-raised sm:p-6">
      {(sub?.questions ?? []).map((question) => (
        <QuestionField key={question.id} question={question} value={state.answers[question.id]} dispatch={dispatch} />
      ))}
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button className="w-full sm:w-auto" onClick={() => dispatch({ type: 'questions_done' })}>
          {t('guest.intake.continue')}
        </Button>
        <NotSureButton dispatch={dispatch} />
      </div>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  step,
  dispatch,
}: {
  readonly label: string;
  readonly value: string | null;
  readonly step?: IntakeStep;
  readonly dispatch: Dispatch<IntakeAction>;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3 last:border-b-0">
      <dt className="w-full text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{label}</dt>
      <dd className="min-w-0 flex-1 font-board text-[21px] leading-tight font-semibold tracking-[0.03em] break-words text-text uppercase">
        {value ?? <span className="text-text-subtle">—</span>}
      </dd>
      {step && (
        <dd>
          <Button
            variant="ghost"
            size="sm"
            className="underline underline-offset-4"
            aria-label={t('guest.intake.change_field', { field: label })}
            onClick={() => dispatch({ type: 'go_to', step })}
          >
            {t('guest.intake.change')}
          </Button>
        </dd>
      )}
    </div>
  );
}

export function CheckStep({
  catalog,
  state,
  dispatch,
  saving,
  onConfirm,
}: {
  readonly catalog: GuestCatalog | null;
  readonly state: IntakeState;
  readonly dispatch: Dispatch<IntakeAction>;
  readonly saving: boolean;
  readonly onConfirm: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const category = findCategory(catalog, state.category);
  const sub = findSubcategory(catalog, state.category, state.subcategory);
  const answered = (sub?.questions ?? []).filter((question) => state.answers[question.id] !== undefined);

  return (
    <div className="flex flex-col gap-6 rounded-lg border border-border bg-surface-raised p-5 shadow-raised sm:p-6">
      <dl className="divide-y divide-border rounded-md border border-border bg-surface-sunken/50 px-4">
        <SummaryRow
          label={t('guest.pass.issue')}
          value={category ? labelFor(i18n, category.labelKey) : null}
          step="category"
          dispatch={dispatch}
        />
        {(category?.subcategories.length ?? 0) > 0 && (
          <SummaryRow
            label={t('guest.pass.detail')}
            value={sub ? labelFor(i18n, sub.labelKey) : null}
            step="subcategory"
            dispatch={dispatch}
          />
        )}
        {answered.map((question) => (
          <SummaryRow
            key={question.id}
            label={labelFor(i18n, question.labelKey) ?? question.id}
            value={formatAnswer(i18n, question, state.answers[question.id])}
            step="questions"
            dispatch={dispatch}
          />
        ))}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
          <dt className="w-full text-xs font-bold tracking-[0.06em] text-text-muted uppercase">
            {t('guest.intake.summary.urgency')}
          </dt>
          <dd className="min-w-0 flex-1 font-board text-[21px] leading-tight font-semibold tracking-[0.03em] text-text uppercase">
            {t(state.urgent ? 'guest.intake.summary.urgent' : 'guest.intake.summary.normal')}
          </dd>
          {!state.urgent && (
            <dd>
              <Button variant="ghost" size="sm" className="underline underline-offset-4" onClick={() => dispatch({ type: 'urgent' })}>
                {t('guest.intake.urgent_cta')}
              </Button>
            </dd>
          )}
        </div>
      </dl>

      {state.partial && (
        <p className="rounded-sm border border-border bg-surface-sunken px-3.5 py-2.5 text-sm text-text-muted">
          {t('guest.intake.summary.partial')}
        </p>
      )}

      <TextField
        label={t(state.partial ? 'guest.intake.explain_label' : 'guest.intake.note_label')}
        hint={t('guest.intake.note_hint')}
        value={state.freeText}
        maxLength={FREE_TEXT_MAX}
        onChange={(text) => dispatch({ type: 'set_free_text', text })}
      />

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button className="w-full sm:w-auto" onClick={onConfirm} disabled={saving} aria-busy={saving || undefined}>
          {saving ? t('guest.intake.saving') : t('guest.intake.confirm')}
        </Button>
      </div>
    </div>
  );
}

export function ChannelStep({
  pendingChannel,
  disabled,
  onChoose,
}: {
  readonly pendingChannel: Channel | null;
  readonly disabled: boolean;
  readonly onChoose: (channel: Channel) => void;
}) {
  const { t } = useI18n();
  const options: readonly { channel: Channel; title: string; hint: string; icon: ReactNode; primary: boolean }[] = [
    {
      channel: 'chat',
      title: t('guest.intake.channel_chat'),
      hint: t('guest.intake.channel_chat_hint'),
      icon: <ChatIcon className="size-5" />,
      primary: true,
    },
    {
      channel: 'voice',
      title: t('guest.intake.channel_call'),
      hint: t('guest.intake.channel_call_hint'),
      icon: <PhoneIcon className="size-5" />,
      primary: false,
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 @min-[560px]:grid-cols-2">
      {options.map((option) => {
        const pending = pendingChannel === option.channel;
        return (
          <button
            key={option.channel}
            type="button"
            disabled={disabled}
            aria-busy={pending || undefined}
            onClick={() => onChoose(option.channel)}
            className={cn(
              'group flex min-h-44 flex-col justify-between rounded-lg p-5 text-left shadow-raised',
              'transition-[background-color,border-color,transform] duration-[180ms] active:scale-[.98] active:duration-[120ms]',
              'motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45',
              option.primary
                ? 'border border-transparent bg-accent text-on-accent hover:bg-accent-hover'
                : 'border-[1.5px] border-border-strong bg-surface-raised text-text hover:border-text hover:bg-surface-sunken/50',
              pending && 'disabled:opacity-100',
            )}
          >
            <div>
              <div className="mb-4 flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-10 items-center justify-center rounded-md',
                    option.primary ? 'bg-on-accent/15 text-on-accent' : 'bg-surface-sunken text-text',
                  )}
                >
                  {option.icon}
                </span>
                {option.primary && (
                  <span aria-hidden="true" className="inline-flex size-2 rounded-full bg-success" />
                )}
              </div>

              <span className="block font-board text-[26px] leading-none font-bold tracking-[0.03em] uppercase">
                {option.title}
              </span>
              <span
                className={cn(
                  'mt-2 block text-sm leading-snug',
                  option.primary ? 'text-on-accent/85' : 'text-text-muted',
                )}
              >
                {pending ? t('guest.intake.submitting') : option.hint}
              </span>
            </div>

            <div
              aria-hidden="true"
              className={cn(
                'mt-5 flex items-center justify-end border-t pt-3',
                option.primary ? 'border-on-accent/20 text-on-accent' : 'border-border text-text',
              )}
            >
              <ArrowRightIcon className="size-4 transition-transform duration-[180ms] group-hover:translate-x-1 motion-reduce:transition-none" />
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function UrgentPanel({ onUrgent }: { readonly onUrgent: () => void }) {
  const { t } = useI18n();
  return (
    <aside
      aria-labelledby="urgent-title"
      className="flex flex-col gap-3 rounded-lg border border-border-strong border-l-4 border-l-blocked bg-surface-raised p-5 shadow-raised sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id="urgent-title" className="flex items-center gap-2 text-base font-bold text-text">
          <AlertIcon className="size-4 shrink-0 text-text" />
          <span>{t('guest.intake.urgent_title')}</span>
        </h2>
        <p className="max-w-[56ch] text-sm text-text-muted">{t('guest.intake.urgent_body')}</p>
      </div>
      <Button variant="secondary" className="w-full shrink-0 sm:w-auto" onClick={onUrgent}>
        <AlertIcon className="size-4" />
        {t('guest.intake.urgent_cta')}
      </Button>
    </aside>
  );
}
