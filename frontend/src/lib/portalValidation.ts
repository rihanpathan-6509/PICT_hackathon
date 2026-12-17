import type {
  HospitalPayload,
  LabPayload,
  N,
  ReportChannel,
  ResourcesPayload,
} from "../model";

export const OPAQUE_KEY_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/;

export type FieldErrors = Record<string, string>;

export type FieldSpec = {
  key: string;
  label: string;
  required: boolean;
  kind: "int" | "id" | "test_type";
  hint?: string;
};

export const HOSPITAL_FIELDS: FieldSpec[] = [
  { key: "fever_visits", label: "Fever visits", required: true, kind: "int" },
  {
    key: "suspected_dengue_visits",
    label: "Suspected dengue visits",
    required: true,
    kind: "int",
  },
  { key: "admissions", label: "All admissions", required: true, kind: "int" },
  { key: "discharges", label: "Discharges", required: true, kind: "int" },
  {
    key: "outpatient_visits",
    label: "Outpatient visits",
    required: false,
    kind: "int",
  },
  {
    key: "emergency_visits",
    label: "Emergency visits",
    required: false,
    kind: "int",
  },
  {
    key: "dengue_admissions",
    label: "Dengue admissions",
    required: false,
    kind: "int",
    hint: "Cannot exceed all admissions.",
  },
  { key: "referrals", label: "Referrals", required: false, kind: "int" },
  {
    key: "deaths",
    label: "Deaths",
    required: false,
    kind: "int",
    hint: "Only enabled for facilities with death reporting capability.",
  },
];

export const RESOURCES_FIELDS: FieldSpec[] = [
  { key: "staffed_beds", label: "Staffed beds", required: true, kind: "int" },
  { key: "occupied_beds", label: "Occupied beds", required: true, kind: "int" },
  {
    key: "dengue_occupied_beds",
    label: "Dengue occupied beds",
    required: true,
    kind: "int",
    hint: "Cannot exceed total occupied beds.",
  },
  { key: "stock_units", label: "Stock units", required: true, kind: "int" },
  {
    key: "physical_beds",
    label: "Physical beds",
    required: false,
    kind: "int",
  },
  {
    key: "operational_beds",
    label: "Operational beds",
    required: false,
    kind: "int",
    hint: "Staffed ≤ operational ≤ physical where known.",
  },
  {
    key: "available_staff",
    label: "Available staff",
    required: false,
    kind: "int",
  },
  {
    key: "diagnostic_kits",
    label: "Diagnostic kits",
    required: false,
    kind: "int",
  },
];

export const LAB_TEST_TYPES = [
  "NS1",
  "IgM",
  "ELISA",
  "RT-PCR",
  "mixed",
  "other",
] as const;

export const LAB_FIELDS: FieldSpec[] = [
  {
    key: "test_order_id",
    label: "Test order reference",
    required: true,
    kind: "id",
    hint: "Opaque order code (no patient identifiers). Required when any count > 0.",
  },
  {
    key: "confirmation_event_id",
    label: "Confirmation event reference",
    required: true,
    kind: "id",
    hint: "Opaque confirmation code. Required when positive tests > 0.",
  },
  {
    key: "test_type",
    label: "Test type",
    required: false,
    kind: "test_type",
  },
  { key: "tests_ordered", label: "Tests ordered", required: false, kind: "int" },
  {
    key: "tests_completed",
    label: "Tests completed",
    required: false,
    kind: "int",
  },
  { key: "pending_tests", label: "Pending tests", required: false, kind: "int" },
  { key: "valid_tests", label: "Valid tests", required: true, kind: "int" },
  {
    key: "positive_tests",
    label: "Positive tests",
    required: true,
    kind: "int",
    hint: "Positive tests, not unique confirmed patients.",
  },
  {
    key: "negative_tests",
    label: "Negative tests",
    required: false,
    kind: "int",
  },
  {
    key: "invalid_tests",
    label: "Invalid tests",
    required: false,
    kind: "int",
  },
  {
    key: "inconclusive_tests",
    label: "Inconclusive tests",
    required: false,
    kind: "int",
  },
  {
    key: "ns1_tests",
    label: "NS1 tests",
    required: false,
    kind: "int",
    hint: "Method counts can overlap; each ≤ tests ordered.",
  },
  { key: "igm_tests", label: "IgM tests", required: false, kind: "int" },
  { key: "elisa_tests", label: "ELISA tests", required: false, kind: "int" },
  { key: "rt_pcr_tests", label: "RT-PCR tests", required: false, kind: "int" },
];

export type FormDraft = Record<string, string>;

export function emptyDraft(
  channel: ReportChannel,
  canReportDeaths = false,
): FormDraft {
  const specs =
    channel === "hospital"
      ? HOSPITAL_FIELDS.filter((f) => canReportDeaths || f.key !== "deaths")
      : channel === "resources"
        ? RESOURCES_FIELDS
        : LAB_FIELDS;
  return Object.fromEntries(specs.map((f) => [f.key, ""]));
}

