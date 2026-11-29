import type { Dispatch, ReactNode, RefObject } from 'react';
import type { Channel, GuestCatalog, IntakeQuestion } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/card';
import { TextField } from '../../../components/ui/Field';
import { OptionPill } from '../../../components/ui/OptionPill';
import { Separator } from '../../../components/ui/separator';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import {
  AlertIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CategoryIcon,
  ChatIcon,
  CheckIcon,
  ChevronIcon,
  PhoneIcon,
  ShieldAlertIcon,
} from './CategoryIcon';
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

/** Human-readable answer for the summary sheet. */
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

/** Editorial Instrument Serif hospitality heading paired with serene lead copy. */
export function StepHeading({ title, lead, headingRef }: StepHeadingProps) {
  return (
    <div className="flex flex-col gap-2">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-display text-[36px] leading-[1.08] font-normal tracking-[-0.015em] text-balance text-text outline-none sm:text-[42px]"
      >
        {title}
      </h1>
      {lead && <p className="max-w-[56ch] text-[15px] leading-relaxed text-pretty text-text-muted sm:text-[16px]">{lead}</p>}
    </div>
  );
}

/** Luxury Bento category tile for the 4-col desktop / 2-col mobile grid with high-contrast dark & light edges. */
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
        'group relative flex min-h-[140px] w-full cursor-pointer flex-col justify-between rounded-2xl p-4 text-left sm:p-5',
        'transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard',
        'hover:-translate-y-0.5 active:scale-[0.985] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100',
        selected
          ? 'border border-accent bg-surface-raised shadow-raised ring-2 ring-accent/25'
          : 'border border-border bg-surface-raised shadow-raised hover:border-border-strong hover:bg-surface-sunken/35 hover:shadow-lift',
      )}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <span
          className={cn(
            'inline-flex size-10 shrink-0 items-center justify-center rounded-xl border transition-colors duration-150 ease-standard motion-reduce:transition-none',
            selected
              ? 'border-transparent bg-accent text-on-accent shadow-2xs'
              : 'border-border bg-surface-sunken text-accent-text group-hover:border-accent/40 group-hover:bg-accent/15',
          )}
        >
          {icon}
        </span>
        {selected ? (
          <span
            aria-hidden="true"
            className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent"
          >
            <CheckIcon className="size-3" />
          </span>
        ) : (
          <ArrowUpRightIcon className="size-4 shrink-0 text-text-muted opacity-65 transition-[opacity,transform,color] duration-150 ease-standard group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-accent-text group-hover:opacity-100 motion-reduce:transition-none" />
        )}
      </div>

      <span className="mt-4 flex min-w-0 flex-col gap-1.5">
        <span className="text-[15.5px] leading-snug font-semibold tracking-[-0.015em] break-words text-text">
          {title}
        </span>
        {hint && <span className="line-clamp-2 text-[13px] leading-snug text-text-muted">{hint}</span>}
      </span>
    </button>
  );
}

/** Tactile grouped choice row used for subcategories: >=56px tap target, crisp selection state. */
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
        'group flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3 text-left',
        'transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard',
        'active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        selected
          ? 'border border-accent bg-accent/10 text-text ring-2 ring-accent/25'
          : 'border border-border bg-surface-raised text-text hover:border-border-strong hover:bg-surface-sunken/70',
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors duration-150 motion-reduce:transition-none',
            selected ? 'border-accent bg-accent text-on-accent' : 'border-border-strong bg-surface-raised',
          )}
        >
          {selected && <CheckIcon className="size-3" />}
        </span>
        <span className="text-[15px] leading-snug font-semibold tracking-[-0.01em] break-words text-text">
          {title}
        </span>
      </span>
      <ChevronIcon className="size-4 shrink-0 text-text-muted transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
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
    <ul className="grid grid-cols-2 gap-3.5 @min-[640px]:grid-cols-4">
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
    <Card className="flex flex-col gap-4 p-4 sm:p-6">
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
      <Separator />
      <NotSureButton dispatch={dispatch} />
    </Card>
  );
}

