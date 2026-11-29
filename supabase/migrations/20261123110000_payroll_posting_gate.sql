-- PY-01 (audit #1002): estimated pay runs are posted only once an owner turns on
-- `workspaces.payrollPosting` (written by the server only, so it is allowed and immutable for
-- browser saves), and an employee's own city income tax applies only through `employees.localTaxCode`
-- (residency or work location; the state alone no longer applies NYC tax). A name already listed is
-- harmless (the guard tests `= any`).

update public.lf_rules
set allowed_keys = allowed_keys || array['payrollPosting']
where table_name = 'workspaces' and not ('payrollPosting' = any(allowed_keys));

update public.lf_rules
set immutable_keys = immutable_keys || array['payrollPosting']
where table_name = 'workspaces' and not ('payrollPosting' = any(immutable_keys));

update public.lf_rules
set allowed_keys = allowed_keys || array['localTaxCode']
where table_name = 'employees' and not ('localTaxCode' = any(allowed_keys));
