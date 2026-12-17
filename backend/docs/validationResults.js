// Export only validation metadata. Quote every cell and neutralize spreadsheet formulas.
function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[\s\u0000-\u001f]*[=+@\-]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function validationCsv(preview) {
  const fields = ['row', 'status', 'report_id', 'errors', 'warnings'];
  const lines = preview.rows.map((row) =>
    fields
      .map((field) => csvCell(Array.isArray(row[field]) ? row[field].join(' | ') : row[field]))
      .join(','),
  );
  return [fields.join(','), ...lines].join('\r\n') + '\r\n';
}
