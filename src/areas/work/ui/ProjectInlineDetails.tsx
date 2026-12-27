import React from 'react';
import { formatCurrency } from '../../../lib/utils';
import type { Project } from '../../../types';
import { RecordInlineField } from '../../../components/ui/RecordInlineField';
import { projectsWords } from '../../../locales/areas/projects';
import { useArea } from '../../../locales/useArea';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { AGREED_PRICE_FIELD, agreedPriceOf } from '../domain/workInProgress';
export function ProjectInlineDetails({ project, canWrite = true }: { project: Project; canWrite?: boolean }) {
  const t = useArea(projectsWords);
  const bookCurrency = useBookCurrency();
  return <div className="flex flex-wrap gap-3 text-xs">
    <span>{t('projectInlineDetails.client')} <RecordInlineField collection="projects" record={project} field="metadata.client" canEdit={canWrite} label={t('projectInlineDetails.client2', { name: project.name })} placeholder={t('projectInlineDetails.addClient')} /></span>
    <span>{t('projectInlineDetails.budget')} <RecordInlineField collection="projects" record={project} field="budgetCents" kind="money" canEdit={canWrite} display={formatCurrency(project.budgetCents || 0, bookCurrency)} label={t('projectInlineDetails.budget2', { name: project.name })} /></span>
    <span>{t('projectInlineDetails.price')} <RecordInlineField collection="projects" record={project} field={AGREED_PRICE_FIELD} kind="money" canEdit={canWrite} display={formatCurrency(agreedPriceOf(project), bookCurrency)} label={t('projectInlineDetails.price2', { name: project.name })} /></span>
    <RecordInlineField collection="projects" record={project} field="status" kind="select" canEdit={canWrite} options={['active', 'completed', 'archived'].map(value => ({ value, label: value }))} label={t('projectInlineDetails.status', { name: project.name })} />
  </div>;
}
