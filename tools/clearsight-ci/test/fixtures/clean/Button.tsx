import React from 'react';
type Props<T> = { label: string; onPress: () => void; icon?: T };
export const IconButton = <T,>({ label, onPress }: Props<T>) => (
  <button type="button" aria-label={label} onClick={onPress}>
    <svg aria-hidden="true" width="24" height="24"><path d="M0 0h24v24H0z" /></svg>
  </button>
);
export function List({ rows }: { rows: string[] }) {
  if (rows.length < 1) return null;
  return <ul>{rows.map((r) => <li key={r}><a href={`/item/${r}`}>{r}</a></li>)}</ul>;
}