function NotSureButton({ dispatch }: { readonly dispatch: Dispatch<IntakeAction> }) {
  const { t } = useI18n();
  return (
    <Button
      variant="ghost"
      className="self-start text-accent-text hover:bg-accent/10 hover:text-accent-text"
      onClick={() => dispatch({ type: 'not_sure' })}
    >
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
      <legend className="mb-1.5 text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text sm:text-[17px]">
        {label}
      </legend>
      {question.type === 'multi' && (
        <p id={`${groupId}-hint`} className="-mt-1 text-sm text-text-muted">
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
    <Card className="flex flex-col gap-6 p-5 sm:p-6">
      {(sub?.questions ?? []).map((question) => (
        <QuestionField key={question.id} question={question} value={state.answers[question.id]} dispatch={dispatch} />
      ))}
      <Separator />
      <div className="flex flex-wrap items-center gap-3">
        <Button className="w-full sm:w-auto" onClick={() => dispatch({ type: 'questions_done' })}>
          {t('guest.intake.continue')}
        </Button>
        <NotSureButton dispatch={dispatch} />
      </div>
    </Card>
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3.5">
      <dt className="w-full text-xs font-medium text-text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 text-[16px] leading-snug font-semibold tracking-[-0.015em] break-words text-text">
        {value ?? <span className="text-text-subtle">—</span>}
      </dd>
      {step && (
        <dd>
          <Button
            variant="ghost"
            size="sm"
            className="text-accent-text hover:bg-accent/10 hover:text-accent-text"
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
    <Card className="flex flex-col gap-6 p-5 sm:p-6">
      <dl className="divide-y divide-border/75 rounded-xl border border-border/80 bg-surface-sunken/50 px-4">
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
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3.5">
          <dt className="w-full text-xs font-medium text-text-muted">{t('guest.intake.summary.urgency')}</dt>
          <dd className="min-w-0 flex-1">
            {state.urgent ? (
              <Badge variant="changed" className="py-1 text-xs font-semibold">
                <AlertIcon className="size-3.5" />
                {t('guest.intake.summary.urgent')}
              </Badge>
            ) : (
              <span className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text">
                {t('guest.intake.summary.normal')}
              </span>
            )}
          </dd>
          {!state.urgent && (
            <dd>
              <Button
                variant="ghost"
                size="sm"
                className="text-changed-text hover:bg-changed-tint hover:text-changed-text"
                onClick={() => dispatch({ type: 'urgent' })}
              >
                {t('guest.intake.urgent_cta')}
              </Button>
            </dd>
          )}
        </div>
      </dl>

      {state.partial && (
        <p className="rounded-xl border border-border/80 bg-surface-sunken/65 px-4 py-3 text-sm text-text-muted">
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
    </Card>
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
              'group flex min-h-48 cursor-pointer flex-col justify-between rounded-2xl p-6 text-left shadow-raised',
              'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-standard',
              'hover:-translate-y-0.5 hover:shadow-lift active:scale-[0.985]',
              'motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0',
              option.primary
                ? 'border border-transparent bg-accent text-on-accent hover:bg-accent-hover'
                : 'border border-border bg-surface-raised text-text hover:border-border-strong hover:bg-surface-sunken/35',
              pending && 'disabled:opacity-100',
            )}
          >
            <div>
              <div className="mb-4 flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-11 items-center justify-center rounded-xl border',
                    option.primary
                      ? 'border-transparent bg-on-accent/18 text-on-accent'
                      : 'border-border bg-surface-sunken text-accent-text',
                  )}
                >
                  {option.icon}
                </span>
                {option.primary && (
                  <span aria-hidden="true" className="inline-flex size-2.5 rounded-full bg-on-accent/85" />
                )}
              </div>

              <span className="block text-[21px] leading-tight font-semibold tracking-[-0.02em]">
                {option.title}
              </span>
              <span
                className={cn(
                  'mt-2 block text-sm leading-relaxed',
                  option.primary ? 'text-on-accent/90' : 'text-text-muted',
                )}
              >
                {pending ? t('guest.intake.submitting') : option.hint}
              </span>
            </div>

            <div
              aria-hidden="true"
              className={cn(
                'mt-5 flex items-center justify-end border-t pt-3.5',
                option.primary ? 'border-on-accent/20 text-on-accent' : 'border-border text-accent-text',
              )}
            >
              <ArrowRightIcon className="size-4 transition-transform duration-150 group-hover:translate-x-1 motion-reduce:transition-none" />
            </div>
          </button>
        );
      })}
    </div>
  );
}

/** Warm tinted "Urgent or unsafe?" priority callout card below the category grid. */
export function UrgentPanel({ onUrgent }: { readonly onUrgent: () => void }) {
  const { t } = useI18n();
  return (
    <aside
      aria-labelledby="urgent-title"
      className="flex flex-col gap-4 rounded-2xl border border-changed/40 bg-changed-tint p-4 shadow-raised sm:flex-row sm:items-center sm:justify-between sm:p-5"
    >
      <div className="flex min-w-0 items-start gap-3.5">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-changed/35 bg-surface-raised text-changed-text shadow-2xs"
        >
          <ShieldAlertIcon className="size-4.5" />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="urgent-title" className="text-[16px] leading-snug font-semibold tracking-[-0.015em] text-text">
            {t('guest.intake.urgent_title')}
          </h2>
          <p className="max-w-[54ch] text-sm leading-relaxed text-text-muted">{t('guest.intake.urgent_body')}</p>
        </div>
      </div>
      <Button variant="urgent" className="w-full shrink-0 sm:w-auto" onClick={onUrgent}>
        <AlertIcon className="size-4" />
        {t('guest.intake.urgent_cta')}
      </Button>
    </aside>
  );
}
