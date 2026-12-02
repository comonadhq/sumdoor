import {
  ArrowLeftRightIcon as LucideArrowLeftRight,
  BellIcon as LucideBell,
  CalendarIcon as LucideCalendar,
  CheckIcon as LucideCheck,
  ChevronDownIcon as LucideChevronDown,
  ChevronLeftIcon as LucideChevronLeft,
  ChevronRightIcon as LucideChevronRight,
  ChevronUpIcon as LucideChevronUp,
  CircleCheckIcon as LucideCircleCheck,
  Columns3Icon as LucideColumns3,
  CreditCardIcon as LucideCreditCard,
  GitForkIcon as LucideGitFork,
  GripVerticalIcon as LucideGripVertical,
  HomeIcon as LucideHome,
  InboxIcon as LucideInbox,
  InfoIcon as LucideInfo,
  LandmarkIcon as LucideLandmark,
  Loader2Icon as LucideLoader2,
  LogOutIcon as LucideLogOut,
  type LucideIcon,
  type LucideProps,
  MenuIcon as LucideMenu,
  MinusIcon as LucideMinus,
  MonitorIcon as LucideMonitor,
  MoonIcon as LucideMoon,
  OctagonXIcon as LucideOctagonX,
  PlaneIcon as LucidePlane,
  RepeatIcon as LucideRepeat,
  SearchIcon as LucideSearch,
  SettingsIcon as LucideSettings,
  StoreIcon as LucideStore,
  SunIcon as LucideSun,
  TrendingUpIcon as LucideTrendingUp,
  TriangleAlertIcon as LucideTriangleAlert,
  UserIcon as LucideUser,
  WalletIcon as LucideWallet,
  XIcon as LucideX,
} from "lucide-react";

const ICON_PX = { row: 16, nav: 20 } as const;
const STROKE = 1.5;

export type IconSize = keyof typeof ICON_PX;
export type IconProps = Omit<
  LucideProps,
  "size" | "width" | "height" | "strokeWidth" | "absoluteStrokeWidth"
> & { size?: IconSize };

function icon(Glyph: LucideIcon) {
  return function Icon({ size = "row", ...props }: IconProps) {
    return <Glyph {...props} size={ICON_PX[size]} strokeWidth={STROKE} />;
  };
}

export const ArrowLeftRightIcon = icon(LucideArrowLeftRight);
export const BellIcon = icon(LucideBell);
export const CalendarIcon = icon(LucideCalendar);
export const CheckIcon = icon(LucideCheck);
export const ChevronDownIcon = icon(LucideChevronDown);
export const ChevronLeftIcon = icon(LucideChevronLeft);
export const ChevronRightIcon = icon(LucideChevronRight);
export const ChevronUpIcon = icon(LucideChevronUp);
export const CircleCheckIcon = icon(LucideCircleCheck);
export const Columns3Icon = icon(LucideColumns3);
export const CreditCardIcon = icon(LucideCreditCard);
export const GitForkIcon = icon(LucideGitFork);
export const GripVerticalIcon = icon(LucideGripVertical);
export const HomeIcon = icon(LucideHome);
export const InboxIcon = icon(LucideInbox);
export const InfoIcon = icon(LucideInfo);
export const LandmarkIcon = icon(LucideLandmark);
export const Loader2Icon = icon(LucideLoader2);
export const LogOutIcon = icon(LucideLogOut);
export const MenuIcon = icon(LucideMenu);
export const MinusIcon = icon(LucideMinus);
export const MonitorIcon = icon(LucideMonitor);
export const MoonIcon = icon(LucideMoon);
export const OctagonXIcon = icon(LucideOctagonX);
export const PlaneIcon = icon(LucidePlane);
export const RepeatIcon = icon(LucideRepeat);
export const SearchIcon = icon(LucideSearch);
export const SettingsIcon = icon(LucideSettings);
export const StoreIcon = icon(LucideStore);
export const SunIcon = icon(LucideSun);
export const TrendingUpIcon = icon(LucideTrendingUp);
export const TriangleAlertIcon = icon(LucideTriangleAlert);
export const UserIcon = icon(LucideUser);
export const WalletIcon = icon(LucideWallet);
export const XIcon = icon(LucideX);
