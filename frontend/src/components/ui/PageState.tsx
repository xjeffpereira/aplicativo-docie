import type { ReactNode } from 'react';
import { AlertTriangleIcon, PackageIcon, RefreshIcon } from '../Icons.jsx';
import { Button } from './Button';

export interface LoadingStateProps {
  title?: string;
  description?: string;
  rows?: number;
}

export function LoadingState({
  title = 'Carregando informações...',
  description,
  rows = 3,
}: LoadingStateProps) {
  return (
    <div className="ui-state" role="status" aria-live="polite">
      <p className="ui-state-title">{title}</p>
      {description && <p className="ui-state-desc">{description}</p>}
      <div className="ui-skeleton-list" aria-hidden="true">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="ui-skeleton-line"
            style={{ width: idx === rows - 1 ? '68%' : '100%' }}
          />
        ))}
      </div>
    </div>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: EmptyStateProps) {
  return (
    <div className="ui-state">
      <div className="ui-state-icon" aria-hidden="true">
        {icon || <PackageIcon size={22} />}
      </div>
      <p className="ui-state-title">{title}</p>
      {description && <p className="ui-state-desc">{description}</p>}
      {action && <div>{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function ErrorState({
  title = 'Não foi possível carregar',
  message,
  onRetry,
  retryLabel = 'Tentar novamente',
}: ErrorStateProps) {
  return (
    <div className="ui-state ui-state-error" role="alert">
      <div className="ui-state-icon" aria-hidden="true">
        <AlertTriangleIcon size={22} />
      </div>
      <p className="ui-state-title">{title}</p>
      <p className="ui-state-desc">{message}</p>
      {onRetry && (
        <Button
          variant="secondary"
          leftIcon={<RefreshIcon size={15} />}
          onClick={onRetry}
        >
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export type BannerTone = 'info' | 'success' | 'warning' | 'error';

export interface StatusBannerProps {
  tone?: BannerTone;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function StatusBanner({
  tone = 'info',
  children,
  action,
  className = '',
}: StatusBannerProps) {
  return (
    <div
      className={`ui-banner ui-banner-${tone} ${className}`.trim()}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <div>{children}</div>
      {action && <div>{action}</div>}
    </div>
  );
}