export function payloadToDraft(
  channel: ReportChannel,
  payload: Record<string, unknown>,
  canReportDeaths = false,
): FormDraft {
  const base = emptyDraft(channel, canReportDeaths);
  for (const key of Object.keys(base)) {
    const val = payload[key];
    base[key] = val == null ? "" : String(val);
  }
  return base;
}

export function nilDraft(
  channel: ReportChannel,
  current: FormDraft,
  canReportDeaths = false,
): FormDraft {
  const specs =
    channel === "hospital"
      ? HOSPITAL_FIELDS.filter((f) => canReportDeaths || f.key !== "deaths")
      : channel === "resources"
        ? RESOURCES_FIELDS
        : LAB_FIELDS;
  const next: FormDraft = { ...current };
  for (const spec of specs) {
    if (spec.kind === "id" || spec.kind === "test_type") {
      next[spec.key] = "";
    } else if (spec.required) {
      next[spec.key] = "0";
    } else if (current[spec.key] && current[spec.key].trim() !== "") {
      next[spec.key] = "0";
    } else {
      next[spec.key] = "";
    }
  }
  return next;
}

export function computeLabPositivity(draft: FormDraft): {
  denominator: N;
  positive: N;
  ratio: N;
} {
  const parse = (v?: string): N => {
    const trimmed = (v ?? "").trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  };
  const positive = parse(draft.positive_tests);
  const negative = parse(draft.negative_tests);
  const valid = parse(draft.valid_tests);
  const denominator =
    negative != null && positive != null ? positive + negative : valid;
  if (!denominator || positive == null || positive > denominator) {
    return { denominator, positive, ratio: null };
  }
  return { denominator, positive, ratio: positive / denominator };
}

