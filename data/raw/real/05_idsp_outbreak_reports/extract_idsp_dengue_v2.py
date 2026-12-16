"""IDSP Maharashtra dengue extraction, v2. Local PDFs only; no OCR.
Run from IDSP_Downloader: python extract_idsp_dengue_v2.py
Optional: --year 2024 --limit 5. Output defaults to IDSP_Extracted_v2.
"""
import argparse, csv, json, re
from pathlib import Path
from datetime import datetime
import pdfplumber

ID = re.compile(r'MH/[A-Z0-9]{1,12}/20\d{2}/\d{1,2}/\d+', re.I)
TEXT_ID = re.compile(r'\bMH\s*/\s*[A-Z0-9]{1,12}\s*/\s*20\d{2}\s*/\s*\d{1,2}\s*/\s*\d+', re.I)
DENGUE = re.compile(r'\bdengue\b', re.I)
FIELDS = ['outbreak_id','report_year','reporting_week','state','district','disease','cases','deaths','outbreak_start_date','reporting_date','outbreak_status','remarks','source_file','source_page','review_flag','raw_cells']

def clean(x): return re.sub(r'\s+', ' ', x or '').strip()
def compact(x): return re.sub(r'\s+', '', x or '')
def count(x):
    s = clean(x).replace(',', '')
    return int(s) if s.isdigit() else None

def date(x):
    s = compact(x).replace('/', '-').replace('.', '-')
    for fmt in ('%d-%m-%Y','%d-%m-%y','%Y-%m-%d'):
        try: return datetime.strptime(s,fmt).date().isoformat()
        except ValueError: pass
    return None

def status_like(x):
    s = compact(x).lower()
    return any(w in s for w in ('control','surveillance','closed','ongoing','resolved','investigation','contained','active','over'))

def normalize_row(page, table, row, raw):
    # The real first 8/9 cells remain intact in the sampled modern reports.
    # Borders of individual text boxes in the remarks column create spurious
    # extra columns/rows. Use the ID cell's full vertical extent to recover remarks.
    if len(raw)<9 or not ID.fullmatch(compact(raw[0])): return None
    if compact(raw[1]).lower()!='maharashtra': return None
    c=[clean(x) for x in raw]
    c[0]=compact(raw[0]).upper(); c[1]='Maharashtra'
    # Older update tables omit date of reporting. New notifications include it.
    if status_like(raw[7]): si=7
    elif len(raw)>=10 and (status_like(raw[8]) or date(raw[7])): si=8
    elif len(raw)==9: si=7
    elif len(raw)==10: si=8
    else: return None  # unknown layout: send to review, never shift columns blindly
    if not row.cells[0] or not row.cells[si]: return None
    # Check first fields align within the same physical row; avoid nested subtables.
    y0,y1=row.cells[0][1],row.cells[0][3]
    if any(b is None or abs(b[1]-y0)>4 or abs(b[3]-y1)>4 for b in row.cells[:si+1]): return None
    x0=row.cells[si][2]; x1=table.bbox[2]
    if x1<=x0: return None
    remarks=clean(page.crop((x0,y0,x1,y1)).extract_text())
    return c[:si+1]+[remarks]

def make_record(c,year,week,source,pg):
    n,d=count(c[4]),count(c[5]); start=date(c[6]); reported=date(c[7]) if len(c)==10 else None
    flags=[]
    if n is None or d is None: flags.append('missing_or_ambiguous_count')
    if n is not None and d is not None and d>n: flags.append('deaths_exceed_cases')
    if not start: flags.append('missing_or_unparsed_start_date')
    if len(c)==10 and c[7] and not reported: flags.append('unparsed_reporting_date')
    if start and reported and reported<start: flags.append('date_order')
    if not c[2]: flags.append('missing_district')
    if not c[-2] or not status_like(c[-2]): flags.append('unrecognized_status')
    if not re.fullmatch(r'dengue(?:\s+fever)?',c[3],re.I): flags.append('mixed_or_suspected_disease_label')
    if not c[-1]: flags.append('missing_remarks')
    if year is None or week is None: flags.append('unknown_file_period')
    return dict(zip(FIELDS,[c[0],year,week,c[1],c[2],c[3],n,d,start,reported,c[-2],c[-1],source,pg,';'.join(flags),json.dumps(c,ensure_ascii=False)]))

