import { Card, CardContent } from '@/components/ui/card'
import { Loader } from '~/components/Loader'
import { SESSION_TYPE_COLORS } from '@/lib/session-types'
import type { AbsenceResult, AbsenceUnit } from '@/lib/absence'

const num = (n: number) => n.toLocaleString('ar-EG')
const pct = (n: number) => `${num(n)}٪`

interface AbsenceSummaryProps {
  /** null while loading */
  absence: AbsenceResult | null
  missedUnits: AbsenceUnit[]
  monthName: string
  /** Formats a day for a chip, e.g. "خميس ٥" */
  chipDate: (day: string) => string
}

// The month's absence, for the month shown in the calendar. Rules: lib/absence.ts
export function AbsenceSummary({ absence, missedUnits, monthName, chipDate }: AbsenceSummaryProps) {
  return (
    <Card>
      <CardContent className="p-6">
        <div className="flex items-baseline justify-between mb-4">
          <h2 className="text-2xl font-bold text-foreground">📊 نسبة الغياب</h2>
          <span className="text-sm text-muted-foreground">{monthName}</span>
        </div>
        {absence === null ? (
          <div className="flex justify-center py-6">
            <Loader />
          </div>
        ) : absence.rate === null ? (
          <p className="text-center py-6 text-muted-foreground">لا توجد أيام محسوبة في هذا الشهر</p>
        ) : (
          <Breakdown absence={absence} missedUnits={missedUnits} chipDate={chipDate} />
        )}
      </CardContent>
    </Card>
  )
}

function Breakdown({
  absence,
  missedUnits,
  chipDate,
}: {
  absence: AbsenceResult
  missedUnits: AbsenceUnit[]
  chipDate: (day: string) => string
}) {
  // Every number here is out of the same required days. Percentages are
  // rounded so the three parts add up to 100٪.
  const compensated = absence.compensatedDays
  const onTime = absence.present - compensated
  const absentPct = Math.round(absence.rate! * 100)
  const compensatedPct = Math.round((compensated / absence.required) * 100)
  const onTimePct = 100 - absentPct - compensatedPct
  const parts = [
    { label: 'في الوقت', count: onTime, pct: onTimePct, dot: 'bg-green-600', text: 'text-green-600' },
    { label: 'تعويض', count: compensated, pct: compensatedPct, dot: 'bg-yellow-500', text: 'text-yellow-600' },
    { label: 'غياب', count: absence.absent, pct: absentPct, dot: 'bg-destructive/70', text: 'text-destructive' },
  ]

  return (
    <div className="space-y-5">
      {/* Headline */}
      <div className="text-center">
        <div className="text-5xl font-black text-destructive">{pct(absentPct)}</div>
        <div className="mt-1 text-muted-foreground">
          غابت {num(absence.absent)} من {num(absence.required)}
        </div>
      </div>

      {/* في الوقت + تعويض + غياب = كل الأيام المحسوبة */}
      <div>
        <div
          className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
          role="img"
          aria-label={parts.map((p) => `${p.label} ${pct(p.pct)}`).join('، ')}
        >
          {parts.map((p) => (
            <div key={p.label} className={p.dot} style={{ width: `${p.pct}%` }} />
          ))}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {parts.map((p) => (
            <div key={p.label} className="rounded-lg border p-2 text-center">
              <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                <span className={`h-2.5 w-2.5 rounded-full ${p.dot}`} />
                {p.label}
              </div>
              <div className={`text-2xl font-black ${p.text}`}>{num(p.count)}</div>
              <div className="text-xs text-muted-foreground">{pct(p.pct)}</div>
            </div>
          ))}
        </div>
        {absence.excusedDays.length > 0 && (
          <p className="mt-2 text-center text-xs text-muted-foreground">
            غياب بعذر: {num(absence.excusedDays.length)} (لا يُحسب في النسبة)
          </p>
        )}
      </div>

      {missedUnits.length > 0 && (
        <ChipList title="أيام الغياب" count={missedUnits.length}>
          {missedUnits.map((u) =>
            u.kind === 'exam' ? (
              <li
                key={u.days.join(',')}
                className={`rounded-md px-2 leading-7 text-white font-medium ${SESSION_TYPE_COLORS['اختبار']}`}
              >
                {u.name ?? 'اختبار'}: {u.days.map(chipDate).join(' أو ')}
              </li>
            ) : (
              <li key={u.days[0]} className="rounded-md border bg-muted/40 px-2 leading-7">
                {chipDate(u.days[0])}
              </li>
            )
          )}
        </ChipList>
      )}

      {absence.excusedDays.length > 0 && (
        <ChipList title="غياب بعذر" count={absence.excusedDays.length}>
          {absence.excusedDays.map((d) => (
            <li key={d} className="rounded-md px-2 leading-7 text-white font-medium bg-sky-600">
              {chipDate(d)}
            </li>
          ))}
        </ChipList>
      )}

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer select-none">كيف تُحسب؟</summary>
        <p className="mt-2">
          كل يوم قبل اليوم يُحسب، ويوم المشاركة هو يوم منشور الحلقة. يحضر اليوم بتسميع أو اختبار أو تعويض عنه، والغياب
          بعذر لا يُحسب. الاختبار يُحسب مرة واحدة ولو امتد عدة أيام، ويكفي أن تختبر في أحد أيامه، ولا يُحسب إلا بعد انتهاء
          آخر أيامه. الاختبار الذي اختبرته يُحسب حضورًا في الوقت.
        </p>
      </details>
    </div>
  )
}

function ChipList({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="font-bold mb-2">
        {title} ({num(count)})
      </h3>
      <ul className="flex flex-wrap gap-1.5 text-sm">{children}</ul>
    </div>
  )
}
