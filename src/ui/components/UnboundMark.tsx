import React from 'react';

export const UnboundMark: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <img
    src="/icons/app-icon.png"
    alt="未完 Unbound"
    width={size}
    height={size}
    style={{
      width: size,
      height: size,
      borderRadius: Math.round(size * 0.24),
      border: '1px solid var(--ub-border-subtle)',
      objectFit: 'cover',
      flexShrink: 0,
      display: 'block',
    }}
  />
);
