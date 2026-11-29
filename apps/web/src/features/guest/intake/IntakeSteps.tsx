import type { ComponentType, Dispatch, ReactNode, RefObject } from 'react';
import {
  Bug,
  CalendarPlus,
  CalendarX,
  Car,
  Clock,
  CloudRain,
  CreditCard,
  DoorOpen,
  Droplets,
  FileText,
  Gauge,
  Hammer,
  HelpCircle,
  KeyRound,
  Lock,
  PackagePlus,
  PawPrint,
  Receipt,
  ShieldAlert,
  Sparkles,
  Thermometer,
  Volume2,
  Wifi,
  WifiOff,
  Wrench,
  Zap,
  type LucideProps,
} from 'lucide-react';
import type { Channel, GuestCatalog, IntakeCategory, IntakeQuestion } from '@arbio/contracts';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/Button';
import { TextField } from '../../../components/ui/Field';
import { OptionPill } from '../../../components/ui/OptionPill';
import { Separator } from '../../../components/ui/separator';
import { useI18n, type I18nContextValue } from '../../../i18n';
import { cn } from '../../../lib/cn';
import { labelFor } from '../guest-labels';
import {
  AlertIcon,
  ArrowRightIcon,
  CategoryIcon,
  ChatIcon,
  CheckIcon,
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

const SUBCATEGORY_ICONS: Readonly<Record<string, ComponentType<LucideProps>>> = {
  hot_water: Droplets,
  heating_ac: Thermometer,
  power_water: Zap,
  appliance: Wrench,
  mould_damp: CloudRain,
  pests: Bug,
  safety_device: ShieldAlert,
  not_cleaned: Sparkles,
  incomplete_cleaning: Sparkles,
  missing_linen: Sparkles,
  compensation_claim: CreditCard,
  duplicate_charge: CreditCard,
  payment_declined: CreditCard,
  deposit: Receipt,
  invoice_receipt: FileText,
  cannot_enter: Lock,
  code_not_working: KeyRound,
  missing_instructions: FileText,
  connected_no_internet: WifiOff,
  no_network: WifiOff,
  wrong_password: Wifi,
  slow: Gauge,
  late_checkout: Clock,
  early_checkin: Clock,
  extend_stay: CalendarPlus,
  change_cancel: CalendarX,
  pets: PawPrint,
  parking: Car,
  neighbours: Volume2,
  outside_noise: Volume2,
  building_disturbance: Hammer,
  item_request: PackagePlus,
  double_booking: DoorOpen,
  info_request: HelpCircle,
  other: HelpCircle,
};

function SubcategoryIcon({
  subcategoryId,
  categoryId,
  className,
}: {
  readonly subcategoryId: string;
  readonly categoryId: IntakeCategory | null;
  readonly className?: string;
}) {
  const Icon = SUBCATEGORY_ICONS[subcategoryId];
  if (Icon) {
    return <Icon aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-4.5'} />;
  }
  if (categoryId) {
    return <CategoryIcon category={categoryId} className={className ?? 'size-4.5'} />;
  }
  return <HelpCircle aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-4.5'} />;
}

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
  readonly eyebrow?: string;
  readonly title: string;
  readonly lead?: string;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}

/** Architectural Plus Jakarta Sans heading paired with cobalt step eyebrow and serene lead copy. */
export function StepHeading({ eyebrow, title, lead, headingRef }: StepHeadingProps) {
  return (
    <div className="flex flex-col gap-1.5">
      {eyebrow && (
        <span className="font-code text-[11px] font-semibold tracking-[0.06em] text-accent-text uppercase">
          {eyebrow}
        </span>
      )}
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-display text-[24px] leading-[1.15] font-bold tracking-[-0.028em] text-balance text-text outline-none sm:text-[30px]"
      >
        {title}
      </h1>
      {lead && (
        <p className="max-w-[56ch] text-[14px] leading-relaxed text-pretty text-text-muted sm:text-[14.5px]">
          {lead}
        </p>
      )}
    </div>
  );
}

