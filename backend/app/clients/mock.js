import { engines, pick, localDay, shift } from '../core/utils.js';
import { aggregateBeds } from '../repositories/context.js';
const model_version = 'mock-v1';
const first = 'DEMO-D01';
export const mock = {
  infer(input) {
    const date = localDay(input.as_of_timestamp);
    const today = input.observations.filter((r) => r.date === date);
    const quality_flags = ['ILLUSTRATIVE_MOCK_DATA', 'INCOMPLETE_REPORTING'];
    const result = {
      ...pick(input, 'simulation_run_id inference_run_id as_of_timestamp data_mode feature_version'),
      quality_flags,
      model_versions: Object.fromEntries(engines.map((e) => [e, model_version])),
      engine_statuses: Object.fromEntries(engines.map((e) => [e, e === 'prism' ? 'partial' : 'ok'])),
      pulse: [],
      echo: [],
      nexus: [],
      horizon: { case_forecasts: [], resource_forecasts: [] },
      prism: [],
      shield: [],
    };
    for (const r of input.reporting) {
      const {
        district_id,
        date,
        expected_reports,
        received_reports,
        on_time_reports,
        affected_facility_ids,
      } = r;
      result.echo.push({
        district_id,
        date,
        expected_reports,
        received_reports,
        affected_facility_ids,
        completeness: expected_reports ? received_reports / expected_reports : null,
        timeliness: received_reports ? on_time_reports / received_reports : null,
        blind_spot: received_reports < expected_reports,
        history: [],
      });
    }
    for (const { district_id, features } of today) {
      const a = district_id === first;
      const evidence = [
        {
          engine: 'pulse',
          metric: 'reported_cases',
          value: features.case_count_input,
          unit: 'cases',
          source_ref: 'demo-observations',
          observed_at: input.as_of_timestamp,
          model_version,
        },
      ];
      if (a)
        result.pulse.push({
          district_id,
          date,
          alert_id: 'alert_' + input.inference_run_id,
          anomaly_score: 0.82,
          level: 'high',
          candidate: true,
          evidence,
          model_version,
        });
      result.prism.push({
        district_id,
        model_version,
        risk_index: a ? 77 : null,
        reliability: a ? 0.85 : 0.4,
        investigation_priority: a ? 'high' : 'medium',
        evidence,
      });
      const dates = Array.from({ length: 14 }, (_, i) => shift(date, i + 1));
      result.horizon.case_forecasts.push({
        district_id,
        target_definition: 'reported_cases',
        model_version,
        points: dates.map((target_date, i) => ({
          target_date,
          predicted_cases: features.case_count_input + i + 1,
          lower: null,
          upper: null,
        })),
      });
      const observed = aggregateBeds(
        input.resources.filter((r) => r.district_id === district_id && r.date === date),
      );
      result.horizon.resource_forecasts.push({
        district_id,
        observed,
        forecasts: dates.map((target_date) => ({
          target_date,
          resource_type: 'staff',
          projected_demand: a ? 16 : 12,
          available_capacity: 10,
          gap: a ? 6 : 2,
          unit: 'people',
        })),
      });
    }
    return result;
  },
  simulate({ assumptions, evidence }) {
    const gap = evidence.forecasts[0].gap;
    return {
      assumptions,
      baseline: { staff_gap: gap },
      result: { staff_gap: Math.max(0, gap - (assumptions.additional_staff ?? 0)) },
      limitations: ['ILLUSTRATIVE_MOCK_DATA', 'Only additional_staff affects this example'],
    };
  },
  allocate({ available_units, minimum_reserve, evidence }) {
    let left = available_units - minimum_reserve;
    const allocations = evidence.map(({ district_id, gap: requested_units }) => {
      const allocated_units = Math.min(left, requested_units);
      left -= allocated_units;
      return {
        district_id,
        requested_units,
        allocated_units,
        unmet_units: requested_units - allocated_units,
      };
    });
    return {
      status: 'proposed',
      allocations,
      unmet_demand: allocations.reduce((n, r) => n + r.unmet_units, 0),
      constraints: { available_units, minimum_reserve },
    };
  },
};
