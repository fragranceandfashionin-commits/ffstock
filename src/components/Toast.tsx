import React, { createContext, useContext, useState, useCallback, useMemo } from 'react';
import { CheckCircle2, AlertTriangle, AlertCircle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

export type ToastAction = {
  label: string;
  onClick: () => void;
};

export type ToastMessage = {
  id: string;
  type: ToastType;
  title?: string;
  message: string;
  duration?: number;
  action?: ToastAction;
};

type ToastContextValue = {
  showToast: (message: string, type?: ToastType, title?: string, duration?: number, action?: ToastAction) => void;
  success: (message: string, titleOrAction?: string | { action?: ToastAction }, action?: ToastAction) => void;
  error: (message: string, title?: string) => void;
  info: (message: string, title?: string) => void;
  warning: (message: string, title?: string) => void;
  removeToast: (id: string) => void;
};

const NOOP_TOAST: ToastContextValue = {
  showToast: () => {},
  success: () => {},
  error: () => {},
  info: () => {},
  warning: () => {},
  removeToast: () => {},
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, type: ToastType = 'info', title?: string, duration = 6000, action?: ToastAction) => {
      const id = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const newToast: ToastMessage = { id, type, title, message, duration, action };

      setToasts((prev) => [...prev, newToast]);

      if (duration > 0) {
        setTimeout(() => {
          removeToast(id);
        }, duration);
      }
    },
    [removeToast]
  );

  const success = useCallback(
    (msg: string, titleOrAction?: string | { action?: ToastAction }, maybeAction?: ToastAction) => {
      if (typeof titleOrAction === 'object' && titleOrAction !== null) {
        showToast(msg, 'success', undefined, 8000, titleOrAction.action);
      } else {
        showToast(msg, 'success', titleOrAction, 6000, maybeAction);
      }
    },
    [showToast]
  );
  const error = useCallback((msg: string, title?: string) => showToast(msg, 'error', title, 8000), [showToast]);
  const info = useCallback((msg: string, title?: string) => showToast(msg, 'info', title), [showToast]);
  const warning = useCallback((msg: string, title?: string) => showToast(msg, 'warning', title, 7000), [showToast]);

  const contextValue = useMemo<ToastContextValue>(
    () => ({ showToast, success, error, info, warning, removeToast }),
    [showToast, success, error, info, warning, removeToast]
  );

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <ToastContainer toasts={toasts} onRemove={removeToast} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return NOOP_TOAST;
  }
  return ctx;
}

function ToastContainer({ toasts, onRemove }: { toasts: ToastMessage[]; onRemove: (id: string) => void }) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 right-4 left-4 sm:left-auto z-[100] flex flex-col gap-2.5 max-w-sm w-auto sm:w-full pointer-events-none sm:bottom-6 sm:right-6 print:hidden"
    >
      {toasts.map((t) => {
        const icons = {
          success: <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />,
          error: <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />,
          warning: <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />,
          info: <Info className="h-5 w-5 text-sky-600 shrink-0 mt-0.5" />,
        };

        const borders = {
          success: 'border-emerald-200 bg-white/95 shadow-emerald-950/5',
          error: 'border-rose-200 bg-white/95 shadow-rose-950/5',
          warning: 'border-amber-200 bg-white/95 shadow-amber-950/5',
          info: 'border-sky-200 bg-white/95 shadow-sky-950/5',
        };

        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex items-start gap-3 rounded-2xl border p-4 shadow-xl sm:backdrop-blur-md transition-all duration-200 animate-in fade-in slide-in-from-bottom-3 ${borders[t.type]}`}
          >
            {icons[t.type]}
            <div className="flex-1 min-w-0">
              {t.title && <p className="text-xs font-bold uppercase tracking-wider text-slate-800 mb-0.5">{t.title}</p>}
              <p className="text-sm font-medium text-slate-700 leading-snug break-words">{t.message}</p>
              {t.action && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      t.action?.onClick();
                      onRemove(t.id);
                    }}
                    className="inline-flex items-center text-xs font-bold uppercase tracking-wider px-2.5 py-1 bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition cursor-pointer shadow-xs"
                  >
                    {t.action.label}
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onRemove(t.id)}
              className="rounded-xl min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition shrink-0 cursor-pointer"
              aria-label="Close notification"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
