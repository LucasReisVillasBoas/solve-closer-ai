export function Icon({ name }: { name: string }) {
  if (name === 'governance') return <svg aria-hidden="true" viewBox="0 0 24 24">
    <path d="M12 3 4 6v6c0 4 3.5 7.2 8 9 4.5-1.8 8-5 8-9V6z"/><path d="m8.5 12 2.3 2.3 4.7-5"/>
  </svg>;
  if (name === 'settings') return <svg aria-hidden="true" viewBox="0 0 24 24">
    <path d="M3 6h10m4 0h4M3 12h3m4 0h11M3 18h8m4 0h6" />
    <circle cx="15" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="13" cy="18" r="2" />
  </svg>;
  return <svg aria-hidden="true"><use href={'#i-' + name} /></svg>;
}
