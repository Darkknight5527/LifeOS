import { useState } from "react";
import { useFinance } from "./FinanceContext.jsx";
import { useMonthStats, useNowTotals } from "./stats.js";
import { BUCKETS, amountError, daysInMonth, dayHeading, formatMoney, greeting, monthLabel, toAmount, weekRangeLabel } from "./lib";
import { BucketBadge, FinCard, GhostButton, Icon, Money, MoneyField, PrimaryButton, ProgressBar, Tile } from "./fin-ui.jsx";
import ExpenseRow from "./ExpenseRow.jsx";
import SalarySheet from "./SalarySheet.jsx";
import CreditCard from "./CreditCard.jsx";

export default function HomeTab({ month: viewMonth, onMonth, onEdit, onGoTo, onReceived }) {
  const { currentMonth: thisMonth, previousRecord, setSalary, ratio, expenses: allExpenses, prevMonthKey } = useFinance();
  // The month on show: this month, or an earlier one picked in the header.
  const currentMonth = viewMonth || thisMonth;
  const past = currentMonth < thisMonth;
  const expenses = past ? allExpenses.filter((t) => (t.date || "").slice(0, 7) === currentMonth) : allExpenses;
  const stats = useMonthStats(currentMonth);
  const last = useMonthStats(prevMonthKey(currentMonth));
  const now = useNowTotals();
  const [salaryInput, setSalaryInput] = useState("");
  const [salaryOpen, setSalaryOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const hasSalary = stats.salary > 0;
  const prev = previousRecord(currentMonth);
  const remaining = stats.left; // salary + money received − spent
  const daysLeft = daysInMonth(currentMonth) - new Date().getDate() + 1;
  // What's left for Needs + Wants together (plus money received), spread over
  // the remaining days. Overspending one bucket eats into the other; savings
  // are not for spending.
  const spendable = hasSalary
    ? Math.max(0, stats.alloc.needs + stats.alloc.wants + stats.received - stats.spent.needs - stats.spent.wants)
    : 0;
  const perDay = daysLeft > 0 ? spendable / daysLeft : 0;

  const salaryError = amountError(salaryInput, { label: "salary" });
  async function submitSalary(value) {
    const n = Math.round(toAmount(value));
    if (saving || !(n > 0) || amountError(String(value), { label: "salary" })) return;
    setSaving(true);
    const ok = await setSalary(currentMonth, n);
    setSaving(false);
    if (ok) setSalaryInput("");
  }

  return (
    // Phones: one column. Laptops: 2–3 columns so the whole overview fits on screen.
    <div className="grid grid-cols-1 items-start gap-5 lg:gap-4 lg:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
      <div className="space-y-5 lg:space-y-4">
      {/* Hero */}
      <section className="relative animate-fade-up overflow-hidden rounded-[28px] bg-gradient-to-br from-[#f0802f] via-[#e0661d] to-[#c24a0b] p-6 shadow-glow sm:p-7">
        <div className="pointer-events-none absolute -right-14 -top-16 h-56 w-56 rounded-full bg-white/10" />
        <div className="pointer-events-none absolute -bottom-20 right-24 h-40 w-40 rounded-full bg-white/[0.06]" />
        <div className="relative">
          <div className="text-[16px] font-semibold text-white/90">{past ? `${monthLabel(currentMonth)} · past month` : greeting()}</div>
          {past && hasSalary ? (
            <>
              <div className="mt-1 text-[15px] text-white/85">In your bank from {monthLabel(currentMonth, { short: true })}</div>
              <div className="text-[40px] font-extrabold leading-tight tracking-tight sm:text-[46px]">
                {stats.left < 0 ? "−" : ""}<Money value={Math.abs(stats.left)} />
              </div>
              <div className="mt-1 text-[15px] text-white/90">
                {formatMoney(stats.salary)} salary{stats.received > 0 && <> + {formatMoney(stats.received)} received</>} − {formatMoney(stats.total)} paid out
              </div>
              {stats.left < 0 && <div className="mt-1 text-[13.5px] text-white/80">The extra {formatMoney(-stats.left)} came from money you already had.</div>}
              <button onClick={() => onMonth?.(thisMonth)} className="mt-4 inline-flex items-center gap-2 rounded-full bg-black/15 px-3.5 py-1.5 text-[14px] font-semibold backdrop-blur-sm hover:bg-black/25">
                Back to {monthLabel(thisMonth, { short: true })} <Icon name="right" size={15} stroke={2.4} />
              </button>
            </>
          ) : past ? (
            <>
              <div className="mt-1 text-[30px] font-extrabold leading-tight sm:text-[34px]">No salary set</div>
              <div className="mt-2 text-[16px] text-white/90">Set {monthLabel(currentMonth, { short: true })}'s salary below to see what was left.</div>
              <button onClick={() => onMonth?.(thisMonth)} className="mt-4 inline-flex items-center gap-2 rounded-full bg-black/15 px-3.5 py-1.5 text-[14px] font-semibold backdrop-blur-sm hover:bg-black/25">
                Back to {monthLabel(thisMonth, { short: true })} <Icon name="right" size={15} stroke={2.4} />
              </button>
            </>
          ) : hasSalary ? (
            <>
              <div className="mt-1 text-[15px] text-white/85">Left this month</div>
              <div className="text-[40px] font-extrabold leading-tight tracking-tight sm:text-[46px]">
                <Money value={remaining} />
              </div>
              <div className="mt-1 text-[15px] text-white/90">
                of {formatMoney(stats.salary)}
                {stats.received > 0 && <> + {formatMoney(stats.received)} received</>} · {daysLeft} day{daysLeft === 1 ? "" : "s"} to go
              </div>
              <div className="mt-4 inline-flex items-center gap-2 rounded-full bg-black/15 px-3.5 py-1.5 text-[14px] font-semibold backdrop-blur-sm">
                <Icon name="sparkle" size={16} />
                You can spend about {formatMoney(Math.floor(perDay))}/day on needs & wants
              </div>
            </>
          ) : (
            <>
              <div className="mt-1 text-[30px] font-extrabold leading-tight sm:text-[34px]">Welcome to Finances</div>
              <div className="mt-2 text-[16px] text-white/90">Set your salary below to get started.</div>
            </>
          )}
        </div>
      </section>

      {/* Salary */}
      <FinCard title="Monthly salary" delay={40} action={hasSalary && (
        <button onClick={() => setSalaryOpen(true)} className="flex items-center gap-1.5 rounded-xl bg-fin-tile px-3 py-1.5 text-[14px] font-semibold text-white/90 transition hover:bg-[#30303a]">
          <Icon name="edit" size={15} /> Edit
        </button>
      )}>
        {hasSalary ? (
          <div>
            <div className="text-[14px] text-fin-muted">Take-home · {monthLabel(currentMonth)}</div>
            <div className="mt-1 text-[32px] font-extrabold tracking-tight"><Money value={stats.salary} /></div>
            {/* Split bar */}
            <div className="mt-4 flex h-3 gap-[2px] overflow-hidden rounded-full">
              {BUCKETS.map((b) => (
                <div key={b.id} className="h-full transition-all duration-700" style={{ width: `${(stats.alloc[b.id] / stats.salary) * 100}%`, background: b.color }} />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[14px] text-fin-muted">
              {BUCKETS.map((b) => (
                <span key={b.id} className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ background: b.color }} />
                  {b.label} <span className="tabular font-semibold text-white">{formatMoney(stats.alloc[b.id])}</span>
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div>
            <div className="text-[16px] font-medium text-white/80">Enter your monthly take-home to begin</div>
            <div className="mt-3 flex gap-3">
              <div className="min-w-0 flex-1">
                <MoneyField label="Monthly take-home salary" value={salaryInput} onChange={setSalaryInput} placeholder="e.g. 60000" onEnter={() => submitSalary(salaryInput)} error={salaryError} />
              </div>
              <PrimaryButton className="self-start" onClick={() => submitSalary(salaryInput)} disabled={saving || !(toAmount(salaryInput) > 0) || Boolean(salaryError)}>{saving ? "…" : "Set"}</PrimaryButton>
            </div>
            {prev && (
              <GhostButton className="mt-3 w-full !py-2.5 text-[15px]" disabled={saving} onClick={() => submitSalary(prev.salary)}>
                Same as {monthLabel(prev.month, { short: true })} · {formatMoney(prev.salary)}
              </GhostButton>
            )}
            <p className="mt-3 text-[15px] leading-relaxed text-fin-muted">
              We'll split it {ratio.needs}% Needs · {ratio.wants}% Wants · {ratio.savings}% Savings — you can change the ratio or the exact amounts anytime in Settings.
            </p>
          </div>
        )}
      </FinCard>

      </div>
      <div className="space-y-5 lg:space-y-4">
      {/* Remaining per bucket */}
      {hasSalary && (
        <FinCard title={past ? `Remaining · ${monthLabel(currentMonth, { short: true })}` : "Remaining · this month"} delay={80}>
          <div className="space-y-2">
            {BUCKETS.map((b) => {
              const alloc = stats.alloc[b.id];
              const spent = stats.spent[b.id];
              const left = Math.round((alloc - spent) * 100) / 100;
              const pct = alloc > 0 ? Math.round((spent / alloc) * 100) : 0;
              return (
                <button key={b.id} onClick={() => onGoTo("expenses", { bucket: b.id, ...(past ? { month: currentMonth } : {}) })} className="w-full rounded-2xl p-2 text-left transition hover:bg-fin-tile/60">
                  <div className="flex items-center gap-3">
                    <BucketBadge bucket={b} size={42} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[16px] font-semibold">{b.label}</span>
                        <span className={`tabular text-[17px] font-bold ${left < 0 ? "text-fin-danger" : ""}`}>
                          {left < 0 ? `Over by ${formatMoney(-left)}` : <><Money value={left} /> <span className="text-[13px] font-medium text-fin-muted">left</span></>}
                        </span>
                      </div>
                      <div className="mt-0.5 flex justify-between text-[13px] text-fin-muted">
                        <span className="tabular">{formatMoney(spent)} of {formatMoney(alloc)}</span>
                        <span className="tabular">{pct}% used</span>
                      </div>
                    </div>
                  </div>
                  <ProgressBar className="ml-[54px] mt-2" value={spent} max={alloc} color={b.color} />
                </button>
              );
            })}
          </div>
        </FinCard>
      )}

      {/* Spending */}
      <FinCard title="Spending" delay={120}>
        <div className="grid grid-cols-3 gap-3">
          {(past
            ? [
                ["Needs", stats.spent.needs],
                ["Wants", stats.spent.wants],
                [monthLabel(currentMonth, { short: true }), stats.total],
              ]
            : [
                ["Today", now.today],
                ["This week", now.week],
                ["This month", now.month],
              ]
          ).map(([label, v]) => (
            <Tile key={label} className="flex flex-col text-center lg:!px-2">
              {/* label grows so the amounts line up even when a label wraps */}
              <div className="flex flex-1 items-center justify-center text-[12px] font-semibold uppercase tracking-[0.06em] text-fin-muted sm:text-[13px]">{label}</div>
              <div className="mt-1 whitespace-nowrap text-[20px] font-extrabold sm:text-[24px] lg:text-[clamp(16px,1.35vw,24px)]"><Money value={v} compact={v >= 100000} /></div>
            </Tile>
          ))}
        </div>
        <div className="mt-3 text-[14px] text-fin-muted">
          {past ? `${stats.list.length} expense${stats.list.length === 1 ? "" : "s"} · about ${formatMoney(Math.round(stats.total / daysInMonth(currentMonth)))}/day` : `This week: ${weekRangeLabel(now.weekStart)}`}
        </div>
      </FinCard>

      </div>
      <div className="space-y-5 lg:col-span-2 xl:col-span-1 xl:flex xl:min-h-[calc(100dvh-98px)] xl:flex-col xl:space-y-0 xl:gap-4">
      {/* Fills the screen when there's room; grows (and the page scrolls) when the cards need more. */}
      {/* Money received — smaller than expenses: slim rows, latest two */}
      <FinCard
        title="Money received"
        delay={140}
        className="!py-4"
        action={
          <button onClick={onReceived} className="flex items-center gap-1.5 rounded-xl bg-fin-savings/15 px-3 py-1.5 text-[13.5px] font-semibold text-fin-savings transition hover:bg-fin-savings/25" title="Add money received (R)">
            <Icon name="plus" size={14} stroke={2.6} /> Add
          </button>
        }
      >
        {stats.receivedList.length ? (
          <>
            <div className="-mt-1 flex items-baseline justify-between gap-3">
              <span className="tabular text-[24px] font-extrabold text-fin-savings">+<Money value={stats.received} /></span>
              <span className="text-[12.5px] text-fin-muted">{past ? monthLabel(currentMonth, { short: true }) : "this month"} · {stats.receivedList.length} entr{stats.receivedList.length === 1 ? "y" : "ies"}</span>
            </div>
            <div className="mt-1.5 space-y-0.5">
              {stats.receivedList.slice(0, 2).map((t) => (
                <button key={t._id} onClick={() => onEdit(t)} className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-fin-tile/70">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-fin-savings" />
                  <span className="min-w-0 flex-1 truncate text-[14px]">
                    <span className="font-semibold">{t.category}</span>
                    <span className="text-fin-muted"> · {dayHeading(t.date)}{t.note ? ` · ${t.note}` : ""}</span>
                  </span>
                  <span className="tabular shrink-0 text-[14px] font-bold text-fin-savings">+{formatMoney(t.amount)}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="text-[14px] text-fin-muted">Cashback, refunds or a loan someone paid back? Add it here and it counts towards what's left.</div>
        )}
      </FinCard>
      {/* Last month leftover */}
      {last.salary > 0 && (
        <FinCard title="In bank from last month" delay={160}>
          <div className="flex items-end justify-between gap-4">
            <div>
              <div className="text-[14px] text-fin-muted">{monthLabel(last.rec.month)}</div>
              <div className={`mt-1 text-[30px] font-extrabold ${last.left < 0 ? "text-fin-danger" : "text-fin-savings"}`}>
                <Money value={last.left} />
              </div>
            </div>
            <div className="text-right text-[14px] text-fin-muted">
              {formatMoney(last.salary + last.received)} in
              <br />− {formatMoney(last.total)} paid out
            </div>
          </div>
        </FinCard>
      )}

      {!past && <CreditCard onGoTo={onGoTo} delay={180} />}

      {/* Recent */}
      <FinCard
        title={past ? `Expenses · ${monthLabel(currentMonth, { short: true })}` : "Recent expenses"}
        delay={200}
        className="xl:flex xl:min-h-0 xl:flex-1 xl:flex-col"
        action={expenses.length > 0 && (
          <button onClick={() => onGoTo("expenses", past ? { month: currentMonth } : {})} className="text-[14px] font-semibold text-fin-accent hover:brightness-125">See all</button>
        )}
      >
        {expenses.length ? (
          <div className="fin-scroll -mx-2 xl:max-h-[60vh] xl:overflow-y-auto">
            {(past ? expenses : expenses.slice(0, 5)).map((t) => (
              <ExpenseRow key={t._id} tx={t} onClick={() => onEdit(t)} showDate dateLabel={dayHeading(t.date)} />
            ))}
          </div>
        ) : (
          <div className="py-4 text-center text-[15px] text-fin-muted">{past ? `Nothing logged in ${monthLabel(currentMonth, { short: true })}. Tap + to add — it's dated ${monthLabel(currentMonth, { short: true })} for you.` : "No expenses yet. Tap + to log your first one."}</div>
        )}
      </FinCard>

      </div>
      <SalarySheet open={salaryOpen} onClose={() => setSalaryOpen(false)} monthKeyValue={currentMonth} />
    </div>
  );
}
