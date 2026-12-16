export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="border border-dashed border-gray-300 rounded-lg p-10 text-center bg-white">
      <p className="text-sm font-medium text-gray-900">{title}</p>
      {hint && <p className="text-sm text-gray-500 mt-1">{hint}</p>}
    </div>
  );
}
