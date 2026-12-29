// Net worth at the end of each month.
import { day, month } from "../../api";
import { Chart } from "../../chart";
import { PeriodSelect } from "../../periods";
import { type Desk, plain, useWorth } from "./model";
import { Head } from "./shared";

export const RateNote = ({ missing }: { missing?: string[] }) =>
  missing?.length ? (
    <p className="note">
      Net worth leaves out {missing.join(", ")} because there's no exchange rate for that currency. Set one in Settings.
    </p>
  ) : null;

export function NetWorth({ k, name, desk }: { k: string; name: string; desk: Desk }) {
  const { from, to } = desk.period;
  const data = useWorth({ from, to });
  const points = data?.points ?? [];
  const csv = () => [["Date", "Own", "Owe", "Net worth"], ...points.map((p) => [p.date, p.assets, p.debts, p.net])];
  return (
    <>
      <Head k={k} name={name} desk={desk} csv={csv} />
      <div className="tools">
        <label>
          Period <PeriodSelect period={desk.period} setPeriod={desk.setPeriod} />
        </label>
      </div>
      <div className="body">
        <RateNote missing={data?.left_out_no_rate} />
        {points.length > 1 && (
          <Chart
            kind="line"
            bare
            height={220}
            dates={points.map((p) => p.date)}
            labels={points.map((p) => month(p.date))}
            series={[{ name: "Net worth", color: "var(--s1)", values: points.map((p) => p.net) }]}
          />
        )}
        <table className="sheet">
          <thead>
            <tr>
              <th>At the end of</th>
              <th>Own</th>
              <th>Owe</th>
              <th>Net worth</th>
            </tr>
          </thead>
          <tbody>
            {[...points].reverse().map((p) => (
              <tr key={p.date}>
                <td>{day(p.date)}</td>
                <td>{plain(p.assets)}</td>
                <td>{plain(p.debts)}</td>
                <td>
                  <b>{plain(p.net)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
