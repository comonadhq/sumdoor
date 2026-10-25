import {
  CheckIcon as LucideCheck,
  ChevronDownIcon as LucideChevronDown,
  ChevronRightIcon as LucideChevronRight,
  ChevronUpIcon as LucideChevronUp,
  CircleIcon as LucideCircle,
  CircleCheckIcon as LucideCircleCheck,
  type LucideIcon,
  InfoIcon as LucideInfo,
  Loader2Icon as LucideLoader2,
  OctagonXIcon as LucideOctagonX,
  type LucideProps,
  SearchIcon as LucideSearch,
  TriangleAlertIcon as LucideTriangleAlert,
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

export const CheckIcon = icon(LucideCheck);
export const ChevronDownIcon = icon(LucideChevronDown);
export const ChevronRightIcon = icon(LucideChevronRight);
export const ChevronUpIcon = icon(LucideChevronUp);
export const CircleCheckIcon = icon(LucideCircleCheck);
export const CircleIcon = icon(LucideCircle);
export const InfoIcon = icon(LucideInfo);
export const Loader2Icon = icon(LucideLoader2);
export const OctagonXIcon = icon(LucideOctagonX);
export const SearchIcon = icon(LucideSearch);
export const TriangleAlertIcon = icon(LucideTriangleAlert);
export const XIcon = icon(LucideX);
