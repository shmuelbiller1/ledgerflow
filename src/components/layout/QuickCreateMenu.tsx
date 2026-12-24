import React, { useState } from "react";
import { createPortal } from "react-dom";
import {
  Plus,
  FileText,
  Users,
  UserCheck,
  Calculator,
  FileSpreadsheet,
  X,
  Camera,
} from "lucide-react";
import SnapReceiptDialog from "./SnapReceiptDialog";
import { useUIStore } from "../../stores/useUIStore";
import { useCurrentRole } from "../../hooks/useCurrentRole";
import { useDialog } from "../../hooks/useDialog";
import type { NewRecordType } from "../../lib/recordLinks";
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

const ACTIONS = [
  { type: "invoice", get label() { return layoutWords.t('quickCreateMenu.invoice'); }, icon: FileText },
  { type: "customer", get label() { return layoutWords.t('quickCreateMenu.customer'); }, icon: Users },
  { type: "bill", get label() { return layoutWords.t('quickCreateMenu.bill'); }, icon: FileSpreadsheet },
  { type: "vendor", get label() { return layoutWords.t('quickCreateMenu.vendor'); }, icon: UserCheck },
  { type: "journalEntry", get label() { return layoutWords.t('quickCreateMenu.journalEntry'); }, icon: Calculator },
] satisfies Array<{ type: NewRecordType; label: string; icon: typeof Plus }>;

export default function QuickCreateMenu({
  phone = false,
}: {
  phone?: boolean;
}) {
  const t = useArea(layoutWords);
  const [isOpen, setIsOpen] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const openNewRecord = useUIStore((state) => state.openNewRecord);
  const canCreate = useCurrentRole() !== "viewer";
  const { dialogProps, titleId } = useDialog(() => setIsOpen(false), isOpen);

  return (
    <div className={phone ? "contents" : "relative"}>
      <button
        type="button"
        aria-label={t('quickCreateMenu.new')}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        disabled={!canCreate}
        title={
          canCreate
            ? t('quickCreateMenu.createRecord')
            : t('quickCreateMenu.creatingRecordsRequiresEditAccess')
        }
        onClick={() => setIsOpen(true)}
        className={
          phone
            ? "flex flex-1 min-w-[44px] h-16 flex-col items-center justify-center gap-0.5 rounded-lg bg-[var(--brass)] text-[var(--on-brass)] shadow-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-4px]"
            : "hidden md:flex shrink-0 min-h-11 min-w-11 items-center justify-center rounded-lg text-sm font-medium"
        }
      >
        <span
          className={
            phone
              ? "contents"
              : "inline-flex items-center gap-1.5 bg-[var(--brass)] text-[var(--on-brass)] hover:opacity-90 px-3 py-1.5 rounded-lg shadow-sm"
          }
        >
          <Plus aria-hidden="true" size={phone ? 22 : 16} />
          <span className={phone ? "text-xs" : "hidden lg:inline"}>
            {t('quickCreateMenu.new')}
          </span>
        </span>
      </button>
      {isOpen &&
        createPortal(
          <div
            {...dialogProps}
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4"
          >
            <div className="w-full max-w-sm rounded-2xl bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] shadow-xl p-3">
              <div className="flex items-center justify-between gap-2 px-2">
                <h2 id={titleId} className="font-semibold">
                  {t('quickCreateMenu.createNew')}
                </h2>
                <button
                  type="button"
                  aria-label={t('quickCreateMenu.closeCreateMenu')}
                  className="min-h-11 min-w-11 flex items-center justify-center"
                  onClick={() => setIsOpen(false)}
                >
                  <X aria-hidden="true" size={20} />
                </button>
              </div>
              {ACTIONS.map(({ type, label, icon: Icon }) => (
                <button
                  key={type}
                  type="button"
                  disabled={!canCreate}
                  onClick={() => {
                    setIsOpen(false);
                    openNewRecord(type);
                  }}
                  className="w-full min-h-11 flex items-center gap-3 px-3 py-2 text-sm hover:bg-[var(--ink)] rounded-xl text-start disabled:opacity-50"
                >
                  <Icon aria-hidden="true" size={18} />
                  {label}
                </button>
              ))}
              <button
                type="button"
                disabled={!canCreate}
                onClick={() => {
                  setIsOpen(false);
                  setSnapping(true);
                }}
                className="w-full min-h-11 flex items-center gap-3 px-3 py-2 text-sm hover:bg-[var(--ink)] rounded-xl text-start disabled:opacity-50"
              >
                <Camera aria-hidden="true" size={18} />
                {t('quickCreateMenu.snapReceipt')}
              </button>
            </div>
          </div>,
          document.body,
        )}
      {snapping && <SnapReceiptDialog onClose={() => setSnapping(false)} />}
    </div>
  );
}
