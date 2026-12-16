import type { HTMLAttributes, ReactNode } from 'react';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  variant?: 'default' | 'subtle';
  as?: 'section' | 'article' | 'div';
  children: ReactNode;
}

export function Card({
  title,
  subtitle,
  actions,
  variant = 'default',
  as = 'section',
  className = '',
  children,
  ...rest
}: CardProps) {
  const Tag = as;
  const classes = [
    'ui-card',
    variant === 'subtle' ? 'ui-card-subtle' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const hasHeader = Boolean(title || subtitle || actions);

  return (
    <Tag className={classes} {...rest}>
      {hasHeader && (
        <div className="ui-card-header">
          <div>
            {title && <h2 className="ui-card-title">{title}</h2>}
            {subtitle && <p className="ui-card-subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="ui-card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  );
}
