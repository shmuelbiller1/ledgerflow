-- A project made by the project.create command or the developer API kept its budget as budgetLimitCents, a field no
-- screen or report reads, so it looked like a project without a budget. The command now writes budgetCents, the field
-- of every other project. Here the projects made before get it too. A budget entered since on the screen stays.
update public.projects
   set data = (data - 'budgetLimitCents')
       || case
            when coalesce(jsonb_typeof(data -> 'budgetCents') = 'number' and (data ->> 'budgetCents')::numeric <> 0, false) then '{}'::jsonb
            when jsonb_typeof(data -> 'budgetLimitCents') = 'number' then jsonb_build_object('budgetCents', data -> 'budgetLimitCents')
            else '{}'::jsonb
          end
       || case when data ? 'type' then '{}'::jsonb else jsonb_build_object('type', 'general') end
 where data ? 'budgetLimitCents';
