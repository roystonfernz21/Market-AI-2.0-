import { ExecutionLogEntry, TradeSignal } from './types';

function sanitizeCsvCell(val: string | number): string {
  const str = String(val);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildSignalsCsv(signals: TradeSignal[]): string {
  const headers = [
    'Symbol',
    'Sector',
    'Action',
    'Confidence',
    'Royston_Green_Dot',
    'Dot_Accuracy_Grade',
    'Dot_Volume',
    'Yearly_Pivot_Confluence',
    'LTP_INR',
    'Change_Pct',
    'RSI_14',
    'Sector_Quadrant',
    'VP_POC',
    'Entry',
    'StopLoss',
    'Target1',
    'Target2',
    'RR_Ratio',
    'Option_Contract',
    'Option_Est_Premium',
    'Lot_Size',
  ];

  const rows = signals.map((s) => {
    const dot = s.royston.latestGreenDot;
    const dotStatus = dot
      ? dot.barsAgo === 0
        ? 'TODAY'
        : dot.barsAgo <= 5
          ? `${dot.barsAgo}D_AGO`
          : 'NONE'
      : 'NONE';

    return [
      s.symbol,
      s.sector,
      s.action,
      s.confidence,
      dotStatus,
      dot && dot.barsAgo <= 5 ? dot.accuracyGrade : '-',
      dot && dot.barsAgo <= 5 ? dot.formattedVolume : '-',
      dot && dot.barsAgo <= 5 ? dot.nearYearlyPivot ?? '-' : '-',
      s.ltp,
      s.changePct,
      s.rsi14,
      s.sectorQuadrant,
      s.volumeProfile.poc,
      s.entryPrice,
      s.stopLoss,
      s.target1,
      s.target2,
      s.riskReward,
      s.optionIdea.contractLabel,
      s.optionIdea.estimatedPremium,
      s.lotSize,
    ]
      .map(sanitizeCsvCell)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildLogsJson(logs: ExecutionLogEntry[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      count: logs.length,
      entries: logs,
    },
    null,
    2
  );
}
