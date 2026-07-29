from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from agentlib import read_json, resolve_active_spec, sha256_file

PLACEHOLDER=re.compile(r'\b(CHANGE_ME|TODO|TBD)\b',re.I)
REQ_TYPES={'functional','nonfunctional','visual','data','integration','operational'}
PRIORITIES={'must','should','could','wont'}
REQ_STATUS={'confirmed','assumed','open'}
GAP_IMPACT={'blocking','nonblocking'}
GAP_RESOLUTION={'open','answered','assumption','not-applicable'}


def text_ready(path:Path,minimum:int=40)->bool:
    if not path.exists(): return False
    text=path.read_text(encoding='utf-8',errors='replace').strip(); return len(text)>=minimum and not PLACEHOLDER.search(text)


def heading_anchors(text:str)->set[str]:
    anchors=set()
    for line in text.splitlines():
        if not line.lstrip().startswith('#'): continue
        title=line.lstrip('#').strip().lower(); slug=re.sub(r'[^\w\s-]','',title,flags=re.UNICODE); slug=re.sub(r'[\s_]+','-',slug).strip('-')
        if slug: anchors.add(slug)
    return anchors


def cycle_nodes(deps:dict[str,list[str]])->set[str]:
    visiting=set(); visited=set(); bad=set()
    def visit(node,path):
        if node in visiting:
            bad.update(path[path.index(node):] if node in path else [node]); return
        if node in visited: return
        visiting.add(node); path.append(node)
        for dep in deps.get(node,[]): visit(dep,path)
        path.pop(); visiting.remove(node); visited.add(node)
    for node in deps: visit(node,[])
    return bad


def draft_errors(spec:Path)->list[str]:
    errors=[]; required=['source.md','overview.md','requirements.json','gaps.json','task-map.json','system-impact.md','test-strategy.md','decisions.md','state.json']
    for name in required:
        if not (spec/name).exists(): errors.append(f'{name} is missing')
    if errors: return errors
    for name in ('source.md','overview.md','system-impact.md','test-strategy.md','decisions.md'):
        if not text_ready(spec/name): errors.append(f'{name} still contains placeholders or is too empty')
    try: req_data=read_json(spec/'requirements.json'); gap_data=read_json(spec/'gaps.json'); task_data=read_json(spec/'task-map.json')
    except Exception as exc: return errors+[f'invalid JSON: {exc}']
    spec_ids={req_data.get('spec_id'),gap_data.get('spec_id'),task_data.get('spec_id')}
    if len(spec_ids)!=1 or not str(next(iter(spec_ids),'')).startswith('SPEC-'): errors.append('spec_id must match across requirements, gaps, and task map')
    source_anchors=heading_anchors((spec/'source.md').read_text(encoding='utf-8',errors='replace'))
    reqs=req_data.get('requirements')
    if not isinstance(reqs,list) or not reqs: return errors+['requirements must be a non-empty array']
    req_ids=set(); wont_ids=set()
    for i,req in enumerate(reqs,1):
        rid=str(req.get('id','')).strip(); label=rid or f'requirement #{i}'
        if not re.fullmatch(r'REQ-\d{3,}',rid): errors.append(f'{label}: id must look like REQ-001')
        if rid in req_ids: errors.append(f'{label}: duplicate id')
        req_ids.add(rid)
        if req.get('priority')=='wont': wont_ids.add(rid)
        statement=str(req.get('statement','')).strip()
        if len(statement)<12 or PLACEHOLDER.search(statement): errors.append(f'{label}: statement is not concrete')
        if req.get('type') not in REQ_TYPES: errors.append(f'{label}: invalid type')
        if req.get('priority') not in PRIORITIES: errors.append(f'{label}: invalid priority')
        if req.get('status') not in REQ_STATUS: errors.append(f'{label}: invalid status')
        refs=req.get('source_refs')
        if not isinstance(refs,list) or not refs or any(not str(x).strip() for x in refs): errors.append(f'{label}: source_refs are required')
        else:
            for ref in refs:
                if not str(ref).startswith('source.md#'): errors.append(f'{label}: source ref must point into source.md')
                else:
                    anchor=str(ref).split('#',1)[1]
                    if anchor not in source_anchors: errors.append(f'{label}: source anchor does not exist: {anchor}')
        hint=str(req.get('acceptance_hint','')).strip()
        if len(hint)<8 or PLACEHOLDER.search(hint): errors.append(f'{label}: acceptance_hint is missing')
    gaps=gap_data.get('gaps')
    if not isinstance(gaps,list): errors.append('gaps must be an array')
    else:
        gap_ids=set()
        for i,gap in enumerate(gaps,1):
            gid=str(gap.get('id','')).strip(); label=gid or f'gap #{i}'
            if not re.fullmatch(r'GAP-\d{3,}',gid): errors.append(f'{label}: id must look like GAP-001')
            if gid in gap_ids: errors.append(f'{label}: duplicate id')
            gap_ids.add(gid)
            question=str(gap.get('question','')).strip()
            if len(question)<8 or PLACEHOLDER.search(question): errors.append(f'{label}: question is not concrete')
            if gap.get('impact') not in GAP_IMPACT: errors.append(f'{label}: invalid impact')
            if gap.get('resolution') not in GAP_RESOLUTION: errors.append(f'{label}: invalid resolution')
            affected=gap.get('affected_requirement_ids',[])
            if any(x not in req_ids for x in affected): errors.append(f'{label}: references an unknown requirement')
            if gap.get('resolution') in {'answered','assumption'}:
                answer=str(gap.get('answer','')).strip()
                if len(answer)<4 or PLACEHOLDER.search(answer): errors.append(f'{label}: resolved gap needs an answer')
    tasks=task_data.get('tasks')
    if not isinstance(tasks,list) or not tasks: return errors+['task-map tasks must be a non-empty array']
    task_ids=set(); covered=set(); deps={}
    for i,task in enumerate(tasks,1):
        tid=str(task.get('id','')).strip(); label=tid or f'task #{i}'
        if not re.fullmatch(r'TASK-\d{3,}',tid): errors.append(f'{label}: id must look like TASK-001')
        if tid in task_ids: errors.append(f'{label}: duplicate id')
        task_ids.add(tid)
        title=str(task.get('title','')).strip()
        if len(title)<8 or PLACEHOLDER.search(title): errors.append(f'{label}: title is not concrete')
        refs=task.get('requirement_ids')
        if not isinstance(refs,list) or not refs: errors.append(f'{label}: requirement_ids are required')
        else:
            unknown=set(refs)-req_ids
            if unknown: errors.append(f'{label}: unknown requirements {sorted(unknown)}')
            forbidden=set(refs)&wont_ids
            if forbidden: errors.append(f'{label}: task references out-of-scope wont requirements {sorted(forbidden)}')
            covered.update(refs)
        dep_list=task.get('depends_on',[])
        if not isinstance(dep_list,list): errors.append(f'{label}: depends_on must be an array'); dep_list=[]
        deps[tid]=dep_list
        risk=task.get('risk')
        if not isinstance(risk,dict): errors.append(f'{label}: risk object is required'); continue
        for key in ('architecture_change','data_migration','security_sensitive','critical_visual','unclear_requirements','existing_tests','irreversible'):
            if not isinstance(risk.get(key),bool): errors.append(f'{label}: risk.{key} must be boolean')
        count=risk.get('cross_module_count')
        if not isinstance(count,int) or count<0: errors.append(f'{label}: risk.cross_module_count must be a nonnegative integer')
    for tid,dep_list in deps.items():
        for dep in dep_list:
            if dep not in task_ids: errors.append(f'{tid}: unknown dependency {dep}')
            if dep==tid: errors.append(f'{tid}: cannot depend on itself')
    cycles=cycle_nodes(deps)
    if cycles: errors.append(f'task dependency cycle detected: {sorted(cycles)}')
    missing=(req_ids-wont_ids)-covered
    if missing: errors.append(f'requirements missing from task map: {sorted(missing)}')
    return errors


