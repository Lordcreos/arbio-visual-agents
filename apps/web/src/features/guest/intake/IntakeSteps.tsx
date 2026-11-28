import type { Dispatch, ReactNode, RefObject } from 'react';
import type { Channel, GuestCatalog, IntakeQuestion } from '@arbio/contracts';
import { Button } from '../../../components/ui/Button';
import { TextField } from '../../../components/ui/Field';
import { OptionPill } from '../../../components/ui/OptionPill';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import { AlertIcon, CategoryIcon, ChatIcon, ChevronIcon, PhoneIcon } from './CategoryIcon';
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
        className="font-board text-[34px] leading-[1.02] font-bold tracking-[0.01em] text-balance outline-none md:text-[44px]"
      >
        {title}
      </h1>
      {lead && <p className="max-w-[60ch] text-base text-text-muted">{lead}</p>}
    </div>
  );
}

/** Row button used for categories and subcategories: 64px+, icon, Saira caps title, hint, chevron. */
function ChoiceRow({
  title,
  hint,
  icon,
  selected,
  onClick,
}: {
  readonly title: string;
  readonly hint?: string | null;
  readonly icon?: ReactNode;
  readonly selected?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group flex min-h-16 w-full items-center gap-4 border-b border-border px-2 py-3 text-left',
        'transition-colors duration-[180ms] hover:bg-surface-raised motion-reduce:transition-none',
        selected && 'bg-surface-raised',
      )}
    >
      {icon && (
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-text">
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-board text-[22px] leading-[1.1] font-semibold tracking-[0.03em] break-words uppercase">
          {title}
        </span>
        {hint && <span className="text-sm text-text-muted">{hint}</span>}
      </span>
      <ChevronIcon className="size-5 shrink-0 text-text-muted transition-transform duration-[180ms] group-hover:translate-x-0.5 motion-reduce:transition-none" />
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
    <ul className="grid grid-cols-1 gap-x-7 border-t border-border @min-[640px]:grid-cols-2 @min-[640px]:border-t-0 [&>li]:border-border @min-[640px]:[&>li:nth-child(-n+2)]:border-t">
      {catalog.categories.map((category) => (
        <li key={category.id}>
          <ChoiceRow
            title={labelFor(i18n, category.labelKey) ?? category.id}
            hint={labelFor(i18n, `guest.intake.category_hint.${category.id}`)}
            icon={<CategoryIcon category={category.id} />}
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
    <div className="flex flex-col gap-4">
      <ul className="border-t border-border">
        {(category?.subcategories ?? []).map((sub) => (
          <li key={sub.id}>
            <ChoiceRow
              title={labelFor(i18n, sub.labelKey) ?? sub.id}
              selected={state.subcategory === sub.id}
              onClick={() => dispatch({ type: 'select_subcategory', subcategory: sub.id })}
            />
          </li>
        ))}
      </ul>
      <NotSureButton dispatch={dispatch} />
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
      <legend className="mb-3 text-lg leading-snug font-bold text-text">{label}</legend>
      {question.type === 'multi' && (
        <p id={`${groupId}-hint`} className="-mt-2 text-sm text-text-muted">
          {t('guest.intake.multi_hint')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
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
    <div className="flex flex-col gap-7">
      {(sub?.questions ?? []).map((question) => (
        <QuestionField key={question.id} question={question} value={state.answers[question.id]} dispatch={dispatch} />
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => dispatch({ type: 'questions_done' })}>{t('guest.intake.continue')}</Button>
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3">
      <dt className="w-full text-xs font-bold tracking-[0.06em] text-text-muted uppercase">{label}</dt>
      <dd className="min-w-0 flex-1 font-board text-[21px] leading-tight font-semibold tracking-[0.03em] break-words uppercase">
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
    <div className="flex flex-col gap-6">
      <dl className="border-t border-border">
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
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-3">
          <dt className="w-full text-xs font-bold tracking-[0.06em] text-text-muted uppercase">
            {t('guest.intake.summary.urgency')}
          </dt>
          <dd className="min-w-0 flex-1 font-board text-[21px] leading-tight font-semibold tracking-[0.03em] uppercase">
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

      {state.partial && <p className="text-sm text-text-muted">{t('guest.intake.summary.partial')}</p>}

      <TextField
        label={t(state.partial ? 'guest.intake.explain_label' : 'guest.intake.note_label')}
        hint={t('guest.intake.note_hint')}
        value={state.freeText}
        maxLength={FREE_TEXT_MAX}
        onChange={(text) => dispatch({ type: 'set_free_text', text })}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={onConfirm} disabled={saving} aria-busy={saving || undefined}>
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
  const options: readonly { channel: Channel; title: string; hint: string; icon: ReactNode }[] = [
    { channel: 'chat', title: t('guest.intake.channel_chat'), hint: t('guest.intake.channel_chat_hint'), icon: <ChatIcon /> },
    { channel: 'voice', title: t('guest.intake.channel_call'), hint: t('guest.intake.channel_call_hint'), icon: <PhoneIcon /> },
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
              'flex min-h-36 flex-col items-start gap-3 rounded-lg border border-border-strong bg-surface-raised p-5 text-left shadow-raised',
              'transition-[background-color,transform] duration-[180ms] hover:bg-surface-sunken active:scale-[.98] active:duration-[120ms]',
              'motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45',
              pending && 'disabled:opacity-100',
            )}
          >
            <span className="inline-flex size-11 items-center justify-center rounded-md bg-accent text-on-accent">{option.icon}</span>
            <span className="font-board text-[26px] leading-none font-bold tracking-[0.03em] uppercase">{option.title}</span>
            <span className="text-sm text-text-muted">{pending ? t('guest.intake.submitting') : option.hint}</span>
          </button>
        );
      })}
    </div>
  );
}

export function UrgentPanel({ onUrgent }: { readonly onUrgent: () => void }) {
  const { t } = useI18n();
  return (
    <aside aria-labelledby="urgent-title" className="flex flex-col gap-3 rounded-lg bg-surface-sunken p-5">
      <h2 id="urgent-title" className="text-base font-bold">
        {t('guest.intake.urgent_title')}
      </h2>
      <p className="max-w-[60ch] text-sm text-text-muted">{t('guest.intake.urgent_body')}</p>
      <Button variant="secondary" className="self-start" onClick={onUrgent}>
        <AlertIcon />
        {t('guest.intake.urgent_cta')}
      </Button>
    </aside>
  );
}