export function buildAndValidatePayload(options: {
  channel: ReportChannel;
  draft: FormDraft;
  isNil: boolean;
  canReportDeaths?: boolean;
}): {
  payload?: HospitalPayload | ResourcesPayload | LabPayload;
  errors: FieldErrors;
  warnings: string[];
} {
  const { channel, draft, isNil, canReportDeaths = false } = options;
  const specs =
    channel === "hospital"
      ? HOSPITAL_FIELDS.filter((f) => canReportDeaths || f.key !== "deaths")
      : channel === "resources"
        ? RESOURCES_FIELDS
        : LAB_FIELDS;

  const errors: FieldErrors = {};
  const warnings: string[] = [];
  const payload: Record<string, string | number | null> = {};

  for (const spec of specs) {
    const raw = (draft[spec.key] ?? "").trim();
    if (!raw) {
      if (spec.required) {
        payload[spec.key] = null;
      }
      continue;
    }
    if (spec.kind === "test_type") {
      if (
        !(LAB_TEST_TYPES as readonly string[]).includes(raw)
      ) {
        errors[spec.key] = "Choose a supported test type or leave blank.";
      } else {
        payload[spec.key] = raw;
      }
      continue;
    }
    if (spec.kind === "id") {
      if (!OPAQUE_KEY_RE.test(raw)) {
        errors[spec.key] =
          "Use 1–128 alphanumeric, _, ., :, - characters starting with alphanumeric, _, or -.";
      } else {
        payload[spec.key] = raw;
      }
      continue;
    }
    if (!/^\d+$/.test(raw)) {
      errors[spec.key] = "Must be a nonnegative whole number or left blank.";
      continue;
    }
    const num = Number(raw);
    if (!Number.isSafeInteger(num) || num < 0) {
      errors[spec.key] = "Must be a nonnegative safe whole number.";
      continue;
    }
    payload[spec.key] = num;
  }

  if (isNil) {
    for (const spec of specs) {
      if (spec.kind === "test_type") continue;
      if (spec.kind === "id") {
        if (payload[spec.key] !== null && payload[spec.key] !== undefined) {
          errors[spec.key] = "NIL reports must leave reference IDs empty (null).";
        }
        payload[spec.key] = null;
      } else if (spec.required) {
        if (payload[spec.key] !== 0) {
          errors[spec.key] = "NIL reports require 0 for all required counts.";
        }
      } else if (payload[spec.key] !== undefined && payload[spec.key] !== 0) {
        errors[spec.key] =
          "NIL reports require 0 or blank for optional counts.";
      }
    }
  }

  const num = (k: string): N =>
    typeof payload[k] === "number" ? (payload[k] as number) : null;

  const bounds: [string, string, string][] = [
    ["dengue_admissions", "admissions", "Dengue admissions cannot exceed all admissions."],
    [
      "dengue_occupied_beds",
      "occupied_beds",
      "Dengue occupied beds cannot exceed occupied beds.",
    ],
    [
      "staffed_beds",
      "operational_beds",
      "Staffed beds cannot exceed operational beds.",
    ],
    [
      "operational_beds",
      "physical_beds",
      "Operational beds cannot exceed physical beds.",
    ],
    [
      "staffed_beds",
      "physical_beds",
      "Staffed beds cannot exceed physical beds.",
    ],
    ["positive_tests", "valid_tests", "Positive tests cannot exceed valid tests."],
    ["negative_tests", "valid_tests", "Negative tests cannot exceed valid tests."],
    ["valid_tests", "tests_completed", "Valid tests cannot exceed tests completed."],
    [
      "tests_completed",
      "tests_ordered",
      "Tests completed cannot exceed tests ordered.",
    ],
    ["pending_tests", "tests_ordered", "Pending tests cannot exceed tests ordered."],
    ["valid_tests", "tests_ordered", "Valid tests cannot exceed tests ordered."],
  ];

  for (const [a, b, msg] of bounds) {
    const va = num(a);
    const vb = num(b);
    if (va != null && vb != null && va > vb && !errors[a]) {
      errors[a] = msg;
    }
  }

  if (channel === "resources") {
    const staffed = num("staffed_beds");
    const occupied = num("occupied_beds");
    if (staffed != null && occupied != null && occupied > staffed) {
      warnings.push(
        "OCCUPANCY_EXCEEDS_STAFFED: Occupied beds exceed staffed beds (accepted with warning).",
      );
    }
  }

  if (channel === "lab") {
    const anyNonZero = [
      "valid_tests",
      "tests_ordered",
      "tests_completed",
      "pending_tests",
      "positive_tests",
      "negative_tests",
      "invalid_tests",
      "inconclusive_tests",
      "ns1_tests",
      "igm_tests",
      "elisa_tests",
      "rt_pcr_tests",
    ].some((k) => (num(k) ?? 0) > 0);

    if (anyNonZero && !payload.test_order_id && !errors.test_order_id) {
      errors.test_order_id =
        "Order reference is required when any diagnostic count is nonzero.";
    }
    if ((num("positive_tests") ?? 0) > 0 && !payload.confirmation_event_id && !errors.confirmation_event_id) {
      errors.confirmation_event_id =
        "Confirmation reference is required when positive tests > 0.";
    }
    if (
      payload.confirmation_event_id &&
      !(num("positive_tests") ?? 0) &&
      !errors.confirmation_event_id
    ) {
      errors.confirmation_event_id =
        "Confirmation reference is only allowed when positive tests > 0.";
    }

    const balance = (totalKey: string, partKeys: string[], label: string) => {
      const total = num(totalKey);
      if (total == null) return;
      const values = partKeys.map(num);
      const sumKnown = values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
      if (
        (sumKnown > total ||
          (values.every((v) => v != null) && sumKnown !== total)) &&
        !errors[totalKey]
      ) {
        errors[totalKey] = `Must equal ${label} when all terms are known (and cannot be less than partial sum).`;
      }
    };

    const validLower =
      num("valid_tests") ??
      (num("positive_tests") ?? 0) + (num("negative_tests") ?? 0);
    const completedLower =
      validLower + (num("invalid_tests") ?? 0) + (num("inconclusive_tests") ?? 0);

    const completed = num("tests_completed");
    if (completed != null && completedLower > completed && !errors.tests_completed) {
      errors.tests_completed =
        "Valid + invalid + inconclusive results exceed completed tests.";
    }

    const ordered = num("tests_ordered");
    if (
      ordered != null &&
      completedLower + (num("pending_tests") ?? 0) > ordered &&
      !errors.tests_ordered
    ) {
      errors.tests_ordered =
        "Completed/result counts plus pending tests exceed tests ordered.";
    }

    balance("valid_tests", ["positive_tests", "negative_tests"], "positive + negative");
    balance(
      "tests_completed",
      ["valid_tests", "invalid_tests", "inconclusive_tests"],
      "valid + invalid + inconclusive",
    );
    balance(
      "tests_ordered",
      ["tests_completed", "pending_tests"],
      "completed + pending",
    );

    if (
      num("negative_tests") != null &&
      num("positive_tests") != null &&
      num("valid_tests") == null &&
      !errors.valid_tests
    ) {
      errors.valid_tests = "Supply valid_tests as positive + negative.";
    }

    for (const k of ["ns1_tests", "igm_tests", "elisa_tests", "rt_pcr_tests"]) {
      const v = num(k);
      if (v != null && ordered != null && v > ordered && !errors[k]) {
        errors[k] = "Cannot exceed tests ordered.";
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { errors, warnings };
  }
  return {
    payload: payload as HospitalPayload | ResourcesPayload | LabPayload,
    errors: {},
    warnings,
  };
}