def write(path,fields,rows):
    with path.open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.DictWriter(f,fieldnames=fields,extrasaction='ignore'); w.writeheader(); w.writerows(rows)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input',type=Path,default=Path('IDSP_Reports'))
    p.add_argument('--output',type=Path,default=Path('IDSP_Extracted_v2'))
    p.add_argument('--year',type=int)
    p.add_argument('--limit',type=int)
    a=p.parse_args()
    files=sorted(x for x in a.input.rglob('*') if x.is_file() and x.suffix.lower()=='.pdf' and (a.year is None or str(a.year) in x.stem))
    if a.limit is not None: files=files[:a.limit]
    if not files: p.error(f'No PDFs in {a.input.resolve()}')
    a.output.mkdir(parents=True,exist_ok=True)
    records=[]; review=[]; audit=[]
    for i,path in enumerate(files,1):
        source=path.relative_to(a.input).as_posix(); found=0; pages=0; parsed_mh=0; error=''; flagged=0
        m=re.search(r'(20\d{2})[_ -]+week[_ -]*(\d{1,2})',path.stem,re.I)
        year,week=(int(m[1]),int(m[2])) if m else (None,None)
        def flag(pg,reason,text=''):
            nonlocal flagged
            flagged+=1; review.append(dict(source_file=source,source_page=pg,reason=reason,page_text=text))
        try:
            with pdfplumber.open(path) as doc:
                for page in doc.pages:
                    pages+=1; pg=page.page_number
                    try:
                        text=page.extract_text() or ''
                        if not text.strip():
                            flag(pg,'no_extractable_text_possible_scan'); continue
                        ids={compact(x.group()).upper() for x in TEXT_ID.finditer(text)}
                        if not ids and 'maharashtra' not in compact(text).lower(): continue
                        # Prefer full physical rows, not short fragments from nested tables.
                        candidates={}
                        for settings in ({},{'vertical_strategy':'lines_strict','horizontal_strategy':'lines_strict'}):
                            for table in page.find_tables(settings):
                                for row,raw in zip(table.rows,table.extract()):
                                    c=normalize_row(page,table,row,raw)
                                    if c is None: continue
                                    key=(c[0],row.cells[0][1],row.cells[0][3])
                                    # Distinct settings can slightly move the bounding boxes.
                                    # Deduplicate on ID + structured fields, retain longest remarks.
                                    key=tuple(c[:-1])
                                    if key not in candidates or len(c[-1])>len(candidates[key][-1]): candidates[key]=c
                            matched={c[0] for c in candidates.values()}
                            if matched and all(any(mid==x or mid.startswith(x) for mid in matched) for x in ids): break
                        matched={c[0] for c in candidates.values()}
                        parsed_mh+=len(matched)
                        # Detect unresolved IDs; wrapped final digits can make text IDs prefixes.
                        unresolved={x for x in ids if x not in matched and sum(mid.startswith(x) for mid in matched)!=1}
                        if unresolved: flag(pg,'unparsed_Maharashtra_IDs: '+', '.join(sorted(unresolved)),text)
                        if not matched and not unresolved and DENGUE.search(text) and pg>2:
                            flag(pg,'Maharashtra_and_dengue_text_without_parsed_rows',text)
                        for c in candidates.values():
                            if DENGUE.search(c[3]):
                                r=make_record(c,year,week,source,pg); records.append(r); found+=1
                                if r['review_flag']: flag(pg,r['review_flag'],r['raw_cells'])
                            elif DENGUE.search(c[-1]):
                                flag(pg,'dengue_mentioned_outside_disease_column',' | '.join(c))
                    except Exception as exc: flag(pg,'page_extraction_error: '+str(exc))
                    finally: page.close()
        except Exception as exc:
            error=str(exc); flag('', 'pdf_open_error: '+error)
        audit.append(dict(source_file=source,report_year=year,reporting_week=week,pages_scanned=pages,candidate_rows=found,parsed_maharashtra_ids=parsed_mh,review_items=flagged,error=error))
        print(f'[{i}/{len(files)}] {path.name}: {found} dengue rows, {flagged} review items',flush=True)
    counts={}
    for r in records: counts[r['outbreak_id']]=counts.get(r['outbreak_id'],0)+1
    for r in records:
        if counts[r['outbreak_id']]>1: r['review_flag']=';'.join(filter(None,[r['review_flag'],'repeated_outbreak_id_check_updates']))
    write(a.output/'idsp_maharashtra_dengue_2016_2025.csv',FIELDS,records)
    write(a.output/'manual_review.csv',['source_file','source_page','reason','page_text'],review)
    write(a.output/'extraction_log.csv',['source_file','report_year','reporting_week','pages_scanned','candidate_rows','parsed_maharashtra_ids','review_items','error'],audit)
    print(f'PDFs processed: {len(files)} | Candidate rows: {len(records)} | Unique outbreak IDs: {len(counts)} | Review entries: {len(review)}')
    print(f'Output: {a.output.resolve()}\nReview flags and repeated IDs before calibration. No OCR; absence of rows does not prove zero outbreaks.')
if __name__=='__main__': main()
