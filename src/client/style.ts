// Styles injected once by the avatar layer. Kept apart from the markup so the
// component files describe structure and behavior, not paint.
export const STYLE = `
.noesia-layer { font-family: inherit; }
.noesia-btn {
  width: 34px; height: 34px; padding: 0; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--dsw-alias-border-l1);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
  color: var(--dsw-alias-label-secondary);
  box-shadow: 0 4px 14px rgba(15, 18, 25, 0.10);
  cursor: pointer; pointer-events: auto;
  transition: transform 140ms ease, color 140ms ease, opacity 140ms ease;
  backdrop-filter: blur(10px);
}
.noesia-btn:hover { transform: translateY(-1px); color: var(--dsw-alias-label-primary); }
.noesia-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.noesia-btn[disabled] { opacity: 0.35; cursor: default; transform: none; }
.noesia-btn-danger { color: var(--dsw-alias-state-error-primary); }
.noesia-menu-item {
  width: 100%; padding: 7px 9px; border: 0; border-radius: 9px;
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; text-align: left; cursor: pointer;
}
.noesia-menu-item small { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; }
.noesia-menu-item:hover:not([disabled]) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, var(--dsw-alias-brand-primary) 30%); }
.noesia-menu-item[data-current="true"] { color: var(--dsw-alias-brand-primary); }
.noesia-menu-item[disabled] { opacity: 0.38; cursor: default; }
.noesia-bubble:hover { transform: scale(1.04); }
.noesia-pulse { animation: noesia-pulse 2.4s ease-in-out infinite; }
.noesia-in { animation: noesia-in 220ms ease-out both; }
.noesia-stage { animation: noesia-breathe 5.2s ease-in-out infinite; transform-origin: 50% 70%; }
.noesia-status-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-secondary); opacity: .55; }
.noesia-status-dot[data-presence="listening"] { background: var(--dsw-alias-brand-primary); opacity: .9; animation: noesia-dot 2.6s ease-in-out infinite; }
.noesia-status-dot[data-presence="connecting"] { background: var(--dsw-alias-brand-primary); opacity: .8; animation: noesia-dot 1s ease-in-out infinite; }
.noesia-status-dot[data-presence="thinking"] { background: #d6a347; opacity: 1; animation: noesia-dot 1.1s ease-in-out infinite; }
.noesia-status-dot[data-presence="speaking"] { background: var(--dsw-alias-state-success-primary); opacity: 1; }
.noesia-status-dot[data-presence="error"] { background: var(--dsw-alias-state-error-primary); opacity: 1; }
.noesia-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; margin-left: 1px; }
.noesia-eq i { display: block; width: 2px; border-radius: 2px; background: currentColor; animation: noesia-eq .8s ease-in-out infinite; }
.noesia-eq i:nth-child(2) { animation-delay: .12s; }
.noesia-eq i:nth-child(3) { animation-delay: .24s; }
.noesia-eq i:nth-child(4) { animation-delay: .36s; }
.noesia-think { display: inline-flex; gap: 2px; margin-left: 1px; }
.noesia-think i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: noesia-think 1.2s ease-in-out infinite; }
.noesia-think i:nth-child(2) { animation-delay: .15s; }
.noesia-think i:nth-child(3) { animation-delay: .3s; }
@keyframes noesia-in { from { opacity: 0; transform: translateY(4px) translateX(-50%) scale(.98); } to { opacity: 1; transform: translateY(0) translateX(-50%) scale(1); } }
@keyframes noesia-pulse { 0%,100% { opacity: .55; transform: scale(.98); } 50% { opacity: .95; transform: scale(1.02); } }
@keyframes noesia-breathe { 0%,100% { transform: scale(1); } 50% { transform: scale(1.008); } }
@keyframes noesia-dot { 0%,100% { opacity: .5; } 50% { opacity: 1; } }
@keyframes noesia-eq { 0%,100% { height: 3px; opacity: .55; } 50% { height: 11px; opacity: 1; } }
@keyframes noesia-think { 0%,100% { opacity: .3; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-2px); } }
@media (prefers-reduced-motion: reduce) {
  .noesia-in, .noesia-pulse, .noesia-stage, .noesia-status-dot, .noesia-eq i, .noesia-think i { animation: none !important; }
  .noesia-btn { transition: none; }
}
`
