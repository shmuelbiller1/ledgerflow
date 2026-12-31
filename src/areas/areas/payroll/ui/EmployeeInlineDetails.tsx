import React from 'react';
import type { Employee } from '../../../types';
import { RecordInlineField } from '../../../components/ui/RecordInlineField';
import { hrWords } from '../../../locales/areas/hr';
import { useArea } from '../../../locales/useArea';
export function EmployeeInlineDetails({ employee }: { employee: Employee }) {
 const t = useArea(hrWords);
 return <div className="flex flex-col gap-1">{(['name', 'email', 'role'] as const).map(field => <RecordInlineField key={field} collection="employees" record={employee} field={field} kind={field === 'email' ? 'email' : 'text'} label={field === 'name' ? t('employeeInlineDetails.name', { name: employee.name }) : field === 'email' ? t('employeeInlineDetails.email', { name: employee.name }) : t('employeeInlineDetails.role', { name: employee.name })} placeholder={t('employeeInlineDetails.add', { field })} />)}</div>;
}
