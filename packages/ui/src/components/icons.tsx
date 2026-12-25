import {
  ArmchairIcon as LucideArmchair,
  ArrowLeftRightIcon as LucideArrowLeftRight,
  BabyIcon as LucideBaby,
  BanknoteIcon as LucideBanknote,
  BedDoubleIcon as LucideBedDouble,
  BellIcon as LucideBell,
  BookOpenIcon as LucideBookOpen,
  BriefcaseIcon as LucideBriefcase,
  BusIcon as LucideBus,
  CalendarIcon as LucideCalendar,
  CarIcon as LucideCar,
  CarTaxiFrontIcon as LucideCarTaxiFront,
  ChartLineIcon as LucideChartLine,
  CheckIcon as LucideCheck,
  ChevronDownIcon as LucideChevronDown,
  ChevronLeftIcon as LucideChevronLeft,
  ChevronRightIcon as LucideChevronRight,
  ChevronUpIcon as LucideChevronUp,
  CircleCheckIcon as LucideCircleCheck,
  CircleHelpIcon as LucideCircleHelp,
  CircleParkingIcon as LucideCircleParking,
  ClapperboardIcon as LucideClapperboard,
  Columns3Icon as LucideColumns3,
  CreditCardIcon as LucideCreditCard,
  DicesIcon as LucideDices,
  DropletsIcon as LucideDroplets,
  DumbbellIcon as LucideDumbbell,
  FerrisWheelIcon as LucideFerrisWheel,
  FileTextIcon as LucideFileText,
  FolderTreeIcon as LucideFolderTree,
  FuelIcon as LucideFuel,
  Gamepad2Icon as LucideGamepad2,
  GiftIcon as LucideGift,
  GitForkIcon as LucideGitFork,
  GlassesIcon as LucideGlasses,
  GraduationCapIcon as LucideGraduationCap,
  GripVerticalIcon as LucideGripVertical,
  HammerIcon as LucideHammer,
  HandCoinsIcon as LucideHandCoins,
  HandshakeIcon as LucideHandshake,
  HeartHandshakeIcon as LucideHeartHandshake,
  HeartPulseIcon as LucideHeartPulse,
  HomeIcon as LucideHome,
  InboxIcon as LucideInbox,
  InfoIcon as LucideInfo,
  KeyRoundIcon as LucideKeyRound,
  LandmarkIcon as LucideLandmark,
  LaptopIcon as LucideLaptop,
  Loader2Icon as LucideLoader2,
  LogOutIcon as LucideLogOut,
  type LucideIcon,
  type LucideProps,
  MenuIcon as LucideMenu,
  MinusIcon as LucideMinus,
  MonitorIcon as LucideMonitor,
  MoonIcon as LucideMoon,
  OctagonXIcon as LucideOctagonX,
  PackageIcon as LucidePackage,
  PawPrintIcon as LucidePawPrint,
  PercentIcon as LucidePercent,
  PiggyBankIcon as LucidePiggyBank,
  PillIcon as LucidePill,
  PlaneIcon as LucidePlane,
  PlugIcon as LucidePlug,
  PlusIcon as LucidePlus,
  ReceiptIcon as LucideReceipt,
  RepeatIcon as LucideRepeat,
  RouterIcon as LucideRouter,
  ScaleIcon as LucideScale,
  SchoolIcon as LucideSchool,
  ScissorsIcon as LucideScissors,
  SearchIcon as LucideSearch,
  SettingsIcon as LucideSettings,
  ShapesIcon as LucideShapes,
  ShieldIcon as LucideShield,
  ShirtIcon as LucideShirt,
  ShoppingBagIcon as LucideShoppingBag,
  ShoppingBasketIcon as LucideShoppingBasket,
  SmartphoneIcon as LucideSmartphone,
  SmileIcon as LucideSmile,
  SofaIcon as LucideSofa,
  StethoscopeIcon as LucideStethoscope,
  StoreIcon as LucideStore,
  SunIcon as LucideSun,
  TicketIcon as LucideTicket,
  TrainFrontIcon as LucideTrainFront,
  Trash2Icon as LucideTrash2,
  TrendingUpIcon as LucideTrendingUp,
  TriangleAlertIcon as LucideTriangleAlert,
  UmbrellaIcon as LucideUmbrella,
  Undo2Icon as LucideUndo2,
  UserIcon as LucideUser,
  UtensilsIcon as LucideUtensils,
  WalletIcon as LucideWallet,
  WarehouseIcon as LucideWarehouse,
  WashingMachineIcon as LucideWashingMachine,
  WifiIcon as LucideWifi,
  WineIcon as LucideWine,
  WrenchIcon as LucideWrench,
  XIcon as LucideX,
  ZapIcon as LucideZap,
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

export const ArmchairIcon = icon(LucideArmchair);
export const ArrowLeftRightIcon = icon(LucideArrowLeftRight);
export const BabyIcon = icon(LucideBaby);
export const BanknoteIcon = icon(LucideBanknote);
export const BedDoubleIcon = icon(LucideBedDouble);
export const BellIcon = icon(LucideBell);
export const BookOpenIcon = icon(LucideBookOpen);
export const BriefcaseIcon = icon(LucideBriefcase);
export const BusIcon = icon(LucideBus);
export const CalendarIcon = icon(LucideCalendar);
export const CarIcon = icon(LucideCar);
export const CarTaxiFrontIcon = icon(LucideCarTaxiFront);
export const ChartLineIcon = icon(LucideChartLine);
export const CheckIcon = icon(LucideCheck);
export const ChevronDownIcon = icon(LucideChevronDown);
export const ChevronLeftIcon = icon(LucideChevronLeft);
export const ChevronRightIcon = icon(LucideChevronRight);
export const ChevronUpIcon = icon(LucideChevronUp);
export const CircleCheckIcon = icon(LucideCircleCheck);
export const CircleHelpIcon = icon(LucideCircleHelp);
export const CircleParkingIcon = icon(LucideCircleParking);
export const ClapperboardIcon = icon(LucideClapperboard);
export const Columns3Icon = icon(LucideColumns3);
export const CreditCardIcon = icon(LucideCreditCard);
export const DicesIcon = icon(LucideDices);
export const DropletsIcon = icon(LucideDroplets);
export const DumbbellIcon = icon(LucideDumbbell);
export const FerrisWheelIcon = icon(LucideFerrisWheel);
export const FileTextIcon = icon(LucideFileText);
export const FolderTreeIcon = icon(LucideFolderTree);
export const FuelIcon = icon(LucideFuel);
export const Gamepad2Icon = icon(LucideGamepad2);
export const GiftIcon = icon(LucideGift);
export const GitForkIcon = icon(LucideGitFork);
export const GlassesIcon = icon(LucideGlasses);
export const GraduationCapIcon = icon(LucideGraduationCap);
export const GripVerticalIcon = icon(LucideGripVertical);
export const HammerIcon = icon(LucideHammer);
export const HandCoinsIcon = icon(LucideHandCoins);
export const HandshakeIcon = icon(LucideHandshake);
export const HeartHandshakeIcon = icon(LucideHeartHandshake);
export const HeartPulseIcon = icon(LucideHeartPulse);
export const HomeIcon = icon(LucideHome);
export const InboxIcon = icon(LucideInbox);
export const InfoIcon = icon(LucideInfo);
export const KeyRoundIcon = icon(LucideKeyRound);
export const LandmarkIcon = icon(LucideLandmark);
export const LaptopIcon = icon(LucideLaptop);
export const Loader2Icon = icon(LucideLoader2);
export const LogOutIcon = icon(LucideLogOut);
export const MenuIcon = icon(LucideMenu);
export const MinusIcon = icon(LucideMinus);
export const MonitorIcon = icon(LucideMonitor);
export const MoonIcon = icon(LucideMoon);
export const OctagonXIcon = icon(LucideOctagonX);
export const PackageIcon = icon(LucidePackage);
export const PawPrintIcon = icon(LucidePawPrint);
export const PercentIcon = icon(LucidePercent);
export const PiggyBankIcon = icon(LucidePiggyBank);
export const PillIcon = icon(LucidePill);
export const PlaneIcon = icon(LucidePlane);
export const PlugIcon = icon(LucidePlug);
export const PlusIcon = icon(LucidePlus);
export const ReceiptIcon = icon(LucideReceipt);
export const RepeatIcon = icon(LucideRepeat);
export const RouterIcon = icon(LucideRouter);
export const ScaleIcon = icon(LucideScale);
export const SchoolIcon = icon(LucideSchool);
export const ScissorsIcon = icon(LucideScissors);
export const SearchIcon = icon(LucideSearch);
export const SettingsIcon = icon(LucideSettings);
export const ShapesIcon = icon(LucideShapes);
export const ShieldIcon = icon(LucideShield);
export const ShirtIcon = icon(LucideShirt);
export const ShoppingBagIcon = icon(LucideShoppingBag);
export const ShoppingBasketIcon = icon(LucideShoppingBasket);
export const SmartphoneIcon = icon(LucideSmartphone);
export const SmileIcon = icon(LucideSmile);
export const SofaIcon = icon(LucideSofa);
export const StethoscopeIcon = icon(LucideStethoscope);
export const StoreIcon = icon(LucideStore);
export const SunIcon = icon(LucideSun);
export const TicketIcon = icon(LucideTicket);
export const TrainFrontIcon = icon(LucideTrainFront);
export const Trash2Icon = icon(LucideTrash2);
export const TrendingUpIcon = icon(LucideTrendingUp);
export const TriangleAlertIcon = icon(LucideTriangleAlert);
export const UmbrellaIcon = icon(LucideUmbrella);
export const Undo2Icon = icon(LucideUndo2);
export const UserIcon = icon(LucideUser);
export const UtensilsIcon = icon(LucideUtensils);
export const WalletIcon = icon(LucideWallet);
export const WarehouseIcon = icon(LucideWarehouse);
export const WashingMachineIcon = icon(LucideWashingMachine);
export const WifiIcon = icon(LucideWifi);
export const WineIcon = icon(LucideWine);
export const WrenchIcon = icon(LucideWrench);
export const XIcon = icon(LucideX);
export const ZapIcon = icon(LucideZap);
