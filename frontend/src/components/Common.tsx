import { useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ArrowUpDown, ArrowUp, ArrowDown,
  ArrowUpRight,
  ArrowDownRight,
  Download,
} from "lucide-react";
import { Link } from "react-router-dom";
import { fmt, type N } from "../model";

export function Panel({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="panel">
      <div className="row">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Badge({ value }: { value?: string | null }) {
  return (
    <span
      className={
        "badge " + (value || "unknown").toLowerCase().replaceAll(" ", "-")
      }
    >
      {value || "Unknown"}
    </span>
  );
}

export function Empty({
  children = "No records in this snapshot",
}: {
  children?: ReactNode;
}) {
  return <div className="empty">{children}</div>;
}

export function More({ to }: { to: string }) {
  return (
    <Link className="more" to={to}>
      View all <ArrowUpRight size={15} />
    </Link>
  );
}

export function Metric({
  title,
  value,
  note,
  values = [],
  tone = "var(--dashboard-completed)",
}: {
  title: string;
  value: string | number;
  note: string;
  values?: N[];
  tone?: string;
}) {
  const a = values.at(-1),
    b = values.at(-2),
    delta = a != null && b != null ? a - b : null;
  const Icon = delta != null && delta < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <article className="metric">
      <div>{title}</div>
      <strong>{value}</strong>
      <small title={delta == null ? note : "Latest change " + fmt(delta)}>
        {delta != null && (
          <span style={{ color: tone }}>
            <Icon size={14} />
            {fmt(Math.abs(delta))}{" "}
          </span>
        )}
        {note}
      </small>
      <div className="bars" aria-hidden="true">
        {values.slice(-8).map((n, i) => (
          <i
            key={i}
            style={{
              height:
                n == null
                  ? 0
                  : 5 +
                    (27 * n) / Math.max(1, ...values.map((x) => x ?? 0)) +
                    "px",
              background: tone,
              opacity: 0.48 + i * 0.07,
            }}
          />
        ))}
      </div>
    </article>
  );
}

export type Cell = string | number | null | { text: string; node: ReactNode };
const text = (v: Cell) =>
  v == null ? "—" : typeof v === "object" ? v.text : String(v);
const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 2, useGrouping: false });
const display = (v: Cell) => typeof v === "number" ? decimal.format(v) : text(v);
export function cell(text: string, node: ReactNode) {
  return { text, node };
}

export function Table({
  head,
  body,
  label,
  partialNote,
}: {
  head: string[];
  body: Cell[][];
  label: string;
  partialNote?: string;
}) {
  const [q, search] = useState(""),
    [sort, order] = useState(-1),
    [dir, flip] = useState(1),
    [page, go] = useState(0);
  const visible = body.filter((r) =>
    r.some((v) => display(v).toLowerCase().includes(q.toLowerCase())),
  );
  if (sort >= 0)
    visible.sort(
      (a, b) => {
        const left = a[sort], right = b[sort];
        return dir * (typeof left === "number" && typeof right === "number"
          ? left - right
          : text(left).localeCompare(text(right), "en", { numeric: true }));
      },
    );
  const last = Math.max(0, Math.ceil(visible.length / 8) - 1),
    index = Math.min(page, last);
  const isPartialExport = Boolean(partialNote) || q.trim().length > 0;

  function download() {
    const csv = [head, ...visible]
      .map((row) =>
        row
          .map(
            (c) =>
              '"' +
              text(c)
                .replace(/^[\s\u0000-\u001f]*[=+@\-]/u, "'$&")
                .replaceAll('"', '""') +
              '"',
          )
          .join(","),
      )
      .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = isPartialExport ? `${label}-partial.csv` : `${label}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <>
      <div className="row filters">
        <input
          value={q}
          aria-label={"Filter " + label}
          placeholder="Filter rows…"
          onChange={(e) => {
            search(e.target.value);
            go(0);
          }}
        />
        <button
          className="control"
          onClick={download}
          title={
            isPartialExport
              ? `Exports visible filtered/page rows only (${partialNote || "filtered"})`
              : "Export visible table rows to CSV"
          }
        >
          <Download size={14} />
          {isPartialExport ? "CSV (partial)" : "CSV"}
        </button>
      </div>
      {partialNote && <small className="warning">{partialNote}</small>}
      {visible.length ? (
        <>
          <div className="scroll" role="region" aria-label={label+" table"} tabIndex={0}>
            <table aria-label={label}>
              <thead>
                <tr>
                  {head.map((h, i) => (
                    <th
                      key={h}
                      aria-sort={
                        i !== sort
                          ? "none"
                          : dir === 1
                            ? "ascending"
                            : "descending"
                      }
                    >
                      <button
                        onClick={() => {
                          order(i);
                          flip(sort === i ? -dir : 1);
                          go(0);
                        }}
                      >
                        {h} {sort!==i ? <ArrowUpDown size={13}/> : dir===1 ? <ArrowUp size={14}/> : <ArrowDown size={14}/>}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.slice(index * 8, index * 8 + 8).map((r, i) => (
                  <tr key={i}>
                    {r.map((v, j) => (
                      <td key={j}>
                        {v != null && typeof v === "object" ? v.node : display(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pager" aria-live="polite">
            <small>
              {visible.length} rows · {index + 1} of {last + 1}
            </small>
            <button
              className="icon"
              disabled={!index}
              aria-label="Previous page"
              onClick={() => go(index - 1)}
            >
              <ChevronLeft />
            </button>
            <button
              className="icon"
              disabled={index === last}
              aria-label="Next page"
              onClick={() => go(index + 1)}
            >
              <ChevronRight />
            </button>
          </div>
        </>
      ) : (
        <Empty />
      )}
    </>
  );
}
