// A plain GET form: filters live in the URL, so a filtered view can be bookmarked or shared. Server component, no JavaScript needed.
export interface Field { name: string; label: string; options?: string[]; type?: 'text' | 'date' }

export function FilterForm({ fields, values }: { fields: Field[]; values: Record<string, string | undefined> }) {
  return (
    <form method="get" className="flex flex-wrap items-end gap-3 mb-4">
      {fields.map(f => (
        <label key={f.name} className="text-xs text-gray-600 flex flex-col gap-1">
          {f.label}
          {f.options ? (
            <select name={f.name} defaultValue={values[f.name] ?? ''} className="h-9 rounded-lg border border-gray-300 px-2 text-sm">
              <option value="">All</option>
              {f.options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : (
            <input name={f.name} type={f.type ?? 'text'} defaultValue={values[f.name] ?? ''} className="h-9 rounded-lg border border-gray-300 px-2 text-sm" />
          )}
        </label>
      ))}
      <button type="submit" className="h-9 rounded-lg border border-gray-300 bg-white px-4 text-sm hover:bg-gray-50">Filter</button>
      <a href="?" className="h-9 inline-flex items-center text-sm text-gray-500 hover:underline">Clear</a>
    </form>
  );
}
