from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

from agentlib import ROOT, contract_hash, ensure_exact_verdict, read_json, receipt_hash, redact_value, resolve_active_task, safe_project_path, safe_task_path, sha256_file, update_state, workspace_fingerprint, write_json
from task_gate import locked_errors


def main()->int:
    parser=argparse.ArgumentParser(); parser.add_argument('--task',required=True,type=Path); parser.add_argument('--input',required=True,type=Path); args=parser.parse_args(); task=resolve_active_task(args.task)
    errors=locked_errors(task)
    if errors:
        for error in errors: print(f'ERROR: {error}',file=sys.stderr)
        return 2
    data=redact_value(read_json(safe_project_path(args.input))); ensure_exact_verdict(data.get('verdict'),{'PASSED','FAILED'})
    contract=read_json(task/'contract.json'); cid=str(data.get('criterion_id','')); criterion=next((x for x in contract['criteria'] if x['id']==cid),None)
    if not criterion or criterion['verification']['type']!='manual-reproducible': print('criterion_id is not a manual-reproducible criterion',file=sys.stderr); return 1
    expected_steps=criterion['verification']['steps']
    if data.get('steps_executed')!=expected_steps: print('steps_executed must exactly match the locked manual steps',file=sys.stderr); return 1
    if len(str(data.get('observed','')).strip())<8: print('observed result is too empty',file=sys.stderr); return 1
    artifacts=[]
    for rel in data.get('artifacts',[]):
        path=safe_task_path(task,str(rel))
        if path is None or not path.exists(): print(f'manual artifact is missing or outside task: {rel}',file=sys.stderr); return 1
        artifacts.append({'path':str(rel),'sha256':sha256_file(path)})
    source=workspace_fingerprint(ROOT); data.update({'schema_version':1,'kind':'manual','generated_at':datetime.now(timezone.utc).isoformat(),'task_id':contract['task_id'],'contract_sha256':contract_hash(task),'source_fingerprint':source['fingerprint'],'artifacts':artifacts}); data['receipt_hash']=receipt_hash(data)
    out=task/'evidence/manual'/f'{cid}.json'; write_json(out,data); update_state(task,'manual_checked' if data['verdict']=='PASSED' else 'manual_failed',last_error=None if data['verdict']=='PASSED' else f'{cid} manual check failed'); print(out); return 0 if data['verdict']=='PASSED' else 1


if __name__=='__main__': raise SystemExit(main())
