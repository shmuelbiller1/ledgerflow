import React from 'react';
import { code128Geometry, code128Problem } from '../../../lib/code128';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';

/** Black bars on a white background, including the scanner's quiet zones, in every theme. */
export default function AssetBarcode({ tag }: { tag: string }) {
  const t = useArea(assetsWords);
  const problem = code128Problem(tag);
  // Preserve existing non-ASCII tags; the QR label still works. Never silently rewrite identity.
  if (problem) return <p className="text-xs text-[var(--muted)]">{t('assetBarcode.code128UnavailableTagUse')}</p>;
  const { width, bars } = code128Geometry(tag);
  return (
    <svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label={t('assetBarcode.code128Barcode', { tag })}
      viewBox={`0 0 ${width} 44`} className="w-full h-11" shapeRendering="crispEdges" style={{ direction: 'ltr' }}>
      <rect width={width} height={44} fill="var(--paper)" />
      {bars.map(bar => <rect key={bar.x} x={bar.x} y={2} width={bar.width} height={40} fill="var(--paper-ink)" />)}
    </svg>
  );
}
