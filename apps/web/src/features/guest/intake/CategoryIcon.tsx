import type { ComponentType } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Copy,
  CreditCard,
  Gift,
  Headphones,
  Info,
  KeyRound,
  MessageCircleMore,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneOff,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Ticket,
  UserCheck,
  Volume2,
  Wifi,
  WifiOff,
  Wrench,
  type LucideProps,
} from 'lucide-react';
import type { IntakeCategory } from '@arbio/contracts';

const CATEGORY_ICONS: Readonly<Record<IntakeCategory, ComponentType<LucideProps>>> = {
  apartment_equipment: Wrench,
  cleaning: Sparkles,
  payments: CreditCard,
  access_checkin: KeyRound,
  wifi: Wifi,
  booking_schedule: CalendarClock,
  noise: Volume2,
  other: MessageCircleMore,
};

export function CategoryIcon({
  category,
  className,
}: {
  readonly category: IntakeCategory;
  readonly className?: string;
}) {
  const Icon = CATEGORY_ICONS[category];
  return <Icon aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-5'} />;
}

export function ChevronIcon({ className }: { readonly className?: string }) {
  return <ChevronRight aria-hidden="true" strokeWidth={1.9} className={className ?? 'size-5'} />;
}

export function ArrowLeftIcon({ className }: { readonly className?: string }) {
  return <ArrowLeft aria-hidden="true" strokeWidth={1.9} className={className ?? 'size-4'} />;
}

export function ArrowRightIcon({ className }: { readonly className?: string }) {
  return <ArrowRight aria-hidden="true" strokeWidth={1.9} className={className ?? 'size-4'} />;
}

export function ArrowUpRightIcon({ className }: { readonly className?: string }) {
  return <ArrowUpRight aria-hidden="true" strokeWidth={1.9} className={className ?? 'size-4'} />;
}

export function CheckIcon({ className }: { readonly className?: string }) {
  return <Check aria-hidden="true" strokeWidth={2.25} className={className ?? 'size-4'} />;
}

export function AlertIcon({ className }: { readonly className?: string }) {
  return <AlertTriangle aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function ShieldAlertIcon({ className }: { readonly className?: string }) {
  return <ShieldAlert aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function ChatIcon({ className }: { readonly className?: string }) {
  return <MessageSquare aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-5'} />;
}

export function PhoneIcon({ className }: { readonly className?: string }) {
  return <Phone aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-5'} />;
}

export function PhoneOffIcon({ className }: { readonly className?: string }) {
  return <PhoneOff aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function MicIcon({ className }: { readonly className?: string }) {
  return <Mic aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function MicOffIcon({ className }: { readonly className?: string }) {
  return <MicOff aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function PauseIcon({ className }: { readonly className?: string }) {
  return <Pause aria-hidden="true" strokeWidth={1.9} className={className ?? 'size-4'} />;
}

export function TicketIcon({ className }: { readonly className?: string }) {
  return <Ticket aria-hidden="true" strokeWidth={1.75} className={className ?? 'size-5'} />;
}

export function WrenchIcon({ className }: { readonly className?: string }) {
  return <Wrench aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function GiftIcon({ className }: { readonly className?: string }) {
  return <Gift aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function CopyIcon({ className }: { readonly className?: string }) {
  return <Copy aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function SendIcon({ className }: { readonly className?: string }) {
  return <Send aria-hidden="true" strokeWidth={2} className={className ?? 'size-4'} />;
}

export function InfoIcon({ className }: { readonly className?: string }) {
  return <Info aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function ClockIcon({ className }: { readonly className?: string }) {
  return <Clock aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function HeadphonesIcon({ className }: { readonly className?: string }) {
  return <Headphones aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function SparklesIcon({ className }: { readonly className?: string }) {
  return <Sparkles aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-3.5'} />;
}

export function UserCheckIcon({ className }: { readonly className?: string }) {
  return <UserCheck aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function WifiOffIcon({ className }: { readonly className?: string }) {
  return <WifiOff aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-4'} />;
}

export function RefreshIcon({ className }: { readonly className?: string }) {
  return <RefreshCw aria-hidden="true" strokeWidth={1.85} className={className ?? 'size-3.5'} />;
}
