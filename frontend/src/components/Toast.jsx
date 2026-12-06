import React from 'react';

export function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className={`toast ${toast.type || ''}`}
    >
      {toast.message}
    </div>
  );
}
