import React from 'react';
import {
  AlignJustify,
  Crosshair,
  Magnet,
  Minus,
  Pencil,
  SeparatorVertical,
  Slash,
  Square,
  Trash2,
  TrendingDown,
  TrendingUp,
  Type as TypeIcon,
  Undo2,
} from 'lucide-react';
import { ChartDrawingTool } from '../../engine/customStrategy';

interface ChartDrawingSidebarProps {
  activeTool: ChartDrawingTool;
  magnetEnabled: boolean;
  drawingsCount: number;
  onSelectTool: (tool: ChartDrawingTool) => void;
  onToggleMagnet: () => void;
  onUndo: () => void;
  onClearAll: () => void;
}

const TOOL_BUTTONS: Array<{
  id: ChartDrawingTool;
  label: string;
  shortcut: string;
  icon: React.ReactNode;
}> = [
  { id: 'CURSOR', label: 'Crosshair / Pan & Select', shortcut: 'Esc', icon: <Crosshair className="w-4 h-4" /> },
  { id: 'TRENDLINE', label: 'Trend Line', shortcut: 'Alt+T', icon: <Slash className="w-4 h-4" /> },
  { id: 'HLINE', label: 'Horizontal Line', shortcut: 'Alt+H', icon: <Minus className="w-4 h-4" /> },
  { id: 'VLINE', label: 'Vertical Line', shortcut: 'Alt+V', icon: <SeparatorVertical className="w-4 h-4" /> },
  { id: 'RECTANGLE', label: 'Zone Rectangle', shortcut: 'R', icon: <Square className="w-4 h-4" /> },
  { id: 'FIB', label: 'Fib Retracement', shortcut: 'Alt+F', icon: <AlignJustify className="w-4 h-4" /> },
  { id: 'LONG_POSITION', label: 'Long Position R:R', shortcut: 'L', icon: <TrendingUp className="w-4 h-4" /> },
  { id: 'SHORT_POSITION', label: 'Short Position R:R', shortcut: 'S', icon: <TrendingDown className="w-4 h-4" /> },
  { id: 'FREEHAND', label: 'Brush / Draw', shortcut: 'B', icon: <Pencil className="w-4 h-4" /> },
  { id: 'TEXT', label: 'Text Annotation', shortcut: 'T', icon: <TypeIcon className="w-4 h-4" /> },
];

export const ChartDrawingSidebar: React.FC<ChartDrawingSidebarProps> = ({
  activeTool,
  magnetEnabled,
  drawingsCount,
  onSelectTool,
  onToggleMagnet,
  onUndo,
  onClearAll,
}) => {
  return (
    <aside
      aria-label="Chart drawing tools"
      className="flex lg:flex-col items-center gap-1 p-1.5 bg-[#0B111A] border border-[#1E293B] rounded-md overflow-x-auto lg:overflow-visible shrink-0"
    >
      {TOOL_BUTTONS.map((tool) => {
        const active = activeTool === tool.id;
        return (
          <button
            key={tool.id}
            type="button"
            aria-label={tool.label}
            aria-pressed={active}
            title={`${tool.label} (${tool.shortcut})`}
            onClick={() => onSelectTool(tool.id)}
            className={`w-8 h-8 rounded flex items-center justify-center transition-colors shrink-0 ${
              active
                ? 'bg-[#2563EB] text-white'
                : 'text-[#94A3B8] hover:text-white hover:bg-[#1E293B]'
            }`}
          >
            {tool.icon}
          </button>
        );
      })}

      <div className="w-px h-5 lg:w-5 lg:h-px bg-[#1E293B] my-0.5 shrink-0" />

      <button
        type="button"
        aria-label="Toggle OHLC Magnet Snap"
        aria-pressed={magnetEnabled}
        title="Magnet Mode (Snap to Open/High/Low/Close)"
        onClick={onToggleMagnet}
        className={`w-8 h-8 rounded flex items-center justify-center transition-colors shrink-0 ${
          magnetEnabled
            ? 'bg-[#38BDF8]/20 text-[#38BDF8] border border-[#38BDF8]/60'
            : 'text-[#94A3B8] hover:text-white hover:bg-[#1E293B]'
        }`}
      >
        <Magnet className="w-4 h-4" />
      </button>

      <button
        type="button"
        disabled={drawingsCount === 0}
        aria-label="Undo last chart drawing"
        title="Undo Last Drawing"
        onClick={onUndo}
        className="w-8 h-8 rounded flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1E293B] disabled:opacity-35 shrink-0"
      >
        <Undo2 className="w-4 h-4" />
      </button>

      <button
        type="button"
        disabled={drawingsCount === 0}
        aria-label="Remove all chart drawings"
        title={`Remove All (${drawingsCount})`}
        onClick={onClearAll}
        className="w-8 h-8 rounded flex items-center justify-center text-[#94A3B8] hover:text-[#F23645] hover:bg-[#1E293B] disabled:opacity-35 shrink-0"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </aside>
  );
};
