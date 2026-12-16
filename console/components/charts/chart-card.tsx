import { Card, CardContent } from '@/components/ui/card';

/** The frame every chart sits in: a title, one line saying what the figure is and how it is counted, then the chart. */
export function ChartCard({ title, note, className, children }: { title: string; note?: string; className?: string; children: React.ReactNode }) {
  return (
    <Card className={className}>
      <CardContent className="p-5">
        <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
        {note && <p className="text-xs text-gray-500 mt-0.5 mb-3">{note}</p>}
        {!note && <div className="mb-3" />}
        {children}
      </CardContent>
    </Card>
  );
}