/** Stitch 3 option card: left icon + clear label + right radio/check circle, cobalt selection tint. */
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
      aria-pressed={selected}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group flex min-h-[76px] w-full cursor-pointer items-center justify-between gap-3 rounded-xl border p-3.5 text-left sm:p-4',
        'transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard',
        'active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        selected
          ? 'border-accent bg-accent/12 text-text ring-1 ring-accent/35'
          : 'border-border bg-surface/65 text-text hover:border-border-strong hover:bg-surface-sunken/70',
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors duration-150 motion-reduce:transition-none',
            selected
              ? 'border-accent/40 bg-accent/15 text-accent-text'
              : 'border-border bg-surface-sunken text-text-muted group-hover:border-border-strong group-hover:text-accent-text',
          )}
        >
          {icon}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[14.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-text">
            {title}
          </span>
          {hint && <span className="line-clamp-1 text-[12.5px] leading-snug text-text-muted">{hint}</span>}
        </span>
      </span>

      <span
        aria-hidden="true"
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 motion-reduce:transition-none',
          selected
            ? 'border-accent bg-accent text-on-accent'
            : 'border-border-strong bg-transparent group-hover:border-accent/60',
        )}
      >
        {selected && <CheckIcon className="size-3" />}
      </span>
    </button>
  );
}

