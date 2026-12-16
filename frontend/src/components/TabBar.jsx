// The one tab control used for every sub-tab bar in the app. Two or three tabs
// make a switch; more make a set of tiles (an even grid on a phone). `sub`
// marks a second row under another set, drawn lighter. Tabs carrying a `group`
// are laid out under those headings. A badge > 0 gets a red numbered circle
// (check forms waiting there).
export function TabBar({ tabs, active, onSelect, sub = false }) {
  const grouped = tabs.some((t) => t.group);
  const kind = !grouped && tabs.length <= 3 ? 'switch' : sub ? 'chips' : 'tiles';
  const groups = grouped ? [...new Set(tabs.map((t) => t.group))] : [null];

  const button = (t) => (
    <button
      key={t.key}
      type="button"
      onClick={() => onSelect(t.key)}
      className={active === t.key ? 'active' : ''}
      aria-pressed={active === t.key}
    >
      {t.label}
      {t.badge > 0 && <span className="tab-badge" aria-label={`${t.badge} waiting`}>{t.badge}</span>}
    </button>
  );

  return (
    <div className={`tabs tabs-${kind}`}>
      {groups.map((group) => {
        const inGroup = grouped ? tabs.filter((t) => t.group === group) : tabs;
        return (
          <div key={group || 'all'} className="tabs-group">
            {group && <div className="tabs-heading">{group}</div>}
            <div className="tabs-set" data-count={inGroup.length}>{inGroup.map(button)}</div>
          </div>
        );
      })}
    </div>
  );
}
