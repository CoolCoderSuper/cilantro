// The dashboard: a few totals, and a card for each report you chose.
import { type DragEvent, type KeyboardEvent, useState } from "react";
import { money, write } from "../../api";
import { PeriodSelect } from "../../periods";
import { Card, type Open, pace } from "./cards";
import { type Desk, type Key, type Saved, sum, useTable, useWorth } from "./model";
import { Pin } from "./shared";
import { RateNote } from "./worth";

export interface Standard {
  report: string;
  section: string;
  name: string;
  description: string;
}
interface DashboardProps {
  standard: Standard[];
  saved: Saved[];
  desk: Desk;
  open: Open;
}

export function Dashboard({ standard, saved, desk, open }: DashboardProps) {
  const worth = useWorth({ months: 1 });
  const order = useOrder(desk.pins);
  return (
    <>
      <header className="head">
        <h1>Dashboard</h1>
        <span className="grow" />
        <PeriodSelect period={desk.period} setPeriod={desk.setPeriod} />
      </header>
      <div className="body">
        <Totals desk={desk} worth={worth?.net} />
        <RateNote missing={worth?.left_out_no_rate} />
        {!order.now.length && <p className="dim">Nothing here yet. Open a report and click its star to add it.</p>}
        <div className="cards">
          {order.now.map((k) => {
            const mine = saved.find((r) => r.id === k);
            const name = mine?.name ?? standard.find((s) => s.report === k)?.name;
            if (!name) return null;
            return (
              <section
                key={k}
                className={order.held === k ? "card held" : "card"}
                aria-label={name}
                {...order.dropOn(k)}
              >
                <header>
                  <Grip name={name} {...order.dragBy(k, name)} />
                  <button className="open cut" onClick={() => open(k)}>
                    {name}
                  </button>
                  <Pin k={k} name={name} desk={desk} />
                </header>
                <Card k={k} saved={mine} desk={desk} open={open} />
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Totals({ desk, worth }: { desk: Desk; worth?: number }) {
  const { from, to } = desk.period;
  const t = useTable({ from, to, every: pace(desk.period), show: "out", by: "category" });
  const came = sum(t?.money_in ?? []),
    spent = sum(t?.money_out ?? []),
    left = sum([came, -spent]);
  const whole = (n: number) => money(n, "CAD", false);
  return (
    <div className="stats">
      {worth !== undefined && (
        <div>
          <span>Net worth now</span>
          <b>{whole(worth)}</b>
        </div>
      )}
      {t && (
        <>
          <div>
            <span>Money in</span>
            <b>{whole(came)}</b>
          </div>
          <div>
            <span>Spent</span>
            <b>{whole(spent)}</b>
          </div>
          <div>
            <span>{left < 0 ? "Overspent" : "Left over"}</span>
            <b className={left < 0 ? "late" : undefined}>{whole(Math.abs(left))}</b>
          </div>
        </>
      )}
    </div>
  );
}

// ---------- moving cards ----------

/** Dragging shows the new order right away and saves it on drop. */
function useOrder(pins: Key[]) {
  const [held, setHeld] = useState<Key | null>(null);
  const [order, setOrder] = useState<Key[] | null>(null);
  const now = order ?? pins;

  const place = (k: Key, at: number) => {
    const rest = now.filter((x) => x !== k);
    rest.splice(Math.max(0, Math.min(rest.length, at)), 0, k);
    return rest;
  };
  const save = async (next: Key[]) => {
    setOrder(next);
    if (next.join() !== pins.join()) await write("dashboard_set", { reports: next });
    setOrder(null);
  };

  const dropOn = (k: Key) => ({
    onDragEnter: () => {
      if (held !== null && held !== k) setOrder(place(held, now.indexOf(k)));
    },
    onDragOver: (e: DragEvent) => {
      if (held === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDrop: (e: DragEvent) => {
      if (held === null) return;
      e.preventDefault();
      setHeld(null);
      void save(now);
    },
  });
  const dragBy = (k: Key, name: string) => ({
    onDragStart: (e: DragEvent) => {
      setHeld(k);
      e.dataTransfer.setData("text/plain", name);
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setDragImage(e.currentTarget.closest("section")!, 12, 20);
    },
    // Also fires after a drop, when nothing is held any more. Otherwise it was cancelled.
    onDragEnd: () =>
      setHeld((h) => {
        if (h !== null) setOrder(null);
        return null;
      }),
    onKeyDown: (e: KeyboardEvent) => {
      const cards = getComputedStyle(e.currentTarget.closest(".cards")!);
      const across = cards.gridTemplateColumns.split(" ").length;
      const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across }[e.key];
      if (!by) return;
      e.preventDefault();
      void save(place(k, now.indexOf(k) + by));
    },
  });
  return { now, held, dropOn, dragBy };
}

type Drag = ReturnType<ReturnType<typeof useOrder>["dragBy"]>;
const Grip = ({ name, ...drag }: Drag & { name: string }) => (
  <button className="grip" draggable title="Drag to move, or use the arrow keys" aria-label={`Move ${name}`} {...drag}>
    <svg viewBox="0 0 10 16" width="9" height="14" aria-hidden>
      {[3, 8, 13].flatMap((y) =>
        [2, 8].map((x) => <circle key={x + y * 10} cx={x} cy={y} r="1.4" fill="currentColor" />),
      )}
    </svg>
  </button>
);
