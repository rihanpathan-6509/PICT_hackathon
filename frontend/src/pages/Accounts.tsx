import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Empty, Panel } from "@/components/Common";
import type { Facility, ReporterAccount, ReporterRole } from "@/model";
import { channelsForRoleAndFacility } from "@/permissions";
import {
  ApiClientError,
  dateIST,
  fetchAllFacilitiesForDistrict,
  fetchReporterAccounts,
  saveReporterAccount,
} from "@/services/api";
import { mockPortal } from "@/services/mockPortal";
import { useSpace } from "@/store/view";

export default function Accounts() {
  const { s, user, mock, runs, choose, busy } = useSpace();
  const queryClient = useQueryClient();

  const [mockRunId, setMockRunId] = useState(s.run);
  const runId = mock ? mockRunId : s.run;
  const [page, setPage] = useState(1);

  // Create form state
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<ReporterRole>("laboratory_reporter");
  const [selectedFacilities, setSelectedFacilities] = useState<string[]>([]);
  const [createPending, setCreatePending] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createStatus, setCreateStatus] = useState("");

  // Edit form state
  const [editing, setEditing] = useState<ReporterAccount | null>(null);
  const [editActive, setEditActive] = useState(true);
  const [editFacilities, setEditFacilities] = useState<string[]>([]);
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState("");
  const [editStatus, setEditStatus] = useState("");

  useEffect(() => {
    setEditing(null);
    setSelectedFacilities([]);
    setEditFacilities([]);
    setCreateStatus("");
    setEditStatus("");
    setCreateError("");
    setEditError("");
    setPage(1);
  }, [runId]);

  const accountsQuery = useQuery({
    queryKey: ["reporting-accounts", user.user_id, runId, page],
    enabled: Boolean(runId),
    queryFn: ({ signal }) =>
      mock
        ? Promise.resolve({
            data: mockPortal.accounts,
            meta: { total: mockPortal.accounts.length, page: 1, limit: 50 },
          })
        : fetchReporterAccounts({ simulation_run_id: runId, page, limit: 50 }, signal),
  });

  const facilitiesQuery = useQuery({
    queryKey: ["accounts-facilities", user.user_id, runId, s.rows.map((r) => r.id).join(",")],
    enabled: Boolean(runId),
    queryFn: async ({ signal }): Promise<Facility[]> => {
      if (mock) return mockPortal.getFacilities(user);
      const lists = await Promise.all(
        s.rows.map((r) =>
          fetchAllFacilitiesForDistrict(runId, r.id, runId === s.run ? s.pin : null, signal),
        ),
      );
      return lists.flat().sort((a, b) => a.facility_id.localeCompare(b.facility_id));
    },
  });

  const allFacilities = facilitiesQuery.data ?? [];

  const compatibleCreateFacilities = useMemo(
    () =>
      allFacilities.filter(
        (f) => channelsForRoleAndFacility(role, f).length > 0,
      ),
    [allFacilities, role],
  );

  const compatibleEditFacilities = useMemo(() => {
    if (!editing) return [];
    return allFacilities.filter(
      (f) => channelsForRoleAndFacility(editing.role, f).length > 0,
    );
  }, [allFacilities, editing]);

  function toggleItem(list: string[], id: string, max = 50): string[] {
    if (list.includes(id)) return list.filter((x) => x !== id);
    if (list.length >= max) return list;
    return [...list, id];
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (createPending) return;
    setCreateError("");
    setCreateStatus("");
    const pwBytes = new TextEncoder().encode(password).length;
    if (pwBytes < 12 || pwBytes > 72) {
      setCreateError("Password must be 12 to 72 UTF-8 bytes.");
      return;
    }
    if (selectedFacilities.length < 1 || selectedFacilities.length > 50) {
      setCreateError("Select 1 to 50 compatible facilities.");
      return;
    }
    setCreatePending(true);
    try {
      const body = {
        simulation_run_id: runId,
        email: email.trim(),
        password,
        role,
        facility_ids: selectedFacilities,
      };
      const res = mock
        ? {
            data: mockPortal.saveAccount(body),
            meta: { request_id: "req_mock_acct_create" },
          }
        : await saveReporterAccount(body, crypto.randomUUID());
      setPassword("");
      setEmail("");
      setSelectedFacilities([]);
      setCreateStatus(
        `Created ${res.data.email} (${res.data.user_id}, version ${res.data.version}).`,
      );
      await queryClient.invalidateQueries({ queryKey: ["reporting-accounts"] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      setCreateError(apiErr.message || String(err));
    } finally {
      setCreatePending(false);
    }
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || editPending) return;
    setEditError("");
    setEditStatus("");
    if (editFacilities.length < 1 || editFacilities.length > 50) {
      setEditError("Retain 1 to 50 distinct compatible facilities (even when deactivating).");
      return;
    }
    const actionDesc = !editActive
      ? `Deactivate ${editing.email} and revoke active sessions?`
      : `Update facility assignments for ${editing.email} and revoke active sessions?`;
    if (!window.confirm(actionDesc)) return;
    setEditPending(true);
    try {
      const body = {
        simulation_run_id: runId,
        user_id: editing.user_id,
        expected_version: editing.version,
        active: editActive,
        facility_ids: editFacilities,
      };
      const res = mock
        ? {
            data: mockPortal.saveAccount(body),
            meta: { request_id: "req_mock_acct_save" },
          }
        : await saveReporterAccount(body, crypto.randomUUID());
      setEditing(res.data);
      setEditActive(res.data.active);
      setEditFacilities(res.data.facility_ids);
      setEditStatus(
        `Saved ${res.data.email} · version ${res.data.version} · ${res.data.active ? "active" : "deactivated"} (existing sessions revoked).`,
      );
      await queryClient.invalidateQueries({ queryKey: ["reporting-accounts"] });
    } catch (err) {
      const apiErr = err as ApiClientError;
      if (apiErr.status === 409) {
        await queryClient.invalidateQueries({ queryKey: ["reporting-accounts"] });
        setEditError(
          `Conflict (409): account version changed on server. Reloaded list — reselect account before retrying. ${apiErr.requestId ?? ""}`,
        );
      } else {
        setEditError(apiErr.message || String(err));
      }
    } finally {
      setEditPending(false);
    }
  }

  const accounts = accountsQuery.data?.data ?? [];
  const total = accountsQuery.data?.meta.total ?? accounts.length;

  return (
    <>
      <div className="row">
        <div>
          <h1>Reporter Accounts & Assignments</h1>
          <small>
            State admin only · Manage hospital_reporter and laboratory_reporter accounts and facility scope. Passwords are never displayed or returned.
          </small>
        </div>
        <label className="control">
          <span>Run scope</span>
          <select
            aria-label="Accounts run"
            value={runId}
            disabled={busy || createPending || editPending}
            onChange={(e) => {
              if (mock) setMockRunId(e.target.value);
              else {
                const next = runs.find((r) => r.simulation_run_id === e.target.value);
                if (next) choose(next, next.current_as_of_timestamp ? dateIST(next.current_as_of_timestamp) : next.start_date);
              }
            }}
          >
            {runs.map((r) => (
              <option key={r.simulation_run_id} value={r.simulation_run_id}>
                {r.simulation_run_id} ({r.data_mode})
              </option>
            ))}
            {mock && !runs.some((r) => r.simulation_run_id === "run_portal") && (
              <option value="run_portal">run_portal (mock)</option>
            )}
          </select>
        </label>
      </div>

      <Panel title="Scoped reporter accounts">
        {accountsQuery.error && (
          <p role="alert" className="warning">
            {String(accountsQuery.error)}
          </p>
        )}
        {!accountsQuery.isLoading && accounts.length === 0 ? (
          <Empty>No reporter accounts intersect this run&apos;s districts.</Empty>
        ) : (
          <div className="scroll">
            <table aria-label="Reporter accounts">
              <thead>
                <tr>
                  <th>User ID</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Facilities</th>
                  <th>Districts</th>
                  <th>Status</th>
                  <th>Version</th>
                  <th>Edit</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.user_id}>
                    <td>{acc.user_id}</td>
                    <td>{acc.email}</td>
                    <td>{acc.role}</td>
                    <td>{acc.facility_ids.join(", ")}</td>
                    <td>{acc.district_ids.join(", ")}</td>
                    <td>
                      <Badge value={acc.active ? "ok" : "rejected"} />
                    </td>
                    <td>{acc.version}</td>
                    <td>
                      <button
                        type="button"
                        className={
                          editing?.user_id === acc.user_id ? "primary" : "control"
                        }
                        onClick={() => {
                          setEditing(acc);
                          setEditActive(acc.active);
                          setEditFacilities([...acc.facility_ids]);
                          setEditError("");
                          setEditStatus("");
                        }}
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="pager">
          <small>
            {total} accounts · page {page} of {Math.max(1, Math.ceil(total / 50))}
          </small>
          <button
            type="button"
            className="control"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="control"
            disabled={page * 50 >= total}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </Panel>

      <div className="pair">
        <Panel title="Create reporter account">
          <form className="stack" onSubmit={handleCreate}>
            <label>
              <span>Reporter email</span>
              <input
                type="email"
                required
                aria-label="New account email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label>
              <span>Temporary password (12–72 UTF-8 bytes)</span>
              <input
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
                aria-label="New account password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label>
              <span>Reporter role</span>
              <select
                aria-label="New account role"
                value={role}
                onChange={(e) => {
                  setRole(e.target.value as ReporterRole);
                  setSelectedFacilities([]);
                }}
              >
                <option value="hospital_reporter">hospital_reporter</option>
                <option value="laboratory_reporter">laboratory_reporter</option>
              </select>
            </label>
            <div>
              <span>Compatible facilities (select 1–50)</span>
              <div className="stack">
                {compatibleCreateFacilities.map((f) => (
                  <label key={f.facility_id} className="actions">
                    <input
                      type="checkbox"
                      checked={selectedFacilities.includes(f.facility_id)}
                      onChange={() =>
                        setSelectedFacilities((prev) =>
                          toggleItem(prev, f.facility_id),
                        )
                      }
                    />
                    <span>
                      {f.name} ({f.facility_id} · {f.district_id})
                    </span>
                  </label>
                ))}
                {!compatibleCreateFacilities.length && (
                  <small>No compatible facilities loaded for this run.</small>
                )}
              </div>
            </div>
            {createError && (
              <p role="alert" className="warning">
                {createError}
              </p>
            )}
            {createStatus && (
              <p role="status" className="panel">
                {createStatus}
              </p>
            )}
            <button type="submit" className="primary" disabled={createPending}>
              {createPending ? "Saving…" : "Create reporter account"}
            </button>
          </form>
        </Panel>

        <Panel
          title={
            editing
              ? `Update ${editing.email} (v${editing.version})`
              : "Update assignments or status"
          }
        >
          {!editing ? (
            <Empty>Select Manage on an existing reporter account above.</Empty>
          ) : (
            <form className="stack" onSubmit={handleEditSave}>
              <small>
                User ID: <b>{editing.user_id}</b> · Role: <b>{editing.role}</b> ·
                Expected version: <b>{editing.version}</b>
              </small>
              <label className="actions">
                <input
                  type="checkbox"
                  checked={editActive}
                  onChange={(e) => setEditActive(e.target.checked)}
                />
                <span>Account active (uncheck to deactivate & revoke sessions)</span>
              </label>
              <div>
                <span>Assigned facilities (1–50 distinct compatible sites)</span>
                <div className="stack">
                  {compatibleEditFacilities.map((f) => (
                    <label key={f.facility_id} className="actions">
                      <input
                        type="checkbox"
                        checked={editFacilities.includes(f.facility_id)}
                        onChange={() =>
                          setEditFacilities((prev) =>
                            toggleItem(prev, f.facility_id),
                          )
                        }
                      />
                      <span>
                        {f.name} ({f.facility_id} · {f.district_id})
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              {editError && (
                <p role="alert" className="warning">
                  {editError}
                </p>
              )}
              {editStatus && (
                <p role="status" className="panel">
                  {editStatus}
                </p>
              )}
              <button type="submit" className="primary" disabled={editPending}>
                {editPending ? "Saving…" : "Save account changes"}
              </button>
            </form>
          )}
        </Panel>
      </div>
    </>
  );
}