def ready_errors(spec:Path)->list[str]:
    errors=draft_errors(spec)
    if errors: return errors
    req_data=read_json(spec/'requirements.json'); gap_data=read_json(spec/'gaps.json')
    for req in req_data['requirements']:
        if req.get('status')=='open': errors.append(f"{req['id']}: requirement is still open")
    for gap in gap_data.get('gaps',[]):
        if gap.get('impact')=='blocking' and gap.get('resolution')=='open': errors.append(f"{gap['id']}: blocking gap is unresolved")
    routing=spec/'routing.json'
    if not routing.exists(): errors.append('routing.json is missing; run route_work.py --spec')
    else:
        data=read_json(routing)
        if data.get('spec_id')!=req_data.get('spec_id'): errors.append('routing.json belongs to another spec')
        if data.get('task_map_sha256')!=sha256_file(spec/'task-map.json'): errors.append('routing.json is stale')
    return errors


def main()->int:
    parser=argparse.ArgumentParser(); parser.add_argument('spec_folder',type=Path); parser.add_argument('--phase',choices=('draft','ready','locked'),required=True)
    args=parser.parse_args(); spec=resolve_active_spec(args.spec_folder); errors=draft_errors(spec) if args.phase=='draft' else ready_errors(spec)
    if args.phase=='locked':
        lock=spec/'spec-lock.json'
        if not lock.exists(): errors.append('spec-lock.json is missing')
        else:
            data=read_json(lock)
            for name in ('source.md','overview.md','requirements.json','gaps.json','task-map.json','system-impact.md','test-strategy.md','decisions.md','routing.json'):
                path=spec/name
                if not path.exists() or data.get('files',{}).get(name)!=sha256_file(path): errors.append(f'{name} changed after spec lock')
    if errors:
        for error in errors: print(f'ERROR: {error}',file=sys.stderr)
        return 1
    print(f'{args.phase.upper()} spec gate passed for {spec.name}.'); return 0


if __name__=='__main__': raise SystemExit(main())
