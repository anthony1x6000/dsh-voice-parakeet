export const STYLES = `
.vp-trigger {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; flex: none;
  border: 0; border-radius: 50%; background: transparent;
  color: var(--dsw-alias-label-secondary); cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}
.vp-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.vp-trigger:disabled { opacity: 0.4; cursor: default; }
.vp-row { display: flex; align-items: center; gap: 10px; width: 100%; min-width: 0; min-height: 34px; }
.vp-round {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; flex: none;
  border: 0; border-radius: 50%; cursor: pointer;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.vp-round:hover { background: var(--dsw-alias-interactive-bg-hover-solid); color: var(--dsw-alias-label-primary); }
.vp-round[data-stop='true'] { color: var(--dsw-alias-state-error-primary); }
.vp-bars { display: inline-flex; align-items: center; gap: 3px; flex: none; height: 26px; }
.vp-bar {
  width: 3px; min-height: 3px; border-radius: 2px;
  background: var(--dsw-alias-state-error-primary);
  transition: height 60ms linear;
}
.vp-hint {
  flex: 1; min-width: 0; font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.vp-hint[data-error='true'] { color: var(--dsw-alias-state-error-primary); white-space: normal; }
.vp-inline {
  flex: none; border: 0; background: transparent; padding: 2px 6px; border-radius: 6px;
  color: var(--dsw-alias-state-business-primary); font: inherit; font-size: 12px; cursor: pointer;
}
.vp-inline:hover { background: var(--dsw-alias-interactive-bg-hover); }
.vp-dot {
  width: 7px; height: 7px; border-radius: 50%; flex: none;
  background: var(--dsw-alias-state-business-primary);
  animation: vp-blink 1s ease-in-out infinite;
}
@keyframes vp-blink { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
`
