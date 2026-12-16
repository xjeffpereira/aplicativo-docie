import type { ReactNode } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { EmptyState } from './PageState';

export interface DataColumn<T> {
  key: string;
  header: string;
  cardLabel?: string;
  cell: (item: T) => ReactNode;
  hideOnCard?: boolean;
  isTitle?: boolean;
  isActions?: boolean;
  align?: 'left' | 'right' | 'center';
}

export interface ResponsiveDataViewProps<T> {
  items: T[];
  keyExtractor: (item: T) => string | number;
  columns: DataColumn<T>[];
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  caption?: string;
}

export function ResponsiveDataView<T>({
  items,
  keyExtractor,
  columns,
  emptyTitle = 'Nenhum registro encontrado',
  emptyDescription,
  emptyAction,
  caption,
}: ResponsiveDataViewProps<T>) {
  const isDesktop = useMediaQuery('(min-width: 768px)');

  if (!items || items.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  const titleColumn = columns.find((c) => c.isTitle);
  const actionsColumn = columns.find((c) => c.isActions);
  const detailColumns = columns.filter(
    (c) => !c.isTitle && !c.isActions && !c.hideOnCard
  );

  return (
    <div className="ui-data-view">
      {isDesktop ? (
        <div className="ui-data-table-wrap">
          <table>
            {caption && <caption className="muted">{caption}</caption>}
            <thead>
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    style={col.align ? { textAlign: col.align } : undefined}
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const itemKey = keyExtractor(item);
                return (
                  <tr key={itemKey}>
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        style={col.align ? { textAlign: col.align } : undefined}
                      >
                        {col.cell(item)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ui-data-cards">
          {items.map((item) => {
            const itemKey = keyExtractor(item);
            return (
              <article key={itemKey} className="ui-data-card">
                {titleColumn && (
                  <div className="ui-data-card-title">{titleColumn.cell(item)}</div>
                )}

                <div className="ui-data-card-rows">
                  {detailColumns.map((col) => (
                    <div key={col.key} className="ui-data-card-row">
                      <span className="ui-data-card-label">
                        {col.cardLabel || col.header}
                      </span>
                      <div className="ui-data-card-value">{col.cell(item)}</div>
                    </div>
                  ))}
                </div>

                {actionsColumn && (
                  <div className="ui-data-card-actions">
                    {actionsColumn.cell(item)}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
