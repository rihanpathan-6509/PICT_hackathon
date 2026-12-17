import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { short, sum, type District } from "../model";
import { useSpace } from "../store/view";
import { Empty } from "./Common";

export function Trend({
  rows,
  kind = "forecast",
  h = 7,
}: {
  rows: District[];
  kind?: "forecast" | "pulse" | "echo";
  h?: number;
}) {
  const { s } = useSpace(),
    panel = kind === "pulse",
    echo = kind === "echo";
  const history = Array.from(
    new Set(rows.flatMap((d) => d.history.map((x) => x.date))),
  )
    .sort()
    .slice(-21)
    .map((date) => {
      const vs = rows.map((d) => d.history.find((x) => x.date === date));
      const value = sum(
        vs.map((x) => (echo ? (x?.coverage ?? null) : (x?.cases ?? null))),
      );
      return {
        date,
        Observed:
          echo && value != null
            ? Math.round((value * 100) / Math.max(1, rows.length))
            : value,
        Expected: sum(vs.map((v) => v?.baseline ?? null)),
        Threshold: sum(vs.map((v) => v?.threshold ?? null)),
        Signal: rows.length === 1 ? vs[0]?.signal : null,
        Forecast: !panel && !echo && date === s.date ? value : null,
      };
    });
  const firstPoints = rows[0]?.points ?? [];
  const future =
    panel || echo
      ? []
      : firstPoints.slice(0, h).map((p) => ({
          date: p.target_date,
          Forecast: sum(
            rows.map(
              (d) =>
                d.points.find((v) => v.target_date === p.target_date)
                  ?.predicted_cases ?? null,
            ),
          ),
          Interval:
            rows.length === 1 && p.lower != null && p.upper != null
              ? [p.lower, p.upper]
              : null,
        }));
  if (!history.length && !future.length) return <Empty />;
  return (
    <>
      <div className="legend">
        <span>
          <i style={{ background: "#158875" }} />
          {echo ? "Completeness %" : "Reported"}
        </span>
        {!echo && (
          <span>
            <i style={{ background: "#4286da" }} />
            {panel ? "Expected baseline" : "Forecast"}
          </span>
        )}
        {panel && <span>● Signals · dashed threshold</span>}
        {!panel && !echo && <span>Origin · {short(s.date)}</span>}
      </div>
      <div className="chart">
        <ResponsiveContainer width="100%" height="100%" minWidth={1}>
          <ComposedChart
            data={[...history, ...future]}
            margin={{ top: 12, right: 18, bottom: 0, left: -20 }}
          >
            <CartesianGrid
              vertical={false}
              strokeDasharray="3 4"
              stroke="var(--border)"
            />
            <XAxis
              axisLine={false}
              tickLine={false}
              dataKey="date"
              tickFormatter={short}
              minTickGap={24}
              fontSize={11}
            />
            <YAxis axisLine={false} tickLine={false} fontSize={11} />
            <Tooltip
              contentStyle={{
                background: "var(--popover)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                fontSize: 12,
              }}
            />
            <Area
              dataKey="Interval"
              fill="#78aefa"
              fillOpacity={0.26}
              stroke="none"
              isAnimationActive={false}
            />
            <Line
              dataKey="Observed"
              stroke="#158875"
              strokeWidth={2.5}
              type="monotone"
              dot={false}
              isAnimationActive={false}
            />
            {!echo && (
              <Line
                dataKey={panel ? "Expected" : "Forecast"}
                stroke="#4286da"
                strokeDasharray={panel ? "" : "5 3"}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            )}
            {panel && (
              <Line
                dataKey="Threshold"
                stroke="#e48540"
                strokeDasharray="4 4"
                dot={false}
                isAnimationActive={false}
              />
            )}
            {panel && (
              <Line
                dataKey="Signal"
                stroke="none"
                dot={{ r: 4, fill: "#c54542" }}
                isAnimationActive={false}
              />
            )}
            {!echo && !panel && (
              <ReferenceLine
                x={s.date}
                stroke="var(--muted-foreground)"
                strokeDasharray="3 3"
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}
