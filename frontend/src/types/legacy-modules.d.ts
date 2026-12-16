declare module '../api/client.js' {
  import type { Order, StoreProfile, UserSession } from '../types/domain';

  export function getApiOrigin(): string;
  export function resolveAssetUrl(url?: string | null): string;
  export function getAdminToken(): string;
  export function setAdminToken(token: string): void;

  export const api: {
    getPublicStoreProfile: () => Promise<{ profile?: StoreProfile }>;
    login: (
      email: string,
      password: string
    ) => Promise<{ token: string; user: UserSession }>;
    logout: () => Promise<{ ok?: boolean }>;
    getMe: () => Promise<{ user: UserSession }>;
    getOrders: (status?: string) => Promise<{ orders?: Order[] }>;
    updateOrderStatus: (id: number, status: string) => Promise<{ order?: Order }>;
    [key: string]: (...args: any[]) => Promise<any>;
  };
}

declare module '../utils/format.js' {
  export function formatBRL(value: number | string | null | undefined): string;
  export function formatDateTime(value: string | null | undefined): string;
  export const ORDER_STATUS_META: Record<
    string,
    { label: string; color: string }
  >;
  export const SUGGESTION_TYPE_META: Record<
    string,
    { label: string; color: string }
  >;
}

declare module '../utils/storeThemes.js' {
  import type { StoreProfile } from '../types/domain';

  export const DEFAULT_STORE_PROFILE: StoreProfile;
  export const STORE_TYPE_META: Record<string, Record<string, string>>;
  export const THEME_PRESETS: Record<string, unknown>;
  export const THEME_RADIUS_OPTIONS: Record<string, unknown>;
  export const THEME_FONT_OPTIONS: Record<string, unknown>;
  export function applyStoreTheme(profile?: StoreProfile): void;
}

declare module '../components/Icons.jsx' {
  import type { ComponentType } from 'react';

  export interface IconProps {
    size?: number;
    className?: string;
  }

  export const SearchIcon: ComponentType<IconProps>;
  export const BagIcon: ComponentType<IconProps>;
  export const MapPinIcon: ComponentType<IconProps>;
  export const PlusIcon: ComponentType<IconProps>;
  export const MinusIcon: ComponentType<IconProps>;
  export const TrashIcon: ComponentType<IconProps>;
  export const CloseIcon: ComponentType<IconProps>;
  export const CheckIcon: ComponentType<IconProps>;
  export const ChevronLeftIcon: ComponentType<IconProps>;
  export const ChevronRightIcon: ComponentType<IconProps>;
  export const CopyIcon: ComponentType<IconProps>;
  export const RefreshIcon: ComponentType<IconProps>;
  export const ExternalLinkIcon: ComponentType<IconProps>;
  export const CameraIcon: ComponentType<IconProps>;
  export const ReceiptIcon: ComponentType<IconProps>;
  export const PackageIcon: ComponentType<IconProps>;
  export const CakeIcon: ComponentType<IconProps>;
  export const TagIcon: ComponentType<IconProps>;
  export const TicketIcon: ComponentType<IconProps>;
  export const QrCodeIcon: ComponentType<IconProps>;
  export const CreditCardIcon: ComponentType<IconProps>;
  export const BanknoteIcon: ComponentType<IconProps>;
  export const SparkleIcon: ComponentType<IconProps>;
  export const LinkIcon: ComponentType<IconProps>;
  export const AlertTriangleIcon: ComponentType<IconProps>;
  export const PaletteIcon: ComponentType<IconProps>;
  export const MenuIcon: ComponentType<IconProps>;
  export const PatisserieMark: ComponentType<IconProps>;
}
