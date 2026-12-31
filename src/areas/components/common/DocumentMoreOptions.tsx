import React, { useState } from "react";
import ExpandableSection from "../ui/ExpandableSection";
import { useAuthStore } from "../../stores/useAuthStore";
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

interface Props {
  kind: "invoice" | "bill";
  documentKey: string;
  hasValues: boolean;
  children: React.ReactNode;
}

function savedChoice(key: string): boolean {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function Options({
  preferenceKey,
  hasValues,
  children,
}: Omit<Props, "kind" | "documentKey"> & { preferenceKey: string }) {
  const t = useArea(commonWords);
  const [state, setState] = useState(() => ({
    hasValues,
    expanded: hasValues || savedChoice(preferenceKey),
  }));
  if (state.hasValues !== hasValues) {
    // A customer/default or pre-filled document can bring optional values in after mounting.
    setState({ hasValues, expanded: hasValues || state.expanded });
  }
  return (
    <ExpandableSection
      title={t('documentMoreOptions.moreOptions')}
      open={state.expanded}
      onOpenChange={(expanded, source) => {
        setState((previous) =>
          previous.expanded === expanded ? previous : { ...previous, expanded },
        );
        // Save the display preference only for a deliberate summary click, never the document,
        // never another person's choice, and never because validation had to reveal a field.
        if (source !== 'summary') return;
        try {
          localStorage.setItem(preferenceKey, String(expanded));
        } catch {
          /* Storage is optional. */
        }
      }}
      onInvalidCapture={(event) => {
        // Reveal before native validation tries to focus an invalid field in the closed section.
        event.currentTarget.open = true;
        setState((previous) => ({ ...previous, expanded: true }));
      }}
      className="bg-[var(--surface)]"
      bodyClassName="space-y-6 p-4"
    >
      {children}
    </ExpandableSection>
  );
}

/** Every field stays mounted; collapsing changes presentation, not the saved document. */
export default function DocumentMoreOptions({
  kind,
  documentKey,
  ...props
}: Props) {
  const person = useAuthStore((s) => s.user?.uid || "guest");
  const preferenceKey = `lf_document_more_options:${encodeURIComponent(person)}:${kind}`;
  return (
    <Options
      key={`${preferenceKey}:${documentKey}`}
      preferenceKey={preferenceKey}
      {...props}
    />
  );
}