/** Stitch 3 subcategory option card: left issue icon + clear label + right radio/check circle. */
function ChoiceCard({
  title,
  icon,
  selected,
  onClick,
}: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly selected?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={Boolean(selected)}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-4 py-3.5 text-left',
        'transition-[border-color,background-color,box-shadow,transform] duration-150 ease-standard',
        'active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        selected
          ? 'border-accent bg-accent/12 text-text ring-1 ring-accent/35'
          : 'border-border bg-surface/65 text-text hover:border-border-strong hover:bg-surface-sunken/70',
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 motion-reduce:transition-none',
            selected
              ? 'bg-accent/15 text-accent-text'
              : 'bg-surface-sunken/80 text-text-muted group-hover:text-text',
          )}
        >
          {icon}
        </span>
        <span className="text-[14.5px] leading-snug font-semibold tracking-[-0.01em] break-words text-text">
          {title}
        </span>
      </span>

      <span
        aria-hidden="true"
        className={cn(
          'inline-flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 motion-reduce:transition-none',
          selected
            ? 'border-accent bg-accent text-on-accent'
            : 'border-border-strong bg-transparent group-hover:border-accent/60',
        )}
      >
        {selected && <CheckIcon className="size-3" />}
      </span>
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
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {catalog.categories.map((category) => (
        <li key={category.id} className="min-w-0">
          <CategoryCard
            title={labelFor(i18n, category.labelKey) ?? category.id}
            hint={labelFor(i18n, `guest.intake.category_hint.${category.id}`)}
            icon={<CategoryIcon category={category.id} className="size-4.5" />}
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
  const subcategories = category?.subcategories ?? [];
  const hasOddTail = subcategories.length % 2 === 1;

  return (
    <div className="flex flex-col gap-3.5">
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {subcategories.map((sub, index) => {
          const spanFull = hasOddTail && index === subcategories.length - 1;
          return (
            <li key={sub.id} className={cn('min-w-0', spanFull && 'sm:col-span-2')}>
              <ChoiceCard
                title={labelFor(i18n, sub.labelKey) ?? sub.id}
                icon={
                  <SubcategoryIcon
                    subcategoryId={sub.id}
                    categoryId={state.category}
                    className="size-4.5"
                  />
                }
                selected={state.subcategory === sub.id}
                onClick={() => dispatch({ type: 'select_subcategory', subcategory: sub.id })}
              />
            </li>
          );
        })}
      </ul>

      <NotSureButton dispatch={dispatch} />
    </div>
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
      <legend className="mb-1 text-[15.5px] leading-snug font-semibold tracking-[-0.015em] text-text sm:text-[16px]">
        {label}
      </legend>
      {question.type === 'multi' && (
        <p id={`${groupId}-hint`} className="-mt-1 text-xs text-text-muted">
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
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface/65 p-4 sm:p-5">
      {(sub?.questions ?? []).map((question) => (
        <QuestionField key={question.id} question={question} value={state.answers[question.id]} dispatch={dispatch} />
      ))}
      <Separator />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <NotSureButton dispatch={dispatch} />
        <Button className="min-h-11 w-full sm:w-auto" onClick={() => dispatch({ type: 'questions_done' })}>
          <span>{t('guest.intake.continue')}</span>
          <ArrowRightIcon className="size-4 shrink-0" />
        </Button>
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
      <dt className="w-full text-xs font-medium text-text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 text-[15px] leading-snug font-semibold tracking-[-0.015em] break-words text-text">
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
    <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface/65 p-4 sm:p-5">
      <dl className="divide-y divide-border/75 rounded-xl border border-border bg-surface-raised px-4">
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
          <dt className="w-full text-xs font-medium text-text-muted">{t('guest.intake.summary.urgency')}</dt>
          <dd className="min-w-0 flex-1">
            {state.urgent ? (
              <Badge variant="changed" className="py-1 text-xs font-semibold">
                <AlertIcon className="size-3.5" />
                {t('guest.intake.summary.urgent')}
              </Badge>
            ) : (
              <span className="text-[15px] leading-snug font-semibold tracking-[-0.015em] text-text">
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
        <p className="rounded-xl border border-border bg-surface-raised px-4 py-3 text-sm text-text-muted">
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

      <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
        <Button className="min-h-11 w-full sm:w-auto" onClick={onConfirm} disabled={saving} aria-busy={saving || undefined}>
          <span>{saving ? t('guest.intake.saving') : t('guest.intake.confirm')}</span>
          <ArrowRightIcon className="size-4 shrink-0" />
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
    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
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
              'group flex min-h-44 cursor-pointer flex-col justify-between rounded-2xl p-5 text-left shadow-raised',
              'transition-[background-color,border-color,box-shadow,transform] duration-150 ease-standard',
              'hover:-translate-y-0.5 hover:shadow-lift active:scale-[0.985]',
              'motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0',
              option.primary
                ? 'border border-transparent bg-accent text-on-accent hover:bg-accent-hover'
                : 'border border-border bg-surface/65 text-text hover:border-border-strong hover:bg-surface-sunken/70',
              pending && 'disabled:opacity-100',
            )}
          >
            <div>
              <div className="mb-3.5 flex items-center justify-between gap-2">
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex size-10 items-center justify-center rounded-xl border',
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

              <span className="block text-[19px] leading-tight font-semibold tracking-[-0.02em]">
                {option.title}
              </span>
              <span
                className={cn(
                  'mt-1.5 block text-[13.5px] leading-relaxed',
                  option.primary ? 'text-on-accent/90' : 'text-text-muted',
                )}
              >
                {pending ? t('guest.intake.submitting') : option.hint}
              </span>
            </div>

            <div
              aria-hidden="true"
              className={cn(
                'mt-4 flex items-center justify-end border-t pt-3',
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

/** Calm amber "Urgent or unsafe?" priority callout card below the intake options. */
export function UrgentPanel({ onUrgent }: { readonly onUrgent: () => void }) {
  const { t } = useI18n();
  return (
    <aside
      aria-labelledby="urgent-title"
      className="flex flex-col gap-3.5 rounded-xl border border-changed/40 bg-changed-tint p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-changed/35 bg-surface-raised text-changed-text"
        >
          <ShieldAlertIcon className="size-4.5" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="urgent-title" className="text-[14.5px] leading-snug font-semibold tracking-[-0.015em] text-text">
            {t('guest.intake.urgent_title')}
          </h2>
          <p className="max-w-[52ch] text-[13px] leading-relaxed text-text-muted">{t('guest.intake.urgent_body')}</p>
        </div>
      </div>
      <Button variant="urgent" className="min-h-11 w-full shrink-0 sm:w-auto" onClick={onUrgent}>
        <AlertIcon className="size-4" />
        {t('guest.intake.urgent_cta')}
      </Button>
    </aside>
  );
}
