import type { ImportPreview, ReportChannel } from "../model";

export const TEMPLATE_HEADERS: Record<ReportChannel, readonly string[]> = {
  hospital: [
    "report_id",
    "revision",
    "facility_id",
    "period_start",
    "period_end",
    "submitted_at",
    "is_nil",
    "fever_visits",
    "suspected_dengue_visits",
    "admissions",
    "discharges",
    "outpatient_visits",
    "emergency_visits",
    "dengue_admissions",
    "referrals",
    "deaths",
  ],
  resources: [
    "report_id",
    "revision",
    "facility_id",
    "period_start",
    "period_end",
    "submitted_at",
    "is_nil",
    "staffed_beds",
    "occupied_beds",
    "dengue_occupied_beds",
    "stock_units",
    "physical_beds",
    "operational_beds",
    "available_staff",
    "diagnostic_kits",
  ],
  lab: [
    "report_id",
    "revision",
    "facility_id",
    "period_start",
    "period_end",
    "submitted_at",
    "is_nil",
    "test_order_id",
    "confirmation_event_id",
    "valid_tests",
    "positive_tests",
    "test_type",
    "ns1_tests",
    "igm_tests",
    "elisa_tests",
    "rt_pcr_tests",
    "tests_ordered",
    "tests_completed",
    "negative_tests",
    "pending_tests",
    "invalid_tests",
    "inconclusive_tests",
  ],
};

export const CSV_FILENAME_RE = /^[a-z0-9_-]+[.]csv$/i;
export const MAX_CSV_BYTES = 32768;
export const MAX_CSV_ROWS = 50;

export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  const safe = /^[\s\u0000-\u001f]*[=+@\-]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

// Mirrors backend/docs/validationResults.js: exports validation metadata only,
// neutralizing spreadsheet formula prefixes and omitting any raw payloads.
export function validationCsv(
  preview: Pick<ImportPreview, "rows">,
): string {
  const fields = ["row", "status", "report_id", "errors", "warnings"] as const;
  const lines = preview.rows.map((row) =>
    fields
      .map((field) => {
        const val = row[field];
        return csvCell(Array.isArray(val) ? val.join(" | ") : val);
      })
      .join(","),
  );
  return [fields.join(","), ...lines].join("\r\n") + "\r\n";
}

export function validateCsvClientInput(options: {
  csv: string;
  filename: string;
  channel: ReportChannel;
}): string | null {
  const { csv, filename, channel } = options;
  if (!filename || filename.length > 128 || !CSV_FILENAME_RE.test(filename)) {
    return "Filename must use alphanumeric, underscore or hyphen characters and end with .csv (max 128 chars).";
  }
  if (!csv.trim()) {
    return "CSV content cannot be empty.";
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(csv)) {
    return "Expected UTF-8 CSV text without control characters.";
  }
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > MAX_CSV_BYTES) {
    return `CSV exceeds ${MAX_CSV_BYTES.toLocaleString()} UTF-8 bytes (${bytes.toLocaleString()} bytes). Split the file before upload.`;
  }
  const normalized = csv.startsWith("\uFEFF") ? csv.slice(1) : csv;
  const nonBlank = normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (nonBlank.length < 2) {
    return "CSV must include the template header and 1 to 50 nonblank data rows.";
  }
  const expectedHeader = TEMPLATE_HEADERS[channel].join(",");
  if (nonBlank[0] !== expectedHeader) {
    return `Header mismatch for ${channel}. Download and use the exact template column order.`;
  }
  if (nonBlank.length - 1 > MAX_CSV_ROWS) {
    return `CSV has ${nonBlank.length - 1} nonblank data rows; maximum is ${MAX_CSV_ROWS} per upload.`;
  }
  return null;
}

export function triggerTextDownload(
  filename: string,
  content: string,
  mime = "text/csv;charset=utf-8",
) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
