import { lazy } from "react";
import { Routes, Route, Link } from "react-router-dom";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { useSpace, useView } from "@/store/view";
import { pct, fmt, riskLabel, burden } from "@/model";
import { Badge, Panel } from "@/components/Common";
import { Trend } from "@/components/Trend";
import Command, { Alerts } from "./Command";
const Intelligence = lazy(() => import("./Intelligence"));
const Response = lazy(() => import("./Response"));
const Support = lazy(() => import("./Support"));
export function Pages() {
  const { s, user } = useSpace();
  const limited = user.role === "hospital_reporter";
  return (
    <>
      {s.issues.length > 0 && (
        <div className="warning">
          Partial snapshot · {s.issues.length} incomplete reads.{" "}
          <Link to="/data-trust">See Data Trust</Link>
        </div>
      )}
      <Routes>
        <Route path="/" element={<Command />} />
        {["pulse", "echo", "nexus", "prism", "horizon"].map((page) => (
          <Route
            key={page}
            path={page}
            element={<Intelligence page={page} />}
          />
        ))}
        {["shield", "bridge"].map((page) => (
          <Route
            key={page}
            path={page}
            element={
              limited ? <h1>Access denied</h1> : <Response page={page} />
            }
          />
        ))}
        <Route
          path="notifications"
          element={
            <Panel title="Notifications">
              <Alerts />
            </Panel>
          }
        />
        <Route path="*" element={<Support />} />
      </Routes>
    </>
  );
}
export function Drawers() {
  const { s, canWrite } = useSpace(),
    { alert, detail, set, cases } = useView();
  const a = s.alerts.find((x) => x.alert_id === alert);
  const d = s.rows.find(
    (x) => x.id === (detail || a?.district_id || alert.slice(5)),
  );
  const close = () => set({ detail: "", alert: "" });
  return (
    <Sheet
      open={!!d}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      {d && (
        <SheetContent className="medesk-dashboard p-6 overflow-y-auto sm:max-w-xl">
          <SheetTitle>
            {d.name} · {a ? "Pulse" : alert ? "Echo" : "District detail"}
          </SheetTitle>
          <SheetDescription>
            {s.mode} · {s.date} ·{" "}
            {a
              ? "Suspected activity requires review."
              : alert
                ? "Check the missing reports before interpreting activity."
                : "District surveillance summary"}
          </SheetDescription>
          <div className="row">
            <Badge value={a?.level ?? riskLabel(d.risk)} />
            <span>{pct(d.reliability)} reporting reliability</span>
          </div>
          <p>
            {fmt(d.cases)} reported cases · {fmt(burden(d))} projected over
            seven days
          </p>
          <Trend rows={[d]} kind={alert ? "pulse" : "forecast"} />
          <h2>{alert ? "Alert evidence" : "Risk evidence"}</h2>
          <p>
            {a?.model_version ?? d.model} · {a?.date ?? s.date}
          </p>
          {(a?.evidence ?? d.evidence).map((e, i) => (
            <div className="row" key={i}>
              <span>{e.metric.replaceAll("_", " ")}</span>
              <b>
                {e.value ?? "Unknown"}
                {typeof e.value === "boolean" ? String(e.value) : ""} {e.unit}
              </b>
            </div>
          ))}
          {alert && (
            <p>
              {cases.find((c) => c.alert_id === alert)?.status ??
                "No linked investigation"}
            </p>
          )}
          {canWrite && (
            <Link
              className="primary"
              to={
                "/bridge" +
                (a ? "?alert=" + encodeURIComponent(a.alert_id) : "")
              }
              onClick={() => set({ district: d.id, alert: "", detail: "" })}
            >
              Review in Bridge
            </Link>
          )}
          <Link
            className="control"
            to="/horizon"
            onClick={() => set({ district: d.id, alert: "", detail: "" })}
          >
            View district forecast
          </Link>
        </SheetContent>
      )}
    </Sheet>
  );
}
