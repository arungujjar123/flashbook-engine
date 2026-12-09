const ITEMS = [
  { label: 'Premium', className: 'bg-violet-500' },
  { label: 'Gold', className: 'bg-amber-500' },
  { label: 'Silver', className: 'bg-sky-500' },
  { label: 'Held', className: 'bg-white ring-2 ring-white/60' },
  { label: 'Booked', className: 'bg-slate-700' },
  { label: 'Selected / yours', className: 'bg-emerald-400 ring-2 ring-emerald-200' },
];

export function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-300">
      {ITEMS.map((item) => (
        <li key={item.label} className="flex items-center gap-2">
          <span className={`inline-block h-3.5 w-3.5 rounded-sm ${item.className}`} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
