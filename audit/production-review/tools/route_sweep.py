#!/usr/bin/env python3
"""Batch 05 sweep: per route handler, does it read a workspace id or record id from the request
without an authorization helper or command executor in the handler body? Prints suspects only."""
import re, sys, pathlib
START = re.compile(r'^\s*(?:app|router|[A-Za-z]+Router)\.(get|post|put|patch|delete|all)\(\s*([\'"`][^\'"`]*[\'"`])')
AUTH = re.compile(r'authorizeWorkspace|assertWorkspaceAccess|requireWorkspaceRole|executeCommand|runRegisteredCommand|runNamedCommand|requireAdmin|requireSystemJob|requireLedgerWriter|membersGate|stockGate|guarded\(|isWorkspaceMemberData|roleInWorkspace|workspaceRole\(|loadQueriedWorkspaceLedger|getReportContext|assertMember|requireMember|assertSandbox|sandboxScope|ownerOf|\.uid\s*!==|uid\s*===|!==\s*\w*\.?uid|actor\(req\)|validateWorkspaceMember|allowMember|runLegacyCommand|workspaceInvocation|invocation\(req')
READS = re.compile(r'req\.(body|query|params)(\.workspaceId|\[.workspaceId.\]|\.\w*[Ii]d\b)|req\.params')
for f in sys.argv[1:]:
    text = pathlib.Path(f).read_text()
    lines = text.split('\n')
    # mergeParams sub-routers are mounted under /:workspaceId behind requireWorkspaceRole / members gates
    # (workspaceRoutes.ts, mountTeamRoutes); their handlers are tagged, not cleared.
    tag = ' [mergeParams: gated at mount]' if 'mergeParams: true' in text else ''
    starts = [i for i, l in enumerate(lines) if START.search(l)]
    for k, s in enumerate(starts):
        e = starts[k + 1] if k + 1 < len(starts) else len(lines)
        body = '\n'.join(lines[s:e])
        if READS.search(body) and not AUTH.search(body):
            m = START.search(lines[s])
            print(f'{pathlib.Path(f).name}:{s+1} {m.group(1).upper()} {m.group(2)}{tag}')
