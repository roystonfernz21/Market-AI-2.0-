import React, { useState } from 'react';
import { Download, MoreVertical, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  className = '',
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Automatically suppress once launched as an installed standalone iOS/Android/Desktop app
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="Install Market AI app on iOS or Android"
        title="Install Market AI App (iOS & Android)"
        className={`h-9 px-2.5 sm:px-3 text-xs font-medium rounded-md border border-[#38BDF8]/40 bg-[#0891B2]/15 hover:bg-[#0891B2]/25 hover:border-[#67E8F9] text-[#67E8F9] transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${className}`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        {!compact && <span className="hidden sm:inline">Install App</span>}
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowGuide(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install Market AI on Apple iOS and Android"
            className="w-full max-w-md max-h-[88dvh] overflow-y-auto rounded-xl bg-[#0F172A] border border-[#334155] p-5 shadow-2xl space-y-4 text-xs text-[#E2E8F0]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-[#38BDF8]" />
                <h2 className="text-base font-semibold text-white">Install Market AI App</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="p-1 text-[#94A3B8] hover:text-white rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Add Market AI to your phone&apos;s Home Screen for full-screen native launch, app icon,
              saved broker login, and offline shell caching.
            </p>

            {/* Apple iOS Guide */}
            <div
              className={`p-3.5 rounded-lg border space-y-2 ${
                isIOS
                  ? 'bg-[#2563EB]/15 border-[#38BDF8]/60'
                  : 'bg-[#0B111A] border-[#1E293B]'
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white">Apple iPhone &amp; iPad (Safari)</h3>
                {isIOS && (
                  <span className="text-[10px] font-mono text-[#67E8F9] uppercase">This Device</span>
                )}
              </div>
              <ol className="space-y-2 text-[11px] text-[#CBD5E1]">
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">1.</span>
                  <span>
                    Open this page in <strong className="text-white">Safari</strong>.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">2.</span>
                  <span className="leading-relaxed">
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1E293B] text-white font-medium align-middle">
                      <Share className="w-3 h-3 text-[#38BDF8]" /> Share
                    </span>{' '}
                    button in the bottom Safari toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">3.</span>
                  <span className="leading-relaxed">
                    Scroll down, tap{' '}
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1E293B] text-white font-medium align-middle">
                      <PlusSquare className="w-3 h-3 text-[#34D399]" /> Add to Home Screen
                    </span>
                    , then tap <strong className="text-white">Add</strong>.
                  </span>
                </li>
              </ol>
            </div>

            {/* Android Guide */}
            <div
              className={`p-3.5 rounded-lg border space-y-2 ${
                isAndroid
                  ? 'bg-[#2563EB]/15 border-[#38BDF8]/60'
                  : 'bg-[#0B111A] border-[#1E293B]'
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white">Android (Chrome / Edge)</h3>
                {isAndroid && (
                  <span className="text-[10px] font-mono text-[#67E8F9] uppercase">This Device</span>
                )}
              </div>
              <ol className="space-y-2 text-[11px] text-[#CBD5E1]">
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">1.</span>
                  <span>
                    Open this page in <strong className="text-white">Chrome</strong> on Android.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">2.</span>
                  <span className="leading-relaxed">
                    Tap the browser menu{' '}
                    <span className="inline-flex items-center px-1 py-0.5 rounded bg-[#1E293B] text-white align-middle">
                      <MoreVertical className="w-3 h-3 text-[#38BDF8]" />
                    </span>{' '}
                    in the top-right corner (or tap <strong className="text-white">Install App</strong> when prompted).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-mono text-[#38BDF8] font-semibold shrink-0">3.</span>
                  <span>
                    Tap <strong className="text-white">Install app</strong> or{' '}
                    <strong className="text-white">Add to Home screen</strong>.
                  </span>
                </li>
              </ol>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full h-9 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
